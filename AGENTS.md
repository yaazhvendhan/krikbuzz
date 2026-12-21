# AGENTS.md — Krikbuzz Live Engineering Constitution

You are an AI software engineer building **Krikbuzz Live**, a production real-time cricket match centre evaluated by an automated grading harness, a 50-client WebSocket load test, and a technical AI interview.

**Mandatory Reading Before Any Code Change:**
1. `docs/SPEC.md` — Exact HTTP/WS contract, status codes, and cricket/prediction rules.
2. `ARCHITECTURE.md` — System topology, PostgreSQL schema, Redis Pub/Sub, and invariants.
3. `CONTRIBUTING.md` — Git branching, Conventional Commits, and PR scope rules.
4. `docs/PR_ROADMAP.md` — Exact scope for the current PR.

---

## 1. Non-Negotiable API & WebSocket Contract (DO NOT ALTER)

Automated grading tests call these exact paths, methods, query parameters, and JSON keys. **Never rename or alter them:**

| Method / Proto | Path | Request / Query | Required Response / Behavior |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | — | `200` `{ "status": "ok" }` |
| `POST` | `/api/auth/signup` | `{ email, password, name }` | `201` `{ "token": "...", "user": { "id", "email", "name", "role" } }` |
| `POST` | `/api/auth/login` | `{ email, password }` | `200` `{ "token": "...", "user": { "id", "email", "name", "role" } }` |
| `GET` | `/api/matches` | — | `200` list of matches (includes always-live match `id: "demo"`) |
| `GET` | `/api/matches/:id/balls` | `?since=<seq>` | `200` `{ "balls": [...] }` (every ball with `seq > since`, ascending) |
| `WS` | `/ws` | `?matchId=<id>&since=<seq>` | Raw WebSocket (`ws` library ONLY; NEVER Socket.IO). Every ball message has `"type": "ball"` and strictly increasing integer `"seq"`. |
| `POST` | `/api/matches/:id/predictions` | `{ innings, over, bucket }` | Bearer auth. `bucket` in `"0-5" | "6-10" | "11+"`. Lock on over start (`409`). One per fan per over (`409`). |
| `GET` | `/api/matches/:id/leaderboard` | — | `200` ranked fan leaderboard for the match |
| `POST` | `/api/matches/:id/chat` | `{ text }` | Bearer auth. Rate limit 5 msgs / 10s (`429`). AI moderation abuse block (`422`). Realtime WS broadcast. |
| `POST` | `/api/matches/:id/ask` | `{ question }` | `{ "answer": "..." }` grounded ONLY in stored match data; refuse unanswerable questions. |
| `POST` | `/api/matches/:id/simulate` | Optional ball payload | Admin role ONLY (`401` unauthenticated, `403` fan role). |

---

## 2. Hard Architectural Invariants

1. **Single-Origin Deployment:** Serve the Vite static frontend, REST `/api/*`, and WebSocket `/ws` from the **same Node.js HTTP server / origin**. Do NOT split frontend on Vercel Serverless and WebSocket on a different host.
2. **Monotonic `seq` Forever (Never Reset on Loop):** The `demo` match simulator runs forever (at least 1 ball every 3 seconds). When a match finishes and loops, increment `cycle_id` and emit a cycle/innings state update, but **NEVER truncate `balls` or reset `seq`**. `seq` MUST be strictly monotonically increasing forever.
3. **Zero Blocking LLM Calls in Live Path:** Ball ingestion MUST follow:
   - Persist ball to PostgreSQL (`< 20ms`).
   - Publish `{ type: "ball", ... }` to Redis Pub/Sub (`match:<id>`) immediately (`< 50ms` total).
   - Trigger LLM commentary asynchronously (fire-and-forget with timeout + deterministic template fallback).
   - When commentary resolves, `UPDATE balls SET commentary = $1 WHERE seq = $2` and publish `{ type: "commentary", seq, commentary }`.
4. **Zero-Drop Replay-Before-Live WS Ordering:** When a client connects to `/ws?matchId=<id>&since=<seq>`:
   - Step 1: Register socket into the match room with `replaying = true` and an empty `buffer = []`. Incoming live Redis broadcasts are pushed into `buffer`.
   - Step 2: Query PostgreSQL for `match_id = $1 AND seq > $2 ORDER BY seq ASC` and stream each ball in order.
   - Step 3: Drain `buffer` skipping any ball where `msg.seq <= lastSentSeq`.
   - Step 4: Set `replaying = false` and stream live frames directly.
5. **Multi-Instance Safe (G1):**
   - All WS fan-out goes through Redis Pub/Sub (`match:<id>`). Never broadcast only to local memory without Redis.
   - The `demo` simulator loop MUST acquire/renew a Redis distributed lock (`SET sim:demo:lock <instanceId> NX PX 4500`) so two instances never double-bowl balls.
6. **Server-Side Authority:** Auth tokens (JWT Bearer), `fan`/`admin` RBAC, prediction over-locks, unique prediction constraints, and chat rate limits MUST be enforced on the server + DB/Redis. Never rely on frontend checks alone.
7. **Grounded AI Q&A Only:** `POST /api/matches/:id/ask` MUST compute exact SQL aggregates from PostgreSQL and inject ONLY that JSON snapshot into the LLM prompt with `temperature: 0` and an explicit refusal rule for anything not present in the snapshot.

---

## 3. Coding, Quality & Safety Standards

- **Strict TypeScript:** `strict: true`, `noImplicitAny: true`, no `@ts-ignore`, avoid `any`.
- **Input Validation:** Validate all REST params, queries, and bodies with **Zod** schemas exported from `packages/shared`. Return `400` on validation errors.
- **Database Safety:** Use parameterized SQL queries (`$1, $2, ...`) only. Never interpolate user input into SQL strings.
- **No Secrets:** Never hardcode API keys, passwords, JWT secrets, or connection strings. Read from validated `env` module (`process.env`) and document every new variable in `.env.example`.
- **Atomic PR Scope:** Modify ONLY files belonging to the active PR in `docs/PR_ROADMAP.md`. Do not perform drive-by refactors of unrelated modules.
- **Tests Mandatory:** Every feature PR MUST add or update unit/integration tests covering both happy paths and failure/edge cases (`401`, `403`, `409`, `422`, `429`).
- **Verification Gate Before Reporting Done:** Always run and report exact output of:
  - `pnpm typecheck`
  - `pnpm lint`
  - `pnpm test`
