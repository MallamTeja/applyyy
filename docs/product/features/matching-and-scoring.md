# Matching and scoring (the Matcher)

_Rewritten 2026-12-03 against origin/main `515985a1`; updated for `73c0916b` (S33 seniority penalty, on main, deploy pending D1 as of 2026-12-03). Engineer reference: [matcher](../../functions/matcher.md),
[jd-refetch](../../functions/jd-refetch.md), [job-link-intake](../../functions/job-link-intake.md)._

## What it is

The Matcher is the pipeline step that asks: **"How well does this job fit Teja?"**
It reads one job posting, compares it with Teja's master resume, and gives a
score from 0 to 100. Then it decides one of three things:

| Result | Status move | Meaning |
|---|---|---|
| advance | `passed_filters -> scored` | Score 30 or more (or a pasted job). The Tailor picks it up. |
| drop | `passed_filters -> dropped_filter` | A pre-gate rule failed, or the score is below 30. Stops here. |
| fail | `passed_filters -> failed` | The job can never be scored (for example, no title or no description), or Gemini's answer was unreadable twice. |

The Matcher is the **second net**. The [screener](../../functions/screener.md) is the first (cheap rules).
The Matcher re-runs those rules (the pre-gate) and is then the first step that spends a Gemini call,
so it is the most expensive filter that still runs before a human looks.

## Who sends a job to the Matcher

A job in "Ready to tailor" (`passed_filters`) does **not** move on by itself. Teja ruled 2026-11-18 21:45 IST:
"they don't need to directly reach approval, they need to go to ready to tailor; only the jobs which I add
through the Add job link button need to go directly to the approval queue."

| Road | What starts the Matcher | Where the row ends |
|---|---|---|
| Scouted job, normal | Teja clicks "Send through pipeline" on the card, or dispatches `postscreen-drain.yml`, or `run-one.yml` | approval queue |
| Scouted job with no description | `jd-refetch.yml` cron (3 slots a day, plus after each ATS scout): reads the JD, re-screens, then runs the pipeline. Teja 2026-11-21 14:41: "no-description jobs: Playwright confirm + read JD + tailor straight into the approval queue, on a cron." The one exception to the 11-18 rule. | approval queue, or dropped/failed |
| Pasted link ("Add a job by link") | `job-link-intake` runs matcher -> tailor -> auditor itself, server-side | approval queue |
| Backlog clean-up | `pregate-sweep.yml` (`?mode=pregate_only`): pre-gate only, no scoring, manual only | stays at Ready to tailor, or dropped |

`postscreen-drain.yml` keeps a daily cron, but that run only re-gates the approval queue and never scores.

## How it works

```mermaid
flowchart TD
    Q[applications at passed_filters<br/>oldest first, batch 10, max 25] --> K{kill switch on?}
    K -- off --> SKIP[200 skipped_disabled]
    K -- on --> M[read newest master_profiles row]
    M --> U{usable job?<br/>tailor's own planner}
    U -- no --> F[failed]
    U -- yes --> H{pasted by Teja?}
    H -- yes --> G
    H -- no --> P{pre-gate: tech, work-auth, language,<br/>grad year, degree, salary, experience}
    P -- fails --> D1[dropped_filter<br/>drop_reason = gate code]
    P -- passes --> G[Gemini: 4 dimension scores + reasoning]
    G -- unreadable --> S{second strike?}
    S -- yes --> F
    S -- no --> R[stay at passed_filters, retry later]
    G -- ok --> W[weighted total 0-100]
    W --> SP[minus seniority penalty<br/>S33, capped at 50]
    SP --> T{adjusted score >= 30<br/>or pasted?}
    T -- yes --> SC[scored -> Tailor]
    T -- no --> D2[dropped_filter<br/>match_below_threshold]
```

### Step by step

1. **Pick the queue.** `applications` at `passed_filters` whose job is still on its board
   (`jobs.disappeared_at is null`), oldest `created_at` first. Default batch 10, max 25.
   `?application_id=<uuid>` targets one row.
2. **Kill switch.** Read first; if off, the run records `skipped_disabled` and spends nothing.
3. **Master resume.** The newest `master_profiles` row. Its `version` is pinned into the prompt and
   the event, so a stale score can be detected later. No master row: 409 `no_master_profile`.
