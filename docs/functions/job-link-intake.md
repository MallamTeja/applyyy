# job-link-intake (edge function)

Written 2026-12-03 against origin/main `515985a1`. Web side: "Add a job by link" on the Discovered page
(`apps/web/src/features/discovery/AddJobLinkPanel.tsx`).

## What it does

Teja pastes ONE job link (a careers page, a LinkedIn or X post, an ATS posting). The function reads it,
builds a `jobs` row, puts the application at `passed_filters`, and runs matcher -> tailor -> auditor on it
in the background. The row lands in the approval queue with no button press. It still stops at
`awaiting_approval`: a pasted link never skips the human approval gate.

A pasted job skips every filter except one: the work-auth check, which asks Teja to confirm instead of
dropping. The matcher scores it honestly but never drops it for a low score.

## Where the code lives

| What | Where |
|---|---|
| Entry point; contract `POST { url, text?, confirm? }` with the app user's JWT | `supabase/functions/job-link-intake/index.ts:191` (contract in header, lines 4-11) |
| All decisions (node-testable) | `supabase/functions/job-link-intake/handler.ts:518` (`handleJobLinkIntake`) |
| ATS path: find the posting on the live board (robots-gated board fetch) | `supabase/functions/job-link-intake/handler.ts:255`, `:260` |
| Page ladder: site endpoint, one plain fetch, one browser render | `supabase/functions/job-link-intake/handler.ts:308` (`readLink`) |
| Robots NOT checked on the pasted page (ruling in the code) | `supabase/functions/job-link-intake/index.ts:207` |
| SSRF guard: shape, DNS and address check on every hop; max 5 redirects, 2 MB | `supabase/functions/job-link-intake/fetch-page.ts:123`, `:15`, `:17` |
| DNS rebinding closed: connect to the checked IP | `supabase/functions/job-link-intake/pinned-get.ts:279` |
| Gemini extraction prompt and shape check; min 200 chars of page text | `supabase/functions/job-link-intake/extract.ts:102`, `:159`, `:21` |
| LinkedIn guest / X oEmbed readers; render service | `supabase/functions/job-link-intake/page-readers.ts:88`, `:135` |
| Work-auth gate before any write | `supabase/functions/job-link-intake/handler.ts:572` |
| Confirm reasons (closed union) | `supabase/functions/job-link-intake/handler.ts:108` |
| Statuses a paste pulls back to `passed_filters` | `supabase/functions/job-link-intake/handler.ts:58` (`REVIVE_FROM`) |
| Persist (dropped row needs a confirm) | `supabase/functions/job-link-intake/handler.ts:454` |
| Tag that tells the matcher "human pick" | `discovered_via: ["manual"]`, `supabase/functions/job-link-intake/handler.ts:297`, `:430` |
| Start the server pipeline only when a step has work | `supabase/functions/job-link-intake/handler.ts:601` |
| Background matcher -> tailor -> auditor | `supabase/functions/job-link-intake/index.ts:77` (`startServerPipeline`) |
| One `agent_runs` row per request for Gemini calls | `supabase/functions/job-link-intake/index.ts:193`, `gemini-meter.ts` |

## The flow

1. Auth (caller is the app user), kill switch, body shape check. `confirm` must be a list of
   `revive_dropped` / `work_auth`, nothing else.
2. **Build the row.** An ATS link builds from the board's own data; if the board is unreadable or
   unparseable it falls through to the page ladder. A board that no longer lists the posting is
   refused (`posting_closed`). Otherwise the page ladder reads text and Gemini extracts the fields.
   `description_raw` is the page text itself, never a model summary.
3. **Work-auth gate.** `screenWorkAuth` on the pasted job's location and JD, with Teja's
   `work_authorized_countries` and `remote_location_policy`. Outside them and not confirmed:
   409 `needs_confirm` (`reason: work_auth`), nothing written. Confirmed: written, and an
   `application_events` note `pasted_link_override` records the override.
4. **Persist.** Upsert `jobs` by fingerprint (a scouted copy gets `manual` added and `disappeared_at`
   cleared). Existing application rows:
   - `discovered`, `deduped`, `failed` -> moved to `passed_filters` as `human`.
   - `dropped_filter` -> 409 `needs_confirm` (`revive_dropped`) unless confirmed. A row dropped for
     `work_auth` is covered by the `work_auth` confirm.
   - A row that failed at or after approval -> 409 `cannot_restart` (trigger `guard_failed_rerun`).
   - `awaiting_approval` and later: left alone, no agents re-run.
5. **Pipeline.** If matcher, tailor or auditor still has work on the row, run them in the background
   (`EdgeRuntime.waitUntil`). The browser only watches the status.

Error statuses: `needs_text`, `not_a_job`, `posting_closed`, `quota`, `upstream_unavailable`, `disabled`,
`unauthorized`, `needs_confirm`, `cannot_restart`, `error`.

## DB

| Kind | Names |
|---|---|
| Reads | `company_watchlist`, `jobs`, `applications`, `search_preferences` (work-auth columns), `system_settings` |
| Writes | `jobs` (upsert on `user_id,fingerprint`; `discovered_via`, `disappeared_at`, `description_raw`), `applications` (insert at `passed_filters`), `application_events` (override note, agent `human`), `agent_runs` (agent `job_link_intake`) |
| RPC | `advance_application_status` as `human` |
| Edges taken | `discovered -> passed_filters`, `dropped_filter -> passed_filters`, `deduped -> passed_filters` (human, `supabase/migrations/20261031200000_human_pasted_link_reenters_passed_filters.sql` lines 32-37); `failed -> passed_filters` (human, `supabase/migrations/20261102203000_failed_before_approval_reruns.sql` line 34). Then the matcher/tailor/auditor edges via the pipeline. |

