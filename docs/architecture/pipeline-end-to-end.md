# Pipeline end to end: one job, from discovery to tracked

_Verified against `origin/main` 515985a1 on 2026-12-03._

This page follows one job through every status in `applications.status`. For each step it names who moves the row,
the file that does it, what starts it, and which gates can stop it. The edge table and the guards themselves are in
[`docs/db/schema-and-status-graph.md`](../db/schema-and-status-graph.md); the agents are in [agents.md](agents.md).

**Deploy state.** Edge functions on Supabase were last deployed 2026-11-24. The 2026-12-02 commits (grad-year,
degree and salary-band gates; robots last-good; Gemini fallback switch-back; held-title headline; Skill_Ranking
tiers) are on main; **deploy pending as of 2026-12-03** for the edge functions. The worker runs from main on GitHub
Actions, so its share of those commits is live from its next run. The three migrations they need are applied.
Check: MCP `list_edge_functions` (`updated_at`), and `git log origin/main -- supabase/functions/<fn>`.

## 1. Where the edges come from

The status graph is data. Each allowed move is one row in `application_status_transitions`. Every status UPDATE
goes through `advance_application_status()`, and a `BEFORE UPDATE` trigger refuses a move with no row or with an
actor not in `allowed_agents` (CLAUDE.md §7). Read the live edges, never a copy:

```sql
select from_status, to_status, allowed_agents, note from application_status_transitions order by 1, 2;
```

Find every migration that changes the graph: `git grep -l application_status_transitions -- supabase/migrations`.

## 2. The flowchart

`H` = human only. Side exits to `failed` are not drawn.

```mermaid
flowchart TD
    SC[scout.yml / scout-remote.yml / scout-ats<br/>screen on insert] -->|insert| PF
    SC -->|insert, gate drop| DF[dropped_filter]
    SW[scout-web, unscreened fallback] -->|insert| D[discovered]
    LINK[Pasted link: job-link-intake] -->|insert or H| PF

    D -->|normalizer| DD[deduped]
    D -->|normalizer| DUP[dropped_duplicate]
    D -->|H: email Add to Applied| AP
    DD -->|screener| PF[passed_filters<br/>Ready to tailor]
    DD -->|screener| DF

    PF -->|matcher: score >= 30| S[scored]
    PF -->|matcher: pre-gate or score < 30| DF
    S -->|tailor| T[tailored]
    T -->|auditor| AC[audit_clean]
    T -->|auditor| AF[audit_flagged]
    AF -->|H: re-tailor| T
    AC -->|auditor| AA[awaiting_approval]
    AF -->|auditor| AA
    AA -->|H: Approve| A[approved]
    AA -->|H: Decline, or auditor re-gate| DF

    A -->|applier| APG[applying]
    A -->|applier: blocker| B[blocked_needs_human]
    A -->|H: Manual apply| AP
    APG -->|applier or tracker| AP[applied]
    APG -->|applier| B
    APG -->|sweeper: stale| NV[needs_verification]
    B -->|H| AP
    NV -->|H: did not go through| A
    NV -->|H: did go through| AP

    AP -->|tracker or H| ES[employer_screening]
    AP -->|tracker or H| OA[oa_pending]
    AP -->|tracker or H| IV[interview]
    ES --> OA
    ES --> IV
    OA --> IV
    IV -->|tracker or H| OF[offer]
    AP & ES & OA & IV -->|tracker or H| RJ[rejected]
```

Not drawn: the human re-run edges (`awaiting_approval|approved|failed|dropped_filter -> passed_filters`),
`interview -> oa_pending`, `interview -> applied`, and the `scout_aggregator` twin drops to `dropped_duplicate`.

## 3. Step by step

### 3.1 Discovery: a row is created

Each way in **inserts** an `applications` row. The DB allows an insert only at `discovered`, `passed_filters` or
`dropped_filter` (`guard_status_insert`, `20260917130000_guard_application_status_on_insert.sql:87`).

| Way in | Code | Started by | Starting status |
|---|---|---|---|
| ATS board scout (worker) | `worker/src/cli/scout.ts` | `.github/workflows/scout.yml` cron (`grep -n cron: .github/workflows/scout.yml`) or manual dispatch | `passed_filters` / `dropped_filter` |
| ATS board scout (edge) | `supabase/functions/scout-ats/index.ts` | dashboard Scan | `passed_filters` / `dropped_filter`; `discovered` only if screening could not run (`scout-ats/index.ts:1092`) |
| Remote-feed scout | `worker/src/cli/scout-remote.ts`, `worker/src/scout/remote-run.ts` | `.github/workflows/scout-remote.yml` cron | `passed_filters` / `dropped_filter` |
| Web-search scout | `supabase/functions/scout-web/` (`INSERT_STATUS`, `core.ts:276`) | dashboard, on demand | `discovered` |
| Pasted link | `supabase/functions/job-link-intake/` | "Add a job by link" (`apps/web/src/features/discovery/AddJobLinkPanel.tsx`) | `passed_filters`: a new row is inserted there (`index.ts:152`); an existing row moves there as `human` (`index.ts:183`) |

