# Deployment & Pre-Submission Checklist

## 1. Hosting Requirements
- **Single Origin Mandatory:** Host the Node.js server (serving compiled `apps/web/dist`, `/api/*`, and `/ws`) behind HTTPS/WSS on **Railway** or **Fly.io**.
  - Do **NOT** host on Vercel Serverless (no persistent WebSockets).
  - Do **NOT** use a sleeping free tier (Render free tier sleeps after 15m and stalls the `demo` simulator).
- **Uptime Window:** Keep the live deployment, Postgres, and Redis running continuously until **January 31, 2027**.
- **G1 Multi-Instance Verification:** Scale service to **2 replicas** on Railway/Fly.io and confirm:
  - Clients on Instance A and Instance B both receive every ball within `< 1s`.
  - Only **1 ball every 3s** is bowled (Redis leader lock prevents double-bowling).

## 2. Generate Production Secrets (Never Commit)
```bash
# JWT Secret (64 random hex bytes)
openssl rand -hex 32

# Web Push VAPID Keys (for Bonus Wicket Push Notifications)
npx web-push generate-vapid-keys
```

## 3. Private -> Public Repo Flip Checklist (Before Dec 27, 11:59 PM IST)
1. **Full Git History Secret Scan:**
   ```bash
   gitleaks detect --source . -v
   ```
   Confirm **0 leaks found** across all commits.
2. **Verify Repo Creation Date:** Confirm GitHub repo was created after **Dec 21, 12:00 AM IST**.
3. **Flip Visibility to Public:** GitHub Settings -> General -> Danger Zone -> Change repository visibility -> **Make public**.
4. **Verify Commit Cadence:** Confirm clean Conventional Commits across multiple days (Dec 21–26).
5. **Incognito Browser Audit:**
   - Open the live HTTPS URL in an **Incognito** window (mobile viewport 390x844 + desktop).
   - Confirm live `demo` match is already bowling balls automatically without manual intervention.
   - Sign up a brand-new user, place a prediction, send chat messages, test abuse block, ask a match question, toggle Offline in DevTools to verify PWA cached scorecard.
6. **Run Live Contract Suite One Final Time:**
   ```bash
   TARGET_URL=https://<YOUR-DEPLOYED-HOST> pnpm test:contract
   ```
7. **Submission Form Double-Check:**
   - Public GitHub repo URL
   - Live HTTPS URL (tested in Incognito)
   - Crisp 3-line summary (`<= 600` chars) matching your exact implemented stack
   - `README.md` & `ARCHITECTURE.md` present and accurate
