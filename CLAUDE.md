# CLAUDE.md

Read and strictly obey `AGENTS.md`, `docs/SPEC.md`, `ARCHITECTURE.md`, and `CONTRIBUTING.md` before planning or editing any code.

Quick Checklist:
- Exact API/WS contract in `AGENTS.md` §1 is immutable. Use native `ws` (never Socket.IO).
- Never block ball persistence/WS broadcast on LLM calls.
- Never reset `seq` when match `demo` loops (use `cycle_id`).
- Enforce single-origin serving (Web + REST + WS on one Node server).
- Stay strictly within the active PR scope from `docs/PR_ROADMAP.md`.
- Run `pnpm typecheck && pnpm lint && pnpm test` before concluding any task.
