# Orchestrator handoff — 2026-12-03 21:20 IST (orch applyyy-32, before Teja killed every session)

Read this first, then `2026-12-03-pending-tasks.md` (the live list) and `2026-12-03-1940-peer-rules.md` (ownership,
updates at 21:05 and 21:10). Re-measure before building on anything below.

## 1. Shipped today (origin/main, CI green on every code commit)
afc18d37 docs round · 9b70fc9f U2 detector r7 · 549f82d0 U5 tailor skills + headline · 2b0553d6 U3 matcher seniority ·
e858d348 U6 shared persist loop · c8eee58d U7 run-one --resume-stalled · 5a0dda70 U8 retailor-claude source ·
a71707b5 U9 phone scrub · 0a493988 U1 S23 a11y (**web LIVE**, verified by two sentinels) · 73c0916b new pending list ·
38285eb0 dead-code wipe (−978) · 05203c02 + dcd33a46 docs sync + bridges · 719d6689 row re-scope.
Teja 21:06: **too many commits**. From now on, ONE bundle commit per peer report, at most one per ~30 min (memory `fewer-commits-one-per-task`).

## 2. D1 deploy: UNBLOCKED, NOT RUN
- Teja put `APPLYY_SUPABASE_ACCESS_TOKEN` in the repo `.env`. It is git-ignored and was never committed (checked).
- Verified at 21:17: `SUPABASE_ACCESS_TOKEN=<that value> supabase projects list` lists `applyy` xynqxekcqizwhtskzqrq (linked).
- Read the value with `grep ^APPLYY_SUPABASE_ACCESS_TOKEN= .env | cut -d= -f2-`. Never print it.
- The orch's deploy prep was interrupted at 21:18. At most a `db push --dry-run` ran, which writes nothing. Re-run from scratch.
- **Steps:**
  1. Make a fresh `git archive` export of the CURRENT origin/main.
  2. Copy in `supabase/.temp/*`.
  3. Run `db push --linked --dry-run`. It must list NO migration: live is through 20261124170000.
  4. Deploy rls-proof as the canary, then auditor + resume-assist, then tailor + matcher, then screener, scout-ats, jd-refetch and job-link-intake, then all the rest.
- **DANGER:** the working tree holds 4 UNTRACKED, UNGATED migrations, 20261203210000/210100/210200 (N1) and 212000 (K1). Never `db push` from the working tree. Use the export only.
- After D1: run U4 (S43 prompt, held uncommitted: `_shared/tailor/prompt.ts` + `prompt.test.ts`) through its gate, commit it, then deploy tailor + matcher.

## 3. Live writes done today (Teja approved in the orch window, 21:04)
- `search_preferences`: "II" removed from excluded_keywords (28 → 27).
- `search_preferences`: spoken_languages = [Telugu, English, Hindi, Kannada, Tamil].
- `gemini_key_state` key 11: enabled=false (94 consecutive 429s, quota).

## 4. Teja rulings 21:04–21:15 (in the pending list and memory)
- TQ1: the repo stays PUBLIC.
- TQ2 and TQ3: Teja submits the 15 approved rows himself, Ashby included.
- TQ4: "II" removed.
- TQ5 and TQ8: approved.
- TQ6: leaked-password protection is impossible on the Free plan. Teja was told why.
- TQ7: Next.js and Angular appear only when the JD names them.
- TQ9: don't refuse; build the two-version bullet write.
- TQ10: keep asking, and state the problem.
- Languages: Kannada and Tamil are mentioned only when the JD asks.
- AWS: OK on the master for every job (the 11-23 rule is reversed).
- ADZUNA/JOOBLE secrets: unset them. Now possible with the token: `supabase secrets unset ADZUNA_API_KEY ...`. Check the exact names with `secrets list` first.
- **Skill source** = `OneDrive\Desktop\jobhuntt\Skill_Ranking.md` (12-03 16:47): 28–35 skills a resume, JD-named first, then Keep, then P1, then P2.
- Open question: "new Gemini keys in env". `.env` holds GEMINI_API_KEY_01..11 and 21..26, the same indices as live. Ask Teja whether values changed. Compare digests with `supabase secrets list`; never print the values.

## 5. Uncommitted work in the tree at kill (UNGATED, owner in brackets; each peer's STATE AT KILL section has detail)
- [peer 1, F3] agent-key fail-closed: `worker/src/agent-key-required.ts` + test, `worker/src/cli/{apply,apply-kit,assist,scout}.ts`
- [peer 1, F3] scout-remote robots: `worker/src/scout/remote-fetch.ts` + test, `worker/src/cli/scout-remote.ts`, `worker/test/scout-last-good-wiring.test.ts`
- [peer 1, F3] identity-guard: `supabase/functions/resume-assist/assist.ts` + `identity-guard.test.ts`
- [peer 1, held] U4: `_shared/tailor/prompt.ts` + `prompt.test.ts`
- [peer 1, parked] `matcher/tailored-rescore*` (no hook; do not ship)
- [peer 2, F5 N1] the 3 drop_reason migrations + `_shared/db/drop-reason-required.test.ts` (advanceRecovery.ts web fix granted, maybe not written)
- [peer 2, F5 K1] `20261203212000_gemini_key_month_token_balance.sql` (+ pool.ts maybe)
- [peer 2, F5 H3] not visible in the tree at 21:19
- [orch] this file, pending-tasks.md and peer-rules.md: committed in the wrap-up bundle
- Untracked 11-24 bridges in docs/handoff: 8 safe to delete, plus 2 patches now obsolete (peer 1 applied S33). They need Teja's OK to delete.

## 6. Queues (after a restart, 2 peers)
- Peer 1: finish F3, then WD-429 (Workday coverage is effectively down: 429s plus untraced deferrals), then F4 R1–R7 including SKR, then the master-facts headline trim.
- Peer 2: finish F5 (N1 web first, then the migration; H3; K1), then F6 lane leaks L1–L5 (59 blank-JD rows are the biggest; recon in `2026-12-03-pending-tasks.md` row LEAK).
- A third session, `applyyy-40`, opened at about 21:00 unassigned. Teja said 2 peers.
