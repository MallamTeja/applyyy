# Worker CLIs (`worker/src/cli/`)

Each command-line entry point of the Playwright worker: what it does, how to run it, what it reads and
writes, which workflow runs it, and how it fails. Code citations are `path:LINE` on `main` at `73c0916b`.

Product view (what Teja sees, the lanes, the rulings in full): [auto-apply](../product/features/auto-apply.md)
and [manual apply lane](../product/features/manual-apply-lane.md). This page stays CLI-centric.

**Regenerate the facts on this page, never trust a count here:**

```bash
ls worker/src/cli/                                  # the CLIs (one section each below)
grep -n '"[a-z:-]*": "node' worker/package.json     # which have a pnpm script
gh run list --workflow=apply.yml --limit 10         # real start times of the applier (cron is best-effort)
gh run list --workflow=apply-kit.yml --limit 10     # kit sweeps
gh variable list | grep APPLYY_CRON_LIVE            # is scheduled apply live? (absent = dry)
```

## Shared facts for every CLI

- **Committed = live for the worker.** Every workflow below checks out the repo and runs `worker/src` at run
  time, so a push to `main` changes the next run. Edge functions are different: they run only after a deploy, and
  work on `main` past 2026-11-24 is deploy-pending as of 2026-12-03 (check with the Supabase MCP
  `list_edge_functions`, `updated_at`). `run-one` calls the DEPLOYED functions, so it runs the deployed version.
