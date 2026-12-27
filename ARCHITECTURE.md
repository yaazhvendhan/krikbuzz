# Krikbuzz Live — System Architecture

## 1. High-Level Production Topology

```text
                  ┌──────────────────────────────────────────┐
                  │     Mobile-First Web Client / PWA        │
                  │  React + Vite + Tailwind + ServiceWorker │
                  │  (REST + WSS + Web Push + Speech API)    │
                  └────────────────────┬─────────────────────┘
                                       │
                        Single Origin: https://{$DOMAIN}
                        (Static UI + /api/* + /ws)
                                       │
                       ┌───────────────▼───────────────┐
                       │    Caddy 2 TLS / Reverse      │
                       │  Proxy (gzip/zstd, round      │
                       │  robin, /api/health @ 15s)    │
                       └───────┬───────────────┬───────┘
                               │               │
                 ┌─────────────▼───┐       ┌───▼─────────────┐
                 │     server1     │       │     server2     │  (G1: 2 replicas)
                 │  Fastify + ws   │       │  Fastify + ws   │  (docker-compose.prod.yml)
                 └────────┬────────┘       └────────┬────────┘
                          │                         │
            ┌─────────────┴───────────┬─────────────┴─────────────┐
            │                         │                           │
     ┌──────▼────────┐       ┌────────▼────────┐        ┌─────────▼──────────┐
     │ PostgreSQL 16 │       │     Redis 7     │        │ Multi-Provider LLM │
     │ (Source of    │       │ • Pub/Sub Fan   │        │ (Groq / OpenRouter │
     │  Truth: Balls,│       │ • Chat RL 5/10s │        │  / Gemini / OpenAI)│
     │  Preds, Chat) │       │ • Sim Lock NX   │        │ • Async Comm (low) │
     │ • 3-cycle keep│       │ • Active Gate   │        │ • Summary (low)    │
     └──────▲────────┘       └────────▲────────┘        │ • Ask Q&A (high)   │
            │                         │                 │ • Chat Mod (high)  │
            └────────────┬────────────┘                 └────────────────────┘
                         │
            ┌────────────▼────────────┐
            │  Demo Ball Simulator    │  1 ball / 3s, looping forever
            │  (Redis Leader Locked)  │  (monotonic seq; prunes cycle_id < N-3)
            └─────────────────────────┘
```

---

## 2. Core Data Model (PostgreSQL)

Matches migrations `001_initial_schema.sql` and `002_match_completion_time.sql` verbatim:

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
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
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

## 3. Production Engineering Decisions (Interview Reference)

### 1. Single-Origin Deployment (Vite + Fastify + Caddy vs. Vercel Serverless)
Serving the built Vite SPA (`apps/web/dist`), REST `/api/*`, and native WebSocket `/ws` from the same Fastify HTTP server behind Caddy gives one origin with automatic TLS, zero CORS complexity, no separate WS proxy hops, and persistent stateful socket connections (which serverless functions cannot hold).

### 2. Zero-Drop Replay-Before-Live Per-Socket Buffer
A naive reconnect handler (`query DB -> subscribe`) drops deliveries bowled during the DB query; subscribing first without buffering sends live balls out of order ahead of missed balls.

**Per-socket state machine (`apps/server/src/ws/hub.ts`):**
1. Register socket synchronously in `rooms.get(matchId)` with `replaying = true` and `buffer = []` **before** any `await`.
2. Incoming Redis Pub/Sub frames append to `client.buffer` while `replaying === true`.
3. Query PostgreSQL `WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC` and send rows sequentially, updating `lastSentSeq`.
4. Drain `client.buffer`, skipping any ball frame where `frame.seq <= lastSentSeq`.
5. Set `replaying = false` and stream live frames directly with the same dedup guard.

### 3. Monotonic `BIGSERIAL seq` + `cycle_id` + 3-Cycle Pruning
The `demo` match loops continuously (1 ball every 3s). Truncating `balls` or resetting `seq = 1` would break reconnecting clients holding high `since` cursors. Instead:
- `balls.seq` is a PostgreSQL `BIGSERIAL` that **never** resets.
- Each completed match increments `matches.current_cycle` and isolates scorecard aggregates by `cycle_id`.
- On `match_reset`, an async non-blocking job executes `DELETE FROM balls WHERE match_id = 'demo' AND cycle_id < newCycleId - 3`, keeping 3 full cycles for replay/Q&A while preventing unbounded disk growth (~1M rows/month).

