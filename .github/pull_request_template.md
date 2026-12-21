## Summary
<!-- Reference PR # from docs/PR_ROADMAP.md and summarize what changed -->

## Contract & Architecture Checks
- [ ] All required API routes and `/ws?matchId=<id>&since=<seq>` wire schemas in `AGENTS.md` / `docs/SPEC.md` remain intact
- [ ] No blocking LLM calls inside ball persistence or WebSocket fan-out path
- [ ] Monotonic `seq` preserved (never reset on loop)
- [ ] Server-side validation (Zod), RBAC (`fan`/`admin`), and DB/Redis constraints enforced
- [ ] Zero secrets, API keys, or `.env` files committed

## Verification
- [ ] `pnpm typecheck` passes
- [ ] `pnpm lint` passes
- [ ] `pnpm test` passes
- [ ] Manually verified in mobile viewport / Incognito (if UI change)

## AI Agent Review Notes
- **Agent / Model Used:**
- **Manual Fixes / Bugs Caught During Diff Review:**
- [ ] Updated `docs/AI_USAGE_LOG.md`
