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
- [ ] **M1 Auth & Roles:** JWT Bearer signup/login; `fan` and `admin` roles enforced server-side (`401`/`403`).
- [ ] **M2 Live Feed & Scorecard:** Monotonically sequenced balls, legal-ball overs calculation, accurate runs/wickets/run-rate.
- [ ] **M3 Realtime & Replay:** Native `/ws` hub with `< 1s` fan-out across 50+ concurrent clients and zero-drop `since=<seq>` replay-before-live buffer.
- [ ] **M4 Predictions & Leaderboard:** Server-locked on over start, DB-enforced single prediction per fan per over, automatic end-of-over scoring (`10` exact / `3` adjacent / `0` otherwise), live leaderboard.
- [ ] **M5 Fan Chat:** Real-time match chat, Redis sliding-window rate limit (`5 msgs / 10s` -> `429`), two-stage AI moderation (`422`).
- [ ] **M6 AI Features:** Non-blocking async one-line ball commentary (with template fallback) and SQL-grounded "Ask the Match" with strict refusal guardrails.
- [ ] **M7 Product Quality:** Mobile-first responsive UI, loading/empty/error states, keyboard navigation, and `aria-live` announcements.

### Good to Have
- [ ] **G1 Multi-Instance WS Scaling:** 2 server instances synced via Redis Pub/Sub with distributed simulator leader lock.
- [ ] **G2 AI Innings Summary:** Automated 3-highlight grounded summary generated at the end of each innings.

### Bonus
- [ ] **Wicket Push Notifications:** VAPID Web Push alerts triggered on wickets.
- [ ] **Offline PWA Scorecard:** Installable PWA with Workbox caching and offline cached scorecard banner.
- [ ] **Voice "Ask the Match":** Browser Web Speech API voice input and optional spoken answer readout.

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
   pnpm --filter server db:migrate
   pnpm --filter server db:seed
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
TARGET_URL=https://<YOUR-DEPLOYED-HOST> pnpm test:contract
```

---

## AI Usage Summary

AI coding agents were used as structured implementation assistants under strict repository specifications (`AGENTS.md`, `docs/SPEC.md`, `docs/PR_ROADMAP.md`). Every PR was diff-reviewed line by line, verified against automated unit/contract tests, and logged with manual fixes in [`docs/AI_USAGE_LOG.md`](./docs/AI_USAGE_LOG.md).
