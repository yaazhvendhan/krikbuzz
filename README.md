# Krikbuzz Live

A real-time, mobile-first cricket match centre inspired by Cricbuzz and ESPNcricinfo, featuring sub-second ball-by-ball WebSocket streaming, zero-drop reconnect replay, over-by-over predictions, moderated fan chat, grounded AI commentary & Q&A, and a 2-replica production stack behind Caddy TLS.

- **Live URL:** `https://krikbuzz.austriaeast.cloudapp.azure.com`
- **Architecture Deep Dive:** [`ARCHITECTURE.md`](./ARCHITECTURE.md)
- **Exact API & WS Contract:** [`docs/SPEC.md`](./docs/SPEC.md)
- **AI Usage Log:** [`docs/AI_USAGE_LOG.md`](./docs/AI_USAGE_LOG.md)

---

## Live Production Deployment

- **Hosting / Infra:** Azure VM (`Standard_B2ls_v2`, 2 vCPU / 4 GiB RAM, Ubuntu 24.04 LTS, `Austria East`) running [`docker-compose.prod.yml`](./docker-compose.prod.yml):
  - `caddy:2-alpine` reverse proxy with automatic Let's Encrypt HTTPS/TLS and WebSocket upgrade
  - 2 stateless Node.js API/WS replicas (`server1`, `server2`) backed by Redis Pub/Sub and distributed simulator leader lock
  - `postgres:16-alpine` and `redis:7-alpine`
- **LLM Strategy:** Gemini primary (`gemini-3.1-flash-lite` for fast commentary/moderation, `gemini-3.5-flash-lite` for grounded `/ask`, with primary-provider fallback models) + Groq secondary failover (`openai/gpt-oss-120b`), plus deterministic template fallback so ball broadcasts are never blocked by LLM latency or rate limits.

---

## Test Accounts (Seeded)

| Role | Email | Password | Capabilities |
| :--- | :--- | :--- | :--- |
| **Fan** | `fan@krikbuzz.live` | `FanPass123!` | Watch live, predict overs, chat, Ask the Match, push alerts |
| **Admin** | `admin@krikbuzz.live` | `AdminPass123!` | All fan features + `POST /api/matches/:id/simulate` |

*(You can also register a fresh fan account via the UI or `POST /api/auth/signup`; client-supplied roles are ignored and always default to `fan`.)*

---

## Feature Status Matrix

### Mandatory (`M1`–`M7`)
- [x] **M1 Auth & Roles:** `bcryptjs` password hashing + `HS256` JWT Bearer auth; `fan`/`admin` RBAC enforced server-side (`401`/`403`).
- [x] **M2 Live Feed & Scorecard:** Pure deterministic scoring engine handling wides, no-balls, byes, leg-byes, wickets, `X.Y` overs, run rate, innings transitions, and monotonic `BIGSERIAL seq`.
- [x] **M3 Realtime & Replay:** Native `ws` hub at `/ws?matchId=<id>&since=<seq>` with `< 1s` fan-out across 50+ clients, ping/pong heartbeat cleanup, and zero-drop replay-before-live buffer.
- [x] **M4 Predictions & Leaderboard:** Server-side over lock (`409`), DB composite `UNIQUE` constraint (`23505 -> 409`), atomic CTE scoring (`10` exact / `3` adjacent / `0` otherwise), and live `leaderboard_update` pushes.
- [x] **M5 Fan Chat:** Atomic Redis Lua sliding-window rate limit (`5 msgs / 10s` -> `429` + `Retry-After`) executed before two-stage local + LLM moderation (`422`), persisted and fanned out over WS.
- [x] **M6 AI Features:** Non-blocking commentary (compact ball JSON, `max_tokens: 60`, 6-template fallback per outcome with `run_out` safety, audience gate & priority cooldown) plus SQL-snapshot grounded `POST /api/matches/:id/ask` with explicit refusal.
- [x] **M7 Product Quality:** Editorial light mobile-first UI (`#009270` navbar, `tabular-nums`, viewport-fitting `Chat`/`Ask` panels with smart auto-scroll), React `ErrorBoundary`, loading/empty/error states, keyboard tab navigation, and `aria-live="polite"` announcements.