### 4. Multi-Instance Redis Coordination & LLM Resilience
- **Fan-out (G1):** Both `server1` and `server2` publish/subscribe on `match:<matchId>` (`psubscribe('match:*')` on a dedicated `redis.duplicate({ enableReadyCheck: false })` connection) and fan out to their local `Set<ClientState>`.
- **Single Simulator Leader:** `DemoSimulator` acquires and renews `SET sim:demo:lock <instanceId> NX PX 4500` on every tick via atomic Lua scripts so two replicas never double-bowl, with automatic failover on crash/restart.
- **Audience-Aware Commentary Gate:** WS connect, WS `pong`/heartbeat ticks, and key REST endpoints set `match:active:<matchId>` (`EX 60`) in Redis (with local-memory fallback). When no fan is watching on *either* replica, `CommentaryService` skips the LLM and emits a deterministic rotated template line (6 templates per outcome, `seq % 6`, `run_out` never credits the bowler).
- **High/Low Priority LLM Circuit Breaker & Failover:** Interactive `/ask` and `/chat` moderation pass `priority: 'high'`; background commentary and innings summaries pass `priority: 'low'`. A `'low'` HTTP `429` (after exhausting optional `LLM_FALLBACK_MODELS` and secondary `LLM_FALLBACK_PROVIDER` on `429`/`5xx`) trips a `30s–120s` cooldown (`RateLimitCooldownError`) that **never** blocks `'high'` priority calls. Error logs include parsed `retry-after` and secret-redacted body snippets.

### 5. SQL-Snapshot Grounded Q&A (`temperature: 0`) vs. Naive RAG
Cricket questions ("who is the top scorer?", "how many wickets fell in over 1?", "what is the economy rate?") require exact arithmetic across the whole innings. Vector RAG retrieves top-k text chunks and hallucinates sums/rankings. Instead, `computeMatchStatsSnapshot()` computes exact batter/bowler/over/extras aggregates in PostgreSQL, injects only that JSON snapshot with `temperature: 0`, enforces an explicit refusal string for out-of-scope questions, and sanitizes leaked markdown/citation brackets.

### 6. Rate-Limit-Before-Moderation Pipeline
In `POST /api/matches/:id/chat`, the atomic Redis Lua sliding-window limiter (`5 msgs / 10s` -> `429` with `Retry-After`) runs **before** Stage 2 LLM moderation (`422`). Spam bursts are rejected in `< 2ms` without burning LLM quota or exposing abusive messages to the database or WebSocket stream.

---

## 4. Key Architectural Trade-Offs

| Decision | Chosen Approach | Alternative Considered | Rationale / Trade-Off |
| :--- | :--- | :--- | :--- |
| **Deployment Topology** | Single-origin Caddy + 2 Fastify/WS replicas | Vercel frontend + separate WS host | Single URL satisfies grader contract, removes CORS/WS-proxy friction, and supports persistent sockets. |
| **WebSocket Library** | Native `ws` | Socket.IO | Exact `/ws?matchId=<id>&since=<seq>` wire contract, lower memory footprint, no custom handshake protocol. |
| **Database** | PostgreSQL 16 | MongoDB | ACID transactions, `BIGSERIAL` monotonic `seq`, and composite `UNIQUE` constraint enforce prediction locking atomically. |
| **Pub/Sub** | Redis Pub/Sub (`--appendonly no`) | Kafka / Redis Streams | Simple low-latency 2-instance fan-out; PostgreSQL acts as the durable replay log compensating for fire-and-forget Pub/Sub. |
| **Ask Grounding** | PostgreSQL snapshot + `temp=0` LLM | Vector RAG over commentary | Exact cricket arithmetic with strict refusal guardrails and deterministic fallback if the LLM is unavailable. |
| **Log Durability** | `json-file` `10m × 3` + 3-cycle `balls` pruning | Unbounded logs & ball history | Keeps Azure 30 GB disk safe across multi-week continuous simulation. |

---

## 5. What I Would Build Next

1. **Redis Streams / Kafka Ingestion:** Decouple ball ingestion, AI commentary, moderation, and push fan-out onto durable consumer groups for backpressure isolation at 100k+ concurrent fans.
2. **Materialized Scorecard Cache:** Maintain incrementally updated Redis hashes per match so `GET /api/matches` avoids recomputing full-cycle aggregates from PostgreSQL.
3. **Edge WebSocket Terminators:** Run regional WS edge nodes subscribed to regional Redis/NATS clusters for sub-150ms global P99 fan-out.
