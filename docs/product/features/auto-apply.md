# Auto-apply: the worker that submits approved applications

_Checked against code at `515985a1` (2026-12-03). Code citations are `path:LINE` on that commit._
_Worker code runs from GitHub Actions at checkout, so what is on `main` is what the next run executes.
`dispatch-apply` is an edge function and runs only what was last deployed (see its doc)._

## What it is

Auto-apply is the last machine step of the pipeline. Teja approves a job in the dashboard. A Playwright
worker then opens the employer's real application form, fills it from his master profile and answer bank,
attaches the tailored resume, and clicks Submit. It records the result as a status on the row. Anything it
cannot finish goes to the [Manual apply lane](manual-apply-lane.md) with a kit.

Submission is automatic after human approval. The build can submit (`SUBMISSION_IMPLEMENTED = true`,
`worker/src/playwright-page.ts:29`, Teja 2026-10-09: "the system submits by itself"). Whether a given run
submits is decided separately, per run, by the gates below.

The status path it owns:

```
approved -> applying -> applied                 worker saw a confirmation page
approved -> blocked_needs_human                 something stopped it BEFORE the click
applying -> blocked_needs_human                 the click was refused in the page, nothing left it
applying -> (left as is) -> needs_verification  click happened, outcome unknown; the sweeper moves it
```

CLI details (env names, flags, every workflow input): [docs/worker/README.md](../../worker/README.md).

| Piece | File |
|---|---|
| Workflow (cron, manual, drain) | `.github/workflows/apply.yml` |
| CLI entry | `worker/src/cli/apply.ts` |
| Batch loop: sweep, claim, caps, breaker, kill switch | `worker/src/claim-loop.ts` (`runApplierBatch`, `:296`) |
| One application, start to finish | `worker/src/apply-one.ts` |
| Dry vs live gate | `worker/src/submission-mode.ts:54-85` |
| Playwright page adapter (captcha detect, submit, confirm) | `worker/src/playwright-page.ts` |
| Fill planner (shared with the kit) | `worker/src/plan-fill.ts` |
| Resume render + send gate | `worker/src/render-resume-pdf.ts:116-141` |
| Robots gate (shared package) | `packages/master-robots/src/gate.ts:282` |
| Status writes | `worker/src/guarded-advance.ts`, `worker/src/supabase-gateway.ts:499` |
| Headed assisted submit | `worker/src/cli/assist.ts`, `worker/src/assist/assisted-submit.ts` |
| Read-only rehearsal | `worker/src/cli/rehearse-assist.ts` |
| Apply on approve | `supabase/functions/dispatch-apply/handler.ts` ([doc](../../functions/dispatch-apply.md)) |

## Why the safety design is heavy

Submitting is the one action in the system that cannot be undone and cannot be safely retried. A blind
retry can send the same application twice. Every choice below answers one question: "after a crash, do we
know whether it was sent?"

## Rulings that shape it

| Date | Ruling | Where it lives |
|---|---|---|
| 2026-10-09 | Automatic submit after human approval; cron kept dry behind `APPLYY_CRON_LIVE`; submit cap and circuit breaker; robots gate | `worker/src/playwright-page.ts:29`, `.github/workflows/apply.yml:174`, `worker/src/claim-loop.ts:241` |
| 2026-11-01 | Honor robots; the applier stays strict. Workday rows are never bot-submitted | `worker/src/apply-one.ts:661`, `:697-745` |
| 2026-11-05 00:16 | Teja: "whenever i approve a job it need to be applied at that time, no daily job apply limits at all" | `supabase/functions/dispatch-apply/handler.ts:3-4` |
| 2026-11-05 12:50 | "build it behind an OFF switch he turns on only after one proven live submit" (`system_settings.auto_apply_on_approve`) | `supabase/functions/dispatch-apply/handler.ts:4-5`, `:124` |
| 2026-11-07 | "the tailored resume and the resumes after applying edits need to be in 1 page only, this is rule" | `worker/src/render-resume-pdf.ts:116-126` |
| 2026-11-07 22:55 | A row the bot cannot submit goes to Manual apply with its kit; the bot never ticks declarations | `worker/src/plan-fill.ts:60`, [manual-apply-lane.md](manual-apply-lane.md) |

