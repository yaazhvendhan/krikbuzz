# Krikbuzz Live — System Architecture

## 1. High-Level System Diagram

```text
                  ┌──────────────────────────────────────────┐
                  │     Mobile-First Web Client / PWA        │
                  │  React + Vite + Tailwind + ServiceWorker │
                  │  (REST + WSS + Web Push + Speech API)    │
                  └────────────────────┬─────────────────────┘
                                       │
                        Single Origin: https://<host>
                        (Static UI + /api/* + /ws)
                                       │
                       ┌───────────────▼───────────────┐
                       │   Reverse Proxy / Load Bal.   │
                       └───────┬───────────────┬───────┘
                               │               │
                 ┌─────────────▼───┐       ┌───▼─────────────┐
                 │  Node Server #1 │       │  Node Server #2 │  (G1: 2 instances)
                 │  Fastify + ws   │       │  Fastify + ws   │
                 └────────┬────────┘       └────────┬────────┘
                          │                         │
            ┌─────────────┴───────────┬─────────────┴─────────────┐
            │                         │                           │
     ┌──────▼────────┐       ┌────────▼────────┐        ┌─────────▼─────────┐
     │  PostgreSQL   │       │      Redis      │        │  LLM Provider API │
     │ (Source of    │       │  • Pub/Sub Fan  │        │ (Groq / Gemini)   │
     │  Truth: Balls,│       │  • Chat RL 5/10s│        │ • Async Comm (M6a)│
     │  Preds, Chat) │       │  • Sim Leader   │        │ • Grounded Q&A    │
     └──────▲────────┘       └────────▲────────┘        │ • Chat Mod (422)  │
            │                         │                 │ • Innings Summary │
            └────────────┬────────────┘                 └───────────────────┘
                         │
            ┌────────────▼────────────┐
            │  Demo Ball Simulator    │  1 ball / 3s, looping forever
            │  (Redis Leader Locked)  │  (never resets seq; increments cycle_id)
            └─────────────────────────┘
```

---

## 2. Core Data Model (PostgreSQL)

