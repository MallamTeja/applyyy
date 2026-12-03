# Web app reference (`apps/web`)

_Written 2026-12-03 against `origin/main` `515985a1`; lines on files changed since re-read at `73c0916b` (S23
accessibility, `0a493988`). Every `path:LINE` below holds on `73c0916b`.
If the code and this page disagree, the code wins: fix this page._

The web app is the operator console: a React + Vite + TypeScript single-page app that Vercel builds and serves
at https://applyyy.vercel.app/ on every push to `main` that touches it. It talks straight to Supabase (REST, RPC,
Storage, edge functions) with Teja's own session. It has no server of its own, except one Vercel function that
renders JavaScript-only job pages (`api/render-job-page.ts`, below).

Deeper product docs for two areas: [Approval queue](../product/features/approval-queue.md) and
[Answer bank and Settings](../product/features/answer-bank-and-settings.md). UI conventions: [docs/ui/](../ui/README.md).

---

## How to regenerate the facts on this page

| Fact | Command |
|---|---|
| Routes | `git grep -n "<Route path" -- apps/web/src/App.tsx` |
| Rail entries | `apps/web/src/app/routes.ts` (`CONSOLE_SECTIONS`) |
| Status edges a human may take | `select from_status, to_status, allowed_agents from application_status_transitions where 'human' = any(allowed_agents) order by 1,2` |
| Status counts (never quote an old one) | `select status, count(*) from applications group by 1` |
| Every edge function the browser calls | `git grep -n "invokeEdge\(\|invokeEdgeStream\(" -- apps/web/src` |
| Every RPC the browser calls | `git grep -n "\.rpc(" -- apps/web/src` |
| Web gate | `cd apps/web && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/vite build` |
| Web tests | `cd apps/web && node --test "test/**/*.test.ts"`; read `fail 0` together with a non-zero `tests` |
| Render-function tests | `node --test "api/_render/*.test.ts"` (repo root) |

---

## Rules every screen follows

| Rule | Where it is enforced |
|---|---|
| **No native browser dialogs, ever**: no `alert`, `confirm`, `prompt`, no `beforeunload`. First ordered 2026-11-01 14:04 IST ("no browser popups", `apps/web/src/app/InlineConfirm.tsx:3`), widened app-wide 2026-11-04 19:06 IST (`apps/web/src/features/settings/EligibilityAnswers.tsx:225-227`). | AST scan of all of `apps/web/src`: `apps/web/test/inlineConfirm.test.ts:11` (item 6). |
| A write with no undo confirms **inline**, with `InlineConfirm`. One open confirm in the whole app; Confirm runs the action at most once; focus starts on Cancel. | `apps/web/src/app/InlineConfirm.tsx:1-28`, `armConfirm` `:79`. Tests: `inlineConfirm.test.ts`, `inlineConfirmMountE2e.test.ts`. |
| **One click everywhere else** (Teja 2026-11-21 14:45, "one click everywhere, no confirm steps"). A reversible move has no confirm and offers Undo instead. | e.g. `apps/web/src/features/emails/EmailMonitoringPage.tsx:20`, `apps/web/src/features/discovery/rejectJob.ts:3-6`, `apps/web/src/features/approval/ApprovalQueuePage.tsx:531`. |
| A `<dialog>` element is allowed. It is page UI, not a browser popup. | `apps/web/src/features/discovery/AddJobLinkPanel.tsx:545`. |
| **Theming**: colours are `light-dark()` or semantic tokens from `tokens.css`. `[data-theme='dark']` colour rules are dead, because the default `system` theme removes the attribute. The one exception is `--lift` (a box-shadow). | `apps/web/src/app/theme.ts:17-21`, `:106`; `apps/web/src/styles/tokens.css:26`, `:48`. See [theming-convention.md](../ui/theming-convention.md). |
| **JSX comments between tags are `{/* */}`**. A `//` line there renders as visible text, and tsc does not catch it. | AST guard `apps/web/test/noJsxCommentText.test.ts:1-12`. |
| **No emoji** in source (Teja 2026-11-05: "looks like a vibe-coded app"). | `apps/web/test/noEmoji.test.ts:1`. |
| **A failed read is never shown as "empty"**. Not connected, signed out, read failed and truly empty are four different states. | `apps/web/src/data/readState.ts:96` (`classifyRead`); `apps/web/src/data/supabase.ts:56-62`. |
| **Stored URLs pass `safeHref`** before they become an `href` (blocks `javascript:` and `data:`). | `apps/web/src/app/safeHref.ts`; `apps/web/test/safeHref.test.ts`. |
| **Every edge call goes through `invokeEdge` / `invokeEdgeStream`** (one session-refresh rule). | `apps/web/src/data/edgeCall.ts:145`, `:265`; source scan `apps/web/test/edgeCallSites.test.ts`. |
| **Every human status move is an RPC**, `advance_application_status` with `p_agent: 'human'` (or `track_email_as_applied` on Emails). The browser never `UPDATE`s `applications.status`. | Repo `CLAUDE.md` §7; per page below. |

---

## Routing

`apps/web/src/App.tsx` holds the router. `apps/web/src/app/routes.ts` holds the rail and the route list.
Both read the same path strings.

- **One chunk per page** (Teja 2026-11-08, "pages are slow"). Each page loads through `React.lazy`
  (`lazyPage`, `App.tsx:62-71`). Vite then emits `/assets/<Page>-<hash>.js` per page. The shell, the error
  boundary and NotFound stay in the entry chunk. Guard: `apps/web/test/routeChunks.test.ts:1-9` reads the
  built `dist/`.
- **Per-route error boundary** (`guarded`, `App.tsx:76-88`): a crash in one page, or a chunk that fails to
  load, leaves the rail usable.
