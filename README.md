# Krikbuzz Live

A real-time, mobile-first cricket match centre with sub-second ball-by-ball WebSocket streaming, zero-drop reconnect replay, over-by-over predictions, moderated fan chat, and grounded AI commentary & Q&A.

- **Live URL:** `https://<YOUR-DEPLOYED-HOST>` *(update after PR #2 deployment)*
- **Architecture Deep Dive:** See [`ARCHITECTURE.md`](./ARCHITECTURE.md)
- **Exact API & WS Contract:** See [`docs/SPEC.md`](./docs/SPEC.md)
- **AI Usage Log:** See [`docs/AI_USAGE_LOG.md`](./docs/AI_USAGE_LOG.md)

---

## Test Accounts (Seeded on Live Environment)

| Role | Email | Password | Capabilities |
| :--- | :--- | :--- | :--- |
| **Fan** | `fan@krikbuzz.live` | `FanPass123!` | Watch live, predict overs, chat, Ask the Match, push alerts |
| **Admin** | `admin@krikbuzz.live` | `AdminPass123!` | All fan features + `POST /api/matches/:id/simulate` |

*(You can also sign up a fresh fan account via the UI or `POST /api/auth/signup`.)*

---

## Feature Checklist

### Mandatory
- [x] **M1 Auth & Roles:** JWT Bearer signup/login; `fan` and `admin` roles enforced server-side (`401`/`403`).
- [x] **M2 Live Feed & Scorecard:** Monotonically sequenced balls, legal-ball overs calculation, accurate runs/wickets/run-rate.
- [x] **M3 Realtime & Replay:** Native `/ws` hub with `< 1s` fan-out across 50+ concurrent clients and zero-drop `since=<seq>` replay-before-live buffer.
- [x] **M4 Predictions & Leaderboard:** Server-locked on over start, DB-enforced single prediction per fan per over, automatic end-of-over scoring (`10` exact / `3` adjacent / `0` otherwise), live leaderboard.
- [x] **M5 Fan Chat:** Real-time match chat, Redis sliding-window rate limit (`5 msgs / 10s` -> `429`), two-stage AI moderation (`422`).
- [x] **M6 AI Features:** Non-blocking async one-line ball commentary (with template fallback) and SQL-grounded "Ask the Match" with strict refusal guardrails.
- [x] **M7 Product Quality:** Mobile-first responsive UI, loading/empty/error states, keyboard navigation, and `aria-live` announcements.

### Good to Have
- [x] **G1 Multi-Instance WS Scaling:** 2 server instances synced via Redis Pub/Sub with distributed simulator leader lock.
- [x] **G2 AI Innings Summary:** Automated 3-highlight grounded summary generated at the end of each innings.

### Bonus
- [x] **Wicket Push Notifications:** VAPID Web Push alerts triggered on wickets.
- [x] **Offline PWA Scorecard:** Installable PWA with Workbox caching and offline cached scorecard banner.
- [x] **Voice "Ask the Match":** Browser Web Speech API voice input and optional spoken answer readout.

*(Check off each box as its corresponding PR merges to `main`.)*

---

## Local Setup

### Prerequisites
- Node.js `>= 20`
- `pnpm >= 9`
- PostgreSQL `>= 15` (local or Docker)
- Redis `>= 7` (local or Docker)

### Steps
1. **Clone and install dependencies:**
   ```bash
   git clone <YOUR_REPO_URL>
   cd krikbuzz-live
   pnpm install
   ```
2. **Configure environment variables:**
   ```bash
   cp .env.example .env
   # Fill in DATABASE_URL, REDIS_URL, JWT_SECRET, LLM_API_KEY, and VAPID keys
   ```
3. **Run database migrations & seed demo match + test users:**
   ```bash
   DOTENV_CONFIG_PATH="$PWD/.env" pnpm --filter @krikbuzz/server db:migrate
   DOTENV_CONFIG_PATH="$PWD/.env" pnpm --filter @krikbuzz/server db:seed
   ```
4. **Start development servers:**
   ```bash
   pnpm dev
   ```
   - Backend + WS: `http://localhost:4000` (`ws://localhost:4000/ws`)
   - Frontend dev server: `http://localhost:5173` (proxies `/api` and `/ws` to `:4000`)

---

## Verification & Load Testing

```bash
# Static checks & unit/integration tests
pnpm typecheck
pnpm lint
pnpm test

# Run full contract + 50-client WS latency benchmark against deployed live URL
TARGET_URL=https://<YOUR-DEPLOYED-HOST> SEED_ADMIN_PASSWORD=<ADMIN_PASS> pnpm test:contract
```

### Latest Verified Contract & Load Run

Executed against local full-stack (`http://127.0.0.1:4000`, Postgres 16 + Redis 7 + Fastify + `ws` + demo simulator; re-run against the public cloud URL after deployment):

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

**Summary:** `10/10 passed` — WS fan-out spread across 50 concurrent clients × 10 consecutive balls: `min=1.0ms | p50=1.3ms | p95=2.3ms | max=2.3ms` (well under the `1000ms` SLA).

---

## AI Usage Summary

AI coding agents were used as structured implementation assistants under strict repository specifications (`AGENTS.md`, `docs/SPEC.md`, `docs/PR_ROADMAP.md`). Every PR was diff-reviewed line by line, verified against automated unit/contract tests, and logged with manual fixes in [`docs/AI_USAGE_LOG.md`](./docs/AI_USAGE_LOG.md).
