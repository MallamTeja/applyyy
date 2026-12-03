# jd-refetch (edge function)

Written 2026-12-03 against origin/main `515985a1`.

## What it does

Works one "No description" row per call. A row is "No description" when its application sits at
`passed_filters` and its job's description has under 100 characters of role text
(`isThinDescription`, `supabase/functions/_shared/screen/jd-substance.ts:67`, threshold `:19`).
For that row it: checks the posting is still live, reads the posting page, writes the new JD,
re-screens it with the matcher's own pre-gate, and on a pass runs matcher -> tailor -> auditor
in the background, so the row lands in the approval queue.

There is no held status: thin rows wait at `passed_filters` in the Ready to tailor lane, and the
"No description" verdict is computed on read (the web uses the same predicate,
`apps/web/src/features/discovery/discoveredList.ts:20`).

**Deploy state:** the robots last-good store wiring (S16) is on main (`515985a1`); deploy pending as of 2026-12-03.

## Why it exists

Teja, 2026-11-21 14:41 IST: "no-description jobs: Playwright confirm + read JD + tailor straight into
the approval queue, on a cron." This is the **one exception** to the 2026-11-18 21:45 ruling that
scouted rows stop at Ready to tailor (`.github/workflows/jd-refetch.yml:6`); every other scouted row
still stops there.

## Where the code lives

| What | Where |
|---|---|
| Entry point; contract `POST { skip_ids?: string[] }` | `supabase/functions/jd-refetch/index.ts:143` (contract in header, lines 7-13) |
| Scan: `passed_filters` rows, oldest `updated_at` first, up to 1000 | `supabase/functions/jd-refetch/index.ts:183`, `:51` |
| Up to 5 picks per call; `skip_ids` capped at 200 | `supabase/functions/jd-refetch/index.ts:53`, `:55` |
| Candidate filter (skips human-pasted rows and non-thin rows) | `supabase/functions/jd-refetch/handler.ts:62`, `:68` |
| The flow for one row | `supabase/functions/jd-refetch/handler.ts:188` (`refetchOne`) |
| Page read: plain robots-gated GET, then browser render | `supabase/functions/jd-refetch/handler.ts:104` (`readJobDescription`) |
| Robots last-good store wired for this isolate | `supabase/functions/jd-refetch/index.ts:171` |
| Close a dead posting (`failed`, reason `posting_closed`) | `supabase/functions/jd-refetch/index.ts:240` |
| Re-screen = matcher's `preGateRow` | `supabase/functions/jd-refetch/index.ts:252` |
| Background pipeline (matcher -> tailor -> auditor) | `supabase/functions/jd-refetch/index.ts:256` |

### The flow, in order (`refetchOne`)

1. **Liveness** through the provider's public API (`checkPosting`, `supabase/functions/_shared/scout/queue-liveness.ts`).
   Only an explicit "closed" acts. No API or no board token = "unknown", which goes on to read.
2. **Read the page.** A robots-gated plain GET (`httpText`); too little text falls back to the Vercel
   render service (`renderPage`, `supabase/functions/job-link-intake/page-readers.ts:135`).
   A robots 429/5xx or wait is `retry_later`, never a failure. A robots disallow is `still_thin`.
   The page's own 404/410 closes the row.
3. **Still thin?** Nothing is written; the row stays at `passed_filters` (`still_thin`).
4. **Write** `jobs.description_raw` (and clear `tombstoned_at`), then **re-screen** with the matcher's
   pre-gate on the new text. A drop stays a drop (`passed_filters -> dropped_filter`).
5. **Pass:** start matcher -> tailor -> auditor via `runRowPipeline`
   (`supabase/functions/_shared/pipeline/row-pipeline.ts:183`) under `EdgeRuntime.waitUntil`.

Outcomes (closed union, `supabase/functions/jd-refetch/handler.ts:163`): `closed`, `retry_later`,
`still_thin`, `dropped`, `pipeline_started`, `skipped_stale`, `error`; plus `{ kind: 'none' }` when no
candidate was found.

### Robots