```sql
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE matches (
  id TEXT PRIMARY KEY,
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'innings_break', 'completed')),
  current_cycle INT NOT NULL DEFAULT 1,
  current_innings INT NOT NULL DEFAULT 1,
  overs_limit INT NOT NULL DEFAULT 5,
  innings_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE balls (
  seq BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle_id INT NOT NULL DEFAULT 1,
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_num INT NOT NULL CHECK (over_num >= 1),
  ball_in_over INT NOT NULL CHECK (ball_in_over >= 0 AND ball_in_over <= 6),
  is_legal BOOLEAN NOT NULL DEFAULT true,
  runs_batter INT NOT NULL DEFAULT 0,
  runs_extras INT NOT NULL DEFAULT 0,
  extra_type TEXT NOT NULL DEFAULT 'none' CHECK (extra_type IN ('none', 'wide', 'noball', 'bye', 'legbye')),
  is_wicket BOOLEAN NOT NULL DEFAULT false,
  wicket_type TEXT,
  batter TEXT NOT NULL,
  bowler TEXT NOT NULL,
  commentary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_balls_match_seq ON balls (match_id, seq ASC);
CREATE INDEX idx_balls_match_cycle_innings ON balls (match_id, cycle_id, innings, over_num);

CREATE TABLE predictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle_id INT NOT NULL DEFAULT 1,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_num INT NOT NULL CHECK (over_num >= 1),
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points_awarded INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, cycle_id, user_id, innings, over_num)
);

CREATE INDEX idx_predictions_match_scoring ON predictions (match_id, cycle_id, innings, over_num) WHERE points_awarded IS NULL;

CREATE TABLE chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_chat_match_created ON chat_messages (match_id, created_at DESC);

CREATE TABLE push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 3. Critical Flows & Concurrency Design

### A. Zero-Drop WebSocket Reconnect Replay
A naive reconnect handler (`query DB -> subscribe to live channel`) drops any ball bowled during the DB query. Conversely, subscribing before querying without buffering delivers live balls *ahead* of missed balls.

**Solution (Per-Socket Replay Buffer):**
1. Register socket in `rooms.get(matchId)` immediately with `replaying = true` and `buffer = []`.
2. While `replaying === true`, Redis Pub/Sub events append to `client.buffer`.
3. Query PostgreSQL `WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC` and stream rows sequentially, tracking `lastSentSeq`.
4. Drain `client.buffer` skipping any ball with `msg.seq <= lastSentSeq`.
5. Flip `replaying = false`; future broadcasts send directly with `seq > lastSentSeq` deduplication.

### B. Multi-Instance Scaling with Redis Pub/Sub (G1)
- Every server instance holds its own local `Set<ClientState>` of connected WebSockets and maintains two Redis connections (`pub` and `sub`).
- Any instance that persists a ball, commentary update, chat message, or leaderboard update publishes to Redis channel `match:<matchId>`.
- All instances receive the message via `psubscribe('match:*')` and fan out to their locally attached clients in `< 100ms`.
- The `demo` ball simulator uses a Redis distributed lock (`SET sim:demo:lock <instanceId> NX PX 4500`) refreshed on each tick so only one instance bowls balls at a time, with automatic failover if that instance restarts.

### C. Decoupled AI Pipelines
- **Commentary (M6a):** Decoupled completely from the write/broadcast path. Clients receive the delivery frame in `< 50ms` and patch the commentary line ~300ms later via `{ type: "commentary", seq, commentary }`.
- **Ask the Match (M6b):** Uses SQL-side aggregation rather than raw LLM context dumping or vector RAG over raw text. Structured cricket queries ("top scorer", "wickets in over 2", "economy rate") require exact arithmetic—computing aggregates in PostgreSQL guarantees zero hallucinated math.
- **Chat Moderation (M5):** Runs after Redis rate limiting (preventing spam from draining LLM quota) and combines a `< 1ms` local filter with a low-latency LLM classifier (`temperature: 0`).

---

## 4. Key Architectural Trade-Offs

| Decision | Chosen Approach | Alternative Considered | Rationale / Trade-Off |
| :--- | :--- | :--- | :--- |
| **Deployment Topology** | Single-origin Node server (Static UI + REST + WS) | Vercel frontend + separate Render WS backend | Automated graders hit a single live URL for both `/api/*` and `/ws`. Single-origin eliminates CORS/WS-proxy issues and Vercel's lack of persistent WebSockets. |
| **WebSocket Library** | Native `ws` | Socket.IO | Contract requires standard `/ws?matchId=<id>&since=<seq>` raw WebSocket frames. Native `ws` has lower memory overhead and zero custom handshake protocol. |
| **Database** | PostgreSQL | MongoDB | Strict ACID transactions, `BIGSERIAL` monotonic sequencing, and composite `UNIQUE` constraints enforce prediction integrity without application-level lock complexity. |
| **Pub/Sub** | Redis Pub/Sub | Kafka / Redis Streams | Minimal operational overhead for 2-instance fan-out under `< 1s` SLA. Trade-off: Redis Pub/Sub is fire-and-forget, which is safely compensated because PostgreSQL is the durable replay log for `since=<seq>`. |
| **Looping `demo` Match** | Monotonic `seq` + `cycle_id` | Truncating `balls` & resetting `seq = 1` | Resetting `seq` breaks connected clients holding high `since` values. Monotonic `seq` preserves replay correctness indefinitely while `cycle_id` cleanly isolates scorecard state per match loop. |
| **Ask Grounding** | Deterministic SQL snapshot + `temp=0` LLM | Embedding RAG over ball text | Cricket Q&A is aggregation-heavy (totals, top scorer, run rates). Embeddings struggle with global sums/rankings; SQL snapshots are exact and fast. |

---

## 5. What I Would Build Next (Beyond Placement Scope)

1. **Redis Streams / Kafka Ingestion:** Move ball writes and async AI workers (commentary, moderation, push fan-out) onto durable consumer groups for backpressure isolation at 100k+ concurrent fans.
2. **Materialized Scorecard Cache:** Maintain an incrementally updated Redis hash per match so `GET /api/matches` and reconnect handshakes avoid recalculating innings aggregates on PostgreSQL.
3. **Edge WebSocket Terminators:** Deploy regional WS edge nodes subscribing to regional Redis/NATS clusters to keep global P99 fan-out under 150ms.