## How it works

### Triggers

| Trigger | Mode | Scope | Submit cap |
|---|---|---|---|
| Daily cron `30 2 * * *` (`.github/workflows/apply.yml:26`; GitHub starts it hours late) | DRY unless repo variable `APPLYY_CRON_LIVE` is exactly `true` (`:174`; default `DRY_RUN=true` at `:169`) | whole approved queue | `APPLY_MAX_SUBMITS` = 3 |
| `gh workflow run apply.yml --ref main -f dry_run=false -f apply_only_id=<uuid>` | LIVE | one row | 3 (one row is claimable) |
| Manual with `dry_run` at its default `'true'` (`:30`) | DRY | whole queue | n/a |
| `dispatch-apply` on approve, only if `auto_apply_on_approve` is exactly true: `drain_approved=true`, `dry_run=false` | LIVE | approved queue | 25 (`:206`) |
| `redispatch` job (`.github/workflows/apply.yml:270-287`) | LIVE | next batch of the drain | 25 |

For a reCAPTCHA form, prefer the local headed `assist` path below. CI runs from a datacenter IP, which
reCAPTCHA scores badly (repo `CLAUDE.md` §1).

Workflow guards, before any claim:
- A live manual run must name `apply_only_id` or `drain_approved=true`, else it exits 1
  (`.github/workflows/apply.yml:196-200`). You cannot submit the whole queue by clicking through.
- Concurrency group `applyy-applier`, never cancelled mid-run (`.github/workflows/apply.yml:61-66`).
- 60-minute job timeout (`:73`). The worker's own run budget stops claiming first.

Then the worker's own gate: only `DRY_RUN` equal to exactly `false` enables submit. Unset, blank, `False`,
`" false"` all stay dry (`worker/src/submission-mode.ts:54-85`). The workflow check and the worker check
fail closed independently.

### One run (`claim-loop.ts`)

```mermaid
flowchart TD
  A[Run starts] --> B[sweep_stale_claims]
  B --> C{system_enabled?}
  C -- off --> Z[claim nothing, stop: kill_switch]
  C -- on --> D[live only: read daily cap + today's gate config]
  D --> E{budget left? cap / daily cap / breaker / run window}
  E -- no --> Y[stop, say why]
  E -- yes --> F[claim_applications, small batch]
  F -- empty --> X[stop: queue_drained]
  F --> G[applyToOne per row]
  G --> H{outcome}
  H -- submitted / blocked / robots / workday --> E
  H -- unknown outcome, captcha, or throw in a live run --> T[trip breaker] --> Y
```

- **Stale-claim sweep first.** `sweep_stale_claims` runs before the kill switch is read
  (`worker/src/claim-loop.ts:483`, RPC at `worker/src/supabase-gateway.ts:291`). A row left at `applying` by
  a crashed run is routed to `needs_verification`, never resubmitted. Since S29 (`970c4d22`, 2026-11-24) the
  local `assist` CLI runs the same sweep right after sign-in (`worker/src/cli/assist.ts:136-150`). The
  scheduled reaper from migration `20261009220000_reap_stale_agent_runs.sql` is unchanged.
- **Stop reasons are a closed set** (`StopKind`, `worker/src/claim-loop.ts:159`): `queue_drained`,
  `batch_cap`, `daily_cap`, `breaker`, `run_budget`, `kill_switch`, `only_id`. A run that stopped early always
  says why.
- **Submit cap: 3 per run.** `DEFAULT_MAX_SUBMITS = 3` (`worker/src/claim-loop.ts:241`). `APPLY_MAX_SUBMITS`
  is parsed by shape (`parseMaxSubmits`, `:250`); a non-integer stops the run. Attempts = submitted +
  outcome-unknown (`:361-365`), because each unknown may have been sent.
