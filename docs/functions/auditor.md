# `auditor` edge function

_Written 2026-12-03 against origin/main `515985a1`; updated for `73c0916b` (`9b70fc9f`, detector r7 stems).
Code wins over this page._

## What it does

The second, independent check of a tailored resume before a human sees it. It does not call Gemini: every
check is deterministic code. For each row at `tailored` it:

1. Re-runs the screener's gates (work-auth, experience, salary, tech) on the job, unless Teja pasted the link himself.
2. Drops a job Teja already applied to, and enforces the resume content rules and the master facts.
3. Runs the detector: every tailored claim must trace to the pinned master version.
4. Stores the findings and moves the row to `audit_clean` (no finding) or `audit_flagged` (any finding), then to
   `awaiting_approval`.

A second mode, `?mode=regate_queue`, re-gates the approval queue itself (see below).

## Where the code lives

| What | Where (snapshot `73c0916b`) |
|---|---|
| HTTP entry | `supabase/functions/auditor/index.ts:118` |
| Caller auth, app-user sign-in | `supabase/functions/auditor/index.ts:128` |
| Kill switch | `supabase/functions/auditor/index.ts:195` |
| Queue regate mode | `supabase/functions/auditor/index.ts:218-293`, `supabase/functions/auditor/regate-queue.ts:105` |
| Main queue read (`tailored`, `audit_clean`, `audit_flagged`) | `supabase/functions/auditor/index.ts:308-328` |
| Pinned master load | `supabase/functions/auditor/index.ts:348`, `supabase/functions/_shared/audit/pinned-master.ts` |
| Pre-gate (screener gates again) | `supabase/functions/auditor/pregate.ts:78` |
| Already applied | `supabase/functions/auditor/pregate.ts:182` |
| Content rules | `supabase/functions/auditor/pregate.ts:248` |
| Master facts (identity, dates, roles, headline) | `supabase/functions/auditor/master-facts.ts:41` |
| Detector | `supabase/functions/_shared/audit/detector.ts:456` (`detectAuditFindings`) |
| Verdict | `supabase/functions/_shared/audit/audit.ts:61-64` |

Request: `POST /functions/v1/auditor` with the caller's JWT. `?application_id=<uuid>` (`index.ts:150`),
`?limit=` (default 10, max 25, `index.ts:63-66`), `?mode=regate_queue`.

Callers: `.github/workflows/postscreen-drain.yml` (the daily schedule runs `regate_queue` only; a manual dispatch
drains `tailored`), `run-one.yml`, the web pipeline runner, and `job-link-intake` for pasted links.

## The checks, in order (per row)

