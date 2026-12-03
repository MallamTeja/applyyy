# scout-ats (edge function)

Current state from `origin/main` 515985a1 (2026-12-03). Line numbers point at that commit.

## What it does

Polls the company boards in `company_watchlist` through the ATS adapters (Greenhouse, Lever,
Ashby, Workday, iCIMS). It stores each posting once in `public.jobs`, screens it at insert, and
creates its `applications` row already at its verdict (`passed_filters` or `dropped_filter`).
It also retires dead postings (liveness). It has two modes:

- **Scan** (no `mode` parameter): the dashboard Scan button. Full poll, screen, insert, liveness.
- **Liveness sweep** (`?mode=liveness`): daily cron. Only checks whether queue and feed rows are
  still open. No inserts, no screener, no watchlist telemetry.

The scheduled board scout is NOT this function: it is the worker CLI `worker/src/cli/scout.ts`
(`.github/workflows/scout.yml`), which runs the same shared adapters, screener and liveness code.
See [Job discovery](../product/features/job-discovery.md).

## Where the code lives

| What | Where |
| --- | --- |
| Entry point (`Deno.serve`) | `supabase/functions/scout-ats/index.ts:574` |
| Header comment (stale: still says SmartRecruiters and "status `discovered`") | `supabase/functions/scout-ats/index.ts:1` |
| Board limit per run: default and ceiling (`?limit`) | `supabase/functions/scout-ats/index.ts:125`, `:127` |
| Run budget (wall-clock countdown from entry) | `supabase/functions/scout-ats/index.ts:131` |
| Mode parse; an unknown `mode` is refused with 400 | `supabase/functions/scout-ats/index.ts:590`, `liveness-mode.ts:27` |
| Caller auth before sign-in (`verify_jwt = false`) | `supabase/functions/scout-ats/index.ts:599` |
| Kill switch; `force=true` cannot bypass it | `supabase/functions/scout-ats/index.ts:655`, `gate.ts:13` |
| Watchlist read: enabled rows of supported providers, oldest `last_polled_at` first | `supabase/functions/scout-ats/index.ts:680` |
| Screener context, loaded once per run | `supabase/functions/scout-ats/index.ts:757` |
| Paced-board skip (Workday/iCIMS boards that cannot finish before the deadline) | `supabase/functions/scout-ats/index.ts:823`, `paced-budget.ts:45` |
| Read every page of a board, or fail | `supabase/functions/scout-ats/index.ts:852`, `_shared/ats/registry.ts:131` |
| Identity and emptied-board refusal, before any write | `supabase/functions/scout-ats/index.ts:879`, `_shared/ats/registry.ts:210`, `_shared/ats/identity.ts:112` |
| New Workday rows get their description from the detail endpoint | `supabase/functions/scout-ats/index.ts:994`, cap `_shared/scout/workday-detail.ts:45` |
| `jobs` insert (insert-only) and re-sighting refresh | `supabase/functions/scout-ats/index.ts:999`, `:1027` |
| Screen at insert ("THE SEAM") and the `discovered` fallback | `supabase/functions/scout-ats/index.ts:1068`, `:1092` |
| `applications` upsert (`ignoreDuplicates`) | `supabase/functions/scout-ats/index.ts:1094` |
| Watchlist success telemetry | `supabase/functions/scout-ats/index.ts:1121` |
| Backlog liveness (planner) | `supabase/functions/scout-ats/index.ts:1160`, `_shared/scout/liveness.ts:192` |
| Queue liveness (two proofs) | `supabase/functions/scout-ats/index.ts:233`, `_shared/scout/queue-liveness.ts:39` |
| Feed liveness (no-ATS rows) | `supabase/functions/scout-ats/index.ts:298`, `_shared/scout/feed-liveness.ts:51` |
| Robots "did not answer" = skip, not a failure | `supabase/functions/scout-ats/index.ts:1228` |
| Run close and HTTP answer | `supabase/functions/scout-ats/index.ts:1288`, `gate.ts:53` |
| Liveness sweep | `supabase/functions/scout-ats/index.ts:385` |
| Board fetch (robots policy `scouting`) | `supabase/functions/scout-ats/poll-fetch.ts:28` |
| Posting-page fetch for feed liveness (SSRF-guarded, robots-gated) | `supabase/functions/scout-ats/page-fetch.ts:110` |