Scouts **screen on insert**: they call `planScreenedApplications`
(`supabase/functions/_shared/screen/screen-batch.ts:244`), the same function the screener uses, so a scouted row is
born screened. `discovered -> passed_filters` is a **human-only** edge (`20261031200000`); no agent may take it.

Gates at discovery:

- **Robots (scouting):** board fetches go through `packages/master-robots`. Since 515985a1, a failed live read falls
  back to the last good robots.txt for up to 7 days (`LAST_GOOD_MAX_AGE_MS`, `packages/master-robots/src/last-good.ts:27`;
  store `applyy_internal.robots_last_good`, Teja 2026-11-24 "Policy C"). SmartRecruiters is off by ruling (2026-11-01).
- **Kill switch:** scouts stop when `system_settings.system_enabled` is false (`readKillSwitch`,
  `supabase/functions/_shared/db/gates.ts:173`).
- **Pasted link skips robots for its own page** (user-triggered fetch, `job-link-intake/handler.ts:317`) but still
  runs the work-auth gate (`handler.ts:580`).
- **Liveness:** `scout-ats?mode=liveness` (`.github/workflows/scout-ats-daily.yml`) marks closed postings with
  `jobs.disappeared_at`; it moves no status.

### 3.2 `discovered -> deduped` (normalizer)

- **Code:** `supabase/functions/normalizer/index.ts` (`deduped` at `:340`, `dropped_duplicate` at `:368`).
- **Started by:** `.github/workflows/prescreen-drain.yml` (manual only), the Discovery "Run pipeline" modal
  (`apps/web/src/features/discovery/PipelineRunModal.tsx` -> `apps/web/src/data/pipelineRunner.ts`), or "Send
  through pipeline" on one card (`supabase/functions/_shared/pipeline/row-pipeline.ts`).
- **Exits:** `dropped_duplicate`, `failed`.

### 3.3 `deduped -> passed_filters` (screener)

- **Code:** `supabase/functions/screener/index.ts` -> `planScreenedApplications`; status write in
  `_shared/screen/persist-verdict.ts:76`.
- **Started by:** same as the normalizer.
- **Gates, in order** (`screen-batch.ts`). The first drop wins; its code goes into `drop_reason`:
  1. Tech gate `screenTechRole` (`_shared/screen/tech-gate.ts:414`; called at `screen-batch.ts:268`).
  2. Work-auth `screenWorkAuth` (`_shared/screen/work-auth-gate.ts:556`). An unknown location passes (Teja, 2026-11-05).
  3. Spoken language `screenLanguage` (`_shared/screen/language-gate.ts:211`), drop `language_required`
     (Teja, 2026-11-23 20:00: "make filter which removes it"). Reads `search_preferences.spoken_languages`; NULL passes.
  4. Graduation year `screenGradYear` (`_shared/screen/grad-year-gate.ts:166`), drop `grad_year_mismatch`
     (Teja, 2026-11-23 21:45: "graduation-year rule OK … NO CGPA rule at all"; the year itself lives in `search_preferences.graduation_year`). NULL year passes.
     On main; deploy pending.
  5. Advanced degree `screenDegree` (`_shared/screen/degree-gate.ts:80`), drop `degree_mismatch`. On main; deploy pending.
  6. Salary band `screenSalary` (`_shared/screen/salary-screen.ts:101`), drops `salary_below_min` / `salary_above_max`.
     The band is read per year from `search_preferences.min_salary` / `max_salary` / `salary_currency`
     (`_shared/screen/salary-screen.ts:13`), and a job with no salary passes (Teja, 2026-11-24 19:06, quoted in
     `20261123220000_search_preferences_graduation_year.sql`). On main; deploy pending.
  7. The rule cascade `screenJob` (`_shared/filter/cascade.ts`, called at `screen-batch.ts:384`): every enabled
     `filter_rules` row, including `experience_ceiling`.
- A thin JD counts as blank (`isThinDescription`, `_shared/screen/jd-substance.ts:67`); a blank JD is not dropped for
  being blank. `jd-refetch` (§3.4) later fetches it.
- **A pass waits.** A scouted pass rests at `passed_filters` (Ready to tailor) until Teja sends it on. Teja,
  2026-11-18 21:45: "they don't need to directly reach approval, they need to go to ready to tailor; only the jobs
  which I add through the Add job link button need to go directly to the approval queue" (quoted in
  `.github/workflows/postscreen-drain.yml:14`).

### 3.4 `passed_filters -> scored` (matcher)

