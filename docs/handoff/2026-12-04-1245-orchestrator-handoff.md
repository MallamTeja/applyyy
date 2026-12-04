# Orchestrator handoff — 2026-12-04 12:45 IST (orch applyyy-9f, before Teja's /clear of all 3 sessions)

Read this first, then `2026-12-04-1200-peer-rules.md` (round rules + ownership), the live list
`2026-12-03-pending-tasks.md`, and the peer bridges named in §4. Re-measure before you build on anything below.

## 1. Shipped this round
- `a09f894b` feat(pipeline): require a drop reason and chain jd-refetch on scouts (peer 2 F5: N1 + H3).
  - The orch re-gated it on a clean export of c0ffcd3d plus the 12 files, and the numbers matched the peer's:
    - web tsc 0
    - 2 named web tests 35/35
    - shared-types 30/30
    - edge 2660 pass, 0 fail, 0 cancelled, 3 skipped
    - deno 166 checks, exit 0
  - Red on revert: reverting rejectJob turned 2 named tests red.
  - CI green: run 47286047914, looked up by full SHA + `--workflow=ci.yml`.
  - Web LIVE. Entry chunk `index--_x6p9mZ.js` has `human_abandoned`; the old entry `index-CaNRGxvq.js` had none.
    DiscoveredJobsPage now sends `drop_reason`.
- Migrations 20261203210000 / 210100 / 210200 / 211000 are **LIVE** (db push 12:40 from export `%TEMP%\applyyy-export-a09f894b`).
  - Pre-flight: 588 blank drops; the RPC md5 was 6593fc8e.
  - Post-check:
    - 0 blank drops
    - `applications_dropped_has_reason` validated
    - `'jd_refetch'::agent_name` works
    - RPC md5 209c726c, and it refuses a drop without a reason
  - **Hand-run SQL that drops a row must now pass `p_detail.reason`** (22023 otherwise). Recorded in CLAUDE.md §7.
- CLI note: `db push` with the `.env` APPLYY token fails at connect with `28P01 cli_login_postgres` intermittently. Retry as is
  (memory `applyyy-supabase-cli-authenticated`). Before a retry, check that nothing applied.

## 2. Orch doc edits (committed with this handoff, docs only; NO peer code committed)
- `CLAUDE.md` §7: the drop-reason rule (3 lines).
- this file.

## 3. NOT done — next orch, in this order
1. **D1: deploy every edge function from current origin/main.** Not started: Teja ordered the /clear before it could run.
   - Steps: repo CLAUDE.md §3 and the 12-03 21:20 handoff §2.
   - Order: canary rls-proof → auditor + resume-assist → tailor + matcher → screener, scout-ats, jd-refetch, job-link-intake → the rest.
   - Edge code on main has not changed in F5 (jd-refetch function code unchanged); D1 is still the 12-02 backlog.
2. Commit peer 2's F6 and peer 1's finished tracks, each as ONE bundle after re-gating.
   - Peer 2's F6 bridge: `2026-12-04-peer-2-f6.md`. Peer 1's bridge: `2026-12-04-peer-1-state.md`.
   - F6 touches `_shared/screen/**`, so it needs a D1-style deploy of screener + scout-ats afterwards.
3. Peer 1's U4 (S43 prompt) waits on D1 live.
4. Teja question **K1**: Gemini token balancing. Recommend NO: drift is ±8%, and the draft burst-claims one key and makes a failing
   key absorb every retry (PGlite-proven). The draft `supabase/migrations/20261203212000_gemini_key_month_token_balance.sql`
   stays UNTRACKED. **Never `db push` from the working tree: it would apply.** Deleting it needs Teja's OK.
5. Follow-ups for peer 1: add `jd_refetch` to `AGENT_CADENCE` in `apps/web/src/data/agentFreshness.ts` (else Health shows no stale
   alarm); `matcher/seniority.ts:97` reuse F6's `SENIOR_GRADE_TITLE`.

