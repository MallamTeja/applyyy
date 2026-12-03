# Pending tasks — 2026-12-03 20:45 IST

This file replaces `docs/handoff/2026-11-12-1305-pending-tasks.md`. Peer 2 wrote it for orch applyyy-32. It was re-measured against
origin/main `afc18d37` and live SELECTs between 20:33 and 20:45 IST.

**Every number below is a timestamp, not a standing fact.** Re-run its query before you quote it or build on it.
- Live state: `select status, count(*) from applications group by 1`.
- Deploy state: Supabase MCP `list_edge_functions`, order by `updated_at`.
- Last agent run: `select agent, max(started_at) from agent_runs group by 1`.
- Last workflow run: `gh run list --workflow <file> --limit 1`.

Round rules: 2 peers (Teja, 19:33). Peer 1 owns all code; peer 2 owns `docs/**`. The orch owns this list, `CLAUDE.md` and deploys. The newest `docs/handoff/*peer-rules.md` holds the details. The orch updates this list; peers send row changes in their bridge.

**Closed in this re-measure** (dropped from the list; the evidence is the commit):
- **Commits:** S1, S2, S3, S4/S4b, S5, S6, S8, S9a–k, S10, S11, S13, S14 A–D, S15 (953eb770, 3a86eada, 997a871c, 4dc2adcc).
- **Bug fix:** Barclays seniority (170bd0e5).
- **On main, waiting on D1:** S16, S18, S20, S24, S25, S29, S30, S32, S34, S40/S41, S44a, S45, S46.
- **Live:** S41, S19 partial.
- **Docs round (afc18d37):** X2, X3.
- **Pushed by the orch 20:50 (0a493988):** SEC1-scrub (a71707b5), S23 a11y (0a493988), S33 seniority (2b0553d6), detector r7 (9b70fc9f), tailor skills + headline (549f82d0), retailor-claude source (5a0dda70).
- **Teja's 11-21 §4 list:** #1, #6, #8, #16, #20, #21, #22, #24 are done or ruled.
- **Obsolete:** H1 (insert pass rate is normal, see TQ4); the bulk-drop button (Teja removed it 11-21); the CGPA rule (Teja 11-23: "NO CGPA rule at all"); S42a(d) (v53: "keep Context Validation", Teja 12-02); the two jobhuntt-repo rows.

## Open tasks

