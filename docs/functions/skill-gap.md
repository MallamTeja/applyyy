# `skill-gap` edge function

_Written 2026-12-03 against origin/main `515985a1`. Code wins over this page._

## What it does

A daily batch agent with no AI. It reads the job descriptions of applications at `scored` or `applied`, extracts the
skills they ask for, and counts the ones the newest master profile lacks. The counts go to `skill_gap_reports`, which
the Skill gap page reads. It never changes an application's status and never writes the master.

## Where the code lives

| What | Where (snapshot `515985a1`) |
|---|---|
| HTTP entry | `supabase/functions/skill-gap/index.ts:18` |
| Handler | `supabase/functions/skill-gap/handler.ts:64` |
| Scan cap `APPLICATION_SCAN_LIMIT = 200` | `supabase/functions/skill-gap/handler.ts:36` |
| Newest master read | `supabase/functions/skill-gap/handler.ts:136-146` |
| Applications read (`scored`, `applied`) | `supabase/functions/skill-gap/handler.ts:160-168` |
| Skill extraction and gap count | `supabase/functions/_shared/analytics/skill-extractor.ts`, `supabase/functions/_shared/analytics/skill-gap.ts` |
| Upsert | `supabase/functions/skill-gap/handler.ts:208-213` |
| Web reader | `apps/web/src/features/analytics/SkillGapPage.tsx:87` |

Request: `POST /functions/v1/skill-gap`, empty body, the caller's JWT. Caller: `.github/workflows/satellites.yml`
(daily; scheduled runs only when repo variable `APPLYY_SATELLITES_LIVE` is `true`).

## DB

- **Reads:** `master_profiles` (newest `version`, not a pin), `applications` + `jobs(description_raw)`, `system_settings`.
- **Writes:** `skill_gap_reports`, upsert on `user_id, skill_name` (table: `20260918213000_phase3_tables_and_gap_fixes.sql:120`,
  RLS: `20261004200000_fix_phase3_regressions.sql:396`); `agent_runs` (agent `skill_gap`).
- **No status edges, no RPC.**

## Config (names only)

Env: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APPLYY_APP_USER_EMAIL`, `APPLYY_APP_USER_PASSWORD`, `APPLYY_AGENT_KEY`.
`system_settings.system_enabled`. Repo variable `APPLYY_SATELLITES_LIVE`. No Gemini.

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| Kill switch unreadable / off | 503 `settings_unreadable` / 200 `skipped_disabled` | `handler.ts:127`, `:130` |
| No master profile | 409 `no_master_profile` | `handler.ts:154` |
| Applications read fails | Throws; run `failed`, 500 `skill_gap_failed` | `handler.ts:170`, `:230` |
| Job with no description | Skipped | `handler.ts:179` |
| Upsert fails | Throws; 500, nothing partial reported as success | `handler.ts:215` |
| More than 200 matching applications | Only 200 are scanned; which 200 is not ordered | `handler.ts:36`, `:168` |
| Duplicate run | Upsert on `user_id, skill_name` overwrites counts; no duplicate rows | `handler.ts:213` |
| A skill Teja has since added to the master | Not handled: the function only upserts, never deletes, so the old row stays until overwritten | `handler.ts:208-213` (no delete in the file) |
| Upstream 429/5xx | Not applicable: no external call | — |

## How to check it live

```sql
select skill_name, demand_count, last_seen_at, updated_at from skill_gap_reports order by demand_count desc limit 20;
select started_at, status, rows_in, rows_out, error_detail from agent_runs where agent = 'skill_gap' order by started_at desc limit 5;
```