## 4. Peer state at /clear (filled in when each reports)
- Peer 1 (applyyy-f5): **stopped 12:55, all UNCOMMITTED.** Bridge: `docs/handoff/2026-12-04-peer-1-state.md`. It holds the
  pathspecs, gates, deploy order and 6 Teja questions.
  - **A+B = ONE bundle** (they share scout.ts), 28 files. Gate on a c0ffcd3d export: functions 2665 / 0 fail, deno 120=120,
    web 1718 / 0. **Worker vitest 1049 with 1 FAIL:** stale pin `worker/test/remote-scout.test.ts:526` T12 (old
    agentKeyHeaders text). Next: fix T12, re-gate on a09f894b or later, commit.
  - B finding: Workday is an IP block on GitHub runners (the first request of every run gets 429, all hosts, no Retry-After).
    So the fix is a traced deferral (`ats_deferred` in error_detail, no migration) + a Health warning + maxPages 100,
    not a retry.
  - **C SKR is a separate bundle**, green on its own export: functions 2663 / 0, worker 1007 / 0. It prints 35 skills in
    6 groups (was ~50 in 7).
  - Peer 1's review caught a T3 identity-guard fail-open (a phone number glued to digits, or an en dash). Fixed and
    red-tested.
  - D (U4) not started; it waits on D1. The peer-2 follow-ups in §3.5 are not started.
  - Teja questions (recommendation first):
    - Q1: run the Workday scout leg on a self-hosted runner. Measure a local run first; a home IP also got a 429 on 11-21.
    - Q2: JD-named skills may exceed the 35 cap.
    - Q3: on an AI-heavy JD, a required JD-only skill outranks a required Keep skill.
    - Q4: accept that 5-6 groups print, not 7.
    - Q5: the identity guard refuses foreign LinkedIn/GitHub/portfolio URLs too.
    - Q6: AWS stays in P1.

## 5. Cleanup needing Teja's OK (not done)
- **8 junctions a peer-1 subagent created by mistake in the MAIN tree at 12:39.** The orch verified them at 12:53.
  - `node_modules\node_modules`, which is circular: it points at node_modules itself.
  - Real folders `worker\worker`, `apps\web\apps\web` and `packages\<pkg>\packages\<pkg>` (×5), each holding a
    `node_modules` junction.
  - Remove each junction with `cmd /c rmdir <path>` (this drops only the link). **Never `rm -r`:** it would follow the
    link into the real node_modules. Then remove the empty folders.
- The temp exports `%TEMP%\applyyy-gate-p1-*`, `applyyy-revert-p1-*` and `applyyy-gate-orch-f5-1230` hold junctions.
  Unlink them first, then delete.
- The untracked root `deno.lock`: never stage it.
- Peer 2 (applyyy-df): F5 shipped (above). **F6 LEAK DONE 12:51, UNCOMMITTED.** Bridge: `docs/handoff/2026-12-04-peer-2-f6.md`.
  - Pathspec: 8 files, `supabase/functions/_shared/screen/{tech-gate,screen-batch,required-experience,work-auth-gate}{.ts,.test.ts}`.
    Frozen since 12:46; their sha256 values are in the bridge.
  - Peer gate on an a09f894b export: edge 2695 pass, 0 fail, 0 cancelled; deno 120=120 and 166=166; worker + web tsc 0;
    worker vitest 818. Red on revert is named per leak. **The orch has NOT re-gated it yet:** re-gate, then commit ONE bundle.
  - Live sim, 30 d: 720 rows flip keep→drop (L1 664, L5 43, L4 11, L2 2), 0 flip drop→keep, 0 in-flight queue rows drop.
  - Deploy after push + CI: every function importing `_shared/screen` (grep). Expect at least screener, scout-ats,
    job-link-intake, matcher, auditor, jd-refetch. Fold it into D1 if D1 has not run yet.
  - Teja questions (recommendation first):
    - L1 narrows the 11-18 no-JD ruling: accept.
    - Drop design interns: yes, later.
    - Analyst-intern split: keep as is.
    - Review lane for unknown locations: no.

## 6. Teja's standing orders this round
- 11:57: peers hand every whole task to subagents. Peers coordinate; subagents do the work.
- 12:43: no new assignments after the current tasks; Teja runs /clear in all 3 sessions when they finish.