- **Sign-in:** every CLI except `resume-pages` signs in as the ordinary app user (anon key + JWT, RLS applies,
  never a service-role key), e.g. `worker/src/cli/apply.ts:122`. Env names: `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
  `APPLYY_APP_USER_EMAIL`, `APPLYY_APP_USER_PASSWORD`. A missing or blank one throws at startup
  (`worker/src/cli/apply.ts:32`).
- **Agent key:** CLIs that act as a machine agent send the header `x-applyy-agent-key`
  (`supabase/functions/_shared/db/agent-key.ts:16`) built from env `APPLYY_AGENT_KEY`
  (`supabase/functions/_shared/db/agent-key.ts:20`). Without it the DB refuses `claim_applications`,
  `release_application_claim`, `sweep_stale_claims` and `advance_application_status` with 42501 (repo
  `CLAUDE.md` §7). The value lives in Supabase secrets, GitHub secrets and Teja's Windows user env; never print it.
- **Kill switch:** `system_settings.system_enabled`; a missing or unreadable value reads as off
  (`worker/src/supabase-gateway.ts:277`).
- **Robots gate:** the applier, assist, rehearse and apply-kit all ask `packages/master-robots`
  (`packages/master-robots/src/gate.ts:282`) under the product token `applyy-applier`
  (`worker/src/apply-one.ts:65`, `worker/src/apply-one.ts:77`) BEFORE the form page opens. Only `allow` passes.
- **Resume send gate:** every render site (apply-one, apply-kit, assist, rehearse) goes through
  `renderResumePdf`, which refuses a PDF that is not exactly one page (`worker/src/render-resume-pdf.ts:116-126`,
  Teja 2026-11-07: "the tailored resume and the resumes after applying edits need to be in 1 page only, this is
  rule") and, since `c0fcebe4` (2026-12-02), a PDF whose text layer fails the ATS readability check or holds
  banned text (`worker/src/render-resume-pdf.ts:128-141`). The applier renders before `approved -> applying`, so a
  refusal leaves the row `approved` and nothing is sent.
- **Declarations:** the fill planner never ticks a declaration (Teja 2026-11-07: "the bot never ticks a
  declaration", `worker/src/plan-fill.ts:60`; tokens at `worker/src/plan-fill.ts:73`).
- **Status writes** go only through `advance_application_status` (`worker/src/supabase-gateway.ts:499`), wrapped
  by `guardedAdvance`. Edges are rows of `application_status_transitions`; read them live:
  `select from_status, to_status, allowed_agents from application_status_transitions where 'applier' = any(allowed_agents);`

**Tests and typecheck** (Git Bash, uppercase drive; vitest fails from a lowercase `/c/` cwd):

```bash
cd C:/Users/tejam/OneDrive/myproj/applyyy/worker && ./node_modules/.bin/vitest run
cd C:/Users/tejam/OneDrive/myproj/applyyy/worker && ./node_modules/.bin/tsc --noEmit
```

Run a CLI the same way: `cd C:/Users/tejam/OneDrive/myproj/applyyy/worker && node src/cli/<name>.ts …`, or
`pnpm --filter '@applyy/worker' run <script>` from the repo root.

---

## apply — the applier (`worker/src/cli/apply.ts`)

**What it does.** Claims `approved` applications in batches, opens each real ATS form, fills it from the answer
bank and master profile, attaches the rendered resume, and submits only when the run is LIVE. A dry run fills,
screenshots and releases the row at `approved`. The loop is `runApplierBatch` (`worker/src/claim-loop.ts:296`);
one row is `applyToOne` (`worker/src/apply-one.ts`).

**Run.** `pnpm --filter '@applyy/worker' run apply` (`worker/package.json:11`). Locally, set the env names below;
`HEADED=1` shows the browser (`worker/src/cli/apply.ts:75`).

**Env names.** The shared sign-in four, `APPLYY_AGENT_KEY` (required, `worker/src/cli/apply.ts:83`), `DRY_RUN`,
`APPLY_ONLY_ID`, `APPLY_MAX_SUBMITS`, `HEADED`, `GITHUB_OUTPUT` (Actions only).

**Safety gates, in order.**
- `SUBMISSION_IMPLEMENTED = true` (`worker/src/playwright-page.ts:29`): the build CAN submit (Teja's ruling
  2026-10-09, "the system submits by itself"). It does not make a run live.
- `DRY_RUN` must be the exact string `false` to submit; unset, blank, `False`, ` false` all stay dry
  (`worker/src/submission-mode.ts:54-85`).
- `APPLY_ONLY_ID`: absent = whole queue; set but not a UUID (blank included) refuses the run
  (`worker/src/claim-loop.ts:226`).
- **Submit cap 3 per run:** `DEFAULT_MAX_SUBMITS = 3` (`worker/src/claim-loop.ts:241`); `APPLY_MAX_SUBMITS` is
  parsed as digits only (`worker/src/claim-loop.ts:250`). Attempts = submitted + outcome-unknown
  (`worker/src/claim-loop.ts:361-365`). Also `system_settings.max_applications_per_day` over the last 24 h, live
  runs only (`worker/src/claim-loop.ts:372`, read at `:505`).
- **Circuit breaker** (live runs only): an unknown submit outcome, a captcha block, or any thrown error stops all
  further claims this run (`worker/src/claim-loop.ts:691-701`, `worker/src/claim-loop.ts:715-722`).
- Kill switch before claiming and again before each row (`worker/src/claim-loop.ts:492`, `:465`).
- Pre-submit re-check of today's gate config: a live run with no readable config throws before claiming
  (`worker/src/claim-loop.ts:524-533`).
- Robots gate before `goto` (`worker/src/apply-one.ts:697-745`). Workday rows are never opened
  (`worker/src/apply-one.ts:661`).

**Workflow: `.github/workflows/apply.yml`** (name `applyy applier (daily batch)`).
- Cron `30 2 * * *` = 08:00 IST (`.github/workflows/apply.yml:26`); GitHub starts it hours late, so read
  `gh run list` for real times.
- **Scheduled runs stay DRY unless the repo variable `APPLYY_CRON_LIVE` is exactly `true`**
  (`.github/workflows/apply.yml:174`; default `DRY_RUN=true` at `:169`). A live cron run takes the whole queue,
  bounded by `APPLY_MAX_SUBMITS: '3'` and the breaker.
- Dispatch inputs: `dry_run` (default `'true'`, `:30`), `apply_only_id` (`:39`), `drain_approved` (`:48`). A live
  manual run must name `apply_only_id` or `drain_approved=true`, else it exits 1 before claiming (`:196-200`).
  `drain_approved` raises the cap to 25 (`:206`) and may re-dispatch itself (`redispatch` job, `:270-287`;
  decision `shouldRedispatchDrain`, `worker/src/claim-loop.ts:203`).
- **One real submit of one row:**
  `gh workflow run apply.yml --ref main -f dry_run=false -f apply_only_id=<uuid>`.
  For a reCAPTCHA form, prefer local headed `assist` (below): CI runs from a datacenter IP (repo `CLAUDE.md` §1).
- Concurrency group `applyy-applier`, never cancelled mid-run (`.github/workflows/apply.yml:61-66`); 60-minute
  job timeout (`:73`). Secret names: the sign-in four, `APPLYY_AGENT_KEY`, `STORAGE_STATE_ENC_KEY` (passed, not read
  by any worker code per its own comment).

**DB.** RPCs: `sweep_stale_claims` (first, before the kill switch, `worker/src/claim-loop.ts:483`;
`worker/src/supabase-gateway.ts:291`), `claim_applications` with `p_status='approved'`
(`worker/src/supabase-gateway.ts:336`), `release_application_claim` (`worker/src/supabase-gateway.ts:195`),
`advance_application_status`. Tables: `agent_runs` (one row per run), `application_events`, `answer_bank`,
`master_profiles`, `system_settings`; screenshots to Storage bucket `screenshots`.
Edges, agent `applier` (`supabase/migrations/20260909234900_status_transition_guard.sql`):
`approved -> applying` (the only edge into `applying`), `applying -> applied`, `applying -> blocked_needs_human`,
`applying -> failed`; plus `approved -> blocked_needs_human`
(`supabase/migrations/20260910190000_fix_sweep_count_bootstrap_seed_and_blocked_edge.sql`).
`applying -> needs_verification` is `sweeper`/`human` only, which is where a stranded row goes.

### Edge cases and failure modes
- **Missing data:** a claimed row with no `apply_url` or a disappeared posting is "unusable": a live run parks it
  `approved -> blocked_needs_human`, a dry run holds and releases it (`worker/src/claim-loop.ts:386-430`;
  detection `worker/src/supabase-gateway.ts:410`).
- **Malformed config:** bad `APPLY_MAX_SUBMITS` or `APPLY_ONLY_ID` throws before the run row opens or anything is
  claimed (`worker/src/claim-loop.ts:250-266`, `:226-236`). Missing env throws at startup (`worker/src/cli/apply.ts:32-44`).
- **Timeout:** a hung page throws into the per-row catch; the row keeps its lease for the sweeper, and a live run
  trips the breaker (`worker/src/claim-loop.ts:702-722`). Wall-clock budget stops new rows (`run_budget`,
  `worker/src/claim-loop.ts:453`).
- **403/429/5xx upstream:** robots.txt `indeterminate` (timeout, 5xx, network) or `wait` releases the row
  untouched at `approved`; only a definite refusal parks it, live only (`worker/src/apply-one.ts:705-745`). A 4xx/5xx
  on the form page itself: not specifically handled in `apply.ts`; it surfaces as a page-level blocker or a thrown
  error (checked `worker/src/claim-loop.ts:639-722`).
- **Unknown submit outcome:** left at `applying` for the sweeper to route to `needs_verification`; never resubmitted
  (`worker/src/cli/apply.ts:187-193`, note write `worker/src/claim-loop.ts:673-685`).
- **Duplicate row:** the DB's one-application-per-posting trigger (23505,
  `supabase/migrations/20261121140000_guard_one_application_per_posting.sql`) is caught on `approved -> applying`;
  the lease is released and the row stays `approved` (`worker/src/supabase-gateway.ts:511`,
  `worker/src/apply-one.ts:1045-1060`). A row returned twice in one run is held, not re-processed
  (`worker/src/claim-loop.ts:577-583`).
- **Duplicate request:** two runs cannot overlap (concurrency group above); two claimers cannot hold one row
  (`claim_applications` lease).
- **Sweep failure:** `sweep_stale_claims` errors are rethrown, so the applier run fails before claiming
  (`worker/src/supabase-gateway.ts:292-306`).

---

## assist — headed assisted submit (`worker/src/cli/assist.ts`)

**What it does.** Opens ONE approved row's real form in a visible Chromium window, fills it, parks it at
`blocked_needs_human`, then waits. Teja reviews, clicks Submit himself, and answers `y`/`n` at the terminal; the
answer is recorded as `applied` or `failed`. The process never clicks Submit (`worker/src/cli/assist.ts:3-5`).
Preferred for reCAPTCHA forms, because it runs from Teja's own IP.

**Run.** `pnpm --filter '@applyy/worker' run assist -- --id <uuid>` (`worker/package.json:12`). `--id` is required
and UUID-checked (`worker/src/cli/assist.ts:50-62`). Always headed (`worker/src/cli/assist.ts:161`). Run
`rehearse` first.

**Env names.** The sign-in four and `APPLYY_AGENT_KEY` (required, `worker/src/cli/assist.ts:94-102`), from Teja's
local shell. No workflow runs it.

**S29 stale-claim sweep** (`970c4d22`, 2026-11-24). Right after sign-in and before the kill switch, assist calls the
shared `sweepStaleClaims` (`worker/src/cli/assist.ts:136-150`), so a row an earlier assist left at `applying`
(closed window, crash, Ctrl-C) is routed to `needs_verification` before a human touches it. A failed sweep is
logged and the flow continues. The other caller is the applier loop (`worker/src/claim-loop.ts:483`).

**DB.** Claim by id is a conditional UPDATE, not `claim_applications` (`worker/src/assist/supabase-assist-gateway.ts:137-170`,
lease 900 s at `:19`). Edges: `approved -> applying` and `applying -> blocked_needs_human` as `applier`
(`worker/src/assist/assisted-submit.ts:33`); then `blocked_needs_human -> applied|failed` as `human`
(`worker/src/assist/assisted-submit.ts:444-455`; edges in `supabase/migrations/20260909234900_status_transition_guard.sql`).
A move to `failed` carries `reason: human_did_not_submit` (`worker/src/assist/assisted-submit.ts:453-455`).

### Edge cases and failure modes
- **Missing data:** refused before any claim when the row is not visible, not `approved`, has no
  `tailored_profile`, no `apply_url`, a disappeared posting, or no master profile
  (`worker/src/assist/assisted-submit.ts:206-245`).
- **Robots refusal:** refused before the claim (`worker/src/assist/assisted-submit.ts:261`).
- **Timeout / navigation error:** `navigation_failed`, row untouched at `approved`, lease released in `finally`
  (`worker/src/assist/assisted-submit.ts:280-284`, `:469`).
- **403/429/5xx from the form:** not specifically handled; a failed `goto` is `navigation_failed`, a loaded error
  page is shown to the human (checked `worker/src/assist/assisted-submit.ts:276-284`).
- **No answer / Ctrl-C / EOF:** the row stays `blocked_needs_human` (`left_blocked`); only exact `y` or `n` counts
  (`worker/src/assist/assisted-submit.ts:144-151`, `worker/src/cli/assist.ts:66-83`).
- **Duplicate row:** the per-posting trigger refusal returns `duplicate_already_applied`, row stays `approved`
  (`worker/src/assist/assisted-submit.ts:291-307`). **Duplicate request:** the claim matches only an unclaimed
  `approved` row, so a second assist on the same id is refused (`worker/src/assist/assisted-submit.ts:264-266`).
- **Park write fails:** `park_failed`; the row may sit at `applying` until the next sweep
  (`worker/src/assist/assisted-submit.ts:410`).

---

## rehearse — read-only preflight for assist (`worker/src/cli/rehearse-assist.ts`)

**What it does.** Proves a first assisted submit without doing one. Checks env names, the agent key against its
seeded digest (without printing either), row owner and status, kill switch, `auto_apply_on_approve`, daily cap,
the latest apply kit, posting open (Greenhouse API), Workday, a sign-in check, then rehearses every assist step up
to the click on the real form through a read-only page. Writes nothing (`worker/src/cli/rehearse-assist.ts:3-12`).
Exit 0 = ready, 2 = waiting on Teja, 1 = not ready (`worker/src/cli/rehearse-assist.ts:255-263`).

**Run.** `pnpm --filter '@applyy/worker' run rehearse -- --id <uuid>` (`worker/package.json:13`). Loads `.env` from
the repo root if present (`worker/src/cli/rehearse-assist.ts:115`). Reads the DB through
`supabase db query --linked` with `SUPABASE_ACCESS_TOKEN` removed from the child env
(`worker/src/cli/rehearse-assist.ts:76-96`), so the Supabase CLI must be linked.

**Env names.** `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APPLYY_APP_USER_EMAIL`, `APPLYY_APP_USER_PASSWORD`,
`APPLYY_AGENT_KEY` (`worker/src/cli/rehearse-assist.ts:55`). No workflow.

**DB.** SELECTs only: `applications`, `jobs`, `system_settings`, `application_events` (kit note, 24 h `applied`
count), `master_profiles`, `answer_bank`, `company_watchlist`. No RPC, no status edge.

### Edge cases and failure modes
- **Missing data:** a missing env name is `WAIT`; no such row is `FAIL` (`worker/src/cli/rehearse-assist.ts:122-124`, `:153-157`).
- **Malformed CLI output:** a `db query` answer with no `rows` array reads as no rows, so it reports
  "no such application" (FAIL, never PASS) (`worker/src/cli/rehearse-assist.ts:89-91`).
- **Timeout / 403/429/5xx:** the Greenhouse posting check counts any non-200 as `FAIL`
  (`worker/src/cli/rehearse-assist.ts:180`); robots verdicts other than `allow` are `FAIL`
  (`worker/src/cli/rehearse-assist.ts:230`). No retry.
- **Duplicate request:** harmless; it writes nothing.

---

## apply-kit — manual apply kits (`worker/src/cli/apply-kit.ts`)

**What it does.** For a row waiting on Teja, opens its live form, plans every field from our data, renders a fresh
resume with the latest master's identity, and appends ONE `application_events` note of kind `apply_kit`. It never
claims, moves, fills or submits (`worker/src/cli/apply-kit.ts:13-16`). This is the Manual apply lane's input:
Teja ruled 2026-11-07 22:55 "if something is not able to apply by bots take the kit and push the job into manual
section" (memory `applyyy-bot-cant-apply-goes-manual`).

Two modes: `--id <uuid>` (or `APPLY_KIT_ID`) builds one kit; no id runs the SWEEP
(`worker/src/cli/apply-kit.ts:3-6`). The sweep lives in `worker/src/apply-kit-sweep.ts`, a library with no `main()`
of its own (its header says the CLI runs `main()` on import, `worker/src/apply-kit-sweep.ts:34`).

**Kits are made by the system** (Teja 2026-10-24 16:20: "the kits need to generated automatically by system,
dynamically not by you"; `worker/src/apply-kit-sweep.ts:1-2`). Triggers in `.github/workflows/apply-kit.yml`:
after every applier run (`workflow_run` on `applyy applier (daily batch)`, `:21-25`), a daily backstop cron
`0 12 * * *` (`:29`), and `workflow_dispatch` with optional `application_id` (`:32-40`), which dispatch-apply sends on
every approve (`:15`). A row is due when it sits in `KIT_STATUSES` (`approved`, `applying`, `needs_verification`,
`blocked_needs_human`, `worker/src/apply-kit.ts:39`) with no kit newer than its last status change, answer edit or
master save (`worker/src/apply-kit-sweep.ts:4-8`).

**Run.** No pnpm script. `cd C:/Users/tejam/OneDrive/myproj/applyyy/worker && node src/cli/apply-kit.ts --id <uuid>`,
or as the workflow does: `pnpm --filter '@applyy/worker' exec node src/cli/apply-kit.ts`
(`.github/workflows/apply-kit.yml:133`).

**Env names.** Sign-in four, `APPLYY_AGENT_KEY` (required: the note insert is admitted for agent `applier` only
with it, `worker/src/cli/apply-kit.ts:96-97`), `APPLY_KIT_ID`, `APPLY_KIT_SWEEP_CAP` (default 25, digits only,
`worker/src/cli/apply-kit.ts:59-66`), `HEADED`, `GITHUB_RUN_ID`, `GITHUB_OUTPUT`.

**Safety.** The sweep honours the kill switch; a single `--id` run does not read it
(`worker/src/cli/apply-kit.ts:10-11`, sweep check `worker/src/apply-kit-sweep.ts:206`). Robots gate before the page
load; a definite refusal gets a resume-only kit and the form is never opened (`worker/src/apply-kit.ts:290-299`).
Logs carry no field values (`worker/src/cli/apply-kit.ts:162-165`). Concurrency group `applyy-apply-kit`
(`.github/workflows/apply-kit.yml:49-54`). Re-dispatch for leftover rows via `shouldRedispatch`
(`worker/src/apply-kit-sweep.ts:310-316`, job at `.github/workflows/apply-kit.yml:157-175`).

**DB.** Reads `applications`, `jobs`, `master_profiles`, `answer_bank`, kit notes; writes one `application_events`
note (`apply_kit` or `apply_kit_skipped`, `worker/src/cli/apply-kit.ts:184`) and one resume upload. No status edge.

### Edge cases and failure modes
- **Missing data:** wrong status or missing row throws (`worker/src/apply-kit.ts:270-276`); no master profile throws
  (`worker/src/apply-kit.ts:282`); no `apply_url` is a typed skip `no_apply_url` (`worker/src/apply-kit.ts:460`).
- **Malformed data:** an unreadable kit-inputs timestamp throws the whole sweep (`worker/src/apply-kit-sweep.ts:226`).
  A page that is not a form gets a resume-only kit; only the page's own evidence makes `posting_closed`
  (`worker/src/apply-kit.ts:310-323`).
- **Timeout:** the run stops starting rows after the 3000 s budget (`worker/src/cli/apply-kit.ts:181`,
  `worker/src/apply-kit-sweep.ts:252-256`); a per-row timeout is a per-row failure, the others still run
  (`worker/src/apply-kit-sweep.ts:268-298`).
- **403/429/5xx:** robots `wait`/indeterminate throws a plain error (row stays due, run red)
  (`worker/src/apply-kit.ts:299`). A 4xx/5xx on the form page: not specifically handled; it ends as a resume-only kit
  or a failure (checked `worker/src/apply-kit.ts:302-323`).
- **Duplicate request:** a second sweep queues behind the first and re-reads what is still due
  (`.github/workflows/apply-kit.yml:49-54`). A failed row turns the run red after every other row had its turn
  (`worker/src/cli/apply-kit.ts:197`).

---

## run-one — matcher, tailor, auditor for one row, or resume stalled rows (`worker/src/cli/run-one.ts`)

**What it does.** Two modes, never "the whole queue" (`RunMode`, `worker/src/cli/run-one.ts:123`):

1. **One row by id** (`--id <uuid>`): pushes ONE application through `matcher -> tailor -> auditor` by POSTing the
   deployed edge functions with `?application_id=` (`worker/src/cli/run-one.ts:325`), re-reading the row's status after
   each step and stopping at the first step that fails or does not move it (`worker/src/cli/run-one.ts:183-218`).
   Skips a step whose input status the row is not in, so a resumed run continues (`worker/src/cli/run-one.ts:16-24`).
2. **Stalled-row resume** (`--resume-stalled`, since `c8eee58d`): finishes rows Teja already started that stalled.
   Runs `tailor -> auditor` only (`RESUME_STEPS`, `worker/src/cli/run-one.ts:33`); the matcher is never called, so
   scouted rows still stop at Ready to tailor (Teja 2026-11-18 21:45). `runPipeline` takes its step list as a required
   argument, so the resume path cannot reach the matcher by a forgotten default (`:183`).

Never submits; stops at `awaiting_approval` at the latest.

**Which rows the resume picks** (`partitionStalled`, `worker/src/cli/run-one.ts:95`):
- status in `scored | tailored | audit_clean | audit_flagged` (`RESUME_STATUSES`, `:60`);
- the row's FIRST `-> scored` event is at or after `RESUME_CUTOVER_ISO` (`:46`). That cutover is when the scheduled drain
  stopped scoring (2026-11-18); every matcher run since is a one-row, human-chosen call. A row scored before it, or
  never scored, is not resumed;
- no status change for 6 h (`RESUME_STALE_MS`, `:51`), so an in-flight row is never resumed twice;
- stalled no longer than 72 h (`RESUME_MAX_STALL_MS`, `:58`). Older rows are logged by id as "need a human", never
  retried, so a row that always fails cannot hold a slot forever;
- oldest stall first, at most 5 rows per run (`RESUME_MAX_ROWS`, `:53`), one row at a time.

**Run.** `pnpm --filter '@applyy/worker' run run-one -- --id <uuid>` or `... -- --resume-stalled`
(`worker/package.json:14`). Exactly one of the two; anything else (extra flags, both, neither) is a usage error before
any network call (`parseMode`, `worker/src/cli/run-one.ts:126`).
Workflow `.github/workflows/run-one.yml`:
- dispatch with `application_id` = mode 1; dispatch with `resume_stalled` ticked = mode 2; the validate step refuses
  both or neither (`.github/workflows/run-one.yml:81-97`);
- schedule `23 3,11,19 * * *` UTC, three slots a day, always mode 2 (`.github/workflows/run-one.yml:22`, `:76`). A
  schedule never runs an id;
- runs `node worker/src/cli/run-one.ts --resume-stalled` or `--id "$APPLICATION_ID"` (`.github/workflows/run-one.yml:137-141`);
- concurrency keyed per id, one shared group for every resume run (`.github/workflows/run-one.yml:51-56`); 30-minute
  timeout (`:66`).

**Env names.** The sign-in four only (`worker/src/cli/run-one.ts:302-308`). No agent key: the edge functions
advance status server-side.

**DB.** Reads `applications.status`; the resume also reads `applications` (`id, status, status_changed_at`) and
`application_events` (`application_id, created_at` where `to_status = 'scored'`) (`worker/src/cli/run-one.ts:264`, `:277`).
Writes nothing itself. Edges are taken by the edge functions, not this process:
`passed_filters -> scored|dropped_filter` (matcher, mode 1 only), `scored -> tailored` (tailor),
`tailored -> audit_clean|audit_flagged -> awaiting_approval` (auditor).

**Check it live.** `gh run list --workflow=run-one.yml --limit 10` (scheduled runs show event `schedule`); the log
line `resume-stalled: N row(s) selected` names the ids.

### Edge cases and failure modes
- **Missing data:** a missing or invisible row reads as status `null`; every step is skipped (`worker/src/cli/run-one.ts:194`).
  Resume: a row with no `-> scored` event, or any missing field, is never resumed (`worker/src/cli/run-one.ts:268-294`).
- **Malformed data:** a non-JSON body is kept as raw text and printed (`worker/src/cli/run-one.ts:330-338`); a 200
  body with `success:false` or `failures` stops the run (`worker/src/cli/run-one.ts:171-178`). A timestamp that is not
  ISO with a zone reads as unreadable and keeps the row out of the resume (`worker/src/cli/run-one.ts:81`).
- **Unknown flag:** refused before any network call; it used to be ignored, so a typo like `--dry-run` ran live
  calls (`worker/src/cli/run-one.ts:127-131`).
- **Resume read error:** the candidate or event read failing fails the run; it never reads as "nothing stalled"
  (`worker/src/cli/run-one.ts:266`, `:279`).
- **Timeout:** not handled in code (no fetch timeout at `worker/src/cli/run-one.ts:325`); the 30-minute job timeout
  ends it.
- **403/429/5xx:** one attempt, no retry; `!res.ok` stops that row and prints the body (`worker/src/cli/run-one.ts:200-210`).
  In the resume, a stopped row turns the run red, but the other rows still run (`worker/src/cli/run-one.ts:377`).
- **Always-failing row:** retried on each tick for up to 72 h (about 9 attempts), then only logged as "need a human"
  (`worker/src/cli/run-one.ts:112`, `:369`).
- **Vacuous success:** a row at a status no step reads (e.g. already `awaiting_approval`) skips all three and still
  exits 0 (`worker/src/cli/run-one.ts:194-217`). A resume run with nothing stalled exits 0 and logs `none`.
- **Duplicate request:** two dispatches for the same id queue, never run together; two resume ticks share one group
  (`.github/workflows/run-one.yml:51-56`).

---

## scout — ATS board discovery (`worker/src/cli/scout.ts`)

**What it does.** Polls every enabled `company_watchlist` board through the shared ATS adapters, reads every page,
dedupes postings into `jobs`, screens them with the shared screener, and upserts `applications` at
`passed_filters` or `dropped_filter`. If the screener context cannot load, rows are inserted at `discovered` and the
run closes failed (`worker/src/cli/scout.ts:270-281`, `:484-486`). Also marks disappeared postings and does capped
Workday detail reads.
The jobs write (stored lookup, insert-only new rows, refresh of re-sighted rows, raced-id lookup) is
`persistJobBatch`, one loop shared with the edge scout since `e858d348` (`worker/src/cli/scout.ts:445`;
`supabase/functions/_shared/scout/persist-jobs.ts:75`, re-exported by `worker/src/scout/persist-jobs.ts:24`).

**Run.** `pnpm --filter '@applyy/worker' run scout` (`worker/package.json:16`); `--force` or `SCOUT_FORCE=true`
discovers while the kill switch is off (`worker/src/cli/scout.ts:90`). Workflow `.github/workflows/scout.yml`: cron
`17 0,2,5,7,10,12,14,17,19,22 * * *` (`:41`), dispatch input `force` (`:44`), concurrency `applyy-scout` (`:55`),
25-minute timeout (`:69`).

**Env names.** Sign-in four, `APPLYY_AGENT_KEY` (the robots last-good store's RPCs refuse a client without it,
`worker/src/cli/scout.ts:48-50`), `SCOUT_FORCE`.

**DB.** `agent_runs` (own row), `system_settings`, `company_watchlist` (poll and failure marks), `jobs`,
`applications` (upsert on `user_id,job_id`, `worker/src/cli/scout.ts:488-493`), robots last-good store
(`worker/src/cli/scout.ts:107`, S16, on `main` since `515985a1`). Inserts are not transitions; the insert guard
allows `discovered|passed_filters|dropped_filter` only (repo `CLAUDE.md` §7).

### Edge cases and failure modes
- **Missing data:** a missing settings row reads as switch off (`worker/src/cli/scout.ts:179`); a watchlist read
  error fails the run (`worker/src/cli/scout.ts:215`).
- **Malformed data:** a board answering with another company's jobs is refused by the identity guard and marked
  failed (`worker/src/cli/scout.ts:364-382`).
- **Timeout:** each page fetch has its own timeout and throws (`worker/src/scout/board-pages.ts:134-137`); the run
  budget stops before the job timeout (`worker/src/cli/scout.ts:604-605`).
- **403/429/5xx:** a non-2xx board page throws and the board gets a failure mark
  (`worker/src/scout/board-pages.ts:142`, `worker/src/cli/scout.ts:566-568`). robots.txt 429/5xx is
  `RobotsUnavailableError`: board skipped, no failure counted, retried next run (`worker/src/cli/scout.ts:554-563`).
  A board in a long failure streak is polled at most once per 24 h (`worker/src/cli/scout.ts:314-316`).
- **Duplicate row:** `ignoreDuplicates` on `user_id,job_id` (`worker/src/cli/scout.ts:490-493`); one fingerprint per
  batch via `dedupeByFingerprint`. **Duplicate request:** concurrency group `applyy-scout`.

---

## scout-remote — remote feed discovery (`worker/src/cli/scout-remote.ts`)

**What it does.** Fetches the RemoteOK, Jobicy and Arbeitnow feeds, screens postings through the same path as the
ATS scout, inserts jobs and applications, and runs a duplicate sweep that moves aggregator copies whose
employer-ATS twin exists to `dropped_duplicate` (`worker/src/scout/remote-run.ts:481-492`).

**Run.** `pnpm --filter '@applyy/worker' run scout:remote [-- --dry-run] [-- --force]` (`worker/package.json:17`;
flags `worker/src/cli/scout-remote.ts:44-46`). Workflow `.github/workflows/scout-remote.yml`: cron `30 1 * * *`
(`:20`), dispatch inputs `dry_run` (boolean, default false, `:25`) and `force` (`:33`), concurrency
`applyy-scout-remote` (`:49`).

**Env names.** Sign-in four, `APPLYY_AGENT_KEY` (needed only by the duplicate sweep; unset still allows inserts,
`worker/src/cli/scout-remote.ts:49-52`), `SCOUT_DRY_RUN`, `SCOUT_FORCE`.

**DB.** `agent_runs`, `system_settings`, `company_watchlist`, `jobs`, `applications`; RPC
`advance_application_status` as `scout_aggregator`. Edges `passed_filters|scored|tailored|audit_clean|... ->
dropped_duplicate` (`supabase/migrations/20261110160000_aggregator_twin_dropped_duplicate.sql`). A dry run writes
nothing.

### Edge cases and failure modes
- **Missing data:** a feed posting with no title/company or no http(s) apply URL is refused and counted
  (`worker/src/scout/remote-run.ts:381`). A failed twin lookup drops nothing (`worker/src/scout/remote-run.ts:14`).
- **Timeout:** 60 s per feed fetch (`worker/src/cli/scout-remote.ts:34`).
- **403/429/5xx:** a non-2xx throws and that feed is named failed; the other feeds still run
  (`worker/src/cli/scout-remote.ts:36`, `worker/src/scout/remote-run.ts:372-378`). All feeds down = failed run
  (`worker/src/scout/remote-run.ts:603`). No retry. **No robots.txt check on the feed URLs:** not handled (checked
  `worker/src/cli/scout-remote.ts:31-39`; the comment at `:32-33` cites RemoteOK's robots allowing `/`).
- **Kill switch read error:** failed run, never read as "off" (`worker/src/scout/remote-run.ts:342-348`).
- **Duplicate row:** dedupe by fingerprint before insert (`worker/src/scout/remote-run.ts:394`). The sweep's RPC
  passes `p_expected_updated_at`, so a row changed since the read is refused (`worker/src/scout/remote-run.ts:491`).

---

## keepalive — Supabase idle-pause guard (`worker/src/cli/keepalive.ts`)

**What it does.** Signs in and reads `system_settings` so Postgres sees activity (a free project pauses after one
idle week), recording a `keepalive` row in `agent_runs` (`worker/src/cli/keepalive.ts:91-137`). The 60-day GitHub
cron-disable guard is the workflow's separate git-push step, not this script (`worker/src/cli/keepalive.ts:9-17`).

**Run.** `pnpm --filter '@applyy/worker' run keepalive` (`worker/package.json:15`). Workflow
`.github/workflows/keepalive.yml`: cron `15 6 */3 * *` (`:29`), dispatch with no inputs, 5-minute timeout.

**Env names.** The sign-in four (`worker/src/cli/keepalive.ts:42-45`). No agent key.

### Edge cases and failure modes
- **Missing data:** zero settings rows still closes `succeeded`, with `rows_in` 0 visible on the run row
  (`worker/src/cli/keepalive.ts:108-116`).
- **Query error / 5xx:** supabase-js errors are checked, the run row closes `failed`, exit 1
  (`worker/src/cli/keepalive.ts:104-106`, `:122-135`).
- **Timeout:** not handled in code; the 5-minute job timeout ends it. A crash leaves a visible `running` row.
- **Duplicate request:** harmless (one read, one run row each).

---

## resume-pages — real page count of resumes (`worker/src/cli/resume-pages.ts`)

**What it does.** Measuring stick for the one-page rule: for each row in a `supabase db query` JSON file, renders
the resume with the same HTML and `page.pdf()` options as the send path and prints one JSON line (id, status,
typography step, model verdict `fitsOnePage`, real page count). It does NOT call `renderResumePdf`, because that
throws on a two-page resume (`worker/src/cli/resume-pages.ts:12-13`). Read-only.

**Run.** No pnpm script, no workflow. Usage at `worker/src/cli/resume-pages.ts:3-6`:
`env -u SUPABASE_ACCESS_TOKEN supabase db query --linked -f q.sql > rows.json`, then
`node src/cli/resume-pages.ts rows.json` from `worker/`.

### Edge cases and failure modes
- **Missing argument:** exit 2 with usage (`worker/src/cli/resume-pages.ts:24-29`).
- **Malformed file:** no `rows` array, or an empty one, throws (`worker/src/cli/resume-pages.ts:36`). A row whose
  `tailored_profile` is null or malformed: not handled; the render throws and ends the run (checked
  `worker/src/cli/resume-pages.ts:45-47`).
- **Timeout / 403/429/5xx / duplicates:** not applicable; no network beyond local Chromium.
