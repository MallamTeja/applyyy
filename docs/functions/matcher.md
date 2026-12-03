# matcher (edge function)

Written 2026-12-03 against origin/main `515985a1`. Product view: [Matching and scoring](../product/features/matching-and-scoring.md).

## What it does

Takes `applications` at `passed_filters` ("Ready to tailor"), fails rows the tailor could never use
(outermost check), re-runs the screener's cheap gates on the rest (the pre-gate, no Gemini cost), then asks Gemini for a 0-100 fit
score against the newest master resume. A score at or above the floor (30) moves the row to `scored`;
below it, to `dropped_filter`. A job Teja pasted by link skips the pre-gate and the floor.

Nothing schedules a scoring run. Scouted rows wait at `passed_filters` until a human sends them
(Teja 2026-11-18 21:45). See "Who calls it" below.

**Deploy state:** the 2026-11-24 pre-gate stages (grad year, degree, salary band) and the Gemini
fallback alternation (S30) are on main (`515985a1`); deploy pending as of 2026-12-03.

## Where the code lives

| What | Where |
|---|---|
| Entry point (`Deno.serve`) | `supabase/functions/matcher/index.ts:152` |
| Batch size: default 10, max 25 | `supabase/functions/matcher/index.ts:97`, `:100` |
| Kill switch read (fail-closed) | `supabase/functions/matcher/index.ts:273` |
| Newest `master_profiles` row | `supabase/functions/matcher/index.ts:291` |
| Gate config load (search_preferences + experience_ceiling) | `supabase/functions/matcher/index.ts:326`, loader `supabase/functions/_shared/pregate-config-loader.ts:64` |
| Queue select (incl. salary columns, Ashby hints) | `supabase/functions/matcher/index.ts:360` |
| Rows whose job left its board are skipped, not failed | `supabase/functions/matcher/index.ts:365` |
| Order: oldest `created_at` first (sweep: by id) | `supabase/functions/matcher/index.ts:376` |
| Human-pick bypass of the pre-gate | `supabase/functions/matcher/index.ts:748` |
| Threshold decision | `supabase/functions/matcher/index.ts:635`, `supabase/functions/_shared/match/score-threshold.ts:70` |
| The floor constant `MATCH_ADVANCE_FLOOR = 30` | `supabase/functions/_shared/match/score-threshold.ts:43` |
| Human pick = `jobs.discovered_via` contains `manual` | `supabase/functions/_shared/match/score-threshold.ts:62` |
| Pre-gate stages, in order | `supabase/functions/matcher/tech-pregate.ts:89` (`firstPreGateDrop`) |
| Pre-gate drop code union | `supabase/functions/matcher/tech-pregate.ts:48` (`PreGateDropCode`) |
| Pre-gate wrapper (`skipGate` for human picks) | `supabase/functions/matcher/tech-pregate.ts:282` |
| `?mode=pregate_only` sweep, page cap 500 | `supabase/functions/matcher/tech-pregate.ts:210`, `:206` |
| Usable-job gate (tailor's own planner) | `supabase/functions/matcher/fail-exit.ts:163` |
| Failure reasons (closed union) | `supabase/functions/matcher/fail-exit.ts:60` |
| Second-strike settle of unreadable answers | `supabase/functions/matcher/fail-exit.ts:270` |
| Score write (guarded on `passed_filters`) | `supabase/functions/matcher/write-score.ts:57` |
| Stamp-guarded status move (PT409 = lost race) | `supabase/functions/matcher/write-score.ts:109` |
| 5 s gap between Gemini calls | `supabase/functions/matcher/pacer.ts:22` |
| Response `reason` codes | `supabase/functions/matcher/run-reason.ts:11` |
| Prompt fence for untrusted posting text | `supabase/functions/_shared/match/prompt.ts:30` |
| Dimension weights and band floors | `supabase/functions/_shared/match/rubric.ts:40`, `:56` |

`supabase/functions/matcher/freshness-queue.ts` is **not imported anywhere** (`git grep freshness-queue`
finds only the file itself). The matcher orders oldest first; the "fresh jobs first" sort in that file
never runs. See "Open questions".

## The pre-gate (stage 0, no Gemini call)

`firstPreGateDrop` runs the screener's own functions, in the screener's order. The first objection wins.
Each drop writes the gate's own code to `applications.drop_reason`, then moves the row
`passed_filters -> dropped_filter`.

| Order | Gate | Code(s) | Function |
|---|---|---|---|
| 0 | Title / keywords / seniority | `tech_gate`, `tech_gate_unclassified`, `campus_restricted`, `title_seniority`, `title_phd`, ... | `screenTechRole`, `supabase/functions/_shared/screen/tech-gate.ts:73` (codes), `:414` |
| 0b | Work authorisation / remote lock | `work_auth` | `screenWorkAuth`, `supabase/functions/_shared/screen/work-auth-gate.ts:556` |
| 0c | Required spoken language | `language_required` | `screenLanguage`, `supabase/functions/_shared/screen/language-gate.ts:211` |
| 0d | Graduation year | `grad_year_mismatch` | `screenGradYear`, `supabase/functions/_shared/screen/grad-year-gate.ts:166` |
| 0e | Hard advanced-degree requirement | `degree_mismatch` | `screenDegree`, `supabase/functions/_shared/screen/degree-gate.ts:80` |
| 0f | Salary band | `salary_below_min`, `salary_above_max` | `screenSalary`, `supabase/functions/_shared/screen/salary-screen.ts:101` |
| last | Experience ceiling | `experience_ceiling` | `screenRequiredExperience`, `supabase/functions/_shared/screen/required-experience.ts:262` |

Why it exists: rows reach `passed_filters` by roads that never meet the screener (master-change re-run,
failed-row re-run, old backlog). Every such row meets the matcher, so one check here covers every road
in (Teja 2026-10-09 option (d); widened 2026-11-04: "re-scored rows get re-screened"). Rule details
(what each gate keeps, missing data = keep) live in [screener](screener.md) and
[Screening](../product/features/screening.md); the matcher calls the same functions, so the two cannot drift.

A human-pasted row skips every pre-gate stage. Its work-auth check happens earlier, as a confirm
question in [job-link-intake](job-link-intake.md).

Note: the comment at `supabase/functions/matcher/index.ts:867` lists only four example codes for
`pre_gate_dropped_by_code`. The real set is the `PreGateDropCode` union above.

## The score and the floor

- Gemini returns four dimension scores and a reasoning string (max 600 chars,
  `supabase/functions/_shared/match/prompt.ts:138`). `rubric.ts` weights them: technical 30,
  experience 25, behavioral 15, career 30.
- `decideScoreThreshold` returns `advance`, `drop` or `invalid`. `invalid` (not a number, not an
  integer, outside 0-100) writes nothing; the row is held for the second-strike settle.
- `score >= 30` or human pick: advance. Otherwise drop with the bare code `match_below_threshold`.
- The floor is a code constant, not a setting. It is mirrored as `MATCHER_ADVANCE_FLOOR` in
  `supabase/functions/_shared/pipeline/row-pipeline.ts:101` for the web's "below the floor" sentence;
  `apps/web/test/rowPipelineParity.test.ts` pins the two together.

## DB

| Kind | Names |
|---|---|
| Reads | `applications` (+ embedded `jobs`), `master_profiles`, `search_preferences`, `filter_rules` (experience_ceiling), `system_settings` (kill switch), `application_events` (strike read) |
| Writes | `applications.match_score`, `match_reasoning`, `drop_reason`, `failure_reason` (payload before status); `agent_runs` (one row per run, agent `matcher`); `application_events` (strike notes) |
| RPC | `advance_application_status` (with `p_expected_updated_at` stamp) |
| Edges taken | `passed_filters -> scored`, `passed_filters -> dropped_filter`, `passed_filters -> failed`, all allowed for `matcher` in `supabase/migrations/20260909234900_status_transition_guard.sql` (lines 111-113) |

Every move needs the `x-applyy-agent-key` header (CLAUDE.md §7); the app-user client sends it
from the `APPLYY_AGENT_KEY` secret (`supabase/functions/_shared/db/agent-key.ts:16`, `:20`).

## Config and secrets (names only)

- `GEMINI_MODEL` (primary model; overrides the code constant `GEMINI_DEFAULT_MODEL`,
  `supabase/functions/_shared/gemini/client.ts:755`, resolved at `:764`).
- `GEMINI_FALLBACK_MODEL` (optional; unset = never switch, `supabase/functions/_shared/gemini/client.ts:778`).
  A 503 on the primary switches the next attempt to the fallback; any transient failure on the
  fallback switches back (S30, 2026-11-24, `client.ts:601`). The fallback is not assumed healthier.
- Gemini key pool secrets (read by `supabase/functions/_shared/gemini/pool.ts:121`).
- `search_preferences`: `titles`, `keywords`, `excluded_keywords`, `work_authorized_countries`,
  `remote_location_policy`, `spoken_languages`, `graduation_year`, `min_salary`, `max_salary`,
  `salary_currency` (`supabase/functions/_shared/pregate-config-loader.ts:72`).
- `filter_rules` row `experience_ceiling` (`config.max_years`).
- `system_settings` kill switch.

## Teja rulings that shape it

- 2026-11-07 22:45 IST: **"keep floor at 30 not 45"** (`supabase/functions/_shared/match/score-threshold.ts:28`).
  Never remove the floor; fix leaks upstream in the screener (memory `applyyy-matcher-keeps-poor-scores.md`).
- 2026-10-31: a pasted link is the human's choice, "no more filter": no pre-gate, no floor
  (`supabase/functions/job-link-intake/handler.ts:5`). It is still scored honestly.
- 2026-11-18 21:45 IST: "they don't need to directly reach approval, they need to go to ready to tailor;
  only the jobs which I add through the Add job link button need to go directly to the approval queue."
  So no schedule runs the matcher on scouted rows (`.github/workflows/postscreen-drain.yml:14`).
  One exception: [jd-refetch](jd-refetch.md) (Teja 2026-11-21 14:41).
- 2026-10-09: the `pregate_only` sweep is manual only, "no scheduler" (`.github/workflows/pregate-sweep.yml:13`).

## Who calls it

| Caller | Rows |
|---|---|
| Web "Send through pipeline" (`apps/web/src/features/pipeline/rowPipeline.ts`) | one row, or a page |
| [job-link-intake](job-link-intake.md) server pipeline | the pasted row |
| [jd-refetch](jd-refetch.md) server pipeline | a no-description row whose JD was just read |
| `.github/workflows/run-one.yml` | one row per dispatch |
| `.github/workflows/postscreen-drain.yml` | whole queue, manual dispatch only (its daily cron only re-gates the approval queue) |
| `.github/workflows/pregate-sweep.yml` | `?mode=pregate_only`, manual only |

Query params: `application_id=<uuid>` (one row), `limit=<n>`, `mode=pregate_only`, `after_id=<uuid>`
(sweep cursor). A malformed value is refused with 400, never ignored.

## How to check it live

```sql
-- Queue waiting for the matcher
select count(*) from applications where status = 'passed_filters';
-- What the matcher (and its pre-gate) dropped, by reason
select drop_reason, count(*) from applications where status = 'dropped_filter' group by 1 order by 2 desc;
-- Recent runs: honest status, counts, notes
select started_at, status, rows_in, rows_out, error_count, gemini_calls, error_detail
from agent_runs where agent = 'matcher' order by started_at desc limit 10;
-- The edges the matcher may take
select from_status, to_status, allowed_agents from application_status_transitions where from_status = 'passed_filters';
```

- Deployed version: Supabase MCP `list_edge_functions`, read `matcher`'s `updated_at`.
- Live Gemini model: `supabase secrets list --project-ref xynqxekcqizwhtskzqrq` (with
  `SUPABASE_ACCESS_TOKEN` unset) shows digests only; hash candidate model ids to match
  (memory `applyyy-live-gemini-model-by-digest.md`). Per-model outcomes: `gemini_usage`.
- Tests: `node --test "supabase/functions/matcher/*.test.ts" "supabase/functions/_shared/match/*.test.ts"`
  (read `tests`, `fail` and `cancelled` together, CLAUDE.md §5).

## Open questions

- `supabase/functions/matcher/freshness-queue.ts` (237 lines) is dead code with no test. Delete it, or wire it
  in if Teja wants fresh postings scored first.
- `supabase/functions/_shared/eval/fixtures/matcher-eval-set.json` still holds placeholder cases
  (`"placeholder": true`, line 5), so a prompt or weight change has no regression check.

## Edge cases and failure modes

All lines are on the `515985a1` snapshot.

| Case | What happens | Where |
|---|---|---|
| Malformed `application_id`, `mode` or `after_id` | 400 with a named error, before any run row | `supabase/functions/matcher/index.ts:196`, `:208`, `:219`, `:224` |
| Master profile unreadable / missing | 503 `master_profile_unreadable` / 409 `no_master_profile` | `supabase/functions/matcher/index.ts:304`, `:309` |
| Gate config unreadable | run fails 503 before any Gemini call (never read as "no config") | `supabase/functions/matcher/index.ts:331` |
| Kill switch unreadable | 503 `kill_switch_read_failed` | `supabase/functions/matcher/index.ts:275` |
| Embedded job missing | pre-gate reports an error for the row; the row stays | `supabase/functions/matcher/index.ts:542` |
| Job unusable (no title, company or description) | `failed` before Gemini | `supabase/functions/matcher/fail-exit.ts:60`, `:163` |
| Score not a number / not an integer / outside 0-100 | `invalid`: nothing written, held for the second-strike settle | `supabase/functions/_shared/match/score-threshold.ts:72-87`, `supabase/functions/matcher/index.ts:637` |
| Gemini answers with no text | held as `gemini_returned_no_text`; failed only on a second strike in a later run | `supabase/functions/matcher/index.ts:451`, `:729` |
| Gemini 429 | shared client rotates key and retries; exhausted = row failure this run, row stays at `passed_filters`; response `reason: rate_limited` | `supabase/functions/_shared/gemini/client.ts:505`, `supabase/functions/matcher/run-reason.ts:37` |
| Gemini 401/403 (bad key) | key cooled down, next key tried | `supabase/functions/_shared/gemini/client.ts:566` |
| Gemini 5xx / 503 | transient retry; a 503 switches to `GEMINI_FALLBACK_MODEL` if set, and back on a fallback failure | `supabase/functions/_shared/gemini/client.ts:601` |
| Any Gemini failure after retries | thrown with reason + status, recorded in `failures`, row stays for the next run | `supabase/functions/matcher/index.ts:442-446`, `:736` |
| Timeout / 150 s wall clock | deadline checked only between rows; unreached rows stay; a cut budget is tagged on the error | `supabase/functions/matcher/index.ts:496-498`, `:725`; `supabase/functions/_shared/agent/deadline.ts:3` |
| Pre-gate throws (bad config element) | contained to the row as an error | `supabase/functions/matcher/tech-pregate.ts:282` (wrapper body) |
| Duplicate run on the same row | score write only while at `passed_filters`; status move stamp-guarded (PT409 = `skipped_stale`) | `supabase/functions/matcher/index.ts:648`, `:708`; `supabase/functions/matcher/write-score.ts:57`, `:109` |
| Every row fails | run status `failed`, not `succeeded` | `supabase/functions/matcher/index.ts:792` |
| Job left its board | skipped by the queue filter, not failed | `supabase/functions/matcher/index.ts:365` |
