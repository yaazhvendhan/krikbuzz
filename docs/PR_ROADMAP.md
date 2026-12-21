# Krikbuzz Live — 6-Day Atomic PR Roadmap

**Execution Rule:** Work strictly **one PR at a time**. One branch = one focused scope = one agent session = one clean PR into `main`.

---

## Schedule Overview (Dec 21 – Dec 27, 2026)

| Day | PR | Branch | Goal |
| :--- | :--- | :--- | :--- |
| **Day 1 (Dec 21)** | PR #1 | `chore/docs-and-standards` | Docs foundation, `AGENTS.md`, `SPEC.md`, CI, templates, `.gitignore`, `.env.example`. |
| **Day 1 (Dec 21)** | PR #2 | `chore/monorepo-scaffold` | `pnpm` workspace (`apps/server`, `apps/web`, `packages/shared`), TS/ESLint, `GET /api/health`, single-origin static serving, live deployment skeleton. |
| **Day 2 (Dec 22)** | PR #3 | `feat/db-and-auth` | Postgres migrations, `bcrypt` + JWT auth (`/signup`, `/login`), server-side RBAC (`fan`/`admin`), seed script, auth tests. |
| **Day 2 (Dec 22)** | PR #4 | `feat/cricket-engine-and-sim` | Deterministic cricket scoring engine, `GET /api/matches`, `GET /api/matches/:id/balls?since=`, admin `POST /simulate`, Redis-locked `demo` loop (1 ball/3s). |
| **Day 3 (Dec 23)** | PR #5 | `feat/ws-hub-redis-replay` | Native `ws` server at `/ws`, replay-before-live buffer, Redis Pub/Sub fan-out (G1: verified across 2 instances), reconnect tests. |
| **Day 3 (Dec 23)** | PR #6 | `feat/predictions-leaderboard` | `POST /predictions` (over lock + DB unique constraint), atomic end-of-over scoring (10/3/0), `GET /leaderboard`, concurrency race tests. |
| **Day 4 (Dec 24)** | PR #7 | `feat/chat-ratelimit-moderation` | `POST /chat`, Redis sliding-window rate limit (`5/10s -> 429`), 2-stage regex + LLM moderation (`422`), WS chat broadcast. |
| **Day 4 (Dec 24)** | PR #8 | `feat/ai-commentary-ask-summary` | Async non-blocking commentary + fallback templates, SQL-snapshot grounded `POST /ask`, G2 3-highlight innings summary. |
| **Day 5 (Dec 25)** | PR #9 | `feat/mobile-ui-and-a11y` | Mobile-first React UI (Scoreboard, Ball Feed, Predict, Leaderboard, Chat, Ask), auto-reconnect WS client with `since`, skeletons/empty/error states, keyboard + `aria-live`. |
| **Day 5 (Dec 25)** | PR #10 | `feat/pwa-push-voice-bonus` | Offline PWA scorecard caching, VAPID Web Push wicket notifications, Web Speech API voice Q&A. |
| **Day 6 (Dec 26–27)** | PR #11 | `test/contract-and-load-suite` | Live-URL contract test suite + 50-client `< 1s` WS load benchmark, finalize `README.md`, `ARCHITECTURE.md`, `AI_USAGE_LOG.md`, Incognito audit. |

---

## Copy-Paste Agent Prompts by PR

