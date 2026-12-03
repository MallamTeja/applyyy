# normalizer (edge function)

Written 2026-12-03 against origin/main `515985a1`. Product view: [Job discovery](../product/features/job-discovery.md)
and [Screening](../product/features/screening.md). Next stage: [screener](screener.md).

## What it does

Takes `applications` sitting at `discovered`, computes each job's canonical SHA-256 fingerprint
(company + title + location), and decides one thing per row: is this posting new to the user?
New rows move to `deduped` (the screener's queue). A row whose fingerprint already belongs to another
`jobs` row of the same user, or to an earlier row in the same batch, moves to `dropped_duplicate`.
It makes no LLM call and no outside HTTP call; it only talks to Postgres.

Most scouted rows never reach it: the scouts screen on insert and create the row at `passed_filters`
or `dropped_filter` directly (see [scout-ats](scout-ats.md)). Rows land at `discovered` only from the
scouts' unscreened fallback (screen context failed to load) and from [scout-web](scout-web.md).

**Deploy state:** live function last updated 2026-11-05 (`updated_at` via MCP `list_edge_functions`).
No normalizer code changed in the 2026-11-23..12-02 window.

## Where the code lives

| What | Where |
|---|---|
| Entry point (`Deno.serve`) | `supabase/functions/normalizer/index.ts:76` |
| Batch size: default 50, max 200 | `supabase/functions/normalizer/index.ts:29`, `:31` |
| Caller check, then RLS sign-in (`verify_jwt=false`, so the check is in code) | `supabase/functions/normalizer/index.ts:82` |
| `?application_id=` refused when not a UUID (400, before any run row) | `supabase/functions/normalizer/index.ts:109` |
| Kill switch (anything but "enabled" halts) | `supabase/functions/normalizer/index.ts:139`, `supabase/functions/_shared/db/gates.ts:173` |
| Queue read: `status = 'discovered'`, `jobs!inner` | `supabase/functions/normalizer/index.ts:169` |
| Batch planner (pure) | `supabase/functions/_shared/normalize/normalize-batch.ts:92` |
| In-batch duplicate check (per user + fingerprint) | `supabase/functions/_shared/normalize/normalize-batch.ts:117` |
| Existing-job lookup (closed result: none / found / failed) | `supabase/functions/_shared/normalize/existing-job-lookup.ts:31` |
| Fingerprint (SHA-256 of the canonical key) | `supabase/functions/_shared/normalize/fingerprint.ts:112`, `:149` |
| Fingerprint patch on `jobs` when the stored one differs | `supabase/functions/normalizer/index.ts:318` |
| Status moves via RPC | `supabase/functions/normalizer/index.ts:336` (`deduped`), `:364` (`dropped_duplicate`) |
| Honest final run status | `supabase/functions/normalizer/index.ts:407` |

## DB

- Reads `applications` (+ embedded `jobs`), `jobs` (duplicate lookup by `user_id` + `fingerprint`),
  `system_settings` (kill switch).
- Writes `jobs.fingerprint` (patch only), `agent_runs` (one row per run, agent `normalizer`).
- RPC `advance_application_status` with `p_agent = 'normalizer'`. Event detail carries
  `reason` (`fingerprint_computed` or `duplicate_fingerprint`), `canonical_fingerprint`, and
  `duplicate_of_job_id` for a duplicate.
- Status edges it takes (seeded in `supabase/migrations/20260909234900_status_transition_guard.sql:101-103`):
  `discovered -> deduped`, `discovered -> dropped_duplicate`. (`discovered -> failed` is also allowed
  for the normalizer, but this code never writes it.)

## Config and secrets (names only)

- `system_settings` kill switch (read through `readKillSwitch`).
- The app-user sign-in env vars used by `createAuthorizedAppUserClient`
  (`supabase/functions/_shared/db/client.ts`). No Gemini key, no agent-key header logic of its own.

## Teja rulings that shape it

- None specific to the normalizer. The rule that every status write goes through
  `advance_application_status()` (repo CLAUDE.md section 7) is why it uses the RPC.

## Who calls it

- Web: the operator pipeline runner, step `normalizer` (`apps/web/src/data/pipelineRunner.ts:23`).
- GitHub Actions: `.github/workflows/prescreen-drain.yml` (manual `workflow_dispatch` only), which pages
  the normalizer at `limit=200`, then the screener.

## How to check it live

```sql
-- Rows waiting for it, and what it produced.
select status, count(*) from applications where status in ('discovered','deduped','dropped_duplicate') group by 1;
-- Its edges, read live (never assume them).
select * from application_status_transitions where from_status = 'discovered';
-- Recent runs.
select started_at, status, rows_in, rows_out, error_count, error_detail
from agent_runs where agent = 'normalizer' order by started_at desc limit 10;
```

Tests: `node --test "supabase/functions/_shared/normalize/*.test.ts"` from the repo root
(report `tests` and `fail` together; `tests 0` means the glob matched nothing).

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| No or invalid caller token | 401/403 before any read, write or sign-in | `supabase/functions/normalizer/index.ts:84` |
| Env or sign-in failure | 503 `database_unavailable`; reason only in the log | `supabase/functions/normalizer/index.ts:89` |
| Malformed `application_id` | 400 `invalid_application_id`, no run row | `supabase/functions/normalizer/index.ts:109` |
| `limit` missing, non-integer or < 1 | default 50; above 200 is clamped | `supabase/functions/normalizer/index.ts:65-71` |
| Kill switch unreadable | run `failed`, HTTP 503 `kill_switch_read_failed` | `supabase/functions/normalizer/index.ts:143`, `:163` |
| Kill switch off or no settings row | run `skipped_disabled`, HTTP 200 | `supabase/functions/normalizer/index.ts:153`, `:165` |
| Queue query error | run `failed`, HTTP 500 with the DB message | `supabase/functions/normalizer/index.ts:195`, `:217` |
| Application whose `jobs` row is missing | not returned at all (`jobs!inner`), so it stays at `discovered` with no error. Not handled beyond that. | `supabase/functions/normalizer/index.ts:177` |
| Duplicate lookup errors, or answers without a rows array, or a row without an id | fail closed: no move, row stays `discovered`, counted as an error | `supabase/functions/_shared/normalize/existing-job-lookup.ts:47`, `:49`, `:55`; `supabase/functions/normalizer/index.ts:392` |
| Two rows with one fingerprint in the same batch | second becomes `dropped_duplicate` pointing at the first | `supabase/functions/_shared/normalize/normalize-batch.ts:122` |
| Fingerprint patch fails | logged only; the row still advances to `deduped` | `supabase/functions/normalizer/index.ts:329` |
| Status RPC refused (guard 42501, wrong edge) | logged, counted in `error_count`; row stays where it was | `supabase/functions/normalizer/index.ts:353`, `:383` |
| Every row errored | run stamped `failed`, not `succeeded`; mixed results stay `succeeded` with `error_count` | `supabase/functions/normalizer/index.ts:407` |
| Queue order | no `.order()` on the read, so which rows a page takes is unspecified. Not handled. | `supabase/functions/normalizer/index.ts:187-192` |
| Two runs at once | no lock. Both may plan the same row; the second `advance_application_status` meets a row no longer at `discovered`, the guard refuses it, and it is counted as an error. | `supabase/functions/normalizer/index.ts:336`, edges as above |
| Upstream 403/429/5xx | not applicable: no outside HTTP call | `supabase/functions/normalizer/index.ts:11-26` (imports) |
| Uncaught throw | answered by the shared boundary with CORS headers | `supabase/functions/normalizer/index.ts:76` (`withErrorBoundary`) |
