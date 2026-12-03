# screener (edge function)

Written 2026-12-03 against origin/main `515985a1`. Product view, with every rule and ruling:
[Screening](../product/features/screening.md). Before it: [normalizer](normalizer.md). After it:
[matcher](matcher.md).

## What it does

Takes `applications` sitting at `deduped`, runs the shared screening plan on each linked job
(stage-0 gates, then the `filter_rules` cascade), and writes one verdict per row:
`passed_filters` (Ready to tailor) or `dropped_filter` with a `drop_reason` that names the gate or rule.
A row whose job record is missing goes to `failed`. No LLM, no outside HTTP: only Postgres.

The screening logic is **not** in this function. It lives in one shared planner,
`planScreenedApplications`, which the scouts also call at insert time. So most scouted rows are
screened by the scouts and never visit this function; it handles the rows that reach `deduped`
(scout-web and the scouts' unscreened fallback, after the normalizer).

**Deploy state:** live screener last updated 2026-11-23 23:07 IST (MCP `list_edge_functions`).
The grad-year, degree and salary-band gates (`515985a1`) are on main; deploy pending as of 2026-12-03.
Their DB side (migration `20261123220000`) is already applied live.

## Where the code lives

| What | Where |
|---|---|
| Entry point (`Deno.serve`) | `supabase/functions/screener/index.ts:59` |
| Batch size: default 50, max 100 | `supabase/functions/screener/index.ts:37`, `:39` |
| Caller check, then RLS sign-in | `supabase/functions/screener/index.ts:65` |
| `?application_id=` refused when not a UUID | `supabase/functions/screener/index.ts:91` |
| Kill switch (fail-closed) | `supabase/functions/screener/index.ts:120` |
| Screen context load (rules, blocklist, history, preferences) | `supabase/functions/screener/index.ts:146`, `supabase/functions/_shared/screen/context.ts:185` |
| Queue read: `deduped`, oldest `created_at` first | `supabase/functions/screener/index.ts:153-163` |
| Columns read per job | `supabase/functions/screener/queue.ts:15` (`DEDUPED_QUEUE_SELECT`) |
| Verdict mapping (exhaustive switch, no hold) | `supabase/functions/screener/queue.ts:21` (`screenVerdictFor`) |
| The shared planner (all stages, in order) | `supabase/functions/_shared/screen/screen-batch.ts:244` |
| Verdict write: payload first, status second via RPC | `supabase/functions/_shared/screen/persist-verdict.ts:50`, `:68`, `:73` |
| Failure reasons (closed list: `missing_job_record`) | `supabase/functions/_shared/screen/persist-verdict.ts:31` |
| Rule warnings saved on the run row | `supabase/functions/screener/index.ts:261`, `supabase/functions/_shared/screen/run-summary.ts` |
| Honest final run status | `supabase/functions/screener/index.ts:245` |

The stage order and each gate's rule are in [Screening, section 3](../product/features/screening.md#3-how-it-works).

## Drop reasons it can write

`applications.drop_reason` is free text in the DB (no CHECK; `supabase/migrations/20261123210000_search_preferences_spoken_languages.sql:19`).
The closed set lives in code, as unions:

- Stage-0 gates: `PreGateDropCode` at `supabase/functions/matcher/tech-pregate.ts:48`, the union of
  `TechGateDropCode` (`supabase/functions/_shared/screen/tech-gate.ts:73`), `WorkAuthDropCode` (`work-auth-gate.ts:66`),
  `LanguageDropCode` (`language-gate.ts:27`), `GradYearDropCode` (`grad-year-gate.ts:26`), `DegreeDropCode`
  (`degree-gate.ts:27`), `SalaryDropCode` (`salary-screen.ts:28`) and `ExperienceDropCode` (`required-experience.ts:28`).
- Cascade rules: `FilterRuleType`, the DB enum `filter_rule_type`
  (`supabase/migrations/20260909234500_enums.sql:225`), keyed in `supabase/functions/_shared/filter/cascade.ts:385`.

The screener itself writes only the planner's codes (stage-0 codes and cascade rule names) or
`failed` with `missing_job_record`.

## DB

- Reads `applications` (+ embedded `jobs`), `filter_rules`, `company_blocklist`, the user's application
  history (`supabase/functions/_shared/screen/supabase-queries.ts:241`), `search_preferences`
  (`supabase-queries.ts:294`), `system_settings` (kill switch).
- Writes `applications.drop_reason` / `failure_reason` (payload write, no status key), `agent_runs`
  (agent `screener`).
- RPC `advance_application_status`, `p_agent = 'screener'`, `p_detail = { reason }`.
- Edges it takes (seeded `supabase/migrations/20260909234900_status_transition_guard.sql:106-108`):
  `deduped -> passed_filters`, `deduped -> dropped_filter`, `deduped -> failed`.
  Read the live set: `select * from application_status_transitions where from_status = 'deduped';`

## Config and secrets (names only)

- `search_preferences`: `titles`, `keywords`, `excluded_keywords`, `work_authorized_countries`,
  `remote_location_policy`, `spoken_languages`, `graduation_year`, `min_salary`, `max_salary`, `salary_currency`.
- `filter_rules` rows (`rule_type`, `enabled`, `sort_order`, `config`), e.g. `experience_ceiling.config.max_years`.
- `company_blocklist` (`company_slug`, `blocked_until`).
- `system_settings` kill switch. App-user sign-in env vars (`supabase/functions/_shared/db/client.ts`).

## Teja rulings that shape it

All rulings, quoted with dates, are in [Screening, section 2](../product/features/screening.md#2-why-it-exists).
The two that shape this function directly:

- 2026-11-18 21:46 IST: "no jd jobs also need to be in ready to tailor". A row with a blank or thin
  JD is screened like any other and can pass (`supabase/functions/screener/queue.ts:3`).
- 2026-11-18 21:45 IST: scouted rows that pass stop at Ready to tailor. The screener never calls the
  matcher.

## Who calls it

- Web: operator pipeline runner, step `screener` (`apps/web/src/data/pipelineRunner.ts:23`); a single row
  can be pushed with `?application_id=`.
- GitHub Actions: `.github/workflows/prescreen-drain.yml`, manual only, `limit=100`, after the normalizer.

## How to check it live

```sql
-- What it decided, grouped by cause.
select drop_reason, count(*) from applications where status = 'dropped_filter' group by 1 order by 2 desc;
-- Its input queue.
select count(*) from applications where status = 'deduped';
-- Recent runs, with rule warnings in error_detail.
select started_at, status, rows_in, rows_out, error_count, error_detail
from agent_runs where agent = 'screener' order by started_at desc limit 10;
-- The config it reads.
select rule_type, enabled, sort_order, config from filter_rules order by sort_order;
select titles, keywords, excluded_keywords, work_authorized_countries, remote_location_policy,
       spoken_languages, graduation_year, min_salary, max_salary, salary_currency from search_preferences;
```

Tests (from the repo root): `node --test "supabase/functions/_shared/screen/*.test.ts"` and
`node --test "supabase/functions/screener/*.test.ts"`. Deno type check: see repo CLAUDE.md section 5.

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| No or invalid caller token | 401/403 before any write | `supabase/functions/screener/index.ts:67` |
| Env or sign-in failure | 503 `database_unavailable` | `supabase/functions/screener/index.ts:72` |
| Malformed `application_id` | 400, no run row, even while the kill switch is off | `supabase/functions/screener/index.ts:91` |
| Valid id not at `deduped` | zero rows, `found: 0`, no write | `supabase/functions/screener/index.ts:161`, `:184` |
| Kill switch unreadable / off | `failed` + 503 / `skipped_disabled` + 200 `halted_by_kill_switch` | `supabase/functions/screener/index.ts:122`, `:126` |
| Any of the four context reads fails | run `failed`, 503 `screener_context_unavailable`, named table in the reason; no row judged | `supabase/functions/_shared/screen/context.ts:200-211`; `supabase/functions/screener/index.ts:147` |
| No `search_preferences` row | not an error: every stage-0 gate opens and warns | `supabase/functions/_shared/screen/context.ts:257` |
| A preference column null, malformed or all typos | that gate opens and warns (never "drop everything") | `context.ts:272-281`; `work-auth-gate.ts:562`, `:578`; `language-gate.ts:215`, `:225`; `grad-year-gate.ts:168` |
| Queue query error | `failed`, 500 `query_deduped_apps_failed` | `supabase/functions/screener/index.ts:165` |
| Application's job row missing | moved to `failed` with `missing_job_record`, so it stops blocking the head of the queue | `supabase/functions/screener/index.ts:197-204` |
| Blank or thin JD (under 100 chars of role text) | screened on title + location; `tech_gate_unclassified` does not drop it; can pass | `supabase/functions/_shared/screen/screen-batch.ts:283`, `:287`; `jd-substance.ts:19` |
| Misconfigured cascade rule (no config) | warns and passes the job | `supabase/functions/_shared/filter/cascade.ts:121-126` |
| Rule type in DB with no implementation | warning `no implementation for rule`, skipped | `supabase/functions/_shared/filter/cascade.ts:425` |
| Verdict payload write fails | stop before the status move; row stays `deduped`, counted | `supabase/functions/_shared/screen/persist-verdict.ts:70`; `supabase/functions/screener/index.ts:228` |
| Status RPC refused | row keeps its new `drop_reason` but stays `deduped`; a later pass clears it (`passed_filters` writes `drop_reason = null`) | `supabase/functions/_shared/screen/persist-verdict.ts:61-65`, `:83` |
| A row whose write keeps failing | stays `deduped` and, oldest first, refills the head of every batch. Not handled in the function; `prescreen-drain.yml` stops after 3 stalled pages (`STALL_CAP`). | `supabase/functions/screener/index.ts:162`, `:227`; `.github/workflows/prescreen-drain.yml` |
| Columns not read on this path | the queue select has no `salary_min/max/currency`, `ats_provider`, `ats_job_id` or `raw_payload`. So here the salary screen reads only the JD text, `already_applied` cannot match by ATS id, the aggregator-twin check sees no aggregator copy, and Ashby location hints are absent. The scouts' insert-time path reads full rows. Not handled. | `supabase/functions/screener/queue.ts:16`; `screen-batch.ts:200`, `:203`, `:310`, `:372` |
| Duplicate posting already applied to | dropped `already_applied` (fingerprint, ATS id, or aggregator twin); `UNIQUE(user_id, job_id)` is the DB backstop | `supabase/functions/_shared/filter/cascade.ts:318-341` |
| Two runs at once | no lock; the second RPC on a row already moved is refused by the transition guard and counted | `supabase/functions/_shared/screen/persist-verdict.ts:73` |
| Every row errored | run `failed`; mixed results `succeeded` with `error_count` | `supabase/functions/screener/index.ts:245` |
| Upstream 403/429/5xx, timeouts | not applicable: no outside HTTP call. No per-request timeout in code; the platform wall clock applies. | `supabase/functions/screener/index.ts:13-34` (imports) |
| Uncaught throw | shared boundary answers 500 with CORS headers | `supabase/functions/screener/index.ts:59` |