| Id | Task | Owner | State | Evidence |
|---|---|---|---|---|
| D1 | Deploy every edge function from `afc18d37`. Production lags main by more than the 12-02 commits: tailor is from 11-21, and resume-assist predates 05585479. | orch | **blocked on Teja**: a new access token for the applyyy account | `list_edge_functions` 20:35: newest `updated_at` 11-24 08:51Z (resume-assist); tailor 11-21 14:46Z. Migrations already applied through `20261124170000`. |
| S17-live | Set `search_preferences.spoken_languages` to the 6 ruled languages | orch (live write) or Teja via Settings | open | Live = only the seed (`supabase/migrations/20261123210000_search_preferences_spoken_languages.sql:36`). JDs needing the other 5 drop as `language_required`. Teja ruled the six on 2026-11-23. |
| S42-AWS | v57 master claims AWS on the non-Java One-on-One entry, which breaks the 11-23 ruling (AWS only on Java `1on1_sb`) | orch + Teja wording | open | Live master v57, One-on-One entry: AWS and Node, no Java. Ruling: `docs/product/decisions-and-rulings.md`. |
| S42 | Master v52 audit items still open | orch + Teja wording | partial | v53 ran (12-02); the unregistered personal-domain string is still in v57. Items: `docs/audit/2026-11-24-master-v52-audit.md` |
| W1 | Gate the uncommitted WIP into ship units | peer 1 | **done 20:50**, except U4 | U1–U9 pushed in 0a493988 (afc18d37..0a493988), re-gated by the orch. U4 (S43 prompt: `_shared/tailor/prompt.ts` + test) is HELD uncommitted in the tree until the auditor carries U2 (D1). |
| S43 | Tailor rewrites bullets toward the JD; measure with the eval scorer | peer 1 | prompt held (U4) | Detector part 05585479 + r7 9b70fc9f. Prompt ships after D1 deploys the auditor. Scorer: `supabase/functions/_shared/tailor/eval/score.ts` |
| S33 | Matcher re-scores the tailored resume | peer 1 | partial | Seniority penalty is on main (2b0553d6), deploy pending D1. The tailored re-score (`matcher/tailored-rescore.ts`) is parked untracked: it has no hook. |
| X1 | Dead code still needing a Teja ruling: `matcher/freshness-queue.ts` (W23 kept it), `PROBED_ABSENT_COMPANIES`, `pickHeldTitle` (test-only since U5); unset the unread ADZUNA/JOOBLE secrets (live) | Teja | question | Wipe shipped in 38285eb0 (+110/−978): validator-ats.ts, page-fit T10 cluster and 6 more names deleted; 19 stale comments fixed. List: `docs/handoff/2026-12-03-peer-1-deadcode.md` |
| H2 | screener and normalizer idle since 10-24: wire the `discovered` path or delete it | peer 1 (in X1) | open | `agent_runs` max for both = 2026-10-24. `discovered` rows = 0. `prescreen-drain.yml` last run 10-24. |
| H3 | jd-refetch: GitHub starts this repo's crons 8-22 h late, so 8 h slots merge. Fix: chain on every scout via `workflow_run`, add the `jd_refetch` agent enum + run row | peer 2 (F5 H3) | in progress 21:05 | `docs/handoff/2026-12-03-peer-2-f4.md` §(b)2. Also hits scout.yml (1-3 of 10 daily slots) and apply.yml |
| H5 | Idle manual workflows: keep each with a reason, or delete in X1 | peer 1 | open | Last runs: `prescreen-drain.yml` 10-24, `pregate-sweep.yml` 11-07, `workday-egress-probe.yml` 11-21 |
| run-one | run-one exits non-zero when every step is skipped | peer 1 | open | `--resume-stalled` 3×/day and the rowPipelineParity fix shipped in c8eee58d. Skip path: `worker/src/cli/run-one.ts` |
| S16w | Wire the robots last-good cache into scout-ats and scout-web too. Today only jd-refetch and the worker scout write it. | peer 1 | open | `robots_last_good`: 65 of 70 hosts have no body (20:35). Comments claim scout-ats writes it: `supabase/functions/_shared/robots/last-good-store.ts:133` |
| S27 | Workday blank-JD recovery. **Re-scope first:** "668" is wrong. | peer 1 | blocked on D1 + S16w | 14 d: 251 of 379 new Workday jobs have a null JD. All time: 9208 blank-JD Workday jobs, almost all `dropped_filter`. |
| WD-cap | **Workday coverage is effectively down:** 40 of 41 failing boards are HTTP 429 on the list POST from the Actions IP, and 64-73 of about 75 polls a run are deferred with no trace (Health reads "fine"). Fix: retry + traced deferral + Health signal; maxPages about 100 (Amgen 37 pages). Open: CI egress IP | peer 1 (after F3) | queued | `docs/handoff/2026-12-03-peer-2-f4.md` §(b)3 |
| scout-remote | Add the robots gate to the remote-feed scout (11-01 ruling: scouts honor robots) | peer 1 (F3 T2) | in progress 20:55 | `worker/src/cli/scout-remote.ts:31-39` uses a plain fetch. 462 RemoteOK/Remotive jobs in 30 d. |
| agent-key | Fail a run when `APPLYY_AGENT_KEY` is missing (§6 fail-closed) | peer 1 (F3 T1) | in progress 20:55 | `worker/src/cli/apply.ts:107-109`, `worker/src/cli/scout.ts:93-96` |
| identity-guard | Code-level refusal of identity edits in the resume chat (Teja 11-21: autonomy "except personal details") | peer 1 (F3 T3) | in progress 20:55 | `supabase/functions/resume-assist/assist.ts:683`; deploy pending D1 |
| null-drop | `advance_application_status` never writes `drop_reason`: every human drop is NULL (588 all time, 79 in 3 d). Fix: RPC sets + requires it, web sends it, backfill, then CHECK | peer 2 (F5 N1) | in progress 21:05 | Root cause and SQL plan: `docs/handoff/2026-12-03-peer-2-f4.md` §(b)1 |
| screener-cols | The screener queue select omits salary, ATS ids and `raw_payload`, so the deduped path cannot run the twin check or Ashby hints | peer 1 | open | `supabase/functions/screener/queue.ts:16` |
| EV-nonsw | Hardware JDs pass the tech gate on title alone (HPE "Software Consulting Engineer") | peer 1 | open | `supabase/functions/_shared/screen/tech-gate.ts:210`. No named test. |
| P2-tests | Add named tests for the Keyloop and Egen experience phrases | peer 1 | small | Only a comment in `supabase/functions/_shared/ats/lever.test.ts:6` |
| D5 | Converge the worker scout and edge scout-ats into `_shared` | peer 1 | partial | Persist loop shared in e858d348 (scout-ats deploy pending D1). |
| S21+S31 | Add the India + Hyderabad boards, plus Postman, BrowserStack and Yugabyte (live greenhouse rows, `enabled=false`). Re-verify each, then the orch inserts. | peer 1 recon → orch | open | SQL: `docs/handoff/2026-11-12-1736-peer-4b-files/watchlist-new-india-boards.sql`. Watchlist unchanged since 11-24. |
| S36 | Canonical manual lane: exact options, human-written essays, cap 1–2 | — | open | No commit names S36 |
| S37 | Record hand-submitted answers; resolve aggregator rows to the real ATS | — | open | No commit names S37 |
| S38 | Email tracker misses rejection phrasings; junk applied rows need Teja's OK | — | open | No rule for "made the tough choice not to move forward" in `supabase/functions/_shared/email/classifier.ts` |
| S39 | Matcher respects a hard blocker named in its own reasoning | — | open | `grep -i blocker supabase/functions/matcher` = 0 hits |
| S26 | Workday applier login | — | open | `grep APPLYY_WORKDAY_ worker/src` = 0 hits |
| keys | Gemini pool: key 11 has 94 consecutive failures. Rotate or disable it (key 27 is already disabled on purpose). | orch | open | `select key_index, enabled, consecutive_failures from gemini_key_state` (20:35) |
| B1-4 | brief-5 anti-fabrication rules B.1–B.4 as auditor checks | peer 1 | open | Not in `supabase/functions/_shared/audit/detector.ts`. Spec: `docs/harvest/briefs/brief-5-resume-node-selection.md` |
| deploy-ledger | Make `scripts/deploy-drift.mjs` a required pre-deploy step (CLAUDE.md §3); run the Deno dependency audit once after D1 | orch | open | 11-21 §4 #2 and #5 (`docs/handoff/2026-11-21-peer-2-docs.md`) |
| small-web | Settings: reword the `degree_mismatch` "Not enforced" note once D1 is live; add a `graduation_year` control; add "per year" to the salary labels | peer 1 | after D1 | `apps/web/src/features/settings/FiltersPage.tsx:109-110` |
| model-default | Align `GEMINI_DEFAULT_MODEL` in code with the live `GEMINI_MODEL` secret | peer 1 | open | 7 d: the fallback model succeeded 1 of 45 times; the live model 184 of 232 |
| pdf-upload | Check `report.producer` on one real web PDF upload; the raw-text fallback may always fire | peer 1 | open | The web passes no pdfjs into master-pdf's extractor, so it likely always takes the raw-text fallback. |
| LEAK | Unfit jobs reach Ready to tailor (Teja 21:04). 7 d: about 146 rows through the lane, about 97 unfit. L1 blank-JD Workday rows skip the tech gate (59: `_shared/screen/screen-batch.ts:283-287`); L2 digit grades ("Engineer 3"); L3 years phrasing missed (`required-experience.ts:81`); L4 non-tech intern titles; L5 unrecognised foreign cities. Also: hand revives into `passed_filters` skip the screener (the orch's own SQL, 11-23) | peer 2 (F6) | queued | Recon 21:13 IST, probes in the orch scratchpad. Teja question: should an unresolved on-site location go to review instead of passing (11-05 ruling)? |
| SKR | Skill_Ranking end to end in tailoring. **Source = the jobhuntt `Skill_Ranking.md` (12-03 16:47), Teja 21:15** (the 11-24 copy he attached is older). Tiers are on main (d8933c0f), NOT live (D1). Open: (1) cap of 28–35 skills a resume: JD-named first, then the most relevant Keep, then P1, then P2 ("Keep" is a pool, not "print all"); (2) a JD-named skill never loses its seat to a lower-ranked one (U5 gap 1, 2 skipped tests); (3) Next.js and Angular move from never to jdOnly (TQ7); (4) profile group order beats model order; (5) re-diff the tiers | peer 1 (F4 R1+R7) | queued | `supabase/functions/_shared/tailor/skill-profile.ts:88-113` |
| deleted-pass | Remove peer 1's "Deleted" items from the docs | peer 2 | waits for peer 1's dead-code bridge | — |

## Questions for Teja (one decision each; recommendation first)

| Id | Question | Scenario (live, 2026-12-03 20:34–20:45 IST) | Options and their cost | Recommend |
|---|---|---|---|---|
| TQ1 (SEC1) | The repo is PUBLIC, but `.github/workflows/apply.yml:4-6` says it must stay private. Keep it public, or go private? | `gh repo view` = PUBLIC. No live secret is exposed; the phone stays in git history either way. Actions use about 1,770 min/month (a lower bound) against the free private cap of 2,000. | **Public + scrub:** costs nothing; history keeps the phone. **Private:** hits about 88% of the cap, so cut the scout cadence first or CI stops mid-month. | **Private, after halving the scout cadence.** |
| TQ2 (A1) | How do the 15 `approved` rows get submitted? | `approved` = 15 (by provider: unknown 9, Ashby 3, Greenhouse 2, Lever 1). `APPLYY_CRON_LIVE` is unset and `dry_run=true`, so `apply.yml` runs dry. | **Local headed `assist.ts`:** about 15 supervised runs, best against reCAPTCHA. **Set the cron live:** cap 3 per run; the datacenter IP risks captcha. **Manual lane:** Teja types all 15. | **`assist.ts` for the 12 non-Ashby rows; retire the self-hosted-runner idea** (no IP block was measured on 11-21). |
| TQ3 | May the applier render an Ashby form, given that `jobs.ashbyhq.com` disallows `/api/` in robots.txt? | 3 of the 15 approved rows are Ashby. Ashby is the second-largest source (3,747 jobs in 30 d); 19 Ashby rows ever `failed`. Open since 11-10. | **Yes:** the bot submits Ashby; a small bend of the robots policy. **No:** every Ashby job goes to the Manual lane forever. | **Yes, only for rows Teja approved by hand.** Same logic as the 11-01 pasted-link ruling; scouts stay strict. |
| TQ4 (Q1) | Remove "II" from `search_preferences.excluded_keywords`? | In 14 d, 39 non-senior "…II" titles in India or remote were dropped as `tech_gate`, e.g. Samsara "Software Engineer II", Toast "Software Engineer II, Consumer". | **Keep:** about 20 SE-II roles a week never seen. **Remove:** about 20 more a week reach the experience gate; more tailor calls. | **Remove.** The JD-years gate already catches the truly experienced roles. |
| TQ5 | Experience ceiling 0 or 1 year? Should "ideally N+ years" be a hard rule? | Ceiling = 1 (`supabase/migrations/20261104193000_remote_location_policy_and_experience_ceiling.sql`). 7 of 68 queue rows in 30 d say "1+ year" (e.g. Nike "Software Engineer I"). 0 rows say "ideally 2+". | **Ceiling 1:** keeps about 7 one-year roles a month. **Ceiling 0:** about 10% fewer rows. **Hard "ideally":** catches 0 rows today, plus code cost. | **Keep 1, keep "ideally" soft.** |
| TQ6 | Turn on Supabase leaked-password protection? | `get_advisors`: WARN `auth_leaked_password_protection`. | **On:** one dashboard click; may need a paid plan. **Off:** the warning stays. | **On, if the plan allows.** Do it in the same dashboard visit as the D1 token. |
| TQ7 | May Next.js and Angular print on tailored resumes? | `supabase/functions/_shared/tailor/skill-profile.ts:111-113` holds them "off until Teja confirms". | **Yes:** they print on matching JDs. **No:** zero risk. | **No, unless Teja has shipped code in them.** |
| TQ8 | Accept the interim salary-text defaults: a bare "N Lakhs" reads per year, and the first annual figure wins? | `supabase/functions/_shared/screen/salary-text.ts:13-16`. Not deployed yet (D1), so 0 rows are affected. | **Accept:** no work. **Treat bare lakhs as unknown:** fewer drops. | **Accept.** Indian JDs state CTC per annum. |
| TQ9 | Build a two-version write so a new bullet can be added on a resume pinned to an older master? | 14 of the 15 approved rows are pinned to v54/v55; the master is v57. `supabase/functions/_shared/resume-edit/attest-bullet.ts:131-137` refuses today. | **Build:** medium change in a provenance path. **Keep the refusal:** add the bullet on the Master page, then re-tailor. | **Keep the refusal.** |
| TQ10 | Should a pasted job locked to a foreign remote country drop like a scout job, or keep asking? | 62 pastes in 30 d; 0 were foreign. The 11-05 ruling is "ask first". | **Drop:** one fewer prompt. **Ask:** one click per foreign paste. | **Keep asking.** Zero volume, and a paste is Teja's own choice. |

The remaining 11-21 §4 items (S12) are folded into the rows above: #2, #5 → deploy-ledger; #3 → TQ2; #4 → TQ6; #7 → B1-4;
#10 waits for TQ2; #12 → S21+S31; #14 → WD-cap; #15 → TQ9; #17, #18 → TQ5; #26 → X1.