This is a scheduled bot, so it obeys robots.txt (unlike a pasted link). Since S16 (Teja 2026-11-24,
"Keep the last good robots.txt per host for 7 days and obey it; a host never read gets one slow retry per
day") a robots 429 no longer kills the read: the transport falls back to the stored last-good copy
(`supabase/functions/_shared/robots/last-good-store.ts:104`, RPCs from migration
`20261124170000_robots_last_good.sql`). Full rules: [Robots gate](../robots/robots-gate.md).

## DB

| Kind | Names |
|---|---|
| Reads | `applications` (+ `jobs`: `description_preview`, then full `description_raw`), `company_watchlist.board_token`, `search_preferences`, `filter_rules` |
| Writes | `jobs.description_raw`, `jobs.tombstoned_at`; via `preGateRow` `applications.drop_reason`; robots last-good RPCs |
| RPC | `advance_application_status` as agent `matcher` |
| Edges taken | `passed_filters -> failed` and `passed_filters -> dropped_filter` (agent `matcher`, `supabase/migrations/20260909234900_status_transition_guard.sql` lines 112-113); then the matcher/tailor/auditor edges through the pipeline |

It acts as `matcher` because that is the only machine agent the `passed_filters -> failed` and
`-> dropped_filter` edges allow. The client carries the agent key.

## Config and secrets (names only)

- Workflow secrets: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APPLYY_APP_USER_EMAIL`, `APPLYY_APP_USER_PASSWORD`
  (`.github/workflows/jd-refetch.yml:77-80`).
- Function: `APPLYY_AGENT_KEY`; the pre-gate's `search_preferences` columns and `filter_rules` experience_ceiling
  (same loader as the matcher).
- The render service URL is a code constant `RENDER_URL` (`supabase/functions/job-link-intake/page-readers.ts:125`).

## Who calls it

`.github/workflows/jd-refetch.yml`: three cron slots a day (`'7 5,13,21 * * *'`, line 21) plus a
`workflow_run` after the ATS scout finishes. The workflow loops calls and sends the ids it already
tried as `skip_ids`. One row per call on purpose: the background pipeline shares the isolate's
150 s wall clock with the page read and render.

## How to check it live

```sql
-- Rows the cron may pick (thin ones are a subset; the verdict is computed in code)
select count(*) from applications where status = 'passed_filters';
-- Rows closed as dead (shared reason: scout-ats and the worker's apply paths write it too)
select count(*) from applications where status = 'failed' and failure_reason = 'posting_closed';
```

- Runs: `gh run list --workflow=jd-refetch.yml --limit 10`; job logs via
  `gh api repos/<owner>/<repo>/actions/jobs/<id>/logs` (`gh run view --log` is empty here).
- Per-row outcome lines: function logs, events `jd_refetch`, `jd_refetch_pipeline`.
- Deployed version: Supabase MCP `list_edge_functions`, `jd-refetch` `updated_at`.
- Tests: `node --test "supabase/functions/jd-refetch/*.test.ts"`.

## Open questions

- The handler header (`supabase/functions/jd-refetch/handler.ts:20`) says the re-screen is "tech, work-auth,
  experience_ceiling". It is the full matcher pre-gate, which since 2026-11-23/24 also runs language,
  grad year, degree and salary. Code comment only; behaviour is correct.

## Edge cases and failure modes

All lines are on the `515985a1` snapshot.

| Case | What happens | Where |
|---|---|---|
| Body not JSON / bad `skip_ids` | 400 | `supabase/functions/jd-refetch/index.ts:155`, `:160` |
| Sign-in or gate config unreadable | 503 | `supabase/functions/jd-refetch/index.ts:166`, `:175` |
| Scan or job read fails | 503 / outcome `error` | `supabase/functions/jd-refetch/index.ts:186`, `:204` |
| Malformed scan row | dropped from candidates by a shape check | `supabase/functions/jd-refetch/index.ts:120` |
| No apply URL | `still_thin` | `supabase/functions/jd-refetch/handler.ts:194` |
| robots.txt 429/5xx | `retry_later` (the S16 last-good copy is obeyed first when one is stored) | `supabase/functions/jd-refetch/handler.ts:112`, `supabase/functions/jd-refetch/index.ts:171` |
| robots disallow | `still_thin`; the renderer is not tried | `supabase/functions/jd-refetch/handler.ts:114` |
| Page 404/410 | row closed: `failed`, `posting_closed` | `supabase/functions/jd-refetch/handler.ts:118`, `:125` |
| Page 429 or 5xx | `retry_later`, nothing written | `supabase/functions/jd-refetch/handler.ts:120` |
| Page 403, bot wall, network error, timeout | falls to the browser render rung | `supabase/functions/jd-refetch/handler.ts:116`, `:122` |
| Render fails or is still thin | `still_thin` | `supabase/functions/jd-refetch/handler.ts:139`, `:143` |
| Render timeout | 60 s abort on the render call | `supabase/functions/job-link-intake/page-readers.ts:128`, `:144` |
| Description write / drop write fails | outcome `error`, row left for the next run | `supabase/functions/jd-refetch/handler.ts:206`, `:214` |
| Gemini 403/429/5xx | not called here; the background matcher/tailor handle them (see [matcher](matcher.md)) | `supabase/functions/jd-refetch/index.ts:256` |
| Pipeline cut by the 150 s wall clock | row waits at `scored`/`tailored`; one row per call limits this | `supabase/functions/jd-refetch/index.ts:8-11` |
| Duplicate: same row twice in one workflow run | `skip_ids` excludes it | `supabase/functions/jd-refetch/handler.ts:66` |
| Duplicate: two workflow runs at once | queued, not parallel (`concurrency: applyy-jd-refetch`) | `.github/workflows/jd-refetch.yml:55` |
| Duplicate: another agent moved the row first | `skipped_stale` from the guarded pre-gate move | `supabase/functions/jd-refetch/handler.ts:212` |
| Two callers write `description_raw` at once | not handled: the write is an unguarded update | `supabase/functions/jd-refetch/index.ts:247` |