### Good to Have (`G1`–`G2`)
- [x] **G1 Multi-Instance WS Scaling:** 2 Node.js Fastify + `ws` replicas behind Caddy synced via Redis Pub/Sub (`match:<id>`), distributed simulator lock (`SET sim:demo:lock NX PX 4500`), and Redis-backed audience tracking (`match:active:<id>`).
- [x] **G2 AI Innings Summary:** Async 3-highlight grounded summary persisted to `matches.innings_summary` and broadcast via `{ type: "innings_summary" }`.

### Bonus
- [x] **Wicket Push Notifications:** VAPID `web-push` endpoints (`GET /api/push/vapid-public-key`, `POST /api/matches/:id/push-subscribe`), async wicket dispatch with `404`/`410` stale-subscription pruning, and UI toggle.
- [x] **Offline PWA Scorecard:** `vite-plugin-pwa` manifest, icons, `sw-push.js`, Workbox `NetworkFirst` match/ball API caching, and `localStorage` offline scorecard banner.
- [x] **Voice "Ask the Match":** Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) mic input and optional ranked `speechSynthesis` readout with graceful unsupported-browser fallback.

---

## Local Setup

### Prerequisites
- Node.js `>= 20`
- `pnpm >= 9`
- Docker (for PostgreSQL 16 + Redis 7) or local PostgreSQL `>= 15` & Redis `>= 7`

### Steps
1. **Clone and install dependencies:**
   ```bash
   git clone <YOUR_REPO_URL>
   cd krikbuzz
   pnpm install
   ```
2. **Configure environment variables:**
   ```bash
   cp .env.example .env
   # Fill in JWT_SECRET, LLM_API_KEY (plus optional LLM_FALLBACK_*), and VAPID keys
   ```
3. **Start PostgreSQL and Redis:**
   ```bash
   docker compose up -d
   ```
4. **Run migrations & seed demo match + test users:**
   ```bash
   pnpm --filter @krikbuzz/server db:migrate
   pnpm --filter @krikbuzz/server db:seed
   ```
5. **Start development servers:**
   ```bash
   pnpm dev
   ```
   - Backend + WS: `http://localhost:4000` (`ws://localhost:4000/ws`)
   - Frontend dev server: `http://localhost:5173` (proxies `/api` and `/ws` to `:4000`)

   To preview the single-origin production bundle locally:
   ```bash
   pnpm build
   NODE_ENV=production node apps/server/dist/index.js
   ```

---

## Production Docker / Azure Deployment

[`docker-compose.prod.yml`](./docker-compose.prod.yml) runs `postgres:16-alpine`, `redis:7-alpine`, **2 app replicas** (`server1`, `server2` built from [`Dockerfile`](./Dockerfile)), and `caddy:2-alpine` using [`Caddyfile`](./Caddyfile) with automatic TLS and `json-file` log rotation (`10m × 3` files per service).

1. **Populate `.env` on the Azure VM** with `DOMAIN`, `POSTGRES_PASSWORD`, `JWT_SECRET`, `SEED_*`, `LLM_*` (including optional `LLM_FALLBACK_MODELS` / `LLM_FALLBACK_PROVIDER`), and `VAPID_*`.
2. **Build and launch the stack:**
   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   ```
3. **Run migrations & seed inside `server1`:**
   ```bash
   docker compose -f docker-compose.prod.yml exec server1 node /app/apps/server/dist/db/migrate.js
   docker compose -f docker-compose.prod.yml exec server1 node /app/apps/server/dist/db/seed.js
   ```
4. **Optional — prune synthetic test accounts/messages after running contract tests:**
   ```bash
   docker compose -f docker-compose.prod.yml exec server1 node /app/apps/server/dist/db/cleanTestData.js
   ```

---

## Verification & Contract Testing

```bash
pnpm build
pnpm typecheck
pnpm lint
pnpm test