## Config and secrets (names only)

- Gemini: `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`, key pool secrets (shared client).
- `search_preferences.work_authorized_countries`, `remote_location_policy`.
- `RENDER_URL` code constant (Vercel `api/render-job-page.ts`); the call carries Teja's JWT.

## Teja rulings that shape it

- 2026-10-31: a pasted link skips the filters, "no more filter" (`supabase/functions/job-link-intake/handler.ts:5`).
- 2026-11-01: the pipeline runs with "no need of me pressing that button" (`index.ts:10`); a link is
  read from the link alone, no pasted text needed (`handler.ts:305`).
- 2026-11-01 ~17:19 IST: robots.txt does not apply to a pasted link: one page, read once, because a
  person asked (`index.ts:207`). The ATS board path, scouts, jd-refetch and the worker stay robots-strict.
  See [Robots gate](../robots/robots-gate.md).
- 2026-11-02: a pasted link restarts a failed job, unless it failed at or after approval (`handler.ts:53`).
- 2026-11-05 14:12 IST: pasted foreign jobs ask first, "Warn, let me confirm" (`handler.ts:572`).
  Only work-auth asks; the other screener gates stay skipped.
- 2026-11-18 21:45 IST: only jobs added through the Add job link button go straight to the approval
  queue; scouted rows stop at Ready to tailor.

## How to check it live

```sql
-- Pasted jobs and where they stand
select a.status, count(*) from applications a join jobs j on j.id = a.job_id
where 'manual' = any(j.discovered_via) group by 1;
-- Confirmed work-auth overrides
select count(*) from application_events where detail->>'kind' = 'pasted_link_override';
-- Request runs (Gemini calls per paste)
select started_at, status, gemini_calls, error_detail from agent_runs where agent = 'job_link_intake' order by started_at desc limit 10;
```

- Deployed version: Supabase MCP `list_edge_functions`, `job-link-intake` `updated_at`.
- Background outcome: function logs, events `job_link_pipeline` / `job_link_pipeline_crashed`.
- Tests: `node --test "supabase/functions/job-link-intake/*.test.ts"`.

## Edge cases and failure modes

All lines are on the `515985a1` snapshot.

| Case | What happens | Where |
|---|---|---|
| Not POST / body not JSON / bad fields or `confirm` | 405 / 400 | `supabase/functions/job-link-intake/handler.ts:522`, `:550`, `:555`, `:219` |
| Caller not the app user | 401/403 `unauthorized` | `supabase/functions/job-link-intake/handler.ts:526`, `:537`, `:541` |
| Kill switch off | 409 `disabled` | `supabase/functions/job-link-intake/handler.ts:559` |
| Private/internal URL, too many redirects, oversize page | refused by the SSRF guard on every hop | `supabase/functions/job-link-intake/fetch-page.ts:15`, `:17`, `:35`, `:123` |
| DNS answer flips after the check | the hop connects to the checked IP | `supabase/functions/job-link-intake/pinned-get.ts:279` |
| Page fetch timeout | hop aborts on its deadline; the ladder moves on | `supabase/functions/job-link-intake/pinned-get.ts:297`, `:363` |
| Render timeout | 60 s abort | `supabase/functions/job-link-intake/page-readers.ts:128`, `:144` |
| Every reading rung fails (403, login wall, JS shell) | 422 `needs_text` with each rung's reason | `supabase/functions/job-link-intake/handler.ts:308`, `:359` |
| ATS board unreadable / unparseable (incl. robots refusal) | logged, falls through to the page ladder | `supabase/functions/job-link-intake/handler.ts:262-275` |
| Posting not on the board | 422 `posting_closed` | `supabase/functions/job-link-intake/handler.ts:281` |
| Gemini keys all cooling (429 quota) | 429 `quota` | `supabase/functions/job-link-intake/handler.ts:383` |
| Gemini 5xx overload | 503 `upstream_unavailable` | `supabase/functions/job-link-intake/handler.ts:385` |
| Other Gemini failure (incl. 403 on every key) | 502 `error` with the reason | `supabase/functions/job-link-intake/handler.ts:387` |
| Gemini call timeout | 20 s per call, 2 retries | `supabase/functions/job-link-intake/index.ts:241` |
| Model says "not a job" / malformed answer | 422 `not_a_job` / 502 `error` | `supabase/functions/job-link-intake/handler.ts:391`, `:393`; `supabase/functions/job-link-intake/extract.ts:159` |
| Work-auth config unreadable | 503, never added ungated | `supabase/functions/job-link-intake/handler.ts:577` |
| Duplicate paste of the same job | `jobs` upsert ignores the duplicate fingerprint; the application is reused; no agents re-run once at `awaiting_approval` or later | `supabase/functions/job-link-intake/index.ts:120`, `:152`; `supabase/functions/job-link-intake/handler.ts:74`, `:601` |
| Two pastes at the same moment | not handled in this function: both may start the pipeline; the matcher's guarded write and move make the second `skipped_stale` | `supabase/functions/job-link-intake/handler.ts:601`; `supabase/functions/matcher/write-score.ts:57` |
| Failed at or after approval | 409 `cannot_restart` | `supabase/functions/job-link-intake/handler.ts:597` |
| Pipeline cut by the 150 s wall clock | row waits at `scored`/`tailored`; the panel offers "Send through pipeline" | `supabase/functions/job-link-intake/index.ts:73-76` |
| Override note write fails | logged, not fatal | `supabase/functions/job-link-intake/handler.ts:610` |