4. **Usable-job check.** `withUsableJob` (`matcher/fail-exit.ts`) asks the Tailor's own planner whether
   the Tailor could ever run on this job. If not, the row goes to `failed` before any Gemini call.
5. **Pre-gate (no Gemini cost).** `matcher/tech-pregate.ts` runs the screener's own functions in the
   screener's order. First objection wins; the row is dropped with that gate's code. A pasted job skips it.

   | Gate | Drop code | Teja's rule |
   |---|---|---|
   | Title, keywords, seniority | `tech_gate`, `title_seniority`, `title_phd`, ... | 2026-10-09 option (d); title rules 2026-11-06 23:33 |
   | Work authorisation | `work_auth` | Countries in `search_preferences.work_authorized_countries`; remote OK if tied to one of them or not country-locked (`search_preferences.remote_location_policy`); unclear location is kept (2026-11-04/05) |
   | Spoken language | `language_required` | Languages in `search_preferences.spoken_languages` (ruled 2026-11-23); a JD that states no language is accepted |
   | Graduation year | `grad_year_mismatch` | Year in `search_preferences.graduation_year` (ruled 2026-11-23) |
   | Advanced degree | `degree_mismatch` | Master's/PhD hard requirement drops (S25, 2026-11-24) |
   | Salary band | `salary_below_min`, `salary_above_max` | The band Teja ruled 2026-11-24 19:06, stored in `search_preferences.min_salary`/`max_salary` (per year); no salary stated = pass |
   | Experience ceiling | `experience_ceiling` | `filter_rules` experience_ceiling `max_years` |

   There is no CGPA rule and no age rule (Teja: never skip a job for age). Full rule text and edge cases:
   [Screening](screening.md). Config comes from `_shared/pregate-config-loader.ts`, the same loader the
   Auditor uses, so the stages read the same settings.
6. **Score.** `_shared/match/scorer.ts` builds the prompt and calls Gemini through `_shared/gemini/client.ts`
   (key pool, 429 retry, a 5 s gap between calls from `matcher/pacer.ts`). Rows run one by one, with a
   per-run deadline checked between rows; unreached rows wait for the next run.
7. **Seniority penalty (S33).** `matcher/seniority.ts` takes fixed points off for senior signals the
   screener lets through: Senior/Staff/Lead/Architect/Manager or grade II/III+ in the title, a soft
   "3+ years of experience" in the JD, senior prose ("founding engineer", "veteran engineer"). Capped at 50;
   an intern/junior/new-grad title is exempt. See "The seniority penalty" below.
8. **Decide.** `decideScoreThreshold` judges the ADJUSTED score: `advance`, `drop` or `invalid`.
9. **Write, then move.** `match_score` (adjusted) and `match_reasoning` first (only while the row is still at
   `passed_filters`), then `advance_application_status` with the stamp of that write. A racing run gets
   PT409 and reports `skipped_stale`.
10. **Settle unreadable answers.** A row whose answer could not be read is failed only if another row in
   the same run was read fine AND the same row was unreadable in an earlier run too. A first strike is
   recorded and retried.
11. **Report.** `agent_runs` gets `rows_in`, `rows_out`, `error_count`, `gemini_calls` and notes. The
    response has a top-level `reason` (`target_not_found`, `target_not_at_input_status`,
    `target_posting_gone`, `rate_limited`).

### The score: four dimensions, one weighted total

Gemini returns four integers (0-100) and a short `reasoning` (max 600 chars). `weightedTotal` in
`_shared/match/rubric.ts` combines them:

| Dimension | Weight | Question |
|---|---|---|
| technical | 30 | Do the required skills match what Teja has? |
| experience | 25 | Does his work history match the FUNCTION of the role (not the title)? |
| behavioral | 15 | Culture and working style, judged only from the posting. |
| career | 30 | Does this role move his career forward? |

Example: technical 70, experience 20, behavioral 60, career 50 gives
`(70*30 + 20*25 + 60*15 + 50*30) / 100 = 50`, `moderate`, so it advances.

### The bands and the floor