- **`/` redirects to `/approvals`** (`DEFAULT_ROUTE`, `routes.ts:148`; `App.tsx:118-121`).
- **Unknown paths show "Page not found"** (`App.tsx:93-106`, `:150`), not a silent redirect.
- **Tab title per route**: `documentTitleFor` (`routes.ts:158`), set by the shell (`AppShell.tsx:185`).
- **Queue prefetch**: `startQueuePrefetch(window.location.pathname)` runs at module load (`App.tsx:22`). The
  Approval queue read then starts before its chunk arrives.

| Path | Rail label | Page component (route line) | Folder |
|---|---|---|---|
| `/approvals` | Approval queue | `ApprovalQueuePage` (`App.tsx:123`) | `features/approval/` |
| `/pipeline` | Pipeline | `PipelinePage` (`:124`) | `features/pipeline/` |
| `/applied` | Applied jobs | `AppliedJobsPage` (`:126`) | `features/applied/` |
| `/discovered` | Discovered jobs | `DiscoveredJobsPage` (`:127`) | `features/discovery/` |
| `/manual-apply` | Manual apply | `ManualApplyPage` (`:129`) | `features/manual-apply/` |
| `/health` | System health | `HealthPage` (`:130`) | `features/health/` |
| `/emails` | Email monitoring | `EmailMonitoringPage` (`:131`) | `features/emails/` |
| `/referrals` | Referral queue | `ReferralOutreachPage` (`:134`) | `features/referral/` |
| `/nudges` | Follow-up nudges | `FollowUpNudgesPage` (`:136`) | `features/followup/` |
| `/skill-gap` | Skill gap analytics | `SkillGapPage` (`:138`) | `features/analytics/` |
| `/search-preferences` | Search preferences | `SearchPreferencesPage` (`:140`) | `features/settings/` |
| `/master-profile` | Master profile | `MasterProfilePage` (`:141`) | `features/settings/` |
| `/answer-bank` | Answer bank | `AnswerBankPage` (`:142`) | `features/settings/` |
| `/filters` | Filters | `FiltersPage` (`:143`) | `features/settings/` |
| `/watchlist` | Company watchlist | `WatchlistPage` (`:144`) | `features/settings/` |
| `/blocklist` | Blocklist | `BlocklistPage` (`:145`) | `features/settings/` |

Two folders have no route: `features/resume-preview/` (shared preview, used by Approval, Manual apply and
Applied) and `features/profile/` (`pdfExtractor.ts`, used by Master profile).

---

## Data layer (`apps/web/src/data/`)

