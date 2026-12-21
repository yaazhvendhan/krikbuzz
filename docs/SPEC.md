# Krikbuzz Live — Technical Specification (Source of Truth)

This document defines the exact REST API contract, WebSocket wire protocol, cricket domain rules, prediction mechanics, chat guardrails, and AI grounding rules.

---

## 1. Authentication & Roles (M1)

- **Password hashing:** `bcryptjs` (cost factor 10–12) or `argon2`. Never store plaintext passwords.
- **Token format:** JWT signed with `HS256` using `JWT_SECRET`, passed in `Authorization: Bearer <token>`.
- **JWT Claims:** `{ sub: userId, email, name, role: "fan" | "admin", iat, exp }` (7-day expiry).
- **Default Role:** Public `/api/auth/signup` ALWAYS assigns `role = "fan"`. Ignore any `role` field sent in signup body.
- **Admin Provisioning:** Seeded via database seed script using `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` env vars (documented in `README.md` for evaluators).

### Auth Endpoints
- `POST /api/auth/signup`
  - Request: `{ "email": string, "password": string (min 6 chars), "name": string (min 1 char) }`
  - Success `201`: `{ "token": "<jwt>", "user": { "id": "<uuid>", "email": "...", "name": "...", "role": "fan" } }`
  - Errors: `400` invalid payload, `409` email already exists.
- `POST /api/auth/login`
  - Request: `{ "email": string, "password": string }`
  - Success `200`: `{ "token": "<jwt>", "user": { "id": "<uuid>", "email": "...", "name": "...", "role": "fan" | "admin" } }`
  - Errors: `400` invalid payload, `401` invalid credentials.

---

## 2. Matches, Live Feed & Cricket Rules (M2)

### Cricket Scoring State Machine
- **Demo Match Config:** `id = "demo"`, 2 innings, `oversLimit = 5` (30 legal balls per innings; ~90 seconds per innings at 1 ball/3s so evaluators can observe overs completing, predictions scoring, innings summaries generating, and clean looping within minutes).
- **Extras & Legal Deliveries:**
  - `extraType = "none"`: `isLegal = true`, `runsBatter` in `[0,1,2,3,4,6]`, `runsExtras = 0`.
  - `extraType = "bye" | "legbye"`: `isLegal = true`, `runsBatter = 0`, `runsExtras >= 1`.
  - `extraType = "wide"`: `isLegal = false`, `runsBatter = 0`, `runsExtras >= 1`. Does NOT increment `ballInOver` or `legalBalls`.
  - `extraType = "noball"`: `isLegal = false`, `runsBatter >= 0`, `runsExtras >= 1`. Does NOT increment `ballInOver` or `legalBalls`.
- **Overs Notation:** Given `legalBalls` bowled in the current innings:
  - `overs = "${Math.floor(legalBalls / 6)}.${legalBalls % 6}"` (e.g., `0.0`, `0.5`, `1.0`, `2.4`).
  - `overNum` (1-indexed over currently being bowled): `Math.floor(legalBallsBeforeBall / 6) + 1`.
  - `ballInOver`: `(legalBallsBeforeBall % 6) + 1` for legal balls; stays at current ball count for illegal deliveries.
- **Run Rate:** `legalBalls === 0 ? 0 : Number((totalRuns / (legalBalls / 6)).toFixed(2))`.
- **Innings End Trigger:** `wickets >= 10` OR `legalBalls >= oversLimit * 6` OR (in innings 2) `totalRuns > targetRuns`.
- **Match Loop Behavior (`demo`):**
  - After Innings 2 ends, wait 6 seconds (brief match-result display), increment `matches.current_cycle += 1`, reset `current_innings = 1`, and start bowling Over 1 of the new cycle.
  - **CRITICAL:** `balls.seq` is backed by PostgreSQL `BIGSERIAL` and **NEVER resets**.

### Match & Feed Endpoints
- `GET /api/health` → `200` `{ "status": "ok" }`
- `GET /api/matches` → `200`
  ```json
  {
    "matches": [
      {
        "id": "demo",
        "teamA": "Mumbai Mavericks",
        "teamB": "Bengaluru Blazers",
        "status": "live",
        "currentCycle": 1,
        "currentInnings": 1,
        "oversLimit": 5,
        "scoreboard": {
          "runs": 42,
          "wickets": 1,
          "overs": "3.2",
          "runRate": 12.6,
          "target": null
        },
        "latestSeq": 22
      }
    ]
  }
  ```
- `GET /api/matches/:id/balls?since=<seq>` → `200`
  - If `since` is omitted, default to `0` (or return all balls of current cycle, ordered `seq ASC`; if `since` is provided as integer `>= 0`, return **every** ball for that match with `seq > since` ordered `seq ASC`).
  - Response: `{ "balls": [ BallPayload, ... ] }`
- `POST /api/matches/:id/simulate` (Admin Only)
  - Unauthenticated → `401`; Authenticated `fan` → `403`; Authenticated `admin` → `201` `{ "ball": BallPayload }`.
  - Accepts optional override body (e.g. `{ runsBatter, runsExtras, extraType, isWicket, wicketType }`) or generates the next realistic simulated delivery if body is empty.