| Band | Range | Rubric meaning | What happens |
|---|---|---|---|
| strong | 75-100 | Definitely apply | advance |
| good | 60-74 | Apply, address gaps | advance |
| moderate | 45-59 | Human-review band | advance |
| weak | 30-44 | Probably skip, unless there is a strategic reason | advance |
| poor | 0-29 | Skip | **drop**, `match_below_threshold` |

The floor is `MATCH_ADVANCE_FLOOR = 30` in `supabase/functions/_shared/match/score-threshold.ts`. The check is
`score >= 30`: a `>` would drop a 30, the first score Teja asked to see. A mirror, `MATCHER_ADVANCE_FLOOR`, in
`_shared/pipeline/row-pipeline.ts` feeds the web sentence "Dropped by the matcher: it scored N, below the
matcher's advance floor" (`apps/web/src/features/pipeline/DrawerAppCard.tsx`); `apps/web/test/rowPipelineParity.test.ts`
fails if the two differ.

### The seniority penalty (S33)

Teja is a fresher, so a senior posting is a near-certain rejection however well the skills match. The
model judges skills and is blind to grade (one senior posting scored 86). The penalty moves a middling
senior match below the floor, so it never costs a Tailor call or Teja's review; a strong-skill senior
match can still survive.

| Signal | Points |
|---|---|
| Staff / Principal / Distinguished title | 40 |
| Senior, Lead, Architect, Manager, grade III+ title | 30 |
| Grade II title (often reachable with strong internships) | 15 |
| Soft "N+ years of experience" in the JD, N >= 3 | 15 |
| Senior prose in the JD | 10 |

The strongest title signal counts once; JD signals add to it; the total is capped at 50. An entry-level
title (intern, junior, trainee, new grad, fresher) exempts everything. The card's reasoning ends with
`[seniority -N: signals]` when points were taken. Weights are fixed in code
(`supabase/functions/matcher/seniority.ts:48`), not settings. Not shipped yet: re-scoring an already
tailored resume (the other half of S33).

### Why the floor must never be removed

Teja ruled 2026-11-06 ("keep the score… dont remove it") and 2026-11-07 22:45 IST (**"keep floor at 30 not 45"**).
It moves only on a fresh ruling.

1. **Cost.** Every row above the floor costs a Tailor call, an Auditor call and Teja's review time.
2. **Teja agrees with the drops** for senior, hardware or mainframe roles.
3. **Leaks are fixed upstream**, in the screener rules or the rubric, never by deleting the floor.
4. **There is a human bypass.** A job Teja wants anyway can be pasted by link. It is scored honestly but never dropped.

### What about ATS keywords?

The Matcher does not count keywords. Keyword work happens later: keyword coverage in the approval view
(`apps/web/src/features/approval/diffModel.ts`), the Auditor's `jd_keyword_dropped` findings, and the
ATS parse check on the final PDF (`worker/src/ats-parse-check.ts`).

## Rules and guardrails

- **Never remove the floor.** Change it only on a fresh ruling by Teja.
- **Missing data is never a score.** A missing, NaN or out-of-range dimension makes `weightedTotal` throw;
  it never becomes 0. A non-integer total (like 0.82) is `invalid`, never rescaled to 82.
- **A veto is not a low score.** Location, work-auth, salary and experience limits are pass/fail gates,
  not lost points (`_shared/match/rubric.ts` header, `_shared/match/salary-gate.ts` header).
- **Missing data in a gate keeps the row.** Unknown location, no salary stated, no language stated, no
  graduation year in the JD: all pass.
- **Untrusted posting text stays fenced** inside `<<<BEGIN_UNTRUSTED_JOB_POSTING>>>`; only policy and the
  master resume go in the system instruction.
- **Payload before status**, both guarded against a second run.
- **Drops are one-way for agents.** Only a human can move a row out of `dropped_filter` (pasted-link edge,
  migration `20261031200000`).
- **Drop reason is a bare code**, so a group-by counts one reason. Score and band go in the event detail.
- **Gemini model by secret.** `GEMINI_MODEL` picks the model; optional `GEMINI_FALLBACK_MODEL` takes a turn
  after a 503 and hands back after any transient failure (S30, 2026-11-24; on main, deploy pending as of 2026-12-03).

Regenerate facts with these commands (never quote old counts):

