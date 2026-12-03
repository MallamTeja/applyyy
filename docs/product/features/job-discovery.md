# Job discovery

Current state from `origin/main` 73c0916b (2026-12-03). Line numbers point at that commit.

## What it is

Job discovery is the first stage of applyyy. It finds job postings, stores each one once as a
row in `public.jobs`, and gives Teja one `applications` row per job. Scouted rows are screened
the moment they are inserted, and the passes wait in the **Ready to tailor** lane for Teja.

Four ways a job enters:

| Path | What it reads | Who starts it | Code | Born at |
| --- | --- | --- | --- | --- |
| ATS board scout (main path) | Company boards on Greenhouse, Lever, Ashby, Workday, iCIMS, listed in `company_watchlist` | Cron `scout.yml` (worker) or the dashboard Scan (edge) | `worker/src/cli/scout.ts`, [scout-ats](../../functions/scout-ats.md) | `passed_filters` / `dropped_filter` |
| Remote-feed scout | RemoteOK, Jobicy, Arbeitnow JSON feeds | Cron `scout-remote.yml` | `worker/src/cli/scout-remote.ts`, `worker/src/scout/remote-run.ts`, `worker/src/scout/remote-feeds.ts` | `passed_filters` / `dropped_filter` |
| Web scout | Gemini web search proposes Greenhouse/Lever/Ashby URLs; code verifies each on the live board | Discovered page, `WebScoutPanel` | [scout-web](../../functions/scout-web.md) | `discovered` |
| Pasted job link | One link Teja pastes | "Add a job by link" on the Discovered page | [job-link-intake](../../functions/job-link-intake.md) | `passed_filters` (human edge), then on to approval |

The scouts do not crawl the web. They read each board's own public API. The watchlist is the
funnel: no board token, no jobs.

## The rules that shape it