- **Code:** `supabase/functions/matcher/index.ts`; write in `matcher/write-score.ts:147`
  (targets `scored | dropped_filter | failed`, `:97`).
- **Started by:** `postscreen-drain.yml` manual dispatch (stages matcher -> tailor -> auditor), `run-one.yml` (one
  row via `worker/src/cli/run-one.ts`), Run pipeline, Send through pipeline, `job-link-intake` (server-side chain,
  `startServerPipeline`, `job-link-intake/index.ts:77`), and `jd-refetch` (cron `jd-refetch.yml`, for rows with no
  description: re-reads the page, re-screens, then runs the chain to `awaiting_approval`, Teja 2026-11-21 14:41).
  `pregate-sweep.yml` (manual) calls `matcher?mode=pregate_only` to prune without Gemini.
- **Gates:**
  1. Pre-gate `firstPreGateDrop` (`matcher/tech-pregate.ts:89`): re-runs tech, work-auth, language, grad-year,
     degree, salary and experience with today's settings, so rows a human sent back meet today's rules.
  2. Score floor `MATCH_ADVANCE_FLOOR = 30` (`_shared/match/score-threshold.ts:43`; Teja 2026-11-07 22:45 lowered
     it from 45). A pasted job is never dropped for score.
- **Exits:** `dropped_filter`, `failed`.

### 3.5 `scored -> tailored` (tailor)

- **Code:** `supabase/functions/tailor/`, `_shared/tailor/tailorer.ts`, `_shared/tailor/validator.ts`,
  `_shared/tailor/page-trim.ts`; write in `_shared/tailor/persist.ts:147` (`failed` at `:76`).
- **Gates:** the validator (every line traces to the master, else `failed`); the one-page fit `fitToOnePage`
  (called at `tailorer.ts:617`, trim order `TRIM_ORDER`, `page-trim.ts:105`).
- **Content rules on main, deploy pending:** headline prints only titles Teja held (6bd612be; Teja 2026-11-24 14:55);
  skills picked by his Skill_Ranking tiers (d8933c0f, `_shared/tailor/skill-profile.ts`); skill lines filled to width.

### 3.6 `tailored -> audit_clean | audit_flagged -> awaiting_approval` (auditor)

- **Code:** `supabase/functions/auditor/index.ts`, `_shared/audit/audit.ts`, `_shared/audit/detector.ts`,
  `auditor/pregate.ts`.
- **Gates:** pre-gate re-check (`auditorPreGateDrop`, `auditor/index.ts:428`); anti-fabrication audit. Clean ->
  `audit_clean`; not clean -> `audit_flagged`; both then -> `awaiting_approval`.
- **Queue re-gate:** `auditor?mode=regate_queue` (`auditor/index.ts:218`), run daily by the `postscreen-drain.yml`
  schedule, drops `awaiting_approval` rows that fail today's no-judgement checks. The DB lets the auditor take that
  edge only with a listed `drop_reason` (`guard_auditor_queue_drop_reason`).

### 3.7 `awaiting_approval -> approved` (human only)

- **Code:** `apps/web/src/features/approval/ApprovalQueuePage.tsx`; the move is built in
  `supabase/functions/_shared/resume-edit/save-tailored-edit.ts:231` (`p_agent: 'human'`, `p_expected_updated_at`
  on approve).
- **The only door into `approved`.** No machine agent holds it.
- **After approve** the page calls `dispatch-apply` (`apps/web/src/features/approval/dispatchApply.ts`). It always
  dispatches `apply-kit.yml`, and dispatches `apply.yml` as a live drain only when
  `system_settings.auto_apply_on_approve` is true (`supabase/functions/dispatch-apply/handler.ts`, header).

### 3.8 `approved -> applying -> applied` (applier)

- **Code:** `worker/src/cli/apply.ts` -> `worker/src/claim-loop.ts` -> `worker/src/apply-one.ts`, agent `applier`.
- **Started by:** `.github/workflows/apply.yml` (cron, manual `apply_only_id`, or the `dispatch-apply` drain).
  A scheduled run is DRY unless the repo variable `APPLYY_CRON_LIVE` is `true`. `SUBMISSION_IMPLEMENTED`
  (`worker/src/playwright-page.ts:29`).
- **Gates while still `approved`:** pre-gate re-check (`apply-one.ts:403`); Workday guard (park for a human);
  robots under `APPLIER_ROBOTS_TOKEN` (`apply-one.ts:65`); form extraction and fill. Any blocker parks at
  `blocked_needs_human` with a `block_reason`.
- **Resume send gate (c0fcebe4, 2026-12-02):** `renderResumePdf` (`worker/src/render-resume-pdf.ts:79`) throws
  `ResumeGateError` when the PDF text is unreadable or matches `BANNED_RESUME_PATTERNS`
  (`worker/src/ats-parse-check.ts:207`).
