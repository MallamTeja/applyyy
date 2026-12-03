# `follow-up`: draft a follow-up email for applications that went quiet

_Checked against code at 515985a1 (2026-12-03). Live copy last deployed 2026-11-21 05:51Z._

## What it does

Finds applications at `applied` whose `applied_at` is at least seven days old and that have no nudge
yet. For each, it asks Gemini for a follow-up email draft and stores it in `follow_up_nudges` for Teja
to review. It sends no email and changes no status.

There is no template fallback. A Gemini failure stores nothing, and the next run retries that row.
A stored template would be permanent, because a row with a nudge is never drafted again.

Shared rules (app-user sign-in, caller check, kill switch, Gemini client) are in
[README.md](README.md#1-rules-every-function-follows).

## Caller

- `.github/workflows/satellites.yml`, daily at 13:23 UTC (18:53 IST), stage list at
  `.github/workflows/satellites.yml:72`. A scheduled run proceeds only when the repo variable
  `APPLYY_SATELLITES_LIVE` is exactly `true` (`.github/workflows/satellites.yml:46`). A manual dispatch
  always runs.
- The web page `apps/web/src/features/followup/FollowUpNudgesPage.tsx` only reads `follow_up_nudges`. It
  does not call the function.
- Gateway: `verify_jwt = true` (`supabase/config.toml:211`).

## Code

| What | Where |
|---|---|
| Entry | `supabase/functions/follow-up/index.ts:46` |
| Batch size 5 per call (no `?limit`) | `supabase/functions/follow-up/index.ts:32` |
| Quiet period, 7 days | `supabase/functions/follow-up/index.ts:34` |
| Kill switch: unreadable is 503, off is 200 `skipped_disabled` | `supabase/functions/follow-up/index.ts:96` |
| Already-nudged exclusion, read before the queue | `supabase/functions/follow-up/index.ts:115` |
| Queue: `applied`, `applied_at <= cutoff`, oldest first | `supabase/functions/follow-up/index.ts:129` |
| Gemini call, returns a draft or a reason | `supabase/functions/_shared/follow-up/nudge.ts:35` |
| Row validation and insert columns | `supabase/functions/_shared/follow-up/nudge-row.ts` (`readNudgeSource`, `toNudgeInsert`) |
| Honest final status: `failed` only when there was work and none landed | `supabase/functions/follow-up/index.ts:195` |

Stale comment: `supabase/functions/follow-up/index.ts:26` still says "Gemini with template fallback".
The header at `:3-5` and `nudge.ts` are right: there is no fallback.

## Database

- Reads `applications` (status `applied`) joined to `jobs (title, company_name)`.
- Reads and inserts `follow_up_nudges` (table from
  `supabase/migrations/20260918213000_phase3_tables_and_gap_fixes.sql`).
- Writes `agent_runs` as agent `follow_up` (enum value from
  `supabase/migrations/20261004210000_agent_names_and_cover_letter.sql`). A failed telemetry write is
  logged and never blocks drafting.
- Takes no status edge.

## Secrets (names only)

App-user secrets and Gemini secrets (see README).

## Teja rulings

- 2026-10-24, standing: "automate, don't hand-dispatch". This is why `satellites.yml` exists
  (`.github/workflows/satellites.yml:4-6`).

## Live checks

```sql
select started_at, status, rows_in, rows_out, error_count, error_detail
  from public.agent_runs where agent = 'follow_up' order by started_at desc limit 5;
select count(*) from public.follow_up_nudges;
```

```bash
gh run list --workflow=satellites.yml --limit 5
gh variable list   # is APPLYY_SATELLITES_LIVE set to true?
node --test "supabase/functions/_shared/follow-up/*.test.ts"
```

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| Caller is not the app user | 401/403 before any password grant | `supabase/functions/follow-up/index.ts:54` |
| App-user sign-in fails | 503 `database_unavailable` | `supabase/functions/follow-up/index.ts:55-58` |
| `agent_runs` insert fails | Logged; drafting still runs without telemetry | `supabase/functions/follow-up/index.ts:82` |
| Kill switch unreadable / off | 503 `kill_switch_read_failed` / 200 `skipped_disabled` | `supabase/functions/follow-up/index.ts:98-110` |
| `follow_up_nudges` or `applications` read fails | 503, run closed `failed`; never read as "nothing to do" | `supabase/functions/follow-up/index.ts:117-121`, `:142-146` |
| Row missing its job or id | Reported as `incomplete_application_row`; nothing written | `supabase/functions/follow-up/index.ts:159-163` |
| Gemini 429/5xx/timeout | Retried inside the shared client (other keys, backoff, optional fallback model). A final failure becomes a reason code; the row stores nothing and is retried next run. | `supabase/functions/_shared/gemini/client.ts:6-19`, `:216`; `supabase/functions/_shared/follow-up/nudge.ts:42-47` |
| Gemini reply is not the nudge shape | `reply_not_a_nudge`; nothing stored | `supabase/functions/_shared/follow-up/nudge.ts:50-52` |
| Gemini call throws | `gemini_threw: ...`; nothing stored | `supabase/functions/_shared/follow-up/nudge.ts:55-59` |
| Insert fails | Counted in `failures`, not only logged | `supabase/functions/follow-up/index.ts:183-185` |
| Duplicate run or request | Rows that already have a nudge are excluded up front. Overlapping scheduled runs are prevented only by the workflow's concurrency group. **Not handled** in the database: `follow_up_nudges.application_id` has a plain index, no unique constraint, so two concurrent manual calls could draft the same row twice. | `supabase/functions/follow-up/index.ts:115`, `:138`; `.github/workflows/satellites.yml:31-35`; `supabase/migrations/20261004200000_fix_phase3_regressions.sql:427-428` |
