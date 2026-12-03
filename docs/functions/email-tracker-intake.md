# `email-tracker-intake`: the Gmail webhook that keeps application status true

_Checked against code at 515985a1 (2026-12-03). Live copy last deployed 2026-11-23 14:48Z, after
170bd0e5 (quoted-rejection fix) landed._

## What it does

The Gmail Apps Script posts batches of job mail here. For each message the function classifies it
(rules, no LLM), matches it to at most one application, stores it in `email_events` (deduplicated), and
then moves an application status only when the email proves the change and the kill switch is on.

Two kinds of move:

- **Receipt confirm** (`applying -> applied`): a DKIM/SPF-verified Greenhouse receipt for exactly one
  row. Done inside the batch, because it needs wire-only fields that `email_events` does not store.
- **Outcome moves** (screening, assessment, interview, offer, rejection): done by the replay sweep on
  every call, including the empty-batch heartbeat. A move skipped once (switch off, refused edge) is
  retried next run.

The feature end to end (Apps Script, Emails page, Add to Applied) is in
[../product/features/tracking-and-email.md](../product/features/tracking-and-email.md). Shared rules
(app-user sign-in, `x-applyy-agent-key` header, kill switch) are in
[README.md](README.md#1-rules-every-function-follows).

## Caller

- Only the Apps Script `supabase/functions/_shared/apps-script/email-tracker.gs` (hourly trigger, and on
  demand through [`gmail-sync`](gmail-sync.md)). Every run posts, even with no mail: an empty batch is
  the heartbeat.
- Gateway: `verify_jwt = false` (`supabase/config.toml:149`). Apps Script cannot mint a Supabase JWT, so
  the header `X-Applyy-Intake-Secret` is the control.

Status codes to the script: 202 processed (the script labels threads only after 202); 400 malformed;
401 bad secret; 405 wrong method; 413 too large; 500 server fault (the script retries next run; dedup
keeps the retry safe).

## Code

| What | Where |
|---|---|
| Entry | `supabase/functions/email-tracker-intake/index.ts:116` |
| Secret check (constant-time) | `supabase/functions/_shared/intake/auth.ts:73`, called at `index.ts:133` |
| Wire contract (1 MiB body, 50 messages, 4096-char snippet) | `supabase/functions/_shared/intake/email-contract.ts:30-43`, validator `:261` |
| Owner address (`APPLYY_APP_USER_EMAIL`), used for owner-sent mail and the receipt `To` check | `supabase/functions/email-tracker-intake/index.ts:113` |
| Classify one message | `supabase/functions/email-tracker-intake/decide.ts:127` |
| Mail Teja sent himself stays `unclassified` with signal `owner_sent` | `supabase/functions/email-tracker-intake/decide.ts:134` |
| Confidence gate: 0.8 for terminal moves, 0.7 for others | `supabase/functions/email-tracker-intake/decide.ts:176`, `:181` |
| Class to target status | `supabase/functions/email-tracker-intake/decide.ts:197` |
| One move decision (match-only rows never move; graph check; confidence gate) | `supabase/functions/email-tracker-intake/decide.ts:238` |
| Matcher: one application id or null (null = none or ambiguous) | `supabase/functions/email-tracker-intake/decide.ts:351` |
| Tracked statuses first, match-only second | `supabase/functions/email-tracker-intake/decide.ts:493`, `:499`, `:510` |
| Kill switch verdict: only a readable `true` permits a move | `supabase/functions/email-tracker-intake/decide.ts:530` |
| Stored row builder; blanks unclassified + unmatched rows, keeps ATS subjects | `supabase/functions/email-tracker-intake/decide.ts:545`, `:559-564` |
| Upsert into `email_events`, `onConflict: user_id,provider_message_id` | `supabase/functions/email-tracker-intake/index.ts:416` |
| Receipt rules: vendor domains, confirmable status | `supabase/functions/email-tracker-intake/decide.ts:472`, `:477` |
| Sender verification from Gmail's top `Authentication-Results` | `supabase/functions/email-tracker-intake/decide.ts:774` |
| Receipt confirm decision | `supabase/functions/email-tracker-intake/decide.ts:838`, used at `index.ts:491` |
| Receipt move RPC with `p_expected_updated_at` | `supabase/functions/email-tracker-intake/index.ts:520` |
| Replay sweep (owed outcome moves, re-match of unmatched mail) | `supabase/functions/email-tracker-intake/replay.ts:199`, RPC at `:354` |
| Which stored emails are owed (stale ones are never replayed) | `supabase/functions/email-tracker-intake/decide.ts:666` |
| Quoted reply history cut before classifying (bug 16, 170bd0e5) | `supabase/functions/_shared/email/parser.ts:393` |

## Database

- `email_events`: upsert, one row per Gmail message (table from
  `supabase/migrations/20260909234800_supporting_tables.sql`; class `job_alert` added by
  `20261105124500_email_class_job_alert.sql`).
- `applications` (+ `jobs`): read the match pool. `application_events`: read when a row last entered
  `applying`.
- `system_settings.system_enabled`: the kill switch. Unreadable means off. Emails are stored either way.
- `agent_runs`: one row per call as agent `tracker`. Refused moves raise `error_count`, so Health stops
  showing green; the batch still gets 202.
- RPC `advance_application_status` with `p_agent = 'tracker'`.

Status edges the tracker may take (read them live; the list below is where they come from):

| From | To | Migration |
|---|---|---|
| `applying` | `applied` (verified receipt only) | `20261009235000_tracker_confirms_applied.sql` |
| `applied` | `employer_screening`, `oa_pending`, `interview`, `rejected` | `20260909234900_status_transition_guard.sql` |
| `employer_screening` | `oa_pending`, `interview`, `rejected` | `20260909234900_status_transition_guard.sql` |
| `oa_pending` | `interview`, `rejected` | `20260909234900_status_transition_guard.sql` |
| `interview` | `oa_pending`, `offer`, `rejected` | `20260909234900_status_transition_guard.sql` |

Not tracker edges: `needs_verification -> applied` is human-only, deliberately
(`20261009235000_tracker_confirms_applied.sql:39`). `interview -> applied` is a human-only correction for
a misread email (`20261112160000_interview_applied_human_correction.sql`).

## Secrets (names only)

- `EMAIL_INTAKE_SHARED_SECRET` (`supabase/functions/_shared/intake/auth.ts:20`). Same value as the Apps
  Script property `APPLYY_INTAKE_SECRET`.
- App-user secrets and `APPLYY_AGENT_KEY` (see README). The intake signs in as the app user with
  `createAppUserClient`, which sends the `x-applyy-agent-key` header, so `advance_application_status`
  accepts `tracker` as a machine agent.

## Teja rulings

- 2026-10-09 23:24 IST: a verified Greenhouse receipt may mark an application `applied` with no human
  check.
- 2026-10-23 10:44 IST: narrowed to `applying -> applied` only. `needs_verification` stays human-only,
  because greenhouse.io signs real receipts for all its tenants.
- 2026-10-23: a receipt moves nothing by class alone (`decide.ts:217-220`).
- 2026-11-04 20:35 IST: "Keep subjects from ATS senders" (`decide.ts:560`).
- 2026-11-05 12:31 IST: capture all job mail, alerts included, as `job_alert`.
- 2026-10-24 13:08 IST: one email everywhere: the single portal email (secret `APPLYY_APP_USER_EMAIL`). It is the
  app login and the Gmail account the tracker watches; `To` is checked against it at `decide.ts:911` (owner read at `index.ts:113`).

## Live checks

```sql
select started_at, status, rows_in, rows_out, error_count, error_detail
  from public.agent_runs where agent = 'tracker' order by started_at desc limit 10;
select max(received_at) from public.email_events;
select * from public.application_status_transitions where 'tracker' = any(allowed_agents);
```

```bash
node --test "supabase/functions/email-tracker-intake/*.test.ts"
node --test "supabase/functions/_shared/email/*.test.ts" "supabase/functions/_shared/intake/*.test.ts"
```

## Edge cases and failure modes

What the function answers, and what the Apps Script does with that answer:

| Case | What happens | Where |
|---|---|---|
| Wrong method | 405; the script treats it as permanent and stops this run | `supabase/functions/email-tracker-intake/index.ts:119-122`; `supabase/functions/_shared/apps-script/email-tracker.gs:548` |
| `EMAIL_INTAKE_SHARED_SECRET` unset | 500, "server misconfigured". Never "allow". | `supabase/functions/_shared/intake/auth.ts:78-79` |
| Header absent or wrong | 401, same body for both; the script stops this run and leaves the mail unlabelled | `supabase/functions/_shared/intake/auth.ts:84-85`; `email-tracker.gs:479` |
| Body unreadable | 400 | `supabase/functions/email-tracker-intake/index.ts:163` |
| Body over 1 MiB, or over 50 messages | 413; the script halves the chunk and retries the same messages. A single message still too large is skipped and logged. | `supabase/functions/_shared/intake/email-contract.ts:265`, `:301-302`; `email-tracker.gs:457-463` |
| Body not JSON, not an object, no `batch_id`, bad `sent_at` | 400 for the whole batch | `supabase/functions/_shared/intake/email-contract.ts:273-290` |
| One malformed message (no id, no `from`, bad `received_at`) | Only that message is rejected and listed in `rejected_detail`; the rest is processed (202) | `supabase/functions/_shared/intake/email-contract.ts:201-224` |
| `APPLYY_APP_USER_EMAIL` or password unset, or sign-in fails | 500 `storage unavailable`, even for a heartbeat; the script retries next run | `supabase/functions/_shared/db/client.ts:111-112`; `supabase/functions/email-tracker-intake/index.ts:202-206` |
| `agent_runs` open fails | Logged; the batch still runs | `supabase/functions/email-tracker-intake/index.ts:218` |
| Kill switch read fails or throws | Read as off: emails stored, no moves | `supabase/functions/email-tracker-intake/index.ts:259-263`; `decide.ts:530-532` |
| `applications` or `application_events` read fails | 500 for the batch, so nothing is stored unmatched and labelled | `supabase/functions/email-tracker-intake/index.ts:310`, `:325`, `:383`, `:398` |
| `email_events` upsert fails | 500; no move has run, so the retry is clean | `supabase/functions/email-tracker-intake/index.ts:432` |
| Supabase 429/5xx on any read above | Same as the read failure on that row: a 500. The script treats 429 and 5xx as transient: no label, retried by the next run's search window. | `email-tracker.gs:483-488`, `:555` |
| Timeout | **Not handled in the function**: no abort or deadline in `index.ts` or `replay.ts`. If the platform ends the call, the script sees a network error, treats it as transient, and the next run re-sends the batch. | `email-tracker.gs:483-488` (script side only) |
| Duplicate batch (re-sent after a 5xx or timeout) | Upsert with `ignoreDuplicates`; only newly inserted messages are considered for a receipt confirm | `supabase/functions/email-tracker-intake/index.ts:416-420` |
| Duplicate message inside one batch | The second copy is rejected as `duplicate message_id within the same batch` | `supabase/functions/_shared/intake/email-contract.ts:322-326` |
| Row changed between read and receipt confirm | Refused by `p_expected_updated_at`; a row without a stamp is skipped | `supabase/functions/email-tracker-intake/index.ts:518`, `:551` |
| A refused or failed move | Counted on the run (`error_count`); the batch still gets 202. Outcome moves retry next run; receipts are not replayed. | `supabase/functions/email-tracker-intake/replay.ts:383`, `:393-395`; `index.ts:582-590` |
| More than 200 owed outcome emails | Older ones are not considered this run; an error says the window is full | `supabase/functions/email-tracker-intake/replay.ts:335` |
| Owner address unknown | Receipts never confirm (`To` cannot be proven). The intake cannot sign in without it anyway. | `supabase/functions/email-tracker-intake/decide.ts:913`, `:126` |

## Known stale comments

`index.ts:22` ("retry on next 15-minute trigger cycle") and `index.ts:268` ("fires every 15 minutes")
predate the hourly trigger (2026-10-23). They change no behaviour.