| File | Job |
|---|---|
| `supabaseConfig.ts` | Decides "ready", "unconfigured" (console still opens) or "refused" (fatal). A non-anon key is refused (`resolveSupabaseConfig` `:87`, `describeRefusal` `:136`). Env names: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. |
| `keyRole.ts` | Reads the `role` claim of the key, so a pasted service-role key never ships in the bundle (`isBrowserSafeKey` `:94`). |
| `supabase.ts` | The one client, or `null` when unconfigured, never a stub that returns empty rows (`:56-64`). Session persists and auto-refreshes (`:71-72`). `supabaseStatus` names the missing env vars so a page shows a notice, not an empty table (`:93`). |
| `useAuth.ts` | Session state, sign-in, sign-up, sign-out (`useAuth` `:70`, `formatAuthError` `:53`). |
| `edgeCall.ts` | `invokeEdge` (`:145`): on a session 401 it refreshes once and retries once. If that fails it signs out **this browser only** and returns `signed_out` with `SIGNED_OUT_MESSAGE` (`:18`). Optional client timeout `EDGE_CLIENT_TIMEOUT_MS` = platform limit 150 s + 30 s (`:101-104`). `invokeEdgeStream` (`:265`) is the NDJSON variant used by the resume chat. |
| `readState.ts` | `classifyRead` keeps "not connected / signed out / failed / empty" apart (`:96`). |
| `useApplicationCounts.ts` | Shared store for the `application_status_counts` RPC (`:184`), shape-checked by `statusCounts.ts:40`. Read once per session and re-read when data moves, not on every click. |
| `humanLanes.ts` | The console's self-audit of human edges: which screen operates each one, `HELD_HUMAN_EDGES` (`:237`, held moves such as `needs_verification -> approved`), `RPC_ONLY_HUMAN_EDGES` (`:315`), `screenMoves` (`:332`). |
| `agentFreshness.ts`, `useAgentRuns.ts`, `ruleWarnings.ts` | System health: agent AGE from `agent_runs` (a dead-man's switch), window `RUN_WINDOW` (`useAgentRuns.ts:76`), skipped-rule warnings. |
| `discoveryService.ts` | Watchlist scan through `scout-ats` (`runWatchlistScan` `:235`, call `:262`), and the remote-feed schedule note (`:28`). The browser itself reads and writes no job rows here (`:3-4`). |
| `pipelineRunner.ts` | The bulk "Run pipeline" engine: normalizer, screener, matcher, tailor, auditor, `?limit=10` each (`:78-86`, `:219`). |
| `contract.ts` | Re-exports the domain types from `@applyy/shared-types`. Import domain types from here. |

### Edge cases (data layer)

- **Supabase not configured**: `supabase` is `null`, and each page shows "not connected" (`supabase.ts:56-64`). A non-anon key throws at startup on purpose (`supabaseConfig.ts:87`).
- **Session revoked elsewhere (401)**: one refresh, one retry, then local sign-out plus a plain sentence (`edgeCall.ts:145-167`). Test: `sessionRefresh.test.ts`.
- **Edge call never answers**: only callers that pass `timeoutMs` stop waiting, with `EdgeTimeoutError` (`edgeCall.ts:108`, `:126-143`). The request may still finish on the server. Other callers wait for the platform's own 504.
- **Counts RPC returns a malformed shape or null data**: shown as an error, never as a smaller count (`useApplicationCounts.ts:189-205`; `statusCounts.ts:40`).
- **A network throw on the counts read**: published as an error (`useApplicationCounts.ts:215-218`).

---

## Auth and the shell

**Sign-in** (`apps/web/src/features/auth/LoginPage.tsx`):
- Email + password through `signInWithPassword` (`LoginPage.tsx:78`; `useAuth.ts:171`). A sign-up mode exists (`LoginPage.tsx:84-95`).
- No email is pre-filled, "so the page never reveals which account exists" (`LoginPage.tsx:31`). `auth.test.ts:25` pins that no default email export exists.
- The client checks the password length (at least 6) (`LoginPage.tsx:58-61`).

**Shell** (`apps/web/src/app/AppShell.tsx`):
- While the stored session loads, it shows "Verifying operator session..." (`:223-232`). Without a user it renders `LoginPage` (`:235-237`).
- Rail from `CONSOLE_SECTIONS`, Command palette (Ctrl/Cmd+K, `CommandPalette.tsx`), theme toggle (`ThemeToggle.tsx`), sign-out (`:366`).
- **Manual apply badge and status counts refresh when data moves.** A `PerformanceObserver` watches finished `/rest/v1/rpc/*` and `/functions/v1/*` requests. Any of them counts as a possible move, and the re-reads are coalesced (`:108-135`). It also re-reads on a return to the tab after more than a minute. Test: `shellNoRefetchOnNavE2e.test.ts`.
- **Skip link.** "Skip to content" is the first Tab stop and jumps past the rail to `<main id="main">` (`AppShell.tsx:242`, `:380`; S23 A14).
- Toasts: `Toast.tsx`. Success and info close after 3.2 s; an error stays until its close button (`autoDismissMs`, `Toast.tsx:26`; S23 C6, closed).

### Edge cases (auth and shell)
- **Badge read fails**: the badge shows unknown (`null`), and the read time is reset so the next click retries (`AppShell.tsx:103`).
- **Wrong password / auth error**: shown through `formatAuthError` (`useAuth.ts:53`).
- **A chunk fails to load** (offline, or a deploy replaced it): caught by the per-route `ErrorBoundary` (`App.tsx:77-78`). The rail stays.

---

## Pages

### Approval queue (`/approvals`, `features/approval/`)

The only door to submission. Teja reads each tailored resume, edits it through the AI chat, then approves or
rejects it. Full detail: [approval-queue.md](../product/features/approval-queue.md).

- **Reads:** newest `master_profiles` plus `applications` at `awaiting_approval` with a `jobs!inner` join. Postings that are gone are excluded (`jobs.disappeared_at is null`). Ordered by `status_changed_at` desc (`queuePrefetch.ts:21-78`). Job descriptions load after first paint (`ApprovalQueuePage.tsx:1041`, `:1052-1061`). Chat threads come from `resume_chat_messages` (`resumeChat.ts:20`).
- **Writes:**
  - Approve and Reject go through `advance_application_status` (`ApprovalQueuePage.tsx:1358-1373`; args built at `supabase/functions/_shared/resume-edit/save-tailored-edit.ts:220-235`).
  - Edits go through `saveTailoredEdit` (`ApprovalQueuePage.tsx:2005`).
  - Attests write `master_profiles` first, then re-pin the row (`:1725`, `:1836`).
- **Edge functions:** `resume-assist` (`aiEdit.ts:1482`) and `dispatch-apply` (`dispatchApply.ts:38`).
- **Human edges** (`supabase/migrations/20260909234900_status_transition_guard.sql:131-132`):
  - `awaiting_approval -> approved` (Approve)
  - `awaiting_approval -> dropped_filter` (Reject; there is no `rejected` status)
- **Rulings:**
  - Check on Approve and hold for a second click (2026-11-05, `approveCheck.ts:1-2`).
  - Never a second confirm on Approve (2026-11-21 14:45, `ApprovalQueuePage.tsx:531`).
  - One-page rule live (2026-11-07 23:18 IST, `:1983`).
  - S24 claim notice (2026-11-24, `diffModel.ts:387`).
  - No Apply button in the chat (2026-11-21 15:34, `AiEditPanel.tsx:4-5`).

**Edge cases and failure modes**
- Queue read fails: "Could not reach the application queue…", never an empty "all done" state (`ApprovalQueuePage.tsx:803`).
- No client: "Not connected to the database. Nothing was recorded." (`:1221`).
- Stale row on Approve (another tab or agent changed it): `p_expected_updated_at` is sent for approvals, and the RPC refuses with PT409 (`save-tailored-edit.ts:234`, migration `20261008130000_advance_status_expected_updated_at_and_master_version.sql`). The card names the stale click (`ApprovalQueuePage.tsx:1392-1429`).
- Guard refusal 42501/23514: the row is re-read before anything is claimed (`:1387-1394`).
- Double click / Approve all: rows lock before the first await (`:1231-1235`). At most 4 settle at once (`SETTLE_CONCURRENCY`, `:402`).
- Edited row whose re-audit cannot run: held as `unverified` (fail closed) (`approveCheck.ts:79-107`).
- `resume-assist` 503 (Gemini busy): "The AI is busy right now; try again in a minute." (`aiEdit.ts:1340`, `:1504-1510`). 429 has no branch of its own: the function's message is shown verbatim if it has one (`aiEdit.ts:1512`).
- AI answer with an unknown op kind or a malformed list: the whole answer is refused (`aiEdit.ts:1521-1538`).
- A late AI answer after the page unmounts: no write (`approvalUnmountedWrite.test.ts`).
- `dispatch-apply` fails after a successful approve: "Approved, but GitHub did not start the run: …" (`ApprovalQueuePage.tsx:1201`). The approval stands.

### Pipeline (`/pipeline`, `features/pipeline/`)

A status board that reports and does not drive (`PipelinePage.tsx:3-7`). Columns come from `APPLICATION_STATUSES`;
counts come from `useApplicationCounts` (`:193`). Every "Move to X" button is rendered `disabled` (`:117`, `:169`).
A column head opens `PipelineDrawer`:
- The drawer reads `applications` with a jobs embed, 25 per page, newest first (`PipelineDrawer.tsx:143-155`).
- View resume appears only for a valid `tailored_profile` that carries `master_version` (`resumeSnapshot.ts:1-12`).
- The Interview tab reads `interview_prep_packs` (`InterviewPrepPanel.tsx:115-124`).
- "Send through pipeline" exists on `passed_filters` cards only (`DrawerAppCard.tsx:91`). It runs matcher, tailor, auditor through `invokeEdge(<step>?application_id=…)` (`rowPipelineDeps.ts:49`). Sends are paced 5 s apart: Teja 2026-11-07, about 20 sends in 5 minutes exhausted Gemini's per-minute quota (`DrawerAppCard.tsx:326-332`).
- The browser writes no status; each agent moves its own row.

**Edge cases and failure modes**
- Counts read fails: the board shows the error state of `useApplicationCounts`, never zeros (`useApplicationCounts.ts:189-218`).
- Double send of one row: a per-tab, module-level in-flight lock (`DrawerAppCard.tsx:93-122`).
- A step fails: Send names the step and quotes the function's own error (`pipelineStopReason.test.ts`).
- Signed out mid-run: the run stops, and later steps are recorded `not_run` (`pipelineRunner.ts:220-232`).

### Applied jobs (`/applied`, `features/applied/`)

Every application past a confirmed submit: its stage, the resume that was sent, and the timeline (approved
2026-11-04 20:20 IST, `AppliedJobsPage.tsx:2`).
- **Stages:** `applied`, `employer_screening` (shown as "Shortlisted", ruling 2026-11-04, `appliedView.ts:35`), `oa_pending`, `interview`, `offer`, `rejected` (`appliedView.ts:26-29`).
- **Reads:**
  - `applications` with jobs, `application_events` and `email_events` embedded, limit 500+1 (`AppliedJobsPage.tsx:76-81`, `:488-497`)
  - the live human edges from `application_status_transitions` (`:501-507`)
  - `apply_kit` notes for "Answers prepared" (`:530-541`)
  - signed URLs from the Storage buckets `resumes` and `screenshots` (`:263`, `:274`)
- **Writes:** `advance_application_status` as `human`, with `p_expected_updated_at` (`AppliedJobsPage.tsx:586`; `appliedView.ts:378-392`).
- **Human edges:**
  - `applied -> employer_screening|oa_pending|interview|rejected`
  - `employer_screening -> oa_pending|interview|rejected`
  - `oa_pending -> interview|rejected`
  - `interview -> oa_pending|offer|rejected`
  - All of the above: `20260909234900_status_transition_guard.sql:142-153`.
  - Plus `interview -> applied` (`20261112160000_interview_applied_human_correction.sql:25`).
- **Confirm:** InlineConfirm on every stage move (`AppliedJobsPage.tsx:286-319`).

**Edge cases and failure modes**
- Transition graph read fails: the row shows no buttons and the reason (`AppliedJobsPage.tsx:320-330`).
- Stale row: PT409, shown as "Not moved: this row changed since this page loaded. Reload, then try again." (`appliedView.ts:404`).
- No stored resume file: the page shows a rebuild, labelled "Rebuilt from the approved resume — not the uploaded file" (`AppliedJobsPage.tsx:161-162`).
- Double click on Confirm: `InlineConfirm` runs the action at most once (`InlineConfirm.tsx:14-15`).

### Discovered jobs (`/discovered`, `features/discovery/`)

Scouted jobs in two lanes: `discovered`, and "Ready to tailor" (`passed_filters`). The page always opens on Ready
to tailor (ruling 2026-11-01, `discoveredList.ts:360-365`). From here Teja can:
- add a job by link;
- scout the watchlist;
- send one card through the agents;
- reject or undo;
- run the typed-confirm bulk pipeline.

A job card opens its JD by mouse or keyboard (Enter/Space; `DiscoveredJobsPage.tsx:1255`). The JD panel is a
`role="dialog"` named by the job title; Escape closes it (`DiscoveredJobsPage.tsx:1406-1410`, `:607`). The Scan
modal is a labelled dialog too; Escape closes it only when no scan is running (`features/pipeline/DiscoveryModal.tsx:151`, `:198`).

- **Reads:**
  - `applications` with jobs, by lane status, 300 per page (`DiscoveredJobsPage.tsx:358-362`; `discoveredList.ts:70`, `:189`)
  - Ready to tailor hides gone postings (`disappeared_at is null`, `discoveredList.ts:195-205`). They are listed in the collapsed "Gone after Ready" section (`GoneAfterReady.tsx`, `discoveredList.ts:245-258`).
  - the full JD on modal open (`DiscoveredJobsPage.tsx:577`)
  - counts through the `application_status_counts` RPC
- **Writes:** only `advance_application_status` as `human`, from `rejectJob.ts:110`.
- **Human edges:**
  - Reject: `passed_filters -> dropped_filter` (`20260909234900_status_transition_guard.sql:112`)
  - Undo: `dropped_filter -> passed_filters` (`20261031200000_human_pasted_link_reenters_passed_filters.sql:34`)
  - Pasted link only: `discovered -> passed_filters` (`20261031200000…:32`)
- **Send / Run pipeline** take no human edge; the agents move rows. The steps differ by lane: Discovered runs normalizer → screener → matcher → tailor → auditor; Ready to tailor runs matcher → tailor → auditor (`supabase/functions/_shared/pipeline/row-pipeline.ts:47`, `:52`).
- **Rulings:**
  - A reject button on every card (2026-11-01, `DiscoveredJobsPage.tsx:26-27`).
  - Scouted jobs stop at Ready to tailor; only Add-job-link rows go straight to approval (2026-11-18 21:45, quoted at `apps/web/test/postscreenDrainTriggers.test.ts:1-3`; `discoveredList.ts:392`).
  - No-JD jobs land in Ready to tailor (2026-11-18 21:46, `discoveredList.ts:43`).
  - Bulk run needs the typed phrase `run all` (2026-10-09, `pipelineRunConfirm.ts:16`).

#### Add a job by link (`AddJobLinkPanel.tsx`)

A header button opens a `<dialog>` with one link box. There is no JD box since 2026-11-01 (`AddJobLinkPanel.tsx:7-9`).
- The browser calls `job-link-intake` with `{url}` (`:147-150`).
- The function inserts or revives the row at `passed_filters` as `human`.
- It then runs matcher, tailor and auditor server-side under `EdgeRuntime.waitUntil`, so the run survives a closed tab (ruling 2026-11-01, `AddJobLinkPanel.tsx:4`).
- The page polls `applications.status` every 4 s (`RUN_POLL_MS`, `:203`) and calls the run stalled after 180 s (`RUN_STALL_MS`, `:206`).
- **Pasted links skip robots.txt.** The fetch is user-triggered (Teja 2026-11-01 ~17:19 IST, `supabase/functions/job-link-intake/index.ts:207-214`). ATS board reads stay robots-gated.
- **Pasted foreign jobs ask first** (`e63f9793`, 2026-11-05). The function answers 409 `needs_confirm` with reason `work_auth` or `revive_dropped`. The panel asks with `InlineConfirm` and re-sends with the answers (`AddJobLinkPanel.tsx:81`, `:504-512`).

#### The Vercel render fallback (`api/render-job-page.ts`)

When a pasted page needs JavaScript to show its text, `job-link-intake` calls this Vercel Node function.
- **Who calls it and when:** the URL is fixed in `supabase/functions/job-link-intake/page-readers.ts:125`. The function forwards the caller's own bearer JWT (`:132-144`), with a 60 s client timeout (`:128`). It is called at most once per request (`handler.ts:346`).
- **Contract:** POST `{url}` (2000 characters at most) returns `200 {status:'ok', text, final_url}`. Errors are 400 refused, 401 unauthorized, 405 non-POST, 502 error (`api/render-job-page.ts:9-12`).
- **Auth:** the JWT is verified against Supabase Auth (`:726-734`). The user must equal the single app user, `APP_USER_ID` (`:112`, `:745`).
- **Hardening and budgets:**
  - five SSRF / hardening layers (`:14-37`)
  - render budget 45 s (`:77`), text cap 100 000 characters (`:75`), 5 redirects at most (`:89`)
  - runs on `playwright-core` with `@sparticuz/chromium` 140; `vercel.json:11-13` sets `maxDuration` 60 and bundles the Chromium binary
- **Tests:** `api/_render/` (Vercel skips `/_` paths, `:47-49`).

**Edge cases and failure modes**
- Lane read fails: the page shows the error and never also claims "zero jobs" (`discoveredJobsLoadError.test.ts`). A failed filter-rules read shows a warning beside the loaded rows (`discoveredRulesFailE2e.test.ts`).
- A row whose job embed is null: counted and shown, not dropped (`discoveredMissingJob.test.ts`).
- Reject where the graph has no human edge both ways: the button is not offered. A forced call is refused locally before any write (`rejectJob.ts:38-41`, `:106`).
- Repeated Reject: a same-status call is a no-op, so a retry is safe (`rejectJob.ts:17-18`).
- Intake answers 2xx with a malformed body: treated as an error, never as "added" (`AddJobLinkPanel.tsx:92-133`, `:173`).
- Intake answers quota (429), upstream_unavailable (503), disabled, posting_closed, not_a_job or needs_text: shown as a notice, not an error (`AddJobLinkPanel.tsx:70`, `:89`).
- Empty link box: no request is sent (`AddJobLinkPanel.tsx:144`).
- Server run stalls past 180 s: the panel offers the in-browser `SendThroughPipeline` (`AddJobLinkPanel.tsx:328`).
- Render function: no bearer token gives 401 (`api/render-job-page.ts:614-616`); a Supabase Auth outage gives 502 (`:625`).
- Watchlist scan returns an empty 2xx body: a message, not a throw (`watchlistScanEmptyBody.test.ts`). The client times out above the platform limit (`scanClientTimeout.test.ts`).
- Bulk run without the exact phrase, or with the counts not on screen: nothing is invoked (`pipelineRunConfirm.ts:26-40`).

### Manual apply (`/manual-apply`, `features/manual-apply/`)

Jobs Teja applies to by hand. Each card holds the worker's kit (pre-answered fields in form order), copy
buttons, the tailored resume, and resolve buttons (`ManualApplyPage.tsx:1-7`).
- **Rows:**
  - lanes `needs_verification` and `blocked_needs_human`
  - every `approved` row
  - kit rows at open statuses (`manualApplyData.ts:68`, `:84`; `KIT_OPEN_STATUSES`, `applyKit.ts:242`)
- **Bot can't apply** (Teja 2026-11-07 22:55 IST): "if something is not able to apply by bots, take the kit and push the job into the manual section … so the answer bank grows" (`botCantApply.ts:1-3`). The planner never ticks consent, certify, birth or pay-history fields, or any checkbox (`:11-13`).
- **Reads:**
  - `apply_kit` / `apply_kit_skipped` notes in `application_events` (`manualApplyData.ts:95-106`)
  - `applications` (`:120`)
  - Storage `resumes` (`ManualApplyPage.tsx:82`)
  - `answer_bank`
- **Writes:**
  - resolves go through `advance_application_status` (`advanceRecovery.ts:111`)
  - an answer to an open question upserts `answer_bank`, then calls `dispatch-apply` with `{kit_only:true}`. That rebuilds kits only, never runs the applier (`apps/web/src/features/settings/answerBankStore.ts:704-711`)
- **Human edges:**
  - `approved -> applied|failed` (`20261105121500_human_resolves_approved_from_manual_apply.sql:47`, `:49`)
  - `needs_verification|blocked_needs_human -> applied|failed`, narrowed in the web to applied/failed (`ManualApplyPage.tsx:242-252`)
  - A card at `applying` has no buttons: the worker owns it (`:16-17`).
- **Confirm:**
  - "I applied" is one click (Teja 2026-11-21 14:45, `ManualApplyPage.tsx:21`).
  - "Failed / skip" keeps `InlineConfirm` (`:22`).
  - The "Left your queue" Re-open (`failed -> needs_verification`) uses `InlineConfirm` (`LeftQueueSection.tsx:109-139`).

**Edge cases and failure modes**
- Kit note with a bad shape: the parse is all-or-nothing, so no partial kit is shown (`applyKit.ts:4-12`).
- No reason recorded for "Bot can't apply": the line prints "—", never a guess (`botCantApply.ts:5-7`).
- Approved row with no kit yet: listed as "Kit pending" with its approve time (`manualApplyKitPending.test.ts`). Kit skip codes `robots_refused`, `posting_closed` and `no_apply_url` are named instead of an endless "Kit pending" (`ManualApplyPage.tsx:294-302`).
- Stale row on resolve: PT409, then a re-read; "done" is never reported on a lost answer (`advanceRecovery.ts:69-73`, `:135-146`).
- Kit rebuild dispatch fails after an answer is saved: the result is `failed`, and the saved answer stands (`answerBankStore.ts:698`, `:713`).

### System health (`/health`, `features/health/`)

A dead-man's switch. Every agent panel shows an AGE from `agent_runs`, not a status, because a stopped scheduler
leaves a last row that says `succeeded` (`HealthPage.tsx:1-22`; `agentFreshness.ts:1-25`).
- **Other panels:** Gemini key pool, GitHub keepalive, manual-control coverage, and four recovery queues (`HealthPage.tsx:551`, `:575`, `:788-844`).
- **Recovery writes:** `advance_application_status` as `human`, with `p_expected_updated_at` always sent and a closed `source` union (`advanceRecovery.ts:41-45`, `:94`, `:111`). A move to `failed` carries reason `human_marked_failed` (`:86-93`).
- **Human edges** (`20260909234900_status_transition_guard.sql`):
  - `applying -> needs_verification` (`:138`). Blocked in the UI while the worker lease is live (`RecoveryQueue.tsx:17-18`).
  - `needs_verification -> applied|failed` (`:156`, `:158`)
  - `blocked_needs_human -> applied|dropped_filter|failed` (`:159-161`)
  - `failed -> needs_verification` (`:162`)
- **Held edge:** `needs_verification -> approved` would re-arm a real submit. "Teja has not ruled", so the web never offers it (`humanLanes.ts:245-252`).
- **Confirm:** `InlineConfirm` on every recovery move (`RecoveryQueue.tsx:636-696`).

**Edge cases and failure modes**
- The newest run failed while an older success exists beyond the 200-row window: the page looks the success up and never says "never succeeded" (`agentRunsBeyondWindow.test.ts`; `useAgentRuns.ts:144`).
- Stale row or guard refusal (PT409/42501/23514): the row is re-read, and the move is reported `stale` or `already there`, never `done` (`advanceRecovery.ts:135-146`).
- Live worker lease on an `applying` row: no move is offered (`RecoveryQueue.tsx:17-18`).

### Email monitoring (`/emails`, `features/emails/`)

Every job email the Gmail tracker captured, with class filters, "Not tracked", an in-app read mark, Add to
Applied, Link to, and an Insights panel (`EmailMonitoringPage.tsx:1-31`).
- **Reads:**
  - `agent_runs` for "Last checked" (`:114`)
  - `email_events` (`:428`)
  - `applications` with jobs (`:564`)
  - existing applications by `company_slug`, for the duplicate guard (`:658`)
- **Writes:**
  - `email_events.read_at`, in-app only and never Gmail's read state (`:622`)
  - `email_events.matched_application_id` (`:697`)
  - RPC `track_email_as_applied` (`:723-728`)
- **Edge function:** `gmail-sync` (`emailSync.ts:113`). The on-open sync is debounced to once a minute (`GMAIL_SYNC_DEBOUNCE_MS`, `emailSync.ts:25`). The debounce is advisory; the function's own cooldown is the real gate.
- **Human edge:** `discovered -> applied`, only through `track_email_as_applied`, in one transaction (`20261105124600_email_add_to_applied_and_read_at.sql`; `humanLanes.ts:315-322`).
- **Confirm:** one click, by ruling (`EmailMonitoringPage.tsx:20`).

**Edge cases and failure modes**
- `gmail-sync` is in cooldown: reported as `cooldown`, not an error (`emailSync.ts:42-43`).
- `gmail-sync` answers 503 (not configured), auth fails, or the network drops: a `failed` result; stored events are still shown (`emailSync.ts:44`, `:126`).
- Signed out during a sync: `failed` with the sign-in sentence (`emailSync.ts:116`).
- Duplicate job: when the company already has an application, Link is offered instead of Add (`EmailMonitoringPage.tsx:280-285`). Add on a job already in the pipeline says where it is (`:102`).
- One failed "Last checked" read does not erase a time already shown (`EmailMonitoringPage.tsx:438`).

### Referral queue (`/referrals`, `features/referral/`)

Referral-request drafts, a copy button, and a LinkedIn alumni search. Sending is manual (`ReferralOutreachPage.tsx:1-11`).
- **Reads:** `application_events` notes with `detail->>action = 'referral_outreach_drafted'`, limit 100, plus the sent markers (`:86-100`).
- **Write:** an append-only `application_events` insert as `human`, `action: 'referral_outreach_sent'` (`:199-211`).
- **Eligibility:** only rows at `awaiting_approval` or `approved` are drafted, per Teja's 2026-11-02 ruling (`:274-275`).

**Edge cases and failure modes**
- Read fails: an error state, distinct from the empty state (`ReferralOutreachPage.tsx:104-107`, `:151-153`).
- Double click on Mark sent: ignored while the insert is in flight, because each insert is a permanent row (`:193-196`).
- Insert refused: an error toast, and the card stays unsent (`:212-215`).
- No client: "Not connected to Supabase — sent state was not recorded." (`:190`).

### Follow-up nudges (`/nudges`, `features/followup/`)

Day-7 follow-up drafts with "Copy & Open Gmail". Sending is manual (`FollowUpNudgesPage.tsx:1-10`).
- **Reads:** `follow_up_nudges` where `status = 'pending'`, with an application/job embed (`:69-72`).
- **Writes:** Mark sent sets `{status:'sent', sent_at}`; Dismiss sets `{status:'dismissed'}` (`:142`, `:157`, `:160`).
- The header still mentions "snoozed" (`:9`), but no snooze exists.

**Edge cases and failure modes**
- Read fails or returns null data: an error state, never "no nudges" (`FollowUpNudgesPage.tsx:74-77`, `:99-101`).
- Update refused: a toast, and the card stays (`:143-146`). The card is removed only after the DB agrees (`:149`).
- Double click: not guarded. A repeated update writes the same status, so the result is the same (`:132-153`).

### Skill gap analytics (`/skill-gap`, `features/analytics/`)

A read-only bar chart of `skill_gap_reports` (`skill_name`, `demand_count`), ordered by demand (`SkillGapPage.tsx:87-91`). The table is written by the `skill-gap` function from the daily satellites workflow (`:134-136`).

**Edge cases and failure modes**
- No client, or the read fails: the error is shown instead of a chart (`SkillGapPage.tsx:76-78`, `:94-96`, `:117`).

### Configuration pages (`features/settings/`)

Six pages. Full detail: [answer-bank-and-settings.md](../product/features/answer-bank-and-settings.md).

| Route | Tables | Notes |
|---|---|---|
| `/search-preferences` | `search_preferences`, `system_settings` (`system_enabled`, `max_applications_per_day`, `auto_apply_on_approve`) | Remote policy is a closed two-value select. Spoken languages and work-auth countries save `null` (gate off) when empty. |
| `/master-profile` | `master_profiles` (insert-only versions) | The PDF is parsed in the browser and never uploaded (`features/profile/pdfExtractor.ts:7-9`). |
| `/answer-bank` | `answer_bank`; reads `unanswered_questions`, `master_profiles` | The only settings page with `InlineConfirm` (delete a custom question). |
| `/filters` | `filter_rules` | The retired rule types `staleness` and `per_company_weekly_cap` are hidden (`filtersStore.ts:33`). |
| `/watchlist` | `company_watchlist` | Scan calls `scout-ats`. SmartRecruiters is not addable (`companyCatalog.ts:63-82`). |
| `/blocklist` | `company_blocklist` | — |

**Edge cases and failure modes** (per page in the product doc). In short:
- A failed read blocks saves on Search preferences, Answer bank and Filters (`SearchPreferencesPage.tsx:141-144`; `answerBankStore.ts:501-510`; `storeReadErrorBlocksSave.test.ts`).
- A duplicate insert (23505) is shown as "already registered/on your blocklist" (`WatchlistPage.tsx:169`; `BlocklistPage.tsx:94-95`).
- Watchlist Remove asks first with an inline confirm (`WatchlistPage.tsx:474-504`, S23). Blocklist Unblock still deletes at once, with no confirm (`BlocklistPage.tsx:245-251`): audit finding C4 is half open.

### Resume preview (shared, `features/resume-preview/`)

Renders with the worker's own `renderResumeHtml`, imported by relative path from `packages/resume-template`. The
preview is therefore the bytes that are submitted; only the `<title>` changes (`renderPreview.ts:1-8`, `:23`,
`:43-60`).
- It is a sandboxed `srcdoc` iframe (`ResumePreview.tsx:289-292`), A4 width 794 px (`renderPreview.ts:72`).
- "Fitted to one page (smaller type)" shows when the template's ladder shrank the type (`ResumePreview.tsx:279-281`). The type never goes under 9.5 pt (`renderPreview.ts:32-33`).
- Preview links open in a new tab (Teja 2026-11-08, `renderPreview.ts:135-143`).
- **Visible URLs on the resume** (`c0fcebe4`) changed only `packages/resume-template` and the worker. The web gets them through that import, with no web-side code.

**Edge cases and failure modes**
- Pinned master version missing: the preview reads `master_profiles` at the pinned version (`ResumePreview.tsx:92-95`). It never falls back to the newest master; the Pipeline drawer's View resume has the same rule (`resumeSnapshot.ts:1-12`).

---

## AI edit ops: the web is the strict reader

`resume-assist` answers with a list of ops. The web reads them through a **closed union** of 12 kinds:
`edit`, `remove`, `add_skill`, `move`, `move_section`, `move_entry`, `move_skill`, `add_back`, `new_bullet`,
`remove_skill`, `remove_entry`, `set_role` (`AssistOp`, `apps/web/src/features/approval/aiEdit.ts:181-203`;
parsed by `readOp`).

**One unknown op refuses the whole answer** (`aiEdit.ts:1521-1523`): "The AI answer had an unexpected shape."

**Deploy order:** ship the web that reads a new op kind **before** `resume-assist` emits it. Otherwise every open tab
breaks on the first such answer (repo `CLAUDE.md` §3, 2026-11-04 `remove_skill`/`remove_entry`).

The server-only kinds `add_group` and `fit_group` are expanded server-side and never reach the wire
(`supabase/functions/resume-assist/assist.ts:86-87`). Parity test: `apps/web/test/aiEditContract.test.ts`.

---

## Is prod web current?

Vercel builds on a push to `main` when `apps/web`, `packages`, `supabase/functions/_shared`, `api` or the lock and
config files changed (`vercel.json:4`; guard `apps/web/test/vercelIgnoreCommand.test.ts`).

Check with **two sentinels**: one string that must be PRESENT, one that must be ABSENT. First prove that the ABSENT
one existed in the old source; otherwise the check passes vacuously. Page code lives in
`/assets/<Page>-<hash>.js`, not in `index-*.js`, so grep the chunks the entry imports.

```bash
# Every JS asset the live entry references, then grep each one.
base=https://applyyy.vercel.app
entry=$(curl -s $base/ | grep -o '/assets/index-[^"]*\.js' | head -1)
chunks=$(curl -s $base$entry | grep -o 'assets/[A-Za-z]*-[A-Za-z0-9_-]*\.js' | sort -u)
for c in $entry $chunks; do curl -s "$base/${c#/}" ; done > /tmp/web.js
grep -c "Only you can tell." /tmp/web.js     # PRESENT since 05585479 (S24 claim notice, diffModel.ts:405)
grep -c "alarm__heading" /tmp/web.js         # ABSENT since 05585479; existed before it:
# MSYS_NO_PATHCONV=1 git grep -n "alarm__heading" 05585479^ -- apps/web/src   -> DiffView.tsx:350
```

Pick fresh sentinels for each new change. Edge functions deploy separately (repo `CLAUDE.md` §3). As of
2026-12-03 the work after 2026-11-24 is on `main` with the function deploys still pending. Check function
`updated_at` with the Supabase MCP `list_edge_functions`.

---

## Tests (`apps/web/test/`)

Run from `apps/web`: `node --test "test/**/*.test.ts"`. The `*E2e` suites serve the built e2e bundle (`vite build
--mode e2e`) in Playwright and answer every Supabase call locally, so they never reach the live database. Each
suite's header says what it pins.

| Area | Suites |
|---|---|
| App-wide guards | `inlineConfirm`, `inlineConfirmMountE2e`, `noJsxCommentText`, `noEmoji`, `routeChunks`, `routes`, `theme`, `selfHostedFonts`, `safeHref`, `edgeCallSites`, `sessionRefresh`, `supabaseConfig`, `keyRole`, `auth`, `readState`, `statusCounts`, `shellNoRefetchOnNavE2e`, `vercelIgnoreCommand`, `e2eSuite`, `s23Static`, `s23Css`, `s23A11yE2e` |
| Approval | `approval*`, `approve*`, `aiEdit*`, `claimNotice`, `attestBullet`, `attestSkill`, `addSkill*`, `addableSkillMatrix`, `diffViewSlim`, `dockChatE2e`, `structureEditsUi`, `skillLineWrap`, `skillsGroupedDiff`, `assistStream`, `resumeChat`, `pageFitEdit`, `saveTailoredEdit`, `tailoredEdits`, `coverLetterStaleNotice` |
| Discovery / pipeline | `addJobLinkPanel`, `discovered*`, `discoveryNoFastPath`, `drawerSendPipeline`, `pipeline*`, `rowPipeline*`, `webScoutPanel`, `scan*`, `postscreenDrainTriggers`, `remoteDiscoveryRetired`, `jdPlainText`, `kitSkipNoApplyUrl` |
| Applied / manual / health / emails | `applied*`, `manualApply*`, `leftQueue*`, `needsYouQueues`, `receiptMarker`, `advanceRecovery`, `healthRuleWarnings`, `agentFreshness`, `agentRunsBeyondWindow`, `humanLanes`, `email*` |
| Settings | `answerBank*`, `eligibilityAnswers`, `unansweredQuestionsView`, `filters*`, `experienceCeilingDefault`, `searchPreferences*`, `smartRecruitersNotAddable`, `companyCatalog`, `watchlistScanEmptyBody`, `master*`, `storeReadErrorBlocksSave` |
| Resume preview | `resumePreview*` |

---

## Open questions and stale text found while writing this

- `FiltersPage.tsx:109-110` still says `degree_mismatch` is "Not enforced". Since `515985a1` the screener drops
  "Master's/PhD required" postings as `degree_mismatch` on its own (`supabase/functions/_shared/screen/degree-gate.ts:1-4`),
  with no `filter_rules` input. Should the note change? Decision for Teja; until it is made, the note misleads.
- Search preferences labels the salary fields "Min Salary (Floor)" and "Max Salary (Ceiling)" with no period
  (`SearchPreferencesPage.tsx:770-790`). The screener reads them as **per year** (`salary-screen.ts:13`).
- Stale comments: `aiEdit.ts:1145` ("nine shapes"; there are 12), `save-tailored-edit.ts:223` ("the two human
  edges out of awaiting_approval"; the re-tailor edge `awaiting_approval -> passed_filters` also exists),
  `FollowUpNudgesPage.tsx:9` ("snoozed").
