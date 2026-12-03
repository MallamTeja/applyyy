# Peer 2 — F3: fresh pending list (2026-12-03 ~20:50 IST)

**Output:** `docs/handoff/2026-12-03-pending-tasks.md` (new file only; peer 2 did not edit the old 11-12 list).
**Pathspec:** `docs/handoff/2026-12-03-pending-tasks.md docs/handoff/2026-12-03-peer-2-pending.md`

## Method
- Four read-only agents each re-measured one line range of the frozen 19:45 list against an `afc18d37` export and live SELECTs (20:33–20:45 IST): 8-65, 66-103, 104-205, 206-283.
- A fifth agent turned the 30 open questions into decision rows with live numbers.
- Each verdict carries a SHA, a file:line on afc18d37, or a SELECT with its result.
- I re-ran the one count I could not trace to a query (null `drop_reason`: 79 of 1,251 in 3 d).

## Gate
`check-docs.mjs` on an afc18d37 export: `files=1 cites=17 badCites=0 links=0 secrets=0 pii=0`, exit 0. The file has 49 data rows (limit 60).
Every `docs/` path it cites is tracked on afc18d37. The one untracked reference, to the peer-rules file, is inlined instead.

## Result
- **Closed:** about 95 old ids, each with SHA evidence, collapsed into the "Closed" paragraph at the top.
- **Open:** 39 task rows.
- **Questions:** 10 Teja questions (TQ1–TQ10). SEC1, A1 and Q1 are carried as TQ1, TQ2 and TQ4. S12 is folded into rows.
- **Answered, so dropped:** 6 of the questions.
- **Handed back as orch decisions** (11-09 "decide, do not ask"): 13. They appear as task rows: agent-key, model-default, deploy-ledger, small-web and others.

## Corrections to the old list
- **"668 blank-JD Workday rows" is wrong.** In the last 14 days, 251 of 379 new Workday jobs had a null JD; all time, 9,208 Workday jobs have a blank JD. S27 needs re-scoping.
- **run-one is not "author unknown".** It has been on main since 10-05 (af6f1d2d, Teja). Only the edits in the tree are uncommitted.
- **The deploy gap is wider than "the 12-02 commits".** Tailor in production dates from 11-21, and resume-assist predates 05585479.
- **H1 → Q1:** the "II" drops log as `tech_gate`, not as a keyword code (exclusions run inside the tech gate).
- **New and urgent:**
  - The live master v57 puts AWS on the non-Java One-on-One entry. Teja's 11-23 ruling allows AWS only on the Java `1on1_sb` variant (row S42-AWS).
  - `spoken_languages` holds only the seed, not the 6 ruled languages (S17-live).