- **Then** `approved -> applying`, one submit, then `applied`, `blocked_needs_human` or `failed`.
- **Caps:** `DEFAULT_MAX_SUBMITS = 3` (`claim-loop.ts:241`), 25 in a drain (`apply.yml:206`); a circuit breaker stops
  claiming after the first unknown submit outcome or captcha in a live run.

### 3.9 Side lanes after approval

| From | To | Who | Code |
|---|---|---|---|
| `applying` | `needs_verification` | `sweeper` | `sweep_stale_claims()`, called at the top of the worker claim loop (`claim-loop.ts:483`) and by the local assist CLI (`worker/src/cli/assist.ts:145`). |
| `needs_verification` | `approved` / `applied` / `failed` | human | Teja checks the employer portal. |
| `blocked_needs_human` | `applied` / `dropped_filter` / `failed` | human | Teja finishes by hand or gives up. |
| `approved` | `applied` / `failed` | human | Manual apply (`apps/web/src/features/manual-apply/ManualApplyPage.tsx`) with the kit from `worker/src/apply-kit.ts`, built by `apply-kit.yml`. |
| `awaiting_approval` / `approved` | `passed_filters` | human | Re-score and re-tailor after a master change. |

### 3.10 `applied` and after (tracker)

- **Code:** `supabase/functions/email-tracker-intake/index.ts:524` (agent `tracker`), classifier
  `_shared/email/classifier.ts`.
- **Started by:** the Gmail Apps Script (`supabase/functions/_shared/apps-script/email-tracker.gs`) on its time
  trigger, plus "sync now" through `supabase/functions/gmail-sync`.
- **Moves:** `applying -> applied` from a verified ATS receipt; then the post-apply edges. A human can make each by
  hand. An email for a job applied elsewhere becomes `discovered -> applied` (human, Emails page).

## 4. Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| **Illegal transition** | The trigger raises `23514`; the caller's run logs a failure and the row stays. | `supabase/migrations/20260909234900_status_transition_guard.sql:232-235` |
| **Wrong actor / no actor** | `42501`. | `20260909234900_status_transition_guard.sql:214-217,242-245` |
| **Insert at a forbidden status** | `guard_status_insert` raises `42501`. A scout can only insert at `discovered`, `passed_filters`, `dropped_filter`. | `20260917130000_guard_application_status_on_insert.sql:87-91` |
| **Agent write without the key** | `advance_application_status` refuses every non-human agent with `42501`; so do the claim RPCs and the sweep. | `20261109233000_clear_failure_reason_on_leave.sql:58-71`; `20261008170000_agent_key_guards_claim_and_release.sql:58-61`; `20261009130000_sweep_stale_claims_requires_agent_key.sql:77-80` |
| **Empty key table** | Fail-closed: `unconfigured_locked`, every machine agent refused. | `20261102210000_agent_key_fail_closed.sql:102-110` |
| **Stale claim** | A lapsed lease is not re-claimable (`claimed_by is null` filter) until `sweep_stale_claims` releases it; the worker sweeps at each loop start. A stale `applying` row goes to `needs_verification`, never back to the queue. | `20261008170000:91`; `20261009130000:87-150` |
| **Duplicate job (same fingerprint)** | Unique keys on `jobs (user_id, fingerprint)` and `applications (user_id, job_id)`; scouts upsert with `ignoreDuplicates`. | `20260909234700_core_tables.sql:272,427`; `supabase/functions/scout-ats/index.ts:1094-1098` |
| **Duplicate job (aggregator copy)** | `scout_aggregator` moves the copy to `dropped_duplicate`. | `20261110160000_aggregator_twin_dropped_duplicate.sql:2-9` |
| **Same posting re-posted with a new title** | Second `-> applying` refused `23505`; the worker records `duplicate_already_applied` and releases the claim. Pasted and keyless jobs: not handled. | `20261121140000_guard_one_application_per_posting.sql:74,93-96`; `worker/src/claim-loop.ts:660` |
| **Concurrent edit during approval** | `PT409` (HTTP 409); the page must re-read. | `20261109233000:151` |
| **Edge-function chain cut off** (150 s wall clock) | A pasted link's background chain can stop mid-way; nothing re-drains it automatically. The row waits at its last status for Send through pipeline or a manual drain. | `supabase/functions/job-link-intake/index.ts:77`; `supabase/functions/jd-refetch/index.ts` header ("ONE row per call") |

## 5. How to check a claim on this page

- Edges: the SQL in §1.
- Where rows sit now: `select status, count(*) from applications group by 1;`
- Workflow schedules: `grep -n "cron:" .github/workflows/*.yml` (GitHub starts crons late; read `gh run list`).
- A gate's callers: `git grep -n "<function name>" -- supabase/functions worker/src apps/web/src`.
- Deploy state of a function: MCP `list_edge_functions`, field `updated_at`.