| Date | Ruling (Teja, quoted where recorded) | Effect in code |
| --- | --- | --- |
| 2026-10-23 | A board token is data to verify, never a guess (`tcs` answered 200 with a UK healthcare company's jobs). | Identity guard before any write: `_shared/ats/identity.ts:112`, `boardRefusal` `_shared/ats/registry.ts:210`. |
| 2026-11-01 16:00 IST | "Honor robots" for scouting. SmartRecruiters is `Disallow: /`, so it is fully off. | SR is not in `ADAPTERS` (`_shared/ats/registry.ts:55`). Never seed or re-enable an SR row. |
| 2026-11-01 16:14 IST | A 401 `robots.txt` is "no rules" for board reads only (Ashby's API host). 403 and a real Disallow refuse. Applier stays strict. | Policy `scouting`, see [Robots gate](../../robots/robots-gate.md). |
| 2026-11-01 ~17:19 IST | A pasted link is a user-triggered fetch: no robots check for it and its redirects. SSRF guard stays. | job-link-intake only. |
| 2026-11-10 11:31 IST (W10) | "dont ever skip even though they are 1 mon 2 mont old"; per-company weekly cap removed ("remove it"). | No age cutoff anywhere in discovery or screening. Liveness (is the posting still there) is not an age rule. |
| 2026-11-18 21:45 IST | "they don't need to directly reach approval, they need to go to ready to tailor; only the jobs which I add through the Add job link button need to go directly to the approval queue." 21:46: "no jd jobs also need to be in ready to tailor." | Scouted passes wait at `passed_filters`. `postscreen-drain.yml` runs the matcher/tailor/auditor only on manual dispatch; its schedule runs the approval-queue re-gate alone. |
| 2026-11-24 (S16) | "Keep the last good robots.txt per host for 7 days and obey it; a host never read gets one slow retry per day." | Policy C. On main (515985a1); deploy pending as of 2026-12-03. Active in the worker scout and jd-refetch, not in scout-ats/scout-web (see Known gaps). |

## How it works

```mermaid
flowchart TD
  WL[company_watchlist] --> SC[ATS scout: worker cron or scout-ats Scan]
  RF[RemoteOK / Jobicy / Arbeitnow] --> RS[remote-feed scout]
  GW[Gemini web search] --> SW[scout-web: verify on live board]
  PL[Teja pastes a link] --> JL[job-link-intake]
  SC --> RG{robots gate + identity / emptied-board guard}
  RG -- refused --> X[board failed, nothing stored]
  RG -- robots unknown --> SK[board skipped, no failure counted]
  RG -- ok --> TI[toJobInsert: fingerprint + posted_at]
  RS --> TI
  SW --> TI
  TI --> J[(jobs: one row per user + fingerprint)]
  J --> SCR{screener at insert}
  SCR -- pass --> PF[passed_filters: Ready to tailor, waits for Teja]
  SCR -- fail --> DF[dropped_filter + drop_reason]
  SCR -- context unavailable --> D[discovered]
  SW --> D
  D --> N[normalizer, then screener]
  JL --> PF2[passed_filters, then matcher, tailor, auditor on the server, stops at awaiting_approval]
```

### 1. The watchlist

- Table `company_watchlist`: one row = one company's board on one provider, named by its token.
- Edited on Settings, `apps/web/src/features/settings/WatchlistPage.tsx`. One-click adds come from
  `apps/web/src/features/settings/companyCatalog.ts`; `SELECTABLE_ATS_PROVIDERS` (`:65`) limits
  which providers a new board may use. Bulk seeds are dated files in `supabase/snippets/`.
- Before adding a token: shape check, identity check (a bare 200 is not proof) and a `robots.txt`
  probe with policy `scouting`. Workday robots rules are per site: check the exact site path.

### 2. ATS adapters

One contract (`supabase/functions/_shared/ats/types.ts`), one map: `ADAPTERS`
(`supabase/functions/_shared/ats/registry.ts:48`). `supportedProviders()` (`:85`) is that map's
keys, and both scouts select watchlist rows by it.

| Provider | File | Notes |
| --- | --- | --- |
| Greenhouse | `_shared/ats/greenhouse.ts` | `updated_at` only, so its date is never `exact`. Reports a company name (identity check works). |
| Lever | `_shared/ats/lever.ts` | Real `createdAt`. No company field: identity check is `no_signal`, not a refusal. |
| Ashby | `_shared/ats/ashby.ts` | Real publish date. Its API host's robots.txt answers 401 (allowed for scouting). |
| Workday | `_shared/scout/adapters/workday.ts` | POST-only list endpoint. Discovery only (applying goes to a human). New title-passing rows get their description from the detail endpoint, capped by `WORKDAY_DETAIL_CAP` (`_shared/scout/workday-detail.ts:45`). |
| iCIMS | `_shared/scout/adapters/icims.ts` | Sitemap, then one detail page per job. Discovery only. |
| SmartRecruiters | not registered | Off by the 2026-11-01 robots ruling. |
| Workable | `_shared/scout/adapters/workable.ts` | Written, not registered, unreachable. |

Only `toJobInsert` (`registry.ts:282`) turns a posting into a `jobs` row, so every source gets the
same fingerprint (`_shared/normalize/fingerprint.ts:141`) and `UNIQUE(user_id, fingerprint)`
keeps one row. Adding a provider = one adapter file + one line in `ADAPTERS`.

### 3. The two ATS scouts

Same shared code, two hosts:

- **Worker cron scout** `worker/src/cli/scout.ts`, run by `.github/workflows/scout.yml`
  (cron in the file; read it with `git grep -n cron .github/workflows/scout.yml`). Stops starting
  new boards after `SCOUT_BUDGET_MS` (`worker/src/scout/run-outcome.ts:38`). Oldest
  `last_polled_at` first, so unreached boards go first next run. Respects the kill switch.
- **Edge scout** [scout-ats](../../functions/scout-ats.md), from the dashboard Scan
  (`apps/web/src/data/discoveryService.ts:262`), plus its daily `?mode=liveness` sweep.

Per board, both:

1. Read every page through the robots-gated transport (policy `scouting`), or fail the board.
   One request pacer spaces Workday/iCIMS requests (`_shared/http/request-pacer.ts`).
2. Refuse a board that names a different company, or that suddenly reads empty after having jobs.
3. Store new jobs (insert-only; `first_seen_at` is write-once) and refresh re-sighted ones. Both scouts run ONE
   shared loop, `persistJobBatch` (`supabase/functions/_shared/scout/persist-jobs.ts:75`; since `e858d348`, D5), so a
   fix lands once. The worker re-exports it from `worker/src/scout/persist-jobs.ts:24`. Edge side: on main, deploy
   pending (D1) as of 2026-12-03.
4. **Screen at insert** with `planScreenedApplications`
   (`_shared/screen/screen-batch.ts:244`; worker call `worker/src/cli/scout.ts:468`; edge call
   `scout-ats/index.ts:1010`). The `applications` row is born at `passed_filters` or
   `dropped_filter` with a `drop_reason`. Only when the screener context cannot load is it born
   at `discovered`, and the run reports `screener_not_run`. Every rule and drop code:
   [screener](../../functions/screener.md), [Screening](screening.md).
5. Run liveness (section 7).

The insert guard admits only `discovered`, `passed_filters`, `dropped_filter`
(`supabase/migrations/20260917130000_guard_application_status_on_insert.sql:87`). Every later
status goes through `advance_application_status()`.

### 4. Remote feeds

`worker/src/scout/remote-feeds.ts` holds the three feed URLs and turns each item into a row with
the same fingerprint and apply-URL check as the ATS scout. `ats_provider` comes from the apply
URL's host (`detectAtsProvider`, `remote-feeds.ts:282`), else `other`. `remote-run.ts` screens
through the same `planScreenedApplications`. A feed posting whose ATS twin already exists is
queued at `dropped_filter` with reason `duplicate_of_ats:<id>` (`remote-run.ts:12`).
Workflow: `scout-remote.yml`. The feed GETs are not robots-gated (see Known gaps).

### 5. Web scout

[scout-web](../../functions/scout-web.md): the LLM proposes, deterministic code disposes. A URL is
stored only if its shape is exact and its posting id is on the live board. Rows are born at
`discovered` (not screened at insert); the [normalizer](../../functions/normalizer.md) and
[screener](../../functions/screener.md) take them from there.

### 6. Pasted job link

[job-link-intake](../../functions/job-link-intake.md), web `apps/web/src/features/discovery/AddJobLinkPanel.tsx`.
Teja pastes one URL. The page is read without a robots check (ruling 3, 2026-11-01) but through
the SSRF guard. The application enters `passed_filters` by the `human` edge
(`supabase/migrations/20261031200000_human_pasted_link_reenters_passed_filters.sql`), and the
function runs matcher, tailor and auditor on the server. It still stops at `awaiting_approval`:
the human approval gate is never skipped.

### 7. Liveness: dead postings

| Check | File | Rule |
| --- | --- | --- |
| Backlog liveness | `_shared/scout/liveness.ts:192` | A trusted, complete poll of the same board may mark absent rows `disappeared_at`. Drift and mass-disappearance guards refuse untrustworthy polls. Rows outside the previous poll's basis wait `STALE_BACKLOG_MIN_AGE_MS` (`:105`). |
| Queue liveness | `_shared/scout/queue-liveness.ts` | `awaiting_approval` / `approved` rows: closed needs two proofs, absent from a complete listing AND the posting endpoint says gone (404, or Workday `canApply: false`). |
| Feed liveness | `_shared/scout/feed-liveness.ts` | In-flight rows with no ATS (`other`, `unknown`): the page's own 404/410. A host where every probe says gone is reported, not retired. |

Queue and feed liveness run on each Scan and daily via `.github/workflows/scout-ats-daily.yml`
(`scout-ats?mode=liveness`). Retired rows get an `application_events` note with
`reason: posting_closed`.

### 8. Dedupe, normalizer, tombstones

- `_shared/normalize/fingerprint.ts` builds the key; `_shared/normalize/posted-at.ts` is the one
  posted-at policy, with a cold-start guard so a new board's back catalogue is not "posted today".
  posted-at is shown, never used to drop a job.
- [normalizer](../../functions/normalizer.md) moves `discovered` rows to `deduped` or
  `dropped_duplicate`. It runs only when called (`prescreen-drain.yml` manual, or the dashboard).
- Tombstones: `jobs-tombstone.yml` purges text of old dropped jobs, keeping the slim row and
  fingerprint (`docs/db/2026-11-05-jobs-tombstone-policy.md`).

### 9. The Discovered page

`apps/web/src/features/discovery/DiscoveredJobsPage.tsx`, lanes in `discoveredList.ts:23`
(`Lane = 'discovered' | 'ready'`), opening lane `ready` (`discoveredList.ts:365`).

- **Discovered** = `discovered` (unscreened).
- **Ready to tailor** = `passed_filters`. Each card has **Send through pipeline** (the one
  affordance that moves a scouted row on) and **Reject** (`passed_filters -> dropped_filter`,
  human, with Undo; `rejectJob.ts`).

## Edge cases and failure modes

Per-function detail: [scout-ats](../../functions/scout-ats.md#edge-cases-and-failure-modes),
[scout-web](../../functions/scout-web.md#edge-cases-and-failure-modes),
[Robots gate](../../robots/robots-gate.md#edge-cases-and-failure-modes). The worker paths:

**Missing or malformed data**
- Screener context fails to load: rows are born at `discovered`, never as passes (`supabase/functions/scout-ats/index.ts:772`; the worker shares `planScreenedApplications`, `worker/src/cli/scout.ts:468`).
- Worker kill switch unreadable: the run is `failed`, not `skipped` (`worker/src/cli/scout.ts:167`).
- Remote feed non-2xx or unparseable JSON: the feed fails by status, never "no jobs" (`worker/src/cli/scout-remote.ts:36`).
- Remote ATS-twin lookup fails: nothing is dropped; keeping a duplicate beats losing a job (`worker/src/scout/remote-run.ts:14`).

**Timeout**
- Worker board pages and Workday detail reads time out per request (`worker/src/scout/board-pages.ts:135`, `:252`). The run stops starting boards after `SCOUT_BUDGET_MS` (`worker/src/scout/run-outcome.ts:38`).
- Remote feed GET: 60 s timeout, then a failed feed (`worker/src/cli/scout-remote.ts:34`).

**403 / 429 / 5xx from upstream**
- robots.txt 429/5xx: the worker skips the board without a failure count (`worker/src/scout/board-pages.ts:218`), as scout-ats does (`supabase/functions/scout-ats/index.ts:1168`).
- Board 403/429/5xx: a counted failure with `failureMark` (`supabase/functions/_shared/ats/registry.ts:243`).
- Remote feeds: any non-2xx is a failed feed, no retry (`worker/src/cli/scout-remote.ts:36`).

**Duplicate row or request**
- One job per user and fingerprint, enforced by the DB (`supabase/migrations/20260909234700_core_tables.sql:272`). Worker batches are deduped first (`worker/src/scout/persist-jobs.ts:31`), scout-ats batches too (`supabase/functions/scout-ats/index.ts:955`); both insert through the shared loop with `ignoreDuplicates` (`supabase/functions/_shared/scout/persist-jobs.ts:129`).
- A failed jobs write: the shared loop finishes its other groups, then returns every error; the board counts failed and no `applications` rows are inserted for that batch (`supabase/functions/_shared/scout/persist-jobs.ts:133`, `supabase/functions/scout-ats/index.ts:984`).
- Overlapping cron runs are queued by workflow concurrency groups (`.github/workflows/scout.yml:55`, `.github/workflows/scout-remote.yml:49`). A cron scout and a dashboard Scan at the same time have no shared lock. Not handled beyond the conflict rules (checked `supabase/functions/scout-ats/index.ts:577`).
- Same job on a feed and on its ATS board: the feed copy is queued `dropped_filter`, `duplicate_of_ats:<id>` (`worker/src/scout/remote-run.ts:12`).

## How to check it live

```sql
select ats_provider, enabled, count(*) from company_watchlist group by 1, 2;
-- What the scouts produced, by status and drop reason, for rows created in the last day.
select a.status, a.drop_reason, count(*) from applications a
where a.created_at > now() - interval '1 day' group by 1, 2 order by 3 desc;
select agent, started_at, status, rows_in, rows_out from agent_runs
where agent in ('scout_ats', 'scout_web', 'scout_aggregator') order by started_at desc limit 15;
select * from application_status_transitions where from_status = 'passed_filters';
```

```bash
gh run list --workflow=scout.yml --limit 5
gh run list --workflow=scout-remote.yml --limit 3
gh run list --workflow=scout-ats-daily.yml --limit 3
```

## Known gaps and open questions

- **Policy C is off in the edge scouts.** `setRobotsLastGoodStore` is called only in
  `jd-refetch/index.ts:171` and `worker/src/cli/scout.ts:107`. A dashboard Scan (scout-ats) and
  scout-web do not obey a kept robots.txt, though two comments say scout-ats does
  (`_shared/http/transport.ts:43`, `_shared/robots/last-good-store.ts:133`).
- **Remote feeds skip robots.** `worker/src/cli/scout-remote.ts:34` is a plain `fetch` with no
  robots gate. The comment says RemoteOK's robots allows it; Jobicy and Arbeitnow are not covered
  by any check.
- **Lever has no identity field**, so the identity guard cannot protect Lever boards.
- **Workable adapter is unreachable code.** Wire it or delete it.
- **Workday and SmartRecruiters jobs cannot be bot-applied.** Workday is discovery only; SR pages
  fail the applier's robots check.
- **No scheduled normalizer.** `discovered` rows (web scout, screener fallback) wait for a manual
  `prescreen-drain.yml` run or the dashboard.

## Related docs

- [Screening](screening.md), [Matching and scoring](matching-and-scoring.md)
- [scout-ats](../../functions/scout-ats.md), [scout-web](../../functions/scout-web.md),
  [job-link-intake](../../functions/job-link-intake.md), [normalizer](../../functions/normalizer.md),
  [screener](../../functions/screener.md)
- [Robots gate](../../robots/robots-gate.md)
- [Pipeline end to end](../../architecture/pipeline-end-to-end.md)
- [Schema and status graph](../../db/schema-and-status-graph.md)
