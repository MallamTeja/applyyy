# `referral`: draft a referral request for jobs Teja is about to approve

_Checked against code at 515985a1 (2026-12-03). Live copy last deployed 2026-11-21 05:51Z._

## What it does

Picks the oldest applications at `awaiting_approval` or `approved` that have no referral draft yet.
For each, it asks Gemini for a referral outreach message (who to ask, subject, body, delivery notes)
and stores it as a `note` event in `application_events`. It sends nothing and changes no status.

A Gemini failure or an off-schema reply stores nothing, and the next run retries the row. The template
fallback was removed on 2026-10-04: `application_events` is append-only, so a bad template would have
been permanent.

Shared rules (app-user sign-in, caller check, kill switch, Gemini client) are in
[README.md](README.md#1-rules-every-function-follows).

## Caller

- `.github/workflows/satellites.yml`, daily, as `referral?limit=5` (`.github/workflows/satellites.yml:78`).
  Scheduled runs need repo variable `APPLYY_SATELLITES_LIVE` = `true` (`satellites.yml:46`).
- The web page `apps/web/src/features/referral/ReferralOutreachPage.tsx` only reads the drafts from
  `application_events` (`detail->>action = 'referral_outreach_drafted'`). It does not call the function.
- Gateway: `verify_jwt = true` (`supabase/config.toml:230`).

## Code

| What | Where |
|---|---|
| Entry | `supabase/functions/referral/index.ts:133` |
| `?limit` default 10, max 25 | `supabase/functions/referral/index.ts:44`, `:48` |
| Kill switch: unreadable is 503, off is 200 `halted_by_kill_switch` | `supabase/functions/referral/index.ts:224` |
| Already-drafted exclusion (`note` events tagged `referral_outreach_drafted`) | `supabase/functions/referral/index.ts:251` |
| Eligible statuses, a closed tuple | `supabase/functions/referral/eligible-queue.ts:14` |
| Queue query, oldest `created_at` first | `supabase/functions/referral/eligible-queue.ts:22` |
| Master profile read: the highest `version`, not the version pinned on the row | `supabase/functions/referral/index.ts:302` |
| Reply shape check: four non-blank strings or null | `supabase/functions/referral/parse-reply.ts:22` |
| No fallback: null draft stores nothing | `supabase/functions/referral/index.ts:466` |
| Draft insert into `application_events` (`agent: null`, on purpose) | `supabase/functions/referral/index.ts:475` |

## Database

- Reads `applications` (`awaiting_approval`, `approved`) joined to `jobs`, and `master_profiles`.
- Inserts `application_events` rows with `event_type = 'note'` and `detail.action =
  'referral_outreach_drafted'`. `agent` stays null so a draft never depends on the agent enum migration.
- Writes `agent_runs` as agent `referral` (enum value from
  `supabase/migrations/20261004210000_agent_names_and_cover_letter.sql`).
- Takes no status edge.

## Secrets (names only)

App-user secrets and Gemini secrets (see README).

## Teja rulings

- 2026-11-02 ~20:50 IST: "Only awaiting_approval/approved" (`supabase/functions/referral/eligible-queue.ts:4`).
  A draft spends a Gemini call and a real contact's goodwill, so it waits until Teja has looked at the job.

## Live checks

```sql
select started_at, status, rows_in, rows_out, error_detail
  from public.agent_runs where agent = 'referral' order by started_at desc limit 5;
select count(*) from public.application_events
 where event_type = 'note' and detail->>'action' = 'referral_outreach_drafted';
```

```bash
gh run list --workflow=satellites.yml --limit 5
node --test "supabase/functions/referral/*.test.ts"
```

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| Caller is not the app user | 401/403 before any password grant | `supabase/functions/referral/index.ts:147` |
| Kill switch unreadable / off | 503 `kill_switch_read_failed` / 200 `halted_by_kill_switch` | `supabase/functions/referral/index.ts:226-239` |
| Drafted-list read fails | 500 `query_drafted_failed`; never read as "nothing drafted" | `supabase/functions/referral/index.ts:261` |
| Queue read fails | 500 `query_applications_failed` | `supabase/functions/referral/index.ts:271-273` |
| `master_profiles` read fails or finds no row | **Not handled as an error**: the read's `error` is never checked, and the prompt falls back to the generic skills text "full-stack development and system design". | `supabase/functions/referral/index.ts:302`, `:330` |
| Row with no joined job, or no company name | Counted as failed, skipped, nothing stored | `supabase/functions/referral/index.ts:364-370`, `:383-389` |
| Missing job title | Defaults to "Software Engineer" in the prompt | `supabase/functions/referral/index.ts:379` |
| Gemini 429/5xx/timeout | Retried inside the shared client; a final failure is a warning, nothing stored, retried next run | `supabase/functions/_shared/gemini/client.ts:6-19`; `supabase/functions/referral/index.ts:444-445` |
| Gemini reply off-schema (prose, `{}`, a blank field) | Warning; nothing stored | `supabase/functions/referral/parse-reply.ts:22-52`; `supabase/functions/referral/index.ts:450-451` |
| Gemini call throws | Warning; nothing stored | `supabase/functions/referral/index.ts:457-459` |
| Event insert fails | Warning per row | `supabase/functions/referral/index.ts:506-508` |
| Duplicate run or request | Rows with a `referral_outreach_drafted` note are excluded. Overlapping scheduled runs are prevented by the satellites concurrency group. **Not handled** in the database: two concurrent manual calls could both draft the same row (nothing makes the note unique). | `supabase/functions/referral/index.ts:251-259`; `.github/workflows/satellites.yml:31-35` |