### PR #2 Prompt — `chore/monorepo-scaffold`
```text
Branch: chore/monorepo-scaffold (PR #2 from docs/PR_ROADMAP.md).
Read AGENTS.md, ARCHITECTURE.md, and docs/SPEC.md first.

Task:
1. Initialize a pnpm monorepo with `apps/server` (Fastify + TypeScript + native `ws` + `pg` + `ioredis`), `apps/web` (React + Vite + TypeScript + Tailwind CSS), and `packages/shared` (Zod schemas & shared types).
2. Configure strict TypeScript (`strict: true`, `noImplicitAny: true`), ESLint, Prettier, and root scripts: `dev`, `build`, `typecheck`, `lint`, `test`.
3. Implement `GET /api/health` returning `{ "status": "ok" }` and configure Fastify to serve `apps/web/dist` static files in production on the same origin (SPA fallback excluding `/api/*` and `/ws`).
4. Add a Dockerfile (multi-stage build) and `docker-compose.yml` (Postgres 16 + Redis 7) for local development and single-origin cloud deployment.
5. Add a smoke unit test for `GET /api/health`.

Constraints:
- Do NOT implement auth, simulator, or WebSockets yet.
- Run `pnpm typecheck && pnpm lint && pnpm test` and report exact outputs.
```

### PR #3 Prompt — `feat/db-and-auth`
```text
Branch: feat/db-and-auth (PR #3 from docs/PR_ROADMAP.md).
Read AGENTS.md, ARCHITECTURE.md §2, and docs/SPEC.md §1.

Task:
1. Add SQL migration runner and initial schema migration creating `users`, `matches`, `balls`, `predictions`, `chat_messages`, and `push_subscriptions` exactly as specified in `ARCHITECTURE.md`.
2. Add idempotent seed script creating the `demo` match and seeded `fan` (`fan@krikbuzz.live`) and `admin` (`admin@krikbuzz.live`) accounts from env vars.
3. Implement `POST /api/auth/signup` (always role `fan`, bcrypt hash, JWT token, `201`, `409` on duplicate email) and `POST /api/auth/login` (`200`, `401` on invalid credentials).
4. Implement Fastify auth middlewares `requireAuth` (`401`) and `requireRole('admin')` (`403`).
5. Add integration tests verifying signup, duplicate email `409`, login, role escalation rejection (ignoring `role: "admin"` in signup body), and `401`/`403` guard behavior.

Constraints:
- Stay within DB and auth modules only.
- Run `pnpm typecheck && pnpm lint && pnpm test`.
```

### PR #4 Prompt — `feat/cricket-engine-and-sim`
```text
Branch: feat/cricket-engine-and-sim (PR #4 from docs/PR_ROADMAP.md).
Read AGENTS.md and docs/SPEC.md §2.

Task:
1. Build a pure, deterministic cricket scoring calculator in `apps/server/src/domain/cricket.ts` handling legal balls, wides, no-balls, byes, leg-byes, wickets, overs notation (`X.Y`), run rate, innings transitions, and cycle resets.
2. Implement `GET /api/matches`, `GET /api/matches/:id/balls?since=<seq>` (strict `seq > since` ASC), and admin-only `POST /api/matches/:id/simulate` (`401`/`403` enforced).
3. Implement the background `demo` match simulator emitting 1 ball every 3 seconds, looping forever via `cycle_id` while keeping `seq` strictly monotonic. Guard the loop with a Redis distributed lock (`SET sim:demo:lock <instanceId> NX PX 4500`).
4. Write thorough unit tests covering extras (wide/noball not incrementing overs), innings transitions, cycle looping with monotonic `seq`, and `since` filtering.

Constraints:
- Do NOT wire LLM commentary yet; leave a clean hook/event emitter for async consumers.
- Run `pnpm typecheck && pnpm lint && pnpm test`.
```

### PR #5 Prompt — `feat/ws-hub-redis-replay`
```text
Branch: feat/ws-hub-redis-replay (PR #5 from docs/PR_ROADMAP.md).
Read AGENTS.md §2 and docs/SPEC.md §3.

Task:
1. Attach native `ws` server at `/ws?matchId=<id>&since=<seq>` on the Fastify HTTP server.
2. Implement Redis Pub/Sub fan-out (`match:<matchId>`) so balls published by any server instance broadcast to all connected clients across instances (G1).
3. Implement the replay-before-live per-socket buffer: subscribe & buffer live frames first, stream missed DB balls (`seq > since` ASC), drain deduplicated buffer (`seq > lastSentSeq`), then enter live streaming mode.
4. Add heartbeat ping/pong cleanup for dead sockets.
5. Add automated tests proving zero dropped balls, zero duplicates, and strict ascending `seq` when live balls arrive during replay.

Constraints:
- NEVER use Socket.IO.
- Run `pnpm typecheck && pnpm lint && pnpm test`.
```

### PR #6 Prompt — `feat/predictions-leaderboard`
```text
Branch: feat/predictions-leaderboard (PR #6 from docs/PR_ROADMAP.md).
Read docs/SPEC.md §4.

Task:
1. Implement `POST /api/matches/:id/predictions` validating `{ innings, over, bucket }`, locking (`409`) if any ball exists in that over or innings has passed, and catching DB unique constraint (`23505 -> 409`) for duplicate predictions.
2. Trigger atomic end-of-over prediction scoring (`10` exact, `3` adjacent, `0` otherwise) inside the ball ingestion pipeline when an over finishes (6th legal ball or innings end), then publish `{ type: "leaderboard_update" }`.
3. Implement `GET /api/matches/:id/leaderboard`.
4. Add unit tests for bucket scoring and concurrency tests firing 5 parallel predictions for the same over (asserting exactly 1 succeeds and 4 return `409`).

Constraints:
- Run `pnpm typecheck && pnpm lint && pnpm test`.
```

### PR #7 Prompt — `feat/chat-ratelimit-moderation`
```text
Branch: feat/chat-ratelimit-moderation (PR #7 from docs/PR_ROADMAP.md).
Read docs/SPEC.md §5.

Task:
1. Implement Redis sliding-window rate limiter (`5 messages / 10 seconds` per user per match -> `429` with `Retry-After`).
2. Implement two-stage moderation service: fast local profanity/slur filter + LLM moderation classifier (`temperature: 0`, strict JSON `{ allowed, reason }`, safe timeout fallback) returning `422` when abusive.
3. Implement `POST /api/matches/:id/chat` (rate limit -> moderate -> persist -> Redis WS broadcast) and `GET /api/matches/:id/chat?limit=50`.
4. Add tests verifying 6 rapid messages produce five `201`s + one `429`, and abusive messages return `422` without persisting.

Constraints:
- Run `pnpm typecheck && pnpm lint && pnpm test`.
```

### PR #8 Prompt — `feat/ai-commentary-ask-summary`
```text
Branch: feat/ai-commentary-ask-summary (PR #8 from docs/PR_ROADMAP.md).
Read docs/SPEC.md §6.

Task:
1. Wire async non-blocking one-line ball commentary (using ONLY the single delivery JSON + deterministic template fallback). Persist to DB and publish `{ type: "commentary", seq, commentary }`.
2. Build `computeMatchStatsSnapshot(matchId)` in PostgreSQL and implement `POST /api/matches/:id/ask` (`temperature: 0`, strictly grounded in snapshot, explicit refusal for unanswerable questions).
3. Implement G2 async 3-highlight innings summary persisted to `matches.innings_summary` and broadcast via `{ type: "innings_summary", ... }`.
4. Add tests verifying commentary never delays ball broadcast, factual Q&A matches DB aggregates, and out-of-scope questions are refused.

Constraints:
- Run `pnpm typecheck && pnpm lint && pnpm test`.
```

### PR #9 Prompt — `feat/mobile-ui-and-a11y`
```text
Branch: feat/mobile-ui-and-a11y (PR #9 from docs/PR_ROADMAP.md).
Read docs/SPEC.md §7.

Task:
1. Build a crisp, ultra-clean mobile-first React UI (`apps/web`) with sticky live scoreboard header, connection status indicator, auth modal (login/signup), and tabs: Live Feed, Predict & Leaderboard, Fan Chat, Ask the Match (plus Admin Simulate button visible only to admins).
2. Implement resilient WS client with exponential backoff reconnect passing `?matchId=demo&since=<lastSeq>`, patching async commentary updates smoothly onto existing balls.
3. Implement loading skeletons, empty states, inline error banners (including 409 lock, 422 moderation, 429 rate limit), full keyboard navigation, and `aria-live="polite"` scoreboard announcements.

Constraints:
- Test at 390x844 mobile viewport and desktop viewport.
- Run `pnpm typecheck && pnpm lint && pnpm test`.
```

### PR #10 Prompt — `feat/pwa-push-voice-bonus`
```text
Branch: feat/pwa-push-voice-bonus (PR #10 from docs/PR_ROADMAP.md).
Read docs/SPEC.md §7 (Bonus).

Task:
1. Configure `vite-plugin-pwa` with manifest, icons, Workbox `NetworkFirst` caching for match/ball APIs, and `localStorage` scorecard persistence with an offline indicator banner.
2. Add VAPID Web Push endpoints (`GET /api/push/vapid-public-key`, `POST /api/matches/:id/push-subscribe`) and async wicket push delivery using `web-push`, plus an "Enable Wicket Alerts" toggle in the UI.
3. Add a microphone button in "Ask the Match" using Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) and optional `speechSynthesis` readout with graceful unsupported-browser fallback.

Constraints:
- Never block ball broadcast on push notification dispatch.
- Run `pnpm typecheck && pnpm lint && pnpm test`.
```

### PR #11 Prompt — `test/contract-and-load-suite`
```text
Branch: test/contract-and-load-suite (PR #11 from docs/PR_ROADMAP.md).
Read docs/TESTING_PLAN.md.

Task:
1. Build `tests/contract/verifyLive.ts` runnable via `TARGET_URL=https://... pnpm test:contract`.
2. Verify all required endpoints, roles (`401`/`403`), 50 concurrent WS clients receiving 10 consecutive balls within `< 1000ms` fan-out spread, reconnect replay with zero gaps/duplicates, parallel prediction locking (`1 x 201` + `4 x 409`), chat rate limit (`429`) & moderation (`422`), and grounded vs. refusal Q&A.
3. Output a clean pass/fail latency summary report (min/p50/p95/max fan-out ms).

Constraints:
- Run against deployed live URL and record results in README.md.
```
