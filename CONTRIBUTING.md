# Contributing & Engineering Workflow

This project follows production Git, branching, commit, and code-review standards designed for clean auditability across the build cycle.

---

## 1. Branching Strategy (Trunk-Based Development)

- `main` is the single source of truth and must always build, pass tests, and remain deployable.
- **Never commit directly to `main`** after initial repository setup (PR #1).
- Create one focused, short-lived branch per PR from an up-to-date `main`:

| Prefix | Use Case | Example |
| :--- | :--- | :--- |
| `feat/` | New user-facing or backend capability | `feat/ws-hub-redis-replay` |
| `fix/` | Bug fix or race-condition patch | `fix/prediction-over-lock` |
| `chore/` | Tooling, scaffolding, CI, dependencies | `chore/monorepo-scaffold` |
| `test/` | Contract, unit, or load test suites | `test/ws-50-client-load` |
| `docs/` | Architecture, specs, README updates | `docs/architecture-update` |
| `refactor/` | Internal cleanup with zero behavior change | `refactor/scoreboard-calc` |

- Target **< 400 lines changed per PR** (excluding lockfiles and generated assets).
- Delete feature branches immediately after merge.

---

## 2. Commit Message Standard (Conventional Commits)

Every commit MUST follow:

```text
<type>(<scope>): <imperative lowercase summary>
```

**Allowed `<type>`:** `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `perf`, `ci`  
**Allowed `<scope>`:** `repo`, `db`, `auth`, `sim`, `ws`, `predictions`, `chat`, `ai`, `web`, `pwa`, `infra`, `tests`

**Good Examples:**
- `chore(repo): add engineering constitution, API spec, and PR roadmap`
- `feat(ws): implement replay-before-live buffer with redis pubsub fanout`
- `fix(sim): prevent wide and noball deliveries from incrementing legal balls`
- `test(contract): add 50-client websocket fanout latency benchmark`

**Forbidden Examples:**
- `wip`, `update`, `fixed bugs`, `changes`, `final commit`

---

## 3. Solo + AI Agent Pull Request Protocol

Using AI coding agents accelerates implementation, but **you own every line in the repository**. Follow this loop for every PR:

1. **Sync & Branch:**
   ```bash
   git checkout main && git pull origin main
   git checkout -b feat/<scope>-<desc>
   ```
2. **Scope the Agent:** Reference the exact PR item in `docs/PR_ROADMAP.md` and relevant sections of `docs/SPEC.md`.
3. **Self-Review Diff:** Run `git diff main` and read every changed file line by line. Verify:
   - No contract drift against `AGENTS.md` §1.
   - No silent `any` casts, unhandled promise rejections, or hardcoded secrets.
   - Edge cases (e.g., race conditions, extras, offline/reconnect) are genuinely handled.
4. **Local Verification Gate:**
   ```bash
   pnpm typecheck && pnpm lint && pnpm test
   ```
5. **Commit Atomically:** Make logical commits per subsystem rather than dumping unrelated changes together.
6. **Open PR & Pass CI:** Push branch, open PR using `.github/pull_request_template.md`, wait for GitHub Actions CI (`typecheck`, `lint`, `test`, `gitleaks`) to pass green.
7. **Update AI Usage Log:** Record the PR entry in `docs/AI_USAGE_LOG.md` noting what the AI generated and what you caught or changed.
8. **Merge:** Use **Squash and Merge** (for single-feature PRs) or **Merge Commit** (if internal commits tell a clean story), ensuring commits span multiple days cleanly.

---

## 4. Security & Zero-Secrets Policy

- `.env`, `.env.local`, `.env.production`, and private key files (`*.pem`, `*.key`) are strictly gitignored from Commit #1.
- Never paste API keys, database URLs, JWT secrets, or VAPID private keys into source code, tests, docs, or commit messages.
- GitHub Actions runs **Gitleaks** on every PR.
- Before switching the repository from Private to Public, run a full-history secret scan (`gitleaks detect --source . -v`). If a secret was ever committed, **rotate the credential immediately** and rewrite git history before making the repo public.
