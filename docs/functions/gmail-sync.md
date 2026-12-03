# `gmail-sync`: the dashboard's "sync now" proxy to the Gmail Apps Script

_Checked against code at 515985a1 (2026-12-03). Live copy last deployed 2026-11-05 17:33Z._

## What it does

The Emails page asks for a Gmail sync now. This function checks the caller is the app user, then POSTs
to the Apps Script Web App with the sync secret in the body. The script then runs its normal ingest,
which posts to [`email-tracker-intake`](email-tracker-intake.md). The secret never reaches the browser.

The Apps Script enforces the real cooldown: at most one on-demand run per 60 seconds. This function
writes nothing and changes no status.

Shared rules (app-user sign-in, caller check before the password grant) are in
[README.md](README.md#1-rules-every-function-follows). The whole feature is in
[../product/features/tracking-and-email.md](../product/features/tracking-and-email.md).

## Caller

- Web: `apps/web/src/features/emails/emailSync.ts:113` (`invokeEdge(client, 'gmail-sync', { body: {} })`).
- Gateway: `verify_jwt = true` (`supabase/config.toml:285`). The Apps Script is called BY this function,
  so nothing needs the gateway off.

Contract: `POST`, user JWT. Reply `{ ok, cooldown?, details?, error? }`.

## Code

| What | Where |
|---|---|
| Entry | `supabase/functions/gmail-sync/index.ts:33` |
| Caller refused before sign-in (W15) | `supabase/functions/gmail-sync/index.ts:43` |
| Config gate: URL or secret unset is 503 `gmail sync not configured` | `supabase/functions/gmail-sync/respond.ts:65` |
| Upstream request: secret in a JSON POST body, URL untouched | `supabase/functions/gmail-sync/respond.ts:42` |
| 30 s timeout on the upstream fetch | `supabase/functions/gmail-sync/index.ts:81` |
| Reply shaping: non-200 or non-JSON is 502; body rebuilt from known fields; withheld if it contains the secret | `supabase/functions/gmail-sync/respond.ts:80` |

## Database

Signs in as the app user only to verify the caller. Reads and writes no table.

## Secrets (names only)

- App-user secrets (see README).
- `APPLYY_GMAIL_SYNC_URL` (`supabase/functions/gmail-sync/index.ts:60`): the Web App `/exec` URL.
- `APPLYY_GMAIL_SYNC_SECRET` (`supabase/functions/gmail-sync/respond.ts:34`). The same value lives in
  the Apps Script property `APPLYY_SYNC_SECRET`. It is separate from the intake secret (W16, 2026-11-02),
  so one leak no longer opens three entry points.

## Teja rulings

- 2026-10-23: hourly background run plus on-demand sync from the dashboard, at most once a minute. The
  secret left the browser (it used to be compiled into a `VITE_` env var).

## Live checks

```bash
# The two secrets are Supabase secrets, not GitHub ones. Lists names and digests, never values.
env -u SUPABASE_ACCESS_TOKEN supabase secrets list --project-ref xynqxekcqizwhtskzqrq   # names + digests only
node --test "supabase/functions/gmail-sync/*.test.ts"
```

```sql
-- A sync that worked lands as a tracker run a few seconds later.
select started_at, status, rows_in, rows_out from public.agent_runs
 where agent = 'tracker' order by started_at desc limit 5;
```

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| Wrong method | 405 | `supabase/functions/gmail-sync/index.ts:37` |
| Caller is not the app user | 401/403 before any password grant | `supabase/functions/gmail-sync/index.ts:43` |
| App-user sign-in fails | 500 `storage unavailable`; reason only in the log | `supabase/functions/gmail-sync/index.ts:45-48` |
| `APPLYY_GMAIL_SYNC_URL` or `APPLYY_GMAIL_SYNC_SECRET` unset or blank | 503 `gmail sync not configured` | `supabase/functions/gmail-sync/respond.ts:67-68` |
| Apps Script hangs | 30 s abort; 502 `upstream sync failed`; only the error name is logged | `supabase/functions/gmail-sync/index.ts:81`, `:86-93` |
| Google or the script answers non-200 (403 login wall, 429 quota, 5xx) | 502 `upstream sync failed`. No retry. | `supabase/functions/gmail-sync/respond.ts:83-84` |
| Upstream body is HTML or not JSON | 502 `upstream sync failed` | `supabase/functions/gmail-sync/respond.ts:88-91` |
| JSON without a boolean `ok` | 502 `upstream sync failed` | `supabase/functions/gmail-sync/respond.ts:94-96` |
| Upstream reply contains the secret | Body withheld: 502 `upstream response withheld` | `supabase/functions/gmail-sync/respond.ts:113-114` |
| Duplicate request (page reopened, double click) | Not deduplicated in the function. The Apps Script refuses a second on-demand run inside 60 s and answers with `cooldown: true`, which is passed through. | `supabase/functions/_shared/apps-script/email-tracker.gs:756`; `supabase/functions/gmail-sync/respond.ts:104` |