---

## 3. WebSocket Protocol & Replay Guarantee (M3 + G1)

**Endpoint:** `WS /ws?matchId=<id>&since=<seq>` (native WebSocket via `ws` library).

### Required Ball Frame (`type: "ball"`)
```json
{
  "type": "ball",
  "seq": 42,
  "matchId": "demo",
  "cycleId": 1,
  "innings": 1,
  "over": 3,
  "ballInOver": 4,
  "isLegal": true,
  "runsBatter": 4,
  "runsExtras": 0,
  "extraType": "none",
  "isWicket": false,
  "wicketType": null,
  "batter": "R. Sharma",
  "bowler": "M. Starc",
  "commentary": null,
  "scoreboard": {
    "runs": 38,
    "wickets": 1,
    "overs": "2.4",
    "runRate": 14.25,
    "target": null
  },
  "createdAt": "2026-12-22T10:15:03.120Z"
}
```

### Auxiliary Real-Time Frames
- **Async Commentary Patch (M6a):**
  `{ "type": "commentary", "seq": 42, "matchId": "demo", "commentary": "Crunched through extra cover for four!" }`
- **Fan Chat Message (M5):**
  `{ "type": "chat", "id": "<uuid>", "matchId": "demo", "userId": "<uuid>", "userName": "Arjun", "text": "Huge six!", "createdAt": "..." }`
- **Leaderboard Refresh (M4):**
  `{ "type": "leaderboard_update", "matchId": "demo", "innings": 1, "over": 3 }`
- **Innings Summary (G2):**
  `{ "type": "innings_summary", "matchId": "demo", "cycleId": 1, "innings": 1, "highlights": ["...", "...", "..."] }`
- **Cycle Reset Notice:**
  `{ "type": "match_reset", "matchId": "demo", "cycleId": 2 }`

### Replay-Before-Live Guarantee
1. Client connects with `?matchId=demo&since=10`.
2. Server immediately subscribes socket into room with `replaying = true` and `buffer = []`.
3. Server fetches DB rows `WHERE match_id = 'demo' AND seq > 10 ORDER BY seq ASC` and sends them sequentially.
4. Server flushes `buffer` for any event where `type !== "ball" || seq > lastSentSeq`.
5. Server sets `replaying = false`. Subsequent Redis Pub/Sub events go directly to socket (still guarding `seq > lastSentSeq`).
6. Result: Zero missed balls, zero duplicates, strict ascending `seq` order, `< 1s` fan-out across 50+ concurrent clients.

---

## 4. Predictions & Live Leaderboard (M4)

- **Endpoint:** `POST /api/matches/:id/predictions` (Bearer auth required).
- **Body:** `{ "innings": 1 | 2, "over": number (>= 1), "bucket": "0-5" | "6-10" | "11+" }`.
- **Locking Rule:**
  - Before accepting, check if ANY ball (legal or extra) already exists for `(match_id, current_cycle, innings, over)` OR if `innings < current_innings`.
  - If started/past → return `409 Conflict` `{ "error": "Over has already started; predictions are locked." }`.
  - If `over > oversLimit` → return `400 Bad Request`.
- **Single Prediction Guarantee:**
  - Enforced by PostgreSQL `UNIQUE (match_id, cycle_id, user_id, innings, over_num)`.
  - On unique violation (`23505`) → return `409 Conflict` `{ "error": "You have already submitted a prediction for this over." }`.
- **Scoring Rule (runs atomically when the 6th legal ball of an over is persisted, or when an innings ends mid-over):**
  - `actualRuns = SUM(runs_batter + runs_extras)` for that `(match_id, cycle_id, innings, over_num)`.
  - Map runs to bucket index: `0..5 -> 0 ("0-5")`, `6..10 -> 1 ("6-10")`, `11+ -> 2 ("11+")`.
  - `diff = Math.abs(actualIdx - predictedIdx)`:
    - `diff === 0` → **10 points**
    - `diff === 1` → **3 points**
    - `diff === 2` → **0 points**
  - Update `predictions.points_awarded` in one SQL statement and publish `{ type: "leaderboard_update" }`.
- **Leaderboard Endpoint:** `GET /api/matches/:id/leaderboard`
  - Aggregates `SUM(COALESCE(points_awarded, 0))` per user for the match, ordered by `points DESC, correct_count DESC, name ASC`.
  - Response `200`:
    ```json
    {
      "matchId": "demo",
      "leaderboard": [
        { "rank": 1, "userId": "...", "name": "Priya", "points": 23, "predictionsCount": 3, "exactHits": 2 }
      ]
    }
    ```

---

## 5. Fan Chat, Rate Limiting & AI Moderation (M5)

