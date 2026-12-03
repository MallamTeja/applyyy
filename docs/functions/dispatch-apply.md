# `dispatch-apply`: start the kit builder and the applier after an approve

_Checked against code at 515985a1 (2026-12-03). Live copy last deployed 2026-11-08 11:18Z._

## What it does

When Teja approves a job, the web app calls this function once. It starts two GitHub workflows:

- `apply-kit.yml` on **every** approve. A kit never submits and writes no status.
- `apply.yml` as a live drain of the approved queue, **only** when `system_settings.auto_apply_on_approve`
  is exactly `true`. A missing row or column reads as off.

A body of exactly `{"kit_only": true}` starts only the kit sweep. The web sends it after an answer is
saved in Manual apply or the Answer bank. That path never reads the switch and never starts `apply.yml`.

The function changes no application status. Shared rules (app-user sign-in, caller check before the
password grant, agent key header, kill switch) are in [README.md](README.md#1-rules-every-function-follows).

## Callers

| Caller | Where |
|---|---|
| Approval page, after an approve moves at least one row | `apps/web/src/features/approval/dispatchApply.ts:38` |
| Answer save (kit only) | `apps/web/src/features/settings/answerBankStore.ts:711` |

Gateway: `verify_jwt = true` (`supabase/config.toml:266`). The anon key is a signed JWT and passes the
gateway, so the real gate is the in-function caller check.

## Code

| What | Where |
|---|---|
| Entry; plugs the real sign-in, secret and `fetch` into the handler | `supabase/functions/dispatch-apply/index.ts:16` |
| The handler: every decision, node-testable | `supabase/functions/dispatch-apply/handler.ts:77` |
| Kit-only body check (closed: only a JSON object with `kit_only === true`) | `supabase/functions/dispatch-apply/handler.ts:168` |
| Switch read (`auto_apply_on_approve`) | `supabase/functions/dispatch-apply/handler.ts:119` |
| Approved-and-still-live count (`jobs.disappeared_at is null`) | `supabase/functions/dispatch-apply/handler.ts:128` |
| Kit dispatch on every approve | `supabase/functions/dispatch-apply/handler.ts:151` |
| Live drain dispatch, inputs `dry_run: "false"`, `drain_approved: "true"` | `supabase/functions/dispatch-apply/handler.ts:158` |
| One GitHub call, 15 s timeout, never echoes the token | `supabase/functions/dispatch-apply/handler.ts:187` |
| Pinned dispatch URLs | `supabase/functions/dispatch-apply/handler.ts:44`, `:47` |

Order of gates, each answering without touching GitHub:

1. Caller is not the app user: 401/403, before any sign-in.
2. Kit-only body: needs the token, dispatches `apply-kit.yml`, returns `reason: "answer_saved"`.
3. Switch unreadable: 503 `settings_unreadable`. Never guessed.
4. Count unreadable or not a non-negative integer: 503 `count_unreadable`.
5. No approved live row: 200 `dispatched: false, reason: "nothing_approved"`.
6. Token missing or blank: 503 `dispatch_token_missing`.
7. Kit dispatched. Switch off: 200 `reason: "auto_apply_off", kit_dispatched: true`.
8. Switch on: drain dispatched, 200 `dispatched: true, approved: <count>`.

A GitHub refusal or network failure is a 502 naming the workflow, for example
`github_refused: HTTP 404 (apply.yml)`.

## Database

- Reads `system_settings.auto_apply_on_approve` (column added by
  `supabase/migrations/20261105140000_auto_apply_on_approve.sql`, default `false`).
- Reads a head count of `applications` at `approved` joined to `jobs`.
- Writes nothing. Takes no status edge.

## Workflows it starts

- `apply-kit.yml`: builds kits for every due row. Its concurrency group folds a burst of approves into
  one running plus one pending run.
- `apply.yml` with `drain_approved=true`: a drain run sets `APPLY_MAX_SUBMITS=25`
  (`.github/workflows/apply.yml:206`). Scheduled and one-row runs keep the default cap of 3
  (`.github/workflows/apply.yml:227`).

## Secrets and settings (names only)

- App-user secrets (see README).
- `GITHUB_APPLY_DISPATCH_TOKEN` (`supabase/functions/dispatch-apply/handler.ts:50`): a fine-grained PAT
  for this one repo, Actions read and write.
- `system_settings.auto_apply_on_approve`.

## Teja rulings

- 2026-11-05 00:16 IST: "whenever i approve a job it need to be applied at that time, no daily job apply
  limits at all". Ruled 12:50 IST: build it behind an OFF switch he turns on only after one proven live
  submit (`handler.ts:3-5`).
- 2026-11-05 14:47 IST on kits: "they must run every time a job is in the queue" (`handler.ts:8`).
- 2026-10-24 16:20 IST, standing: "the kits need to generated automatically by system, dynamically not
  by you". Per-row work is triggered by the system, never by an agent loop.

## Live checks

```sql
-- Is auto-apply on?
select auto_apply_on_approve from public.system_settings;
-- What a dispatch would count
select count(*) from public.applications a join public.jobs j on j.id = a.job_id
 where a.status = 'approved' and j.disappeared_at is null;
```

```bash
gh run list --workflow=apply-kit.yml --limit 5
gh run list --workflow=apply.yml --limit 5
node --test "supabase/functions/dispatch-apply/*.test.ts"   # read tests + fail + cancelled together
```

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| Malformed body (not JSON, `"true"` as a string, an array, no body) | Treated as a normal approve, never as kit-only. A bad body cannot skip the approve gates. | `supabase/functions/dispatch-apply/handler.ts:168-182` |
| Caller is not the app user (no token, anon key, other user) | 401/403 before any password grant | `supabase/functions/dispatch-apply/handler.ts:83-85` |
| App-user sign-in fails (Supabase auth down, bad secret) | 503 `database_unavailable`; reason only in the log | `supabase/functions/dispatch-apply/handler.ts:87-91` |
| `system_settings` read fails | 503 `settings_unreadable`; never guessed on or off | `supabase/functions/dispatch-apply/handler.ts:121` |
| Approved count errors, or is not a non-negative integer | 503 `count_unreadable`; never read as zero | `supabase/functions/dispatch-apply/handler.ts:138-140` |
| `GITHUB_APPLY_DISPATCH_TOKEN` missing or blank | 503 `dispatch_token_missing` | `supabase/functions/dispatch-apply/handler.ts:106`, `:148` |
| GitHub slow | 15 s abort, then 502 `github_unreachable (<workflow>)` | `supabase/functions/dispatch-apply/handler.ts:53`, `:201-207` |
| GitHub 403/404/422/429/5xx | 502 `github_refused: HTTP <status> (<workflow>)`. No retry in the function. The token and GitHub's body are never echoed. | `supabase/functions/dispatch-apply/handler.ts:210` |
| Kit dispatch refused | The applier drain is not started on top of it | `supabase/functions/dispatch-apply/handler.ts:153` |
| Duplicate request (rapid approves, repeated answer saves) | Not deduplicated in the function: each call dispatches again. The workflows absorb it: `apply-kit.yml` has concurrency group `applyy-apply-kit`; `apply.yml` has group `applyy-applier`, which never cancels a running run. | `.github/workflows/apply-kit.yml:49-51`, `.github/workflows/apply.yml:61-65`; burst note at `handler.ts:109-110` |
