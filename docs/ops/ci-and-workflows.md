# CI and GitHub Actions workflows

_Rewritten 2026-12-03 against origin/main `515985a1`. Line numbers are on that commit._

Every file in `.github/workflows/`: what starts it, what it runs, which secrets and variables it
reads, and what stops it from doing harm. The workflow files are the source of truth. Each one
carries long comments with the "why". Read them before you change a trigger, a cap or a guard.

Regenerate the list of workflows:

```bash
git ls-files .github/workflows
```

## Contents

- [Quick table](#quick-table)
- [Rules for every workflow](#rules-for-every-workflow)
- [How to read "CI is green"](#how-to-read-ci-is-green)
- One section per workflow: [ci.yml](#ciyml), [apply.yml](#applyyml), [apply-kit.yml](#apply-kityml),
  [scout.yml](#scoutyml), [scout-remote.yml](#scout-remoteyml), [jd-refetch.yml](#jd-refetchyml),
  [scout-ats-daily.yml](#scout-ats-dailyyml), [postscreen-drain.yml](#postscreen-drainyml),
  [prescreen-drain.yml](#prescreen-drainyml), [pregate-sweep.yml](#pregate-sweepyml),
  [run-one.yml](#run-oneyml), [satellites.yml](#satellitesyml), [keepalive.yml](#keepaliveyml),
  [jobs-tombstone.yml](#jobs-tombstoneyml), [workday-egress-probe.yml](#workday-egress-probeyml)
- [Tests that guard the workflow files](#tests-that-guard-the-workflow-files)

## Quick table

Cron times are UTC. IST is UTC + 5:30. The cron line is the plan, not the start time (see below).

| File | Triggers | Cron (UTC) | Writes live data? | Safe default |
|---|---|---|---|---|
| `ci.yml` | push to `main`, PR to `main` | none | No | Needs no secrets |
| `apply.yml` | schedule, manual | `30 2 * * *` | Yes (submits) | Dry unless `APPLYY_CRON_LIVE` is exactly `true` (cron) or `dry_run=false` (manual) |
| `apply-kit.yml` | after `apply.yml`, schedule, manual | `0 12 * * *` | Yes (kit notes only, no status) | Never submits |
| `scout.yml` | schedule, manual | `17 0,2,5,7,10,12,14,17,19,22 * * *` | Yes (jobs, applications) | Respects the kill switch unless `force=true` |
| `scout-remote.yml` | schedule, manual | `30 1 * * *` | Yes (jobs, applications) | `dry_run` input (manual only) |
| `jd-refetch.yml` | schedule, after `scout.yml`, manual | `7 5,13,21 * * *` | Yes (JD text, status moves to `awaiting_approval`) | Row cap 30, chain depth cap 8 |
| `scout-ats-daily.yml` | schedule, manual | `41 1 * * *` | Yes (`jobs.disappeared_at`, `posting_closed` notes) | Liveness only: no scan, no upserts, no Gemini |
| `postscreen-drain.yml` | schedule (re-gate only), manual (full drain) | `30 4 * * *` | Cron: re-gate drops. Manual: drops and tailors | `dry_count_only`; cron never calls Gemini |
| `prescreen-drain.yml` | manual only | none | Yes (drops rows) | `dry_count_only` |
| `pregate-sweep.yml` | manual only | none | Yes (drops rows) | `dry_count_only` |
| `run-one.yml` | manual only | none | Yes (one row) | Never submits |
| `satellites.yml` | schedule, manual | `23 13 * * *` | Yes (drafts only, no status) | Cron skipped unless `APPLYY_SATELLITES_LIVE` is `true` |
| `keepalive.yml` | schedule, manual | `15 6 */3 * *` | Yes (ping row, branch push) | Never touches `main` |
| `jobs-tombstone.yml` | schedule, manual | `45 6 * * 0` | Yes (purges dropped-job text) | Grace window `min_age_days` = 7 |
| `workday-egress-probe.yml` | manual only | none | No | No secret, no DB |

Every job runs on `ubuntu-latest`. No workflow uses a self-hosted runner (design still pending:
`docs/ops/2026-11-05-self-hosted-runner.md`).

## Rules for every workflow

### GitHub cron is best-effort

GitHub delays scheduled runs by hours under load, and it drops some. Delays are worst at the top
of the hour, so most crons here use an odd minute (`7`, `17`, `23`, `41`). Measured in this repo:
`apply.yml` (planned 08:00 IST) really starts around 13:30-15:30 IST; the single `jd-refetch.yml`
slot started 8 h and 10 h 45 m late on 2026-11-22/23 (`.github/workflows/jd-refetch.yml:15-20`).
That is why `jd-refetch.yml` has three slots and every scheduled run is idempotent.

Never trust the cron line for "when did it run". Read the real start times:

```bash
gh run list --workflow=<file>.yml --limit 10 --json createdAt,event,conclusion
```

### Secrets and variables

Names only. Never write a value into a doc. Regenerate the live lists:

```bash
gh secret list      # repository Actions secrets
gh variable list    # repository Actions variables
```

| Name | Kind | Read by | Purpose |
|---|---|---|---|
| `SUPABASE_URL` | secret | every workflow except `ci.yml`, `workday-egress-probe.yml` | Supabase project URL |
| `SUPABASE_ANON_KEY` | secret | same | Public anon key, used to sign in |
| `APPLYY_APP_USER_EMAIL` | secret | same | The app user the jobs sign in as |
| `APPLYY_APP_USER_PASSWORD` | secret | same | That user's password (one of four copies: memory `applyy-app-password-four-copies`) |
| `APPLYY_AGENT_KEY` | secret | `apply.yml`, `apply-kit.yml`, `scout.yml`, `scout-remote.yml` | Sent as the `x-applyy-agent-key` header; marks the caller as a machine agent (repo `CLAUDE.md` §7). Rotation must update all three copies. |
| `STORAGE_STATE_ENC_KEY` | secret | `apply.yml` | Decrypts saved browser sessions |
| `APPLYY_CRON_LIVE` | variable | `apply.yml` | Makes the scheduled applier run live |
| `APPLYY_SATELLITES_LIVE` | variable | `satellites.yml` | Lets the scheduled satellites run proceed |
| `github.token` | built-in | the `redispatch` jobs of `apply.yml`, `apply-kit.yml`, `jd-refetch.yml`; `keepalive.yml` push | Starts the next run / pushes the keepalive branch |

Which variables are set is live state. Check with `gh variable list` before you claim the
scheduled applier is live or dry.

### Least privilege

- Most workflows set `permissions: contents: read`. `satellites.yml` and `scout-ats-daily.yml`
  set `permissions: {}`.
- `keepalive.yml` alone has `contents: write`, and pushes only to `automation-keepalive`.
- `actions: write` is granted only to the small `redispatch` jobs (`apply.yml:283`,
  `apply-kit.yml:168`, `jd-refetch.yml:202`). The main jobs hold the app-user password and run
  third-party code, so they never hold a token that can start workflows.
- Secrets are step-level `env`, not job-level, so they never reach install scripts.
- Workflow inputs reach scripts through `env`, never spliced into the script text.
- Third-party actions are pinned to a full commit SHA.

### One run at a time

Every workflow that writes, except `keepalive.yml` and `jobs-tombstone.yml`, has a `concurrency`
group with `cancel-in-progress: false`. A second run waits instead of racing the first over the
same rows. `run-one.yml` keys its group on the application id, so two rows can run in parallel.

### Budget

The repo is **public** (check: `gh repo view --json visibility`), and standard runners are free
for public repos (`.github/workflows/scout.yml:31-34`). The 2,000-minute Free-plan limit that
shaped `apply.yml`'s one-batch design no longer binds. The header comments of `apply.yml:3-15`
and `keepalive.yml:21` still describe the private-repo budget; they are stale.

## How to read "CI is green"

Use the FULL 40-character SHA and name the workflow:

```bash
gh run list --commit <full-40-char-sha> --workflow=ci.yml
```

- **Full SHA.** A short-SHA lookup can race with newer pushes and match the wrong run.
- **`--workflow=ci.yml`.** Without it the list shows every workflow at that SHA (keepalive, a
  pre-gate sweep, any dispatch on `main`). The first row is often not CI. On 2026-11-04 a pre-gate
  sweep run was quoted as "CI green" this way (repo `CLAUDE.md` §4).
- **A docs-only push runs no CI.** `ci.yml` has `paths-ignore: ['docs/**', '**/*.md']`
  (`.github/workflows/ci.yml:41`). If every changed path matches, GitHub starts no run, so the
  lookup is empty. Empty means "not triggered", not "pending" or "failed". Read the verdict of
  the newest code commit at or before it.
- **Read the conclusion, not the status.** `completed` + `success` is green.

`gh run view --log` returns 0 bytes in this environment. Read a job log through the API:

```bash
gh api repos/MallamTeja/applyyy/actions/jobs/<job-id>/logs
```

---

## ci.yml

**Name:** `ci` (`.github/workflows/ci.yml:27`). Typechecks and tests every part of the repo.

**Triggers:** `push` to `main` (`ci.yml:32`) and `pull_request` to `main` (`ci.yml:47`), both
with `paths-ignore` `docs/**` and `**/*.md`. A push that mixes a doc with code still runs
(`worker/test/ci-workflow.test.ts`).

**Secrets:** none, on purpose. Every step is static analysis or a hermetic test.

**Concurrency:** `ci-<sha>` for pushes, `ci-<ref>` for PRs; only PR runs cancel an older run
(`ci.yml:73-75`).

**Shape:** one job, timeout 30 min (`ci.yml:95`, `ci.yml:103`). Setup (checkout, Deno, pnpm,
Node, `pnpm install --frozen-lockfile`, cached Chromium) runs once. Every check step has
`if: !cancelled() && steps.setup-done.outcome == 'success'`, so one red check never hides another.

| Step (line) | What it runs | Anti-vacuous gate |
|---|---|---|
| Deno check (`:187`) | `deno check --reload` over `supabase/functions/*/index.ts` and `_shared/**/*.ts` (no tests) | Fails if no files matched, or the `Check` line count differs from the file count |
| Edge tests (`:217`) | `node --test "supabase/functions/**/*.test.ts"` | Fails on `tests 0`, `cancelled` > 0, or any `✖` |
| shared-types tests (`:246`) | `node --test` over `packages/shared-types/test` | Same three gates |
| Package tests (`:275`) | `node --test` per `packages/*/test` | Same gates per package; fails if no package ran |
| Web typecheck (`:317`) | `apps/web`: `tsc --noEmit` | exit code |
| Web tests typecheck (`:327`) | `apps/web`: `tsc --noEmit -p tsconfig.test.json` | exit code |
| Web build (`:335`, `:349`) | `vite build`, then `vite build --mode e2e` | exit code |
| Worker e2e runner (`:359`) | `worker`: `node --experimental-strip-types test/e2e-runner.mjs`, 3-min step timeout | exit code; names the failed stage |
| Web tests (`:369`) | `pnpm --filter @applyy/web test` | Same three gates |
| Render function (`:395`) | `tsc -p api/tsconfig.json`, then `node --test "api/_render/*.test.ts"` | Same three gates |
| Worker typecheck (`:422`) | `worker`: `tsc --noEmit` | exit code |
| Worker tests (`:431`) | `worker`: `vitest run` | exit code |
| Secret scan (`:444`) | gitleaks 8.30.1 (download checked by sha256) over the commits this push or PR adds | `--exit-code 1` |

Why the gates count work: laptop runs nearly passed with zero files checked or `tests 0`. A green
result must prove the checks ran (repo `CLAUDE.md` §5). Why gitleaks: GitHub secret scanning was
off (`docs/security/2026-11-05-vulnerability-remeasure.md`, finding #2); the repo is now public,
which makes this scan matter more.

## apply.yml

**Name:** `applyy applier (daily batch)` (`apply.yml:17`). **Runs:**
`pnpm --filter '@applyy/worker' run apply` (`apply.yml:210`, `worker/src/cli/apply.ts`). This is
the step that submits applications.

**Triggers:**
- `schedule`: `30 2 * * *` (`apply.yml:26`).
- `workflow_dispatch` inputs:
  - `dry_run` (default `'true'`, `apply.yml:30`). Only the exact string `false` makes a manual run live.
  - `apply_only_id` (default blank, `apply.yml:39`). One application UUID.
  - `drain_approved` (default `'false'`, `apply.yml:48`). `true` with `dry_run=false` submits
    approved rows, up to 25 a run. Sent by the `dispatch-apply` edge function on approve.

**Secrets:** the four app-user/Supabase secrets, `APPLYY_AGENT_KEY`, `STORAGE_STATE_ENC_KEY`
(`apply.yml:232-254`). **Variable:** `APPLYY_CRON_LIVE` (`apply.yml:219`).

**Gates (shell, before the worker starts):**
1. **Mode** (`apply.yml:169-177`). `DRY_RUN=true` by default. `false` only for a manual run with
   `dry_run` exactly `false`, or a scheduled run with `APPLYY_CRON_LIVE` exactly `true`. Shell
   `[ = ]` on purpose: GitHub's expression `==` ignores case, so `FALSE` would have run live
   (audit W30, 2026-11-01).
2. `drain_approved` and `apply_only_id` cannot both be set (`apply.yml:188`).
3. A live manual run must name one `apply_only_id` or set `drain_approved=true` (`apply.yml:196`).
4. Submit cap: `APPLY_MAX_SUBMITS` `3` (`apply.yml:227`), `25` for a drain (`apply.yml:206`).
   The worker's circuit breaker (`worker/src/claim-loop.ts`) also stops a run.
5. A robots.txt gate runs before the apply page opens (repo `CLAUDE.md` §1).

**Redispatch job** (`apply.yml:270`): after a manual live drain, if the worker says rows are left,
it runs `gh workflow run apply.yml -f dry_run=false -f drain_approved=true` (`apply.yml:287`).
Never after a dry run or a cron run (`apply.yml:276`).

**Timeout:** 60 min (`apply.yml:73`). **Concurrency:** `applyy-applier` (`apply.yml:62`).

Screenshots go to the Supabase Storage bucket `screenshots`; an unknown submit's cause is in
`agent_runs.error_detail`.

**One real submit by hand** (repo `CLAUDE.md` §1):

```bash
gh workflow run apply.yml --ref main -f dry_run=false -f apply_only_id=<uuid>
```

CI has a datacenter IP and Greenhouse reCAPTCHA refuses CI submits. A local headed run
(`assist.ts`) is preferred for reCAPTCHA forms.

## apply-kit.yml

**Name:** `applyy apply kit (automatic sweep, or one application)` (`apply-kit.yml:1`). **Runs:**
`pnpm --filter '@applyy/worker' exec node src/cli/apply-kit.ts` (`apply-kit.yml:133`).

**What it does:** builds a Manual apply kit per row (`worker/src/apply-kit.ts`): opens the live
form, plans each field, renders a fresh resume and appends one `application_events` note. It never
claims, moves, fills or submits a row. The robots gate still applies. Teja, 2026-10-24: kits are
made by the system, not dispatched by hand; 2026-11-05: "they must run every time a job is in the
queue" (`apply-kit.yml:10-15`).

**Triggers:**
- `workflow_run` on `applyy applier (daily batch)`, any conclusion (`apply-kit.yml:21-23`). The
  name must match `apply.yml`'s `name:` exactly.
- `schedule`: `0 12 * * *` (`apply-kit.yml:29`), the daily backstop.
- `workflow_dispatch` input `application_id` (blank = sweep, `apply-kit.yml:35`). `dispatch-apply`
  starts a sweep on every approve and every saved answer.

**Secrets:** the four app-user/Supabase secrets and `APPLYY_AGENT_KEY` (`apply-kit.yml:142-150`).

**Caps:** `APPLY_KIT_SWEEP_CAP` = `25` kits a run (`apply-kit.yml:140`). The worker stops starting
rows after 3000 s (`worker/src/run-window.ts`), so the 60-min timeout (`apply-kit.yml:64`) never
lands mid-row. If due rows are left, the `redispatch` job (`apply-kit.yml:157`) runs
`gh workflow run apply-kit.yml` (`apply-kit.yml:172`).

**Concurrency:** `applyy-apply-kit` (`apply-kit.yml:51`). Rapid approves collapse into one running
and one pending run.

## scout.yml

**Name:** `applyy scout (ats discovery)` (`scout.yml:16`). **Runs:**
`pnpm --filter '@applyy/worker' run scout` (`scout.yml:96`, `worker/src/cli/scout.ts`).

**What it does:** polls the boards in `company_watchlist` (Greenhouse, Lever, Ashby, Workday, and
iCIMS since 2026-11-21; SmartRecruiters off since the 2026-11-01 robots ruling). New postings are
deduplicated into `jobs` and screened on insert, so each `applications` row starts at
`passed_filters` or `dropped_filter` (`discovered` only when the screener context cannot load).
Scouted `passed_filters` rows wait in Ready to tailor (Teja 2026-11-18 21:45 IST).

**Triggers:**
- `schedule`: `17 0,2,5,7,10,12,14,17,19,22 * * *` (`scout.yml:41`), ten a day since 2026-11-12
  (Teja: "automatically scan daily 10 times, each time different companies").
- `workflow_dispatch` input `force` (default `'false'`, `scout.yml:44`). `force=true` runs even when
  `system_settings.system_enabled` is false. Cron runs never force.

**Secrets:** the four app-user/Supabase secrets and `APPLYY_AGENT_KEY` (`scout.yml:110`). The key
is needed since S16 (2026-11-24): the robots last-good store refuses writes without it, and the
scout then falls back to refusing the board.

**Time budget:** the scout stops starting boards after 16 minutes (`SCOUT_BUDGET_MS` in
`worker/src/scout/run-outcome.ts`); unstarted boards go first next run (oldest `last_polled_at`).
Job timeout 25 min (`scout.yml:69`). Change the two together.

**Concurrency:** `applyy-scout` (`scout.yml:55`).

**If you change the cron:** also update the Health threshold in
`apps/web/src/data/agentFreshness.ts` (guarded by `apps/web/test/scoutScheduleFreshness.test.ts`)
and the cadence text in `apps/web/src/features/pipeline/DiscoveryModal.tsx`.

A finished scout run starts `jd-refetch.yml` (`workflow_run`). Nothing else starts on it.

## scout-remote.yml

**Name:** `applyy scout (remote feeds)` (`scout-remote.yml:14`). **Runs:**
`pnpm --filter '@applyy/worker' run scout:remote` (`scout-remote.yml:92`).

**What it does:** reads the RemoteOK, Jobicy and Arbeitnow feeds through the same safety and
screening path as the ATS scout. A feed job that duplicates a live ATS posting is born
`dropped_filter` (`duplicate_of_ats:<id>`); an already-queued duplicate is swept to
`dropped_duplicate` (`worker/src/scout/remote-run.ts`). No Playwright, no Gemini.

**Triggers:**
- `schedule`: `30 1 * * *` (`scout-remote.yml:20`).
- `workflow_dispatch` inputs `dry_run` (boolean, default false: fetch and screen in memory, write
  nothing, `scout-remote.yml:25`) and `force` (default `'false'`, `scout-remote.yml:33`).

**Secrets:** the four app-user/Supabase secrets and `APPLYY_AGENT_KEY` (`scout-remote.yml:105`,
needed by the duplicate sweep's `advance_application_status` call). **Timeout:** 10 min.
**Concurrency:** `applyy-scout-remote` (`scout-remote.yml:49`).

## jd-refetch.yml

**Name:** `applyy jd refetch (no-description jobs)` (`jd-refetch.yml:11`). **Runs:** an inline Node
script (no checkout, no install) that POSTs `functions/v1/jd-refetch` once per row
(`jd-refetch.yml:144`).

**What it does:** for each `passed_filters` row whose JD is still thin, the `jd-refetch` edge
function checks liveness on the provider API, reads the page (robots-gated, Vercel browser render
as fallback), writes `description_raw`, re-screens with the matcher's gate, then runs
matcher, tailor and auditor to `awaiting_approval` (`supabase/functions/jd-refetch/handler.ts`).
Teja, 2026-11-21 14:41 IST: "no-description jobs: Playwright confirm + read JD + tailor straight
into the approval queue, on a cron." This is the one exception to the 2026-11-18 rule that scouted
rows stop at Ready to tailor (`jd-refetch.yml:1-7`).

**Triggers:**
- `schedule`: `7 5,13,21 * * *` (`jd-refetch.yml:21`). Three slots because cron starts hours late
  or drops slots; a run is idempotent, so a doubled slot is cheap.
- `workflow_run` on `applyy scout (ats discovery)`, any conclusion (`jd-refetch.yml:26-30`). The
  name must equal `scout.yml`'s `name:` (pinned by `supabase/functions/jd-refetch/workflow.test.ts`).
- `workflow_dispatch` inputs `max_rows` (default `'30'`, range 1-30), `chain_depth` (default `'0'`,
  set by the redispatch job), `carry_skip_ids` (blank; set by the redispatch job)
  (`jd-refetch.yml:34-47`). Bad input stops the run before any call.

**Self-chain:** the `redispatch` job (`jd-refetch.yml:191`) runs
`gh workflow run jd-refetch.yml -f chain_depth=… -f carry_skip_ids=…` (`jd-refetch.yml:206`) only
when the run hit its row cap, moved at least one row out of `passed_filters`, is under depth 8,
and the carried skip list still fits the function's 200-id limit. So the chain always shrinks the
backlog and ends. After each `pipeline_started` row the script waits 45 s for Gemini's RPM window.
Any row `error` makes the run red, after the chain verdict is written.

**Secrets:** the four app-user/Supabase secrets (`jd-refetch.yml:77-80`). **Timeout:** 75 min
(`jd-refetch.yml:63`). **Concurrency:** `applyy-jd-refetch` (`jd-refetch.yml:56`).

## scout-ats-daily.yml

**Name:** `applyy scout-ats liveness (daily)` (`scout-ats-daily.yml:14`). **Runs:** an inline Node
script (built-ins only) that signs in and POSTs `scout-ats?mode=liveness` once
(`scout-ats-daily.yml:94`).

**What it does:** retires dead postings in the approval queue and dead no-ATS feed rows without a
dashboard Scan (audit D4, `docs/audit/2026-11-18-discovery-channels.md`). No scan, no screener, no
`jobs`/`applications` upserts. Writes only `jobs.disappeared_at`, reason notes in
`application_events`, and its `agent_runs` row. A `halted_by_kill_switch` answer ends green with a
`HALTED` line (`scout-ats-daily.yml:150`); any other non-liveness answer ends red.

**Triggers:** `schedule` `41 1 * * *` (`scout-ats-daily.yml:21`); `workflow_dispatch`, no inputs.

**Secrets:** the four app-user/Supabase secrets. **Permissions:** `{}`. **Timeout:** 10 min.
**Concurrency:** `applyy-scout-ats-liveness` (`scout-ats-daily.yml:33`).

## postscreen-drain.yml

**Name:** `applyy post-screen drain` (`postscreen-drain.yml:25`). **Runs:** an inline Node script
that pages `passed_filters` through `matcher` (`limit 10`), then `scored` through `tailor`
(`limit 3`), then `tailored`/`audit_clean`/`audit_flagged` through `auditor` (`limit 5`)
(`postscreen-drain.yml:121-128`). It waits 45 s between pages and 90 s after a quota error
(`postscreen-drain.yml:135`, `:139`).

**Triggers:**
- **Manual dispatch** runs the full drain. Inputs `dry_count_only` (boolean, default false: print
  the plan, no sign-in, `:39`) and `from_stage` (choice `matcher`/`tailor`/`auditor`, default
  `matcher`; later stages always follow, `:49`).
- **Schedule** `30 4 * * *` (`:32`) sets `REGATE_ONLY` (`:541`). The script runs only the
  approval-queue re-gate (`auditor?mode=regate_queue`, one request, no Gemini, `:291`), then exits
  (`:319`) before the count gate and any stage call.
- No `workflow_run`: nothing starts when a scout finishes.

**Ruling (Teja, 2026-11-18 21:45 IST):** "they don't need to directly reach approval, they need to
go to ready to tailor; only the jobs which I add through the Add job link button need to go
directly to the approval queue." It supersedes the 2026-11-09 ruling that drained after every scout
and daily. Scouted rows wait at `passed_filters` until Teja sends them on, per row ("Send through
pipeline") or by a manual dispatch. Pasted links run their own chain inside `job-link-intake`.

A page-cap or stall stop ends only that stage; later stages still drain and the run ends red with
`INCOMPLETE` (`:526`).

**Fail-closed:** the matcher drops rows below the score threshold and drops are one-way, so any
response the script cannot read exactly stops the run.

**Secrets:** the four app-user/Supabase secrets. **Timeout:** 180 min (`:83`).
**Concurrency:** `postscreen-drain` (`:69`).

## prescreen-drain.yml

**Name:** `applyy pre-screen drain` (`prescreen-drain.yml:11`). **Runs:** an inline Node script
that pages `discovered` through `normalizer` (`limit 200`) and then `deduped` through `screener`
(`limit 100`) (`prescreen-drain.yml:72-74`).

**Why:** scouts screen on insert, so only rows inserted before that, or rows whose screener context
could not load, sit at `discovered`/`deduped`. Nothing else calls these two functions at scale.

**Trigger:** `workflow_dispatch` only (Teja ruling 2026-10-09: a run that drops rows runs while
someone watches the log). Input `dry_count_only` (`:21`).

**Fail-closed:** any response the script cannot read exactly stops the run.

**Secrets:** the four app-user/Supabase secrets. **Timeout:** 60 min (`:52`).
**Concurrency:** `prescreen-drain` (`:39`).

## pregate-sweep.yml

**Name:** `applyy pre-gate sweep` (`pregate-sweep.yml:11`). **Runs:** an inline Node script that
pages `passed_filters` through `matcher?mode=pregate_only&limit=500` with an `after_id` cursor
(`pregate-sweep.yml:71`, `:229`). No Gemini call.

**Effects:** rows can be dropped (`pre_gate_dropped`) or moved to `failed` (an unusable job, for
example no description). Each page prints its `failed=` count.

**Trigger:** `workflow_dispatch` only (ruling 2026-10-09). Input `dry_count_only` (`:21`).

**Secrets:** the four app-user/Supabase secrets. **Timeout:** 30 min (`:52`).
**Concurrency:** `pregate-sweep` (`:39`).

## run-one.yml

**Name:** `applyy run one application` (`run-one.yml:7`). **Runs:**
`node worker/src/cli/run-one.ts --id "$APPLICATION_ID"` (`run-one.yml:105`).

**What it does:** pushes one application through matcher, tailor, auditor. Stops at
`awaiting_approval` at the latest. Never submits.

**Trigger:** `workflow_dispatch` only, required input `application_id` (`run-one.yml:16`).

**Gate:** the first step refuses any `application_id` that is not a UUID (`run-one.yml:56`).
Install uses `--frozen-lockfile --ignore-scripts` and skips the browser download (`run-one.yml:96`).

**Secrets:** the four app-user/Supabase secrets. **Timeout:** 15 min (`run-one.yml:44`).
**Concurrency:** `run-one-<application_id>` (`run-one.yml:32`).

## satellites.yml

**Name:** `applyy satellites (daily)` (`satellites.yml:12`). **Runs:** an inline Node script (no
checkout, no install) that POSTs five edge functions in turn (`satellites.yml:68-79`):
`skill-gap` (no Gemini), `follow-up` (batch fixed at 5 in code), `cover-letter?limit=5`,
`interview-prep?limit=5`, `referral?limit=5`.

**What it does:** each function picks its own rows, honours its own kill switch and batch cap, and
writes only side artifacts (reports, drafts, letters). None changes an application's status. Exists
because Teja ruled 2026-10-24 "automate, don't hand-dispatch".

**Triggers:** `schedule` `23 13 * * *` (`satellites.yml:20`); `workflow_dispatch`, no inputs.

**Gate:** `if: github.event_name == 'workflow_dispatch' || vars.APPLYY_SATELLITES_LIVE == 'true'`
(`satellites.yml:46`). A scheduled run is skipped (grey) unless the variable is set; a manual run
ignores it. This is a `${{ }}` expression, and its `==` ignores case, so `TRUE` also passes
(`apply.yml` avoids this with a shell test).

**Secrets:** the four app-user/Supabase secrets. **Permissions:** `{}`. **Timeout:** 20 min.
**Concurrency:** `applyy-satellites` (`satellites.yml:33`).

## keepalive.yml

**Name:** `applyy keepalive` (`keepalive.yml:23`). **Runs:**
`pnpm --filter '@applyy/worker' run keepalive` (`keepalive.yml:78`), then a git push.

**Why it exists:** two failures that raise no error. Supabase pauses a free project after 1 week
with no DB activity. GitHub disables scheduled workflows after 60 days with no repo activity, which
would switch off `apply.yml` and this keepalive together.

**Triggers:** `schedule` `15 6 */3 * *` (`keepalive.yml:29`), every third day: two misses of margin
inside Supabase's 7-day window. `workflow_dispatch`, no inputs.

**Steps:** the ping writes a `keepalive` row to `agent_runs` (the Health page reads it). Then
`github-actions[bot]` commits a timestamp to `.keepalive` on the branch `automation-keepalive` and
force-pushes that branch only (`keepalive.yml:122`). Never `main`. Teja approved this push on
2026-11-01 17:24 IST.

**Secrets:** the four app-user/Supabase secrets. **Permissions:** `contents: write`.
**Timeout:** 5 min. No concurrency group.

## jobs-tombstone.yml

**Name:** `applyy jobs tombstone` (`jobs-tombstone.yml:13`). **Runs:**
`node scripts/jobs-tombstone.mjs` (`jobs-tombstone.yml:64`).

**What it does:** clears `description_raw` and `raw_payload` of `dropped_filter` jobs older than
`min_age_days`, in batches, through the `tombstone_dropped_jobs` RPC. The rows stay, so their
fingerprints still dedupe. Logged to `agent_runs` as `jobs_tombstone`. Teja, 2026-11-05 15:31:
"scheduled, weekly or so". Why: the Free Plan DB quota is 500 MB
(`docs/db/2026-11-05-jobs-tombstone-policy.md`).

**Triggers:** `schedule` `45 6 * * 0` (`jobs-tombstone.yml:19`, Sundays). `workflow_dispatch`
inputs `min_age_days` (default `7`), `batch_size` (default `250`, range 1-5000, halved on a
statement timeout because the API role's `statement_timeout` is 8 s) and `max_batches` (default
`50`) (`jobs-tombstone.yml:24-38`).

**Secrets:** the four app-user/Supabase secrets. **Timeout:** 10 min (`jobs-tombstone.yml:48`).
No concurrency group.

## workday-egress-probe.yml

**Name:** `workday-egress-probe` (`workday-egress-probe.yml:5`). **Runs:**
`node scripts/workday-egress-probe.mjs` (`workday-egress-probe.yml:37`).

**What it does:** asks, from a GitHub runner IP, whether Cloudflare blocks Workday for runner IPs.
Since eb56d28e the scout skips a robots.txt 429 uncounted and never sends the jobs POST, so only
this probe answers it. Compare its log with the same script run from Teja's home IP within minutes.

**Trigger:** `workflow_dispatch` only (`workday-egress-probe.yml:10`):
`gh workflow run workday-egress-probe.yml --ref main`.

**Permissions:** `contents: read`. No secret, no DB row. **Timeout:** 5 min.

## Edge cases and failure modes

Each line cites the snapshot code that handles the case. "Not handled" names the line checked.

### Cron drift (late or dropped scheduled runs)

| Workflow | Handling |
|---|---|
| `jd-refetch.yml` | Three slots a day and an idempotent run, so a late or doubled slot is cheap and a dropped one loses no day (`.github/workflows/jd-refetch.yml:15-21`). |
| `scout.yml` | Each run starts with the boards with the oldest `last_polled_at`, inside a 16-min budget, so a missed slot's boards go first next run (`worker/src/scout/run-outcome.ts:38`, `.github/workflows/scout.yml:31-34`). |
| `keepalive.yml` | Every 3 days, not weekly: two misses of margin inside Supabase's 7-day pause window (`.github/workflows/keepalive.yml:20-21`, `:29`). |
| `postscreen-drain.yml` | The cron runs only the re-gate. A late start is harmless (`.github/workflows/postscreen-drain.yml:28-30`). |
| `apply.yml` | Not handled. One slot a day, no backup slot (`.github/workflows/apply.yml:25-26`). A dropped slot means no scheduled run that day. Manual dispatch and `dispatch-apply` on approve still submit. |
| `apply-kit.yml`, `satellites.yml`, `scout-ats-daily.yml`, `scout-remote.yml`, `jobs-tombstone.yml` | Not handled. One slot each (`apply-kit.yml:29`, `satellites.yml:20`, `scout-ats-daily.yml:21`, `scout-remote.yml:20`, `jobs-tombstone.yml:19`). `apply-kit.yml` also runs after every applier run (`apply-kit.yml:21-23`) and on every approve. |

### Missing secret

GitHub expands a missing `${{ secrets.X }}` to an empty string, not an error
(`worker/src/cli/apply.ts:34-36`). So every reader must refuse the empty value.

| Reader | Handling |
|---|---|
| Inline scripts: `postscreen-drain.yml`, `prescreen-drain.yml`, `pregate-sweep.yml`, `satellites.yml`, `scout-ats-daily.yml`, `jd-refetch.yml` | Refuse an empty env var before any network call (`postscreen-drain.yml:173-179`, `prescreen-drain.yml:91-97`, `pregate-sweep.yml:84-90`, `satellites.yml:92-98`, `scout-ats-daily.yml:65-71`, `jd-refetch.yml:89-90`). |
| Worker CLIs | Each has a `required()` that fails at the top of the run: `worker/src/cli/apply.ts:32`, `apply-kit.ts:40`, `scout.ts:55`, `scout-remote.ts:20`, `keepalive.ts:31`, `run-one.ts:107`. |
| `scripts/jobs-tombstone.mjs` | Throws `missing required env` (`scripts/jobs-tombstone.mjs:117`). |
| `APPLYY_AGENT_KEY` (optional by design) | An unset key sends no header and the run goes on (`worker/src/cli/apply.ts:107-109`, `worker/src/cli/scout.ts:93-96`). The DB then refuses agent writes (fail-closed, repo `CLAUDE.md` §7). In `scout.yml` a refused last-good write falls back to the robots refusal. The run does not fail fast, so a missing key shows up as refused writes, not as a red setup step. |

### Failed step

| Case | Handling |
|---|---|
| One CI check fails | Every check step has `if: !cancelled() && steps.setup-done.outcome == 'success'`, so the rest still run and report (`.github/workflows/ci.yml:329`, the same gate on each check step). |
| Redispatch after a red main job | `apply.yml`, `apply-kit.yml` and `jd-refetch.yml` redispatch on `!cancelled()`, so a red run still chains when its verdict says rows are left. A cancelled run does not chain (`apply.yml:276`, `apply-kit.yml:161`, `jd-refetch.yml:195`). `jd-refetch` writes its verdict before any red exit. |
| Unreadable edge-function response in a drain | The run aborts closed. Drops are one-way (`postscreen-drain.yml:208`, `:362`, `prescreen-drain.yml:116`, `:173`, `pregate-sweep.yml:106`, `:173`). |
| One stage of the post-screen drain stops early | Only that stage stops. Later stages still drain, and the run ends red with `INCOMPLETE` (`postscreen-drain.yml:461`, `:526`). |
| Keepalive ping fails | Throws, so the exit code goes red (`worker/src/cli/keepalive.ts:69`). |
| Someone learns of a red run | Not handled. No workflow sends a notification; a grep for slack/notify/webhook over `.github/workflows/*.yml` finds nothing. The Health page reads `agent_runs` rows, and `gh run list` shows the conclusion. |

### Concurrency and duplicate runs

| Case | Handling |
|---|---|
| Two runs of one workflow | A `concurrency` group with `cancel-in-progress: false` queues the second run (for example `apply.yml:62-66`, `jd-refetch.yml:56-57`, `postscreen-drain.yml:69-71`). Other groups are listed in each section above. |
| Two `run-one` dispatches | Keyed on the application id: the same row queues, different rows run in parallel (`run-one.yml:32`). |
| Applier and kit at the same time | Separate groups on purpose. A kit takes no claim, so it neither blocks nor waits on the applier (`apply-kit.yml:50-51`). Rows are claimed through `claim_applications` (`worker/src/claim-loop.ts:106`). |
| Rapid approves | Collapse into one running and one pending `apply-kit` run (`apply-kit.yml:51-55`). |
| `jobs-tombstone.yml` overlap | No concurrency group (checked `jobs-tombstone.yml:41-48`). The RPC uses `SKIP LOCKED` and touches `dropped_filter` rows only, so two runs split the work instead of colliding (`scripts/jobs-tombstone.mjs:6`, `:47`). |
| `keepalive.yml` overlap | Not handled. No concurrency group (checked `keepalive.yml:36-44`). A second run force-pushes the same branch again (`keepalive.yml:122`). That is harmless. |
| `jd-refetch` chain rereading the same row | The carried `skip_ids` list skips rows the previous link left at `passed_filters` (`jd-refetch.yml:44-47`, `:206`). |

## Tests that guard the workflow files

These tests read the YAML, so a change that breaks a rule fails CI by name. Regenerate the list:

```bash
git grep -l "\.github/workflows" -- '*.test.ts'
```

| Test | Guards |
|---|---|
| `worker/test/ci-workflow.test.ts` | `ci.yml` shape, including `paths-ignore` behaviour |
| `worker/test/apply-workflow-dry-run.test.ts` | `apply.yml` dry-by-default mode logic |
| `worker/test/apply-kit-sweep.test.ts` | `apply-kit.yml` sweep wiring |
| `worker/test/run-window.test.ts` | The worker run window fits inside `apply.yml` timeout-minutes |
| `worker/test/postscreen-drain-workflow.test.ts` | `postscreen-drain.yml` script behaviour |
| `worker/test/pregate-sweep-log.test.ts` | `pregate-sweep.yml` log output |
| `worker/test/remote-scout.test.ts` | `scout-remote.yml` passes `APPLYY_AGENT_KEY` to the run step |
| `worker/test/scout-run-outcome.test.ts` | `scout.yml` timeout vs the scout's time budget |
| `apps/web/test/postscreenDrainTriggers.test.ts` | `postscreen-drain.yml` triggers are exactly `schedule` + `workflow_dispatch`; cron is re-gate only; concurrency guard |
| `apps/web/test/scoutScheduleFreshness.test.ts` | Health threshold matches the `scout.yml` cron |
| `apps/web/test/remoteDiscoveryRetired.test.ts` | Remote feeds run only via `scout-remote.yml` |
| `supabase/functions/jd-refetch/workflow.test.ts` | `jd-refetch.yml` inline script and the `workflow_run` name match |

Run them: worker `cd C:/Users/tejam/OneDrive/myproj/applyyy/worker && ./node_modules/.bin/vitest run`
(Git Bash, uppercase drive); web `pnpm --filter @applyy/web test`; edge
`node --test "supabase/functions/jd-refetch/*.test.ts"`.