- **Daily cap.** `system_settings.max_applications_per_day` over the last 24 h, live runs only
  (`worker/src/claim-loop.ts:372`, read at `:505`).
- **Circuit breaker** (live runs only). Trips on an unknown submit outcome, a captcha block, or any thrown
  error; a tripped run claims nothing more (`worker/src/claim-loop.ts:358-359`, `:691-722`). Robots refusals,
  Workday parks and duplicate-posting refusals never trip it, because nothing was opened or sent
  (`:653-659`).
- **Self re-dispatch.** `shouldRedispatchDrain` (`worker/src/claim-loop.ts:203`) says yes only when a live
  run stopped on `batch_cap` or `run_budget` AND sent at least one application. The chain always ends.
- **Kill switch** before claiming and before each row (`worker/src/claim-loop.ts:492`, `:465`). A missing or
  unreadable value reads as off (`worker/src/supabase-gateway.ts:277`).

### One application (`apply-one.ts`)

Everything that can be learned about a form is learned while the row is still `approved`. The row enters
`applying` only for the click itself.

1. **Workday guard.** A Workday job is parked at `blocked_needs_human` in a live run; the page is never
   opened (`worker/src/apply-one.ts:661`).
2. **Resolve the form URL** (`:701`), so robots.txt is asked about the URL that will really be opened.
3. **Robots gate, before the page opens** (`worker/src/apply-one.ts:697-745`), product token
   `applyy-applier` (`:65`). Only `allow` passes. A definite `refuse` in a live run parks the row with
   `block_reason = robots_refused`. An indeterminate answer (timeout, 5xx, network), a `wait`, or any dry
   run releases the claim and leaves the row at `approved` for the next run.
4. **Open the page, detect walls** (`detectBlocker`, `:752`): captcha, MFA, login wall, anti-bot page.
5. **Read fields and plan the fill** (`planFill`). The planner copies a profile value or a human-attested
   answer-bank answer, or reports a blocker. A row a machine wrote counts as no row
   (`worker/src/plan-fill.ts:16`). It never ticks a checkbox (`:525`) or a declaration (`:60-73`).
6. **Render the resume, before `approved -> applying`** (`worker/src/apply-one.ts:859`). `renderResumePdf`
   is the send gate. It refuses a PDF that is not exactly one page (`worker/src/render-resume-pdf.ts:116-126`)
   and, since `c0fcebe4` (2026-12-02), a PDF whose text layer fails the ATS readability check or carries
   banned text (`:128-141`). A refusal throws while the row is still `approved`, so nothing is sent.
7. **Fill, attach, screenshot** to Storage bucket `screenshots` (`worker/src/apply-one.ts:911`).
8. **Dry run stops here.** It runs every pre-click check without writes and logs
   `verdict=would_submit|would_block:<check>`. `would_submit` only when every check passed
   (`worker/src/apply-one.ts:212`, `:229`). A dry run never writes a status.
9. **Any blocker:** park `approved -> blocked_needs_human` with a `block_reason`.
10. **The non-idempotent window.** `approved -> applying` (`worker/src/apply-one.ts:1046-1052`), then
    `page.submit()`.
    - Throw or `unconfirmed`: no status write. The row stays at `applying` and goes to `needs_verification`
      via the sweeper (`:1087-1090`).
    - Refused in the page (form validation, a challenge appeared, no click made): `applying ->
      blocked_needs_human` (`:1110-1116`). Safe, because nothing left the page.
    - `confirmed`: confirmation screenshot, then `applying -> applied` with the resume path and digest
      (`:1148-1173`).

"Confirmed" comes only from a positively shaped confirmation. After the click, the page adapter also watches
requests: one that could carry the form (and is not captcha traffic) means "outcome unknown", not "not sent"
(`worker/src/playwright-page.ts:1074`). A Greenhouse reCAPTCHA refusal comes back as a non-2xx JSON `code`
such as `captcha-failed`, read as "not sent" (`:1085`). Invisible reCAPTCHA is not a wall; a visible
challenge frame is (`:58`, `:100-101`). The worker never solves a captcha.