| Step | Fails to | Code |
|---|---|---|
| Stranded `audit_clean`/`audit_flagged`: only retry the hop to `awaiting_approval` | (resumes) | `index.ts:403-423` |
| Pre-gate: matcher's `firstPreGateDrop` (tech, work-auth with Ashby board hints, experience, salary). Skipped for jobs Teja pasted (`isHumanPicked`, `pregate.ts:83`) | `tailored -> failed`, stage `auditor_pre_gate` | `index.ts:428-448` |
| Already applied (screener's `atsJobKeyOf`) | `failed`, `auditor_already_applied` | `index.ts:452-472` |
| No `tailored_profile` | `failed` | `index.ts:484-504` |
| Master pin not resolved | `failed`, `master_pin_<kind>` | `index.ts:513-531` |
| Content rules: max 2 projects, Aczen >= 4 bullets, certs >= 5, education >= 2 (Teja 2026-11-08) | `failed`, `auditor_content_rules` | `index.ts:538-558`, `pregate.ts:243-248` |
| Master facts: identity, experience company/location/dates, project, education, cert and achievement fields match the pin; role is the master's or allow-listed; headline is the owner's or a held title (S46, Teja 2026-11-24 14:55) | `failed`, `auditor_master_facts` | `index.ts:565-585`, `master-facts.ts:41-106` |
| Detector + verdict | `audit_clean` or `audit_flagged`, then `awaiting_approval` | `index.ts:596-645` |

Why `failed` and not `dropped_filter` for a pre-gate drop: `pregate.ts:9-13`. A human can send a failed row back
(`failed -> passed_filters`, `20261102203000_failed_before_approval_reruns.sql`). The auditor never does.

## The detector (grounding)

`detectAuditFindings` (`detector.ts:456`) compares the stored resume with the **pinned** master, never with the
resume's own copy of the master text (`:671`). Finding kinds:

- `unresolved_ref`: a skill, entry or bullet id the pin does not hold (`:533-548`, `:596`, `:629`).
- `misattributed_bullet`: a bullet under the wrong parent (`:647-669`).
- `unfaithful_rewording`:
  - a skill renamed (0.9, `:554-570`);
  - a bullet number not in the master (0.95, `:724-740`);
  - a bullet word not in the master text, master skills or `ALLOWED_RHETORICAL_WORDS` (0.85, `:746-767`; list `:68`);
  - a skill printed under an entry whose master bullets never mention it (0.9, `:769-794`; Teja 2026-11-07
    "flag it for review", `:475`).
- `jd_keyword_dropped`: a posting keyword the master bullet has and the tailored bullet lost (1.0, `:796-820`;
  Teja ruling A 2026-11-07).
- `summary_unsupported`: no refs, a bad ref, a summary number not in a cited node (D4, Teja 2026-11-07, `:893`),
  summary prose not grounded in citable master text (S34, `:942-982`; `SUMMARY_FRAMING_WORDS` exempt, `:104`),
  or a summary skill term the master never states (`:987-1040`).

**Grounding since `05585479` (2026-11-24):**
- A bullet's `tailor_refs` `sources` add sibling master bullets under the same master parent to its grounding
  text (S43, `:483-518`, `:674-714`). An unknown source id is `unresolved_ref`.
- The summary is grounded against all citable master text (S34).
- Words are matched with light stemming (`stemToken`, `:158`; `IRREGULAR_VERB_BASE`, `:130`), never synonyms
  (`:151-152`).

**Summary skill terms by stem (`9b70fc9f`, detector false-positive r7):** a summary skill term grounds on an
inflection the master states only when it is one plain word in the closed list `STEMMABLE_SUMMARY_TERMS`
(`debugging`, `monitoring`, `testing`, `caching`; `:445`). So "Debugging" grounds on a master "debugged"
(`:1004-1022`). Every other term, including tech names that are English words ("React"/"Reacted", "Spark", "Helm"),
stays exact-match. Bullet tags never vouch. `stemToken` also strips `-ment` from a 5+ letter base, so
"development" meets "Developed" (`:205`). A new process word is added to the list on purpose, with the live row that
needed it.

There is no severity field, only `confidence`. **Verdict:** zero findings means `audit_clean`; any finding means
`audit_flagged` (`audit.ts:61-64`). Both go to `awaiting_approval`. In the approval queue, flagged rows are
reviewed one by one, never batch-approved (transition note in `20260909234900_status_transition_guard.sql:127`).

## Re-gating before a human (work-auth and the other screen gates)

Two places stop a job that should never reach Teja:

1. **Per row, before approval:** the pre-gate above re-runs the screener gates on every `tailored` row.
2. **The approval queue itself (`?mode=regate_queue`):** `regateVerdict` (`regate-queue.ts:105`) asks each gate in
   order: work_auth, title_seniority ("Drop AVP/VP/Director", Teja 2026-11-21 20:12), language_required,
   grad_year_mismatch, degree_mismatch, salary_below_min / salary_above_max (S20, Teja 2026-11-24 19:06), then
   already_applied and queued twins (`:109-180`). The gates come from `pregate.ts:125` (`auditorRegateGates`):
   `_shared/screen/{work-auth-gate,required-experience,tech-gate,language-gate,grad-year-gate,degree-gate,salary-screen}.ts`.
   - Only `awaiting_approval` rows move, to `dropped_filter` (stage `auditor_queue_regate`, `index.ts:257-268`).
   - An `approved` row is never moved; it is reported as `flag_approved`.
   - Experience is report-only (`flag_experience`, `regate-queue.ts:182`).
   - Origin ruling: approval-queue re-gate, work-auth only (Teja 2026-11-11, `regate-queue.ts:1-12`); later gates were
     added by the migrations below.

## DB

- **Reads:** `applications` + `jobs` (left embed), `master_profiles` (`profile, version` at the pins), `system_settings`,
  `search_preferences`, `filter_rules` (`_shared/pregate-config-loader.ts:68`, `:80`), screener history.
- **Writes:** `applications.audit_findings` (`index.ts:596-602`), `applications.drop_reason` (regate, `index.ts:248-250`),
  `agent_runs` (agent `auditor`).
- **RPC:** `advance_application_status`, `p_agent: "auditor"`. Edges:
  - `tailored -> audit_clean | audit_flagged | failed` and `audit_clean|audit_flagged -> awaiting_approval`
    (`20260909234900_status_transition_guard.sql:121-127`).
  - `awaiting_approval -> dropped_filter` for the auditor only with an allowed `drop_reason` code, enforced by a
    trigger: `20261111220000_auditor_queue_regate_work_auth.sql`, widened by `20261121110000_…already_applied.sql`,
    `20261121203000_…title_seniority.sql`, `20261123210000_search_preferences_spoken_languages.sql`. Codes allowed in
    code: `regate-queue.ts:61`.
- **Master pin:** `tailored_profile.master_version`, stamped by the tailor's validator (`pinned-master.ts:5-11`).
  The pin is a closed union `pinned | unpinned | invalid_pin | pinned_version_missing` (`:24-32`), with no fallback
  to the latest master.

## Config (names only)

Env: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APPLYY_APP_USER_EMAIL`, `APPLYY_APP_USER_PASSWORD`, `APPLYY_AGENT_KEY`.
`system_settings.system_enabled`; `search_preferences` and `filter_rules` (gate inputs). No Gemini.

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| Malformed `application_id` | 400 `invalid_application_id`, before any run row | `index.ts:155-158` |
| Caller refused / DB sign-in fails | 401/403 / 503 `database_unavailable` | `index.ts:131-143` |
| Kill switch unreadable / off | 503 / 200 `skipped_disabled` | `index.ts:198-212` |
| Job row missing | Per-row failure (left embed) | `index.ts:319` |
| Null job reaches the pre-gate | Throws, per-row failure | `pregate.ts:81` |
| Missing `tailored_profile` | `tailored -> failed` | `index.ts:484-504` |
| Pin missing, malformed or version deleted | `tailored -> failed`, `master_pin_<kind>`; never audited against another master | `index.ts:513-531`, `pinned-master.ts:13-15` |
| Status move fails after findings were written | Row stays at `audit_*`; the next run retries only that hop (`resumed_after_stranding`) | `index.ts:403-423` |
| Regate: row changed since read | Both writes are `updated_at`-guarded; a stale row is skipped | `index.ts:248-268`, `regate-queue.ts:230-238` |
| Two runs audit the same row | The second status move is refused by the transition guard (row no longer `tailored`) | `20260909234900_status_transition_guard.sql` |
| Summary says "Debugging", master bullet says "debugged" | Grounded by stem (closed list); not flagged | `_shared/audit/detector.ts:445`, `:1004-1022` |
| Summary names a tech word that is also English ("React") and the master only has "Reacted" | Still flagged: stems never ground tech names | `_shared/audit/detector.ts:1015-1018` |
| Upstream 429/5xx | Not applicable: no external call | — |
| Run with rows, none moved, some failed | Run row `failed` | `index.ts:686` |

## How to check it live

```sql
select status, count(*) from applications where status in ('tailored','audit_clean','audit_flagged','awaiting_approval') group by 1;
-- Last audit verdicts with their finding count
select id, jsonb_array_length(coalesce(audit_findings,'[]'::jsonb)) as findings from applications where status = 'awaiting_approval' order by updated_at desc limit 20;
-- Auditor drops and failures, by reason
select to_status, detail->>'stage', count(*) from application_events where agent = 'auditor' and event_type = 'status_change' group by 1, 2;
select started_at, status, rows_in, rows_out, error_count from agent_runs where agent = 'auditor' order by started_at desc limit 10;
```

`audit_findings` is the findings array (`index.ts:599`).

Detector grounding (`05585479`, 2026-11-24) and the r7 stem list (`9b70fc9f`, 2026-12-03): on main; deploy pending
(D1) as of 2026-12-03 (r7 also needs `resume-assist` deployed). Check the deployed `updated_at` with MCP `list_edge_functions`.

Tests (repo root): `node --test "supabase/functions/auditor/*.test.ts" "supabase/functions/_shared/audit/*.test.ts"`.