Callers: the web Scan (`apps/web/src/data/discoveryService.ts:262`) and the daily sweep
(`.github/workflows/scout-ats-daily.yml`, cron `41 1 * * *` UTC).

## How one Scan runs

1. Auth, then an `agent_runs` row (`agent = 'scout_ats'`), then the kill switch
   (`system_settings.system_enabled`). Unreadable or false halts the run.
2. Read the due boards. Only providers in `supportedProviders()` (`_shared/ats/registry.ts:85`).
   SmartRecruiters is not in the registry, so an SR row is never selected.
3. Load the screener context once (`loadScreenContext`). If it fails, rows are still stored, at
   `discovered`, and the run answers non-2xx with `screener_not_run` (`gate.ts:53`).
4. Per board: read all pages through the robots-gated transport, refuse a board that names a
   different company or suddenly reads empty, store new jobs, refresh re-sighted ones
   (`first_seen_at` is write-once), screen, insert applications, write telemetry, then liveness.
5. Feed liveness once, after the boards.
6. Close the run: `failed` only when every attempted board failed. Skipped boards count as
   neither attempted nor failed.

**Screened on insert.** `planScreenedApplications` (`_shared/screen/screen-batch.ts:244`) gives
each new row its status: `passed_filters` (the "Ready to tailor" lane) or `dropped_filter` with a
`drop_reason`. The rules, their order and every drop-reason code are in
[screener](screener.md) and [Screening](../product/features/screening.md). Scouted rows stop at
`passed_filters`. Nothing auto-advances them (Teja, 2026-11-18 21:45 IST: "they don't need to
directly reach approval, they need to go to ready to tailor; only the jobs which I add through
the Add job link button need to go directly to the approval queue").

## DB

- Reads: `company_watchlist`, `system_settings`, `jobs`, plus the screener context tables (see
  [screener](screener.md)).
- Writes: `jobs` (insert, refresh, `disappeared_at`, `repost_count`), `applications` (insert
  only), `company_watchlist` (poll telemetry, `consecutive_failures`), `application_events`
  (`note` with `reason: posting_closed`), `agent_runs`.
- Status edges: none. It only INSERTS applications, at `passed_filters`, `dropped_filter`, or
  `discovered` (fallback). The insert guard admits exactly those three:
  `supabase/migrations/20260917130000_guard_application_status_on_insert.sql:87`.

## Robots

Every board page, Workday detail read and posting-endpoint check goes through `fetchBoard`
(`poll-fetch.ts:28`), which uses the shared transport with robots policy `scouting`
(`poll-fetch.ts:50`): a 401 `robots.txt` counts as no rules, a 403 or a real `Disallow` refuses.
A robots 429/5xx, a short Retry-After, or a policy C deferral throws `RobotsUnavailableError`:
the board is skipped this run, `company_watchlist` is not touched, so it sorts first next run.
Full rules: [Robots gate](../robots/robots-gate.md).

**Policy C (last-good robots.txt, S16) is not switched on in this function.** The store is
switched on per isolate by `setRobotsLastGoodStore`, and only `jd-refetch/index.ts:171` and the
worker `worker/src/cli/scout.ts:107` call it. `scout-ats/index.ts` never does, so here
`getRobotsLastGoodStore()` returns null and the gate behaves as before S16. The comments at
`_shared/http/transport.ts:43` and `_shared/robots/last-good-store.ts:133` say scout-ats sets
it; the code does not.

## Config and secrets (names only)

- `system_settings.system_enabled` (kill switch).
- Query parameters: `limit`, `board`, `mode`, `force` (read but has no effect, `index.ts:585`).
- `supabase/config.toml` `[functions.scout-ats]` `verify_jwt = false`; the function checks the
  caller itself (`createAuthorizedAppUserClient`).
- The sweep workflow signs in with the app-user secrets in GitHub Actions.

## Teja rulings that shape it

- 2026-11-01: "honor robots" for scouting; SmartRecruiters off; a 401 robots.txt is no rules
  for board reads only (`poll-fetch.ts:45`).
- 2026-11-10 (W10): "dont ever skip even though they are 1 mon 2 mont old". No age filter;
  liveness (is the posting still there) is not an age filter (`index.ts:755`).
- 2026-11-18 21:45 IST: scouted rows stop at Ready to tailor (quoted above).
- 2026-11-24 (S16, policy C): see the note in Robots above. Shipped in 515985a1, on main;
  deploy pending as of 2026-12-03.

## Edge cases and failure modes

All lines are in `supabase/functions/scout-ats/index.ts` unless named.

**Missing or malformed data**
- Unknown `mode`: refused with 400 before sign-in (`:593`).
- `?limit` not a positive integer (`""`, `2.5`, `abc`): falls back to the default, clamped to the ceiling (`:137`).
- Kill-switch row unreadable: run closed `failed`, HTTP 500 (`:636`). Missing row (`PGRST116`) reads as disabled (`:653`).
- Watchlist query error: run closed `failed`, HTTP 500 (`:694`). Empty watchlist: `succeeded` with zero counters (`:718`).
- Screener context fails to load: rows are stored at `discovered`, never as passes. The run answers non-2xx `screener_not_run` (`:769`, `gate.ts:53`).
- Board payload unparseable, page cap hit or cursor stalled: board `failed`, `failureMark` written (`:854`).
- Null response from the transport: thrown, not trusted (`:176`). A JSON board whose page is HTML fails in `response.json()` (`:181`).
- Board names a different company, or reads empty after having jobs: nothing written, board `failed` (`:879`, `:888`).
- Stored-jobs snapshot unreadable: liveness refuses ("no evidence"), the board still counts as ok (`:1146`).
- Liveness sweep: queue read error or a truncated read (exact count differs from rows) fails the run, HTTP 500 (`:406`, `:415`).

**Timeout**
- Run budget from entry (`:131`, `:580`). A paced Workday/iCIMS board that cannot finish is skipped, not marked polled (`:823`).
- Feed probes stop below a reserve and read as "unknown" (`:134`, `:317`). The sweep stops reading boards near the deadline (`:462`).
- Per-request timeout comes from the shared transport (`_shared/http/transport.ts:69`). A timed-out board read throws to the board catch: counted failure (`:1243`).
- Board reads make one attempt only, no retry (`poll-fetch.ts:44`).

**403 / 429 / 5xx from upstream**
- robots.txt 429/5xx, a short Retry-After, or a policy C deferral: board `skipped`, `company_watchlist` untouched (`:1228`). Same in the sweep (`:522`).
- robots.txt 403 or a real Disallow: counted failure, `failureMark` (`:1243`).
- Board API non-2xx (403, 429, 5xx): `HttpError`, counted failure, `failureMark` (`:1243`). No retry this run.
- Posting endpoint answers unknown: the queue row is not retired; only an explicit 404 / `canApply:false` retires it (`:228`).

**Duplicate row or request**
- Two postings with one fingerprint in one poll: first wins, before any write (`:952`).
- New jobs insert with `ignoreDuplicates` on `(user_id, fingerprint)`; a row a concurrent run inserted is re-read by fingerprint (`:1002`, `:1035`).
- Applications upsert with `ignoreDuplicates` on `(user_id, job_id)`: an existing application at any status is never touched (`:1097`).
- `seen_count` and `repost_count` are read-then-write: two concurrent polls of one board can lose an increment. Not handled; marked `ponytail` (`:1021`, `:1193`).
- Two overlapping Scans: no lock in the function. Not handled beyond the conflict rules above (checked `:574`-`:806`). The daily sweep has a workflow concurrency group (`.github/workflows/scout-ats-daily.yml:33`).
- `disappeared_at` writes are scoped to rows still live, so a concurrent mark is not overwritten (`:1174`, `:261`).

## How to check it live

```sql
-- Last runs: status, rows in/out, the labelled error detail.
-- The worker cron scout (worker/src/cli/scout.ts) writes the same agent name, so read error_detail to tell them apart.
select started_at, status, error_count, rows_in, rows_out, left(error_detail, 300)
from agent_runs where agent = 'scout_ats' order by started_at desc limit 10;
-- Boards by provider and state.
select ats_provider, enabled, count(*) from company_watchlist group by 1, 2;
-- Boards that keep failing.
select ats_provider, board_token, consecutive_failures, last_polled_at
from company_watchlist where enabled and consecutive_failures > 0 order by 3 desc;
```

```bash
# Deployed version: Supabase MCP list_edge_functions, read scout-ats updated_at.
gh run list --workflow=scout-ats-daily.yml --limit 5
node --test supabase/functions/scout-ats/*.test.ts
cd supabase/functions && deno check --reload scout-ats/index.ts
```