```sql
-- Drops by reason (pre-gate codes and match_below_threshold)
select drop_reason, count(*) from applications where status = 'dropped_filter' group by 1 order by 2 desc;
-- Score spread of rows the matcher scored
select width_bucket(match_score, 0, 100, 10) as bucket, count(*)
from applications where match_score is not null group by 1 order by 1;
-- Waiting in Ready to tailor
select count(*) from applications where status = 'passed_filters';
```

## Known gaps and open questions

1. **Skill-fit jobs scoring under 30.** Teja flagged (2026-11-08 00:48 IST) rows he wanted to apply to that
   scored under 30. Open: is the rubric under-weighting skills against domain words? Measure before changing
   the rubric; the floor stays 30.
2. **No eval set yet.** `_shared/eval/fixtures/matcher-eval-set.json` still holds placeholder cases
   (`"placeholder": true`), so a prompt or weight change has no regression check.
3. **The floor is a code constant, not a setting.** No min-score column exists.
4. **`matcher/freshness-queue.ts` is dead code.** It sorts fresh jobs (<24h) first, but nothing imports it;
   the queue is oldest first. Delete it or wire it in.
5. **The master resume goes in as raw JSON** (`JSON.stringify(master)`): costs tokens on fields that do not help scoring.
6. **Scores are tied to a master version.** When the master changes, old scores are stale. The re-run path sends
   rows back to `passed_filters` by hand (human edges `awaiting_approval|approved -> passed_filters`, migration
   `20261101173000`); nothing re-scores on its own.

## Related docs

- [matcher](../../functions/matcher.md), [jd-refetch](../../functions/jd-refetch.md), [job-link-intake](../../functions/job-link-intake.md)
- [Screening](screening.md), [screener](../../functions/screener.md), [Job discovery](job-discovery.md)
- [Robots gate](../../robots/robots-gate.md)
- [Pipeline end to end](../../architecture/pipeline-end-to-end.md)
- [Schema and status graph](../../db/schema-and-status-graph.md)
- [CI and workflows](../../ops/ci-and-workflows.md)
- [Rubric source: harvest plan §P3](../../harvest/2026-09-16-ai-job-search-harvest-plan.md)

## Edge cases and failure modes

Product summary; the per-function tables with every line citation are in [matcher](../../functions/matcher.md),
[jd-refetch](../../functions/jd-refetch.md) and [job-link-intake](../../functions/job-link-intake.md). Lines are on `73c0916b`.

| Case | What Teja sees | Where |
|---|---|---|
| Job has no description or title | row goes to Failed before any Gemini call | `supabase/functions/matcher/fail-exit.ts:60`, `:163` |
| No-description scouted job | jd-refetch reads the JD on its cron; dead posting = Failed (`posting_closed`); unreadable = stays in Ready to tailor | `supabase/functions/jd-refetch/handler.ts:188` |
| Senior posting with a good skill match | score shown already reduced; reasoning names the seniority signals; dropped if the reduced score is under 30 | `supabase/functions/matcher/seniority.ts:132`, `supabase/functions/matcher/index.ts:645` |
| Gemini rate limit (429) or overload (5xx) | row stays in Ready to tailor for the next run; run reason `rate_limited` | `supabase/functions/matcher/index.ts:444-448`, `supabase/functions/matcher/run-reason.ts:37` |
| Gemini key rejected (403) | that key is rested; the next key is tried | `supabase/functions/_shared/gemini/client.ts:566` |
| Gemini gives garbage twice | Failed (`unreadable_score` / `gemini_returned_no_text`); once = retried | `supabase/functions/matcher/fail-exit.ts:270` |
| Run hits the 150 s limit | unfinished rows wait for the next run; never half-written | `supabase/functions/matcher/index.ts:498-500` |
| Settings unreadable | run stops before scoring; nothing passes ungated | `supabase/functions/matcher/index.ts:333` |
| Two runs on the same row | only one score and one move land | `supabase/functions/matcher/write-score.ts:57`, `:109` |
| Same link pasted twice | one job, one application; no re-run once in the approval queue | `supabase/functions/job-link-intake/index.ts:120`, `supabase/functions/job-link-intake/handler.ts:601` |
| Pasted page needs a login or is blocked | "Could not read that page" (`needs_text`) | `supabase/functions/job-link-intake/handler.ts:359` |