**Block reasons** are a closed enum, not extra statuses (`BLOCK_REASONS`,
`packages/shared-types/src/enums.ts:423`): `captcha`, `mfa`, `unanswerable_question`, `unsupported_form`,
`login_required`, `submission_unconfirmed`, `other`, `robots_refused`.

### Who may take which edge

Edges are rows of `application_status_transitions`, first defined in
`supabase/migrations/20260909234900_status_transition_guard.sql`. Read them live:

```sql
select from_status, to_status, allowed_agents from application_status_transitions
where from_status in ('approved','applying','blocked_needs_human','needs_verification');
```

| From | To | Agent | Source |
|---|---|---|---|
| approved | applying | applier | `20260909234900` (the only edge into `applying`) |
| approved | blocked_needs_human | applier | `20260910190000_fix_sweep_count_bootstrap_seed_and_blocked_edge.sql` |
| applying | applied / blocked_needs_human / failed | applier | `20260909234900` (`failed` is not written by worker code today) |
| applying | needs_verification | sweeper, human | `20260909234900` |
| blocked_needs_human | applied / failed | human | `20260909234900` (also how `assist` records Teja's y/n) |
| approved | applied / failed | human | `20261105121500_human_resolves_approved_from_manual_apply.sql` |

Every applier status write goes through `advance_application_status()` and carries the
`x-applyy-agent-key` header. Without it the database refuses `claim_applications`,
`release_application_claim`, `sweep_stale_claims` and `advance_application_status` with 42501 (repo
`CLAUDE.md` §7). The worker signs in as the ordinary app user, so RLS applies.

**One application per posting.** Migration `20261121140000_guard_one_application_per_posting.sql` refuses a
move into `applying` (errcode `23505`) when the same posting already has a row at `applying`,
`blocked_needs_human` or `applied`. The worker catches only that refusal, releases the claim and leaves the
row `approved` (`worker/src/apply-one.ts:1040-1060`).

### The headed local path: `assist`

```
pnpm --filter '@applyy/worker' run assist -- --id <uuid>
```

Opens ONE approved row in a visible Chromium on Teja's machine, with the same robots gate, form resolver and
render gate. Fills the form, parks the row at `blocked_needs_human`, then waits. Teja clicks Submit himself
and answers `y`/`n`; the answer is recorded as `applied` or `failed` as agent `human`. The process never
clicks Submit (`worker/src/cli/assist.ts:3-5`). It runs from Teja's own IP, so it passes reCAPTCHA where CI
does not. It needs Teja at the keyboard.

**Rehearse first:** `pnpm --filter '@applyy/worker' run rehearse -- --id <uuid>`. It runs every step up to
the click and writes nothing. Exit 0 = ready, 2 = waiting on Teja, 1 = not ready
(`worker/src/cli/rehearse-assist.ts:255-263`).

## Rules and guardrails

- **Submit only after a human approval.** `approved` is reached only by a human.
- **Dry by default at two layers**: workflow shell and `submission-mode.ts`.
- **Cap 3 per run, breaker on the first unknown, captcha or error** in a live run.
- **Never retry a possible send.** Unknown outcome stays at `applying`, then `needs_verification`; only a
  human moves it on.
- **Never bypass a captcha, MFA or login wall.** Detect and park.
- **Never invent an answer.** A required field with no attested answer parks the row
  (`unanswerable_question`). The bot never ticks declarations.
- **Robots: strict for the applier.** A pasted link skips robots at intake only; the applier still asks
  before it opens the form.
- **Workday: never bot-submitted.**
- **Every resume sent passes the send gate** (one page, ATS-readable, no banned text).
- **Live submits are run by the orchestrator** (repo `CLAUDE.md` §2-3). A peer never dispatches a live run on a
  relayed approval.

## Edge cases and failure modes

| Case | What happens | Code |
|---|---|---|
| Claimed row has no `apply_url`, or the posting disappeared | Live: parked `approved -> blocked_needs_human`. Dry: held and released | `worker/src/claim-loop.ts:386-430`; detection `worker/src/supabase-gateway.ts:410` |
| Bad `APPLY_MAX_SUBMITS` or `APPLY_ONLY_ID` (blank included) | Run refuses before anything is claimed | `worker/src/claim-loop.ts:226-236`, `:250-266` |
| Missing env var | Throws at startup | `worker/src/cli/apply.ts:32-44` |
| Live run, today's gate config unreadable | Throws before claiming | `worker/src/claim-loop.ts:524-533` |
| robots.txt timeout / 5xx / network, or `wait` | Row released untouched at `approved`, asked again next run | `worker/src/apply-one.ts:705-745` |
| robots.txt definite refusal | Live: parked `robots_refused`; page never opened | `worker/src/apply-one.ts:705-745` |
| Form page returns 4xx/5xx | Not specifically handled: it surfaces as a page blocker or a thrown error | checked `worker/src/claim-loop.ts:639-722` |
| Hung page / timeout | Throws into the per-row catch; row keeps its lease for the sweeper; live run trips the breaker. Run budget stops new rows | `worker/src/claim-loop.ts:702-722`, `:453` |
| Resume not one page, unreadable, or banned text | Render throws while row is `approved`; nothing sent | `worker/src/render-resume-pdf.ts:124-141` |
| Click made, no confirmation | No status write; row stays `applying`, then `needs_verification` | `worker/src/apply-one.ts:1087-1090` |
| Same posting already applied (duplicate row) | 23505 caught on `approved -> applying`; lease released, row stays `approved`; breaker not tripped | `worker/src/apply-one.ts:1040-1060` |
| Same row returned twice in one run | Held, not re-processed | `worker/src/claim-loop.ts:577-583` |
| Two runs at once (duplicate request) | Cannot overlap: concurrency group; two claimers cannot hold one lease | `.github/workflows/apply.yml:61-66` |
| `sweep_stale_claims` errors | Rethrown; the applier run fails before claiming | `worker/src/supabase-gateway.ts:292-306` |
| Missing agent key | Startup refuses (`APPLYY_AGENT_KEY` required); the DB would refuse with 42501 anyway | `worker/src/cli/apply.ts:83` |

## How to check it live

```bash
gh variable list | grep APPLYY_CRON_LIVE                       # absent or not "true" = scheduled runs are dry
gh run list --workflow=apply.yml --limit 10                     # real start times and conclusions
```

```sql
-- Is apply-on-approve on? (missing row = off)
select auto_apply_on_approve, max_applications_per_day, system_enabled from system_settings;
-- Where approved work sits now
select status, count(*) from applications
where status in ('approved','applying','blocked_needs_human','needs_verification','applied') group by 1;
-- Why rows are parked
select block_reason, count(*) from applications where status = 'blocked_needs_human' group by 1;
```

Tests: `cd C:/Users/tejam/OneDrive/myproj/applyyy/worker && ./node_modules/.bin/vitest run` (Git Bash,
uppercase drive).

## Known gaps and open questions

- **CI and reCAPTCHA.** No fix exists for the datacenter IP. The working routes are headed `assist` or the
  Manual apply lane.
- **`APPLYY_CRON_LIVE` and `auto_apply_on_approve`** are switches Teja turns on himself. Read them live; do not
  assume.
- **`applying -> failed` is an unused applier edge.** The worker never positively establishes a non-send after
  `applying`; it parks or leaves the outcome unknown.
- **Lever and Ashby extraction traps.** A page with 0 fields is not proof a job is closed.

## Related docs

- [Worker CLIs](../../worker/README.md)
- [Manual apply lane](manual-apply-lane.md)
- [dispatch-apply](../../functions/dispatch-apply.md)
- [Packages (master-robots, resume-template)](../../packages/README.md)
- [Edge functions](../../functions/README.md)