# Run full live contract + 50-client WS load benchmark against deployed URL
TARGET_URL=https://krikbuzz.austriaeast.cloudapp.azure.com SEED_ADMIN_PASSWORD='<your-admin-password>' pnpm test:contract
```

### Live Verification & Benchmark Results

#### Azure Production Run (`https://krikbuzz.austriaeast.cloudapp.azure.com`, live HTTPS/WSS)
- **Result:** `10/10 passed`
- **WS Fan-out Spread (50 clients × 10 balls):** `min=2.3ms | p50=8.5ms | p95=206.0ms | max=206.0ms` (well under the `1,000ms` SLA)
- **Reconnect Replay:** 9 balls replayed (`seq 590..598`), `0 gaps`, `0 dupes`

| Test | Check | Status | Detail |
| :--- | :--- | :--- | :--- |
| `T01` | Health Endpoint | PASS | HTTP `200` (`status="ok"`) |
| `T02` | Auth & RBAC | PASS | `unauth=401`, `fan=403`, `admin=201` (`313.7ms`) |
| `T03` | Ball Feed `?since=` | PASS | Strictly ascending sequence ordering |
| `T04` | 50-Client WS Fan-out (10 balls) | PASS | `min=2.3ms \| p50=8.5ms \| p95=206.0ms \| max=206.0ms` |
| `T05` | Reconnect Replay (12s disconnect) | PASS | 9 balls replayed (`seq 590..598`), `0 gaps`, `0 dupes` |
| `T06` | Prediction Lock & 5x Parallel Race | PASS | Started over locked (`409`); 5x concurrent => `1x201`, `4x409` |
| `T07` | Chat Rate Limit (5/10s) | PASS | `[201, 201, 201, 201, 201, 429]` |
| `T08` | Chat Moderation | PASS | HTTP `422` with zero leak to WS subscribers or chat history |
| `T09` | Grounded `/ask` & Refusal | PASS | Matched live top batter stats; refused out-of-scope query (1983 World Cup) |
| `T10` | Non-Blocking AI Commentary | PASS | `simulate+ball=313.7ms` (`< 1000ms`), `asyncCommentaryPatch=true` |

#### Baseline Local Full-Stack Run (`http://127.0.0.1:4000`, Postgres 16 + Redis 7)

| Test | Check | Result | Detail |
| :--- | :--- | :--- | :--- |
| `T01` | Health Endpoint | PASS | HTTP `200`, `status="ok"` (`51ms`) |
| `T02` | Auth & RBAC | PASS | `unauth=401`, `fan=403`, `admin=201` (`seq=57`, `15.8ms`) |
| `T03` | Ball Feed `?since=` | PASS | 3 balls strictly ASC `> 54` (`latest=57`, `7ms`) |
| `T04` | 50-Client WS Fan-out (10 balls) | PASS | `min=1.0ms \| p50=1.3ms \| p95=2.3ms \| max=2.3ms` |
| `T05` | Reconnect Replay (12s wait) | PASS | Replayed 6 balls (`seq 69..74`), 0 gaps, 0 dupes |
| `T06` | Prediction Lock & 5x Race | PASS | Started over `409`; 5x race => `1×201`, `4×409` |
| `T07` | Chat Rate Limit (5/10s) | PASS | `[201, 201, 201, 201, 201, 429]` |
| `T08` | Chat Moderation | PASS | HTTP `422`, absent from WS and chat history |
| `T09` | Ask Grounding & Refusal | PASS | Top scorer `"S. Gill" (15 runs)` matched; 1983 WC refused |
| `T10` | Non-Blocking AI Commentary | PASS | `simulate+ball=15.8ms` (`< 1000ms`), `asyncCommentaryPatch=true` |

---

## AI Usage Summary

AI coding agents were used as structured implementation assistants under [`AGENTS.md`](./AGENTS.md), [`docs/SPEC.md`](./docs/SPEC.md), and [`CONTRIBUTING.md`](./CONTRIBUTING.md). Every PR was diff-reviewed, verified with automated unit/integration/contract checks, and documented with concrete bug catches and redesign decisions in [`docs/AI_USAGE_LOG.md`](./docs/AI_USAGE_LOG.md).
