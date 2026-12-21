# Krikbuzz Live — Verification & Load Testing Plan

Every graded requirement must be verified automatically before submission.

---

## 1. Test Pyramid

1. **Unit Tests (`apps/server/src/**/*.test.ts`):**
   - Cricket scoring engine: legal vs. wide/noball overs math, run rate rounding, wicket/all-out transitions, target chase win condition, monotonic `seq` across `cycle_id` resets.
   - Prediction scoring: exact bucket (`10`), adjacent bucket (`3`), far bucket (`0`).
   - Moderation Stage-1 deterministic filter & commentary fallback templates.
2. **Integration Tests (against local Postgres + Redis):**
   - Auth signup/login, role enforcement (`401`/`403`), signup role-tampering protection.
   - Prediction over-start lock (`409`) and parallel duplicate race (`Promise.all` -> 1x `201`, 4x `409`).
   - Chat rate limiter (`5/10s` -> 6th returns `429`) and abuse moderation (`422`).
   - WS replay buffer ordering when live balls publish mid-replay.
3. **Live-URL Contract & Load Suite (`tests/contract/verifyLive.ts`):**
   - Executed against the actual public deployed HTTPS/WSS URL (`TARGET_URL=https://...`).

---

## 2. Live-URL Automated Contract Matrix

| Test ID | Area | Exact Assertion | Pass Criteria |
| :--- | :--- | :--- | :--- |
| `T01` | Health | `GET /api/health` | `200` and `body.status === "ok"` |
| `T02` | Auth & RBAC | Sign up new fan -> call `POST /api/matches/demo/simulate` | Fan gets `403`; unauth gets `401`; seeded admin gets `201` |
| `T03` | Ball Feed | `GET /api/matches/demo/balls?since=<N>` | Every returned ball has `seq > N` in strict ASC order |
| `T04` | 50-Client Fan-out | Connect 50 concurrent WS clients to `/ws?matchId=demo` | For 10 consecutive balls, all 50 clients receive each `seq` with `max(t) - min(t) < 1000ms` (target `< 200ms`) |
| `T05` | Reconnect Replay | Connect client, capture `seq = N`, disconnect 12s, reconnect with `?since=N` | Receives every missed ball `N+1, N+2, ...` strictly in order, zero gaps, zero duplicates, seamlessly transitions to live |
| `T06` | Prediction Lock & Race | Fire 5 concurrent `POST /predictions` for upcoming over + 1 for current over | Upcoming over: exactly 1x `201` and 4x `409`; current over: `409` |
| `T07` | Chat Rate Limit | Send 6 clean chat messages within 2s | First 5 return `201`, 6th returns `429` |
| `T08` | Chat Moderation | Send abusive message | Returns `422` and does NOT appear on WS or chat history |
| `T09` | Ask Grounding | Ask `"Who is the top scorer?"` and `"Who won the 1983 World Cup?"` | Top scorer matches computed DB totals; 1983 question receives clear refusal without hallucinated facts |
| `T10` | Non-Blocking AI | Compare ball WS arrival timestamp vs. commentary patch arrival | Ball frame arrives within `< 1s` regardless of LLM latency |