- **Endpoint:** `POST /api/matches/:id/chat` (Bearer auth required).
- **Body:** `{ "text": string (trimmed, 1..300 chars) }`.
- **Pipeline Order (strict):**
  1. **Validate Auth & Zod Schema** (`401` / `400`).
  2. **Redis Sliding-Window Rate Limit (5 messages / 10 seconds per user per match):**
     - Key: `rl:chat:${matchId}:${userId}` using Redis Sorted Set (`ZREMRANGEBYSCORE`, `ZCARD`, `ZADD`, `PEXPIRE`).
     - If count >= 5 → return `429 Too Many Requests` `{ "error": "Rate limit exceeded (5 messages per 10 seconds)" }` with `Retry-After` header.
     - *(Checked BEFORE LLM moderation so abusive floods cannot burn LLM quota.)*
  3. **Two-Stage Moderation (`422 Unprocessable Entity`):**
     - **Stage 1 (< 1ms):** Deterministic profanity/slur/threat pattern filter (catches common slurs, leetspeak obfuscations, direct abuse immediately even if LLM is slow).
     - **Stage 2 (~150ms):** LLM moderation classifier (`temperature: 0`, strict JSON `{ "allowed": boolean, "reason": string }`). Fails safe to Stage 1 if LLM times out (> 1500ms).
     - If blocked → return `422` `{ "error": "Message blocked by moderation", "reason": "..." }`. Do NOT persist or broadcast.
  4. **Persist & Fan-Out:** Insert into `chat_messages`, publish `{ type: "chat", ... }` to Redis `match:${matchId}`, return `201`.
- **History Endpoint (UI helper):** `GET /api/matches/:id/chat?limit=50` → returns latest 50 approved messages in chronological order.

---

## 6. AI Features & Guardrails (M6 + G2)

### M6a: Non-Blocking One-Line Ball Commentary
- Triggered asynchronously *after* DB insert + Redis ball broadcast.
- Input to LLM: ONLY the single delivery JSON (`batter`, `bowler`, `runsBatter`, `runsExtras`, `extraType`, `isWicket`, `wicketType`, `over`, `ballInOver`). No invented match history.
- Output constraint: 1 punchy cricket commentary sentence (max 22 words).
- Fallback: If LLM fails or exceeds 3s timeout, generate a clean deterministic cricket line from the ball fields so no ball stays blank.

### M6b: Grounded "Ask the Match"
- **Endpoint:** `POST /api/matches/:id/ask`
- **Body:** `{ "question": string (1..300 chars) }`
- **Response `200`:** `{ "answer": "..." }`
- **Grounding Pipeline:**
  1. Query PostgreSQL to build a deterministic JSON `MatchStatsSnapshot` for the current cycle of `matchId`:
     - Match metadata (`teamA`, `teamB`, `status`, `currentInnings`, `oversLimit`)
     - Current & completed innings totals (`runs`, `wickets`, `overs`, `runRate`, `extrasBreakdown`)
     - Batter scorecard table (`name`, `runs`, `balls`, `fours`, `sixes`, `strikeRate`, `isOut`, `wicketType`, `dismissedBy`)
     - Bowler scorecard table (`name`, `overs`, `runsConceded`, `wickets`, `economy`, `wides`, `noballs`)
     - Over-by-over run totals & fall-of-wickets list
     - Last 12 balls
  2. Call LLM with `temperature: 0` and strict system prompt:
     - Answer ONLY using facts explicitly in `MatchStatsSnapshot`.
     - NEVER invent statistics, career records, weather, pitch reports, coach names, or historical cricket trivia.
     - If the question cannot be answered from `MatchStatsSnapshot`, respond clearly: `"I don't have enough data from this match to answer that."`

### G2: AI Innings Summary (3 Highlights)
- Triggered asynchronously when an innings concludes.
- Input: Completed innings `MatchStatsSnapshot`.
- Output: JSON array of exactly **3 grounded highlights** persisted to `matches.innings_summary` and broadcast via `{ type: "innings_summary", ... }`.

---

## 7. Product Quality, Accessibility & Bonus Specs (M7 + Bonus)

- **Mobile-First Layout:** Designed for `375px–430px` phone viewports first (sticky compact scoreboard header + bottom/top tab navigation: **Live**, **Predict**, **Chat**, **Ask**), scaling cleanly to desktop split-pane layout.
- **UI States:** Explicit loading skeletons, empty states (e.g., "No predictions scored yet"), error banners with retry, and WebSocket connection status badge (`Live`, `Reconnecting...`, `Offline — Cached`).
- **Accessibility:** Keyboard-navigable tabs/forms, visible focus rings, proper `<label>`/`aria-label` attributes, and `aria-live="polite"` on scoreboard updates and toast notifications.
- **Bonus 1 — Wicket Push Notifications:** VAPID Web Push (`POST /api/matches/:id/push-subscribe`, `GET /api/push/vapid-public-key`). Fires push notification asynchronously whenever `ball.isWicket === true`.
- **Bonus 2 — Offline PWA Scorecard:** `vite-plugin-pwa` service worker + web app manifest + Workbox `NetworkFirst` API cache + `localStorage` latest scorecard snapshot so the scorecard remains viewable offline.
- **Bonus 3 — Voice "Ask the Match":** Browser Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) microphone input in the Ask tab + optional `speechSynthesis` audio readout, with graceful fallback messaging on unsupported browsers.
