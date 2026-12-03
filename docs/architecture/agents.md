# The agents in applyyy: what each one does

_Verified against `origin/main` 515985a1 on 2026-12-03._

One row per identity in the `agent_name` enum that does work. Each says what status it reads, what it writes, where
its code lives and what starts it. Edge functions have their own pages under [`docs/functions/`](../functions/README.md);
the full edge table and guards are in [`docs/db/schema-and-status-graph.md`](../db/schema-and-status-graph.md); the
order of the steps is in [pipeline-end-to-end.md](pipeline-end-to-end.md).

Deploy state: edge functions were last deployed 2026-11-24. Work committed 2026-12-02 is on main; **deploy pending
as of 2026-12-03** for the edge functions (check `updated_at` with MCP `list_edge_functions`).

---

## 1. Summary

| Agent (`agent_name`) | Code | Reads status | Writes status | Model | Started by |
|---|---|---|---|---|---|
| `scout_ats` | `worker/src/cli/scout.ts`, `supabase/functions/scout-ats/` | none (creates rows) | inserts at `passed_filters` / `dropped_filter` (screened on insert); `discovered` only when screening could not run | none | `scout.yml` cron; dashboard Scan; `scout-ats-daily.yml` (`?mode=liveness`, no status move) |
| `scout_aggregator` | `worker/src/cli/scout-remote.ts`, `worker/src/scout/remote-run.ts` | pre-approval statuses (twin sweep) | inserts like `scout_ats`; moves an aggregator copy with an ATS twin to `dropped_duplicate` | none | `scout-remote.yml` cron |
| `scout_web` (run label) | `supabase/functions/scout-web/` | none | inserts at `discovered` (`core.ts:276`) | Gemini with web search | dashboard |
| `normalizer` | `supabase/functions/normalizer/` | `discovered` | `deduped` / `dropped_duplicate` / `failed` | none | `prescreen-drain.yml` (manual); Run pipeline; Send through pipeline |
| `screener` | `supabase/functions/screener/`, `_shared/screen/` | `deduped` | `passed_filters` / `dropped_filter` / `failed` | none, on purpose | same as normalizer |
| `matcher` | `supabase/functions/matcher/` | `passed_filters` | `scored` / `dropped_filter` / `failed` | Gemini | `postscreen-drain.yml` (manual), `run-one.yml`, `pregate-sweep.yml`, `job-link-intake`, `jd-refetch`, dashboard |
| `tailor` | `supabase/functions/tailor/`, `_shared/tailor/` | `scored` | `tailored` / `failed` | Gemini | same as matcher (not `pregate-sweep.yml`) |
| `auditor` | `supabase/functions/auditor/`, `_shared/audit/` | `tailored` (and stranded `audit_clean` / `audit_flagged`); `awaiting_approval` in re-gate mode | `audit_clean` / `audit_flagged` / `failed`, then `awaiting_approval`; `awaiting_approval -> dropped_filter` with a listed `drop_reason` only | none (deterministic) | same as tailor; daily `postscreen-drain.yml` schedule runs only `?mode=regate_queue` |
| `human` | the dashboard (`apps/web/`), `job-link-intake`, the operator in SQL | any | every human edge, including the only edge into `approved` | none | Teja |
| `applier` | `worker/src/cli/apply.ts`, `worker/src/claim-loop.ts`, `worker/src/apply-one.ts` | `approved` | `applying`, `blocked_needs_human`, then `applied` / `blocked_needs_human` / `failed` | none | `apply.yml` cron (DRY unless `APPLYY_CRON_LIVE`), manual dispatch, `dispatch-apply` drain |
| `tracker` | `supabase/functions/email-tracker-intake/` | `applying`, `applied` and later | `applied`, `employer_screening`, `oa_pending`, `interview`, `offer`, `rejected` | none (deterministic classifier) | Gmail Apps Script push; `gmail-sync` |
| `sweeper` | SQL `sweep_stale_claims()` | stale `applying`; lapsed leases | `needs_verification` | none | worker claim loop start (`claim-loop.ts:483`); assist CLI after sign-in (`worker/src/cli/assist.ts:145`) |
| `keepalive` | `worker/src/cli/keepalive.ts` | none | none (an `agent_runs` row) | none | `keepalive.yml` cron |
| `jobs_tombstone` | `scripts/jobs-tombstone.mjs` -> `tombstone_dropped_jobs()` | dropped jobs | none (slims `jobs` rows) | none | `jobs-tombstone.yml` cron |
| `cover_letter`, `follow_up`, `interview_prep`, `referral`, `skill_gap` | `supabase/functions/<name>/` | see [functions index](../functions/README.md) | none; write their own column or table | Gemini (skill-gap: none) | `satellites.yml` cron |
| `job_link_intake`, `resume_assist` (run labels) | `supabase/functions/job-link-intake/`, `supabase/functions/resume-assist/` | one row | as `human` only | Gemini | dashboard |

Regenerate:

```bash
ls supabase/functions/*/index.ts                 # every edge function
grep -n "cron:" .github/workflows/*.yml          # every schedule
```

```sql
-- Every machine edge, by agent.
select a.agent, string_agg(t.from_status || '>' || t.to_status, ', ')
from application_status_transitions t, unnest(t.allowed_agents) a(agent) group by 1 order by 1;
-- Last run of each agent.
select agent, max(started_at) from agent_runs group by 1 order by 2 desc;
```

**No database scheduler.** No migration calls `cron.schedule`; the only schedules are GitHub Actions crons, and
GitHub starts them late. Pipeline agents (normalizer to auditor) run on demand. Scouted passes wait at
`passed_filters` until Teja sends them on (Teja, 2026-11-18 21:45); only pasted links run to the approval queue on
their own.

---

## 2. The kill switch

Every agent reads `system_settings.system_enabled` before other work: `readKillSwitch`
(`supabase/functions/_shared/db/gates.ts:173`). It returns `enabled`, `disabled` (switch off, **or no settings row**)
or `unreadable` (the read failed). Both non-enabled states halt: a missing row or a failed read must never read as
"no objection". `claim_applications()` also returns nothing when the switch is off
(`20261008170000_agent_key_guards_claim_and_release.sql:72`).

The switch does not stop the `human` identity. Approving in the dashboard is not what it exists to prevent.

---

## 3. How an agent is allowed to move a row

- Every status change calls `advance_application_status(p_application_id, p_to_status, p_agent, p_detail,
  p_expected_updated_at)`. A `BEFORE UPDATE` trigger checks the edge and that `p_agent` is in `allowed_agents`.
- The browser, edge functions and worker all sign in as the **same** app user, so `p_agent` alone is a claim. A
  machine agent must also send `x-applyy-agent-key`; `agent_key_state()` checks it and is fail-closed. See
  CLAUDE.md §7 and the schema doc §4.4.
- Edge functions check the caller **before** the password sign-in (W15: `createAuthorizedAppUserClient`,
  `supabase/functions/_shared/db/client.ts`) and then run every query under RLS.
- Edge agents do not lease rows. They read by status and pass `p_expected_updated_at`, so a row changed by someone
  else since the read is refused with `PT409` and skipped. Only the worker uses `claim_applications`.

---

## 4. Each agent

### Scouts (`scout_ats`, `scout_aggregator`, `scout_web`)

Find postings, write `jobs`, and insert `applications`. The worker and edge scouts screen on insert through the
shared `planScreenedApplications` (`supabase/functions/_shared/screen/screen-batch.ts:244`), so both paths enforce
the same gates. Robots is checked through `packages/master-robots`; since 515985a1 a failed read falls back to the
last good copy for 7 days (`packages/master-robots/src/last-good.ts:27`). `scout-web` asks Gemini for posting URLs
and verifies each against the live board ("the LLM proposes, deterministic code disposes", `scout-web/index.ts`
header). SmartRecruiters is off (robots ruling, 2026-11-01).

### Normalizer

Fingerprints each `discovered` job and drops duplicates (`normalizer/index.ts:340,368`). Deterministic.

### Screener

Deterministic by design: most jobs die here before a Gemini call. Gate order: tech, work-auth, spoken language,
graduation year, advanced degree, salary band, then the `filter_rules` cascade. The first drop names `drop_reason`.
Grad-year, degree and salary are on main from 515985a1; deploy pending.

### Matcher

Re-runs every screener gate with today's settings (`firstPreGateDrop`, `matcher/tech-pregate.ts:89`), then scores
with Gemini and advances at `score >= 30` (`_shared/match/score-threshold.ts:43`; Teja 2026-11-07 22:45: floor 45 ->
30, never removed). A pasted job is never dropped for score.

### Tailor

Rewrites the master resume for one job with Gemini, validates every line back to a master node, and fits one page.
Teja's content rulings live in `_shared/tailor/` (one page; max two projects; at least five certs and every
achievement; an AI skill group of at least five; headline only from titles he held; skills by his Skill_Ranking
tiers). The last two are on main (6bd612be, d8933c0f); deploy pending.

### Auditor

Generator and critic are separate: the model that wrote a resume never approves it. The auditor is deterministic:
`_shared/audit/detector.ts` traces each tailored claim to the master. Clean -> `audit_clean`, else `audit_flagged`;
both then wait at `awaiting_approval`. Its `?mode=regate_queue` re-runs no-judgement checks over the approval queue;
the DB allows that drop only for `work_auth`, `already_applied`, `title_seniority`, `language_required`,
`grad_year_mismatch`, `degree_mismatch`, `salary_below_min`, `salary_above_max`
(`20261123220000_search_preferences_graduation_year.sql:81`).

### `human`

The most powerful identity, and the only one into `approved`. The dashboard sends `p_agent: 'human'` with no agent
key. `job-link-intake` also acts as `human`, because a pasted link is Teja's own decision.

### Applier

The Playwright worker on GitHub Actions. It re-checks the pre-gate, refuses Workday (needs an account), checks robots
as `applyy-applier`, fills the form, and only then moves `approved -> applying` and submits once. Since c0fcebe4 every
PDF passes a send gate first (`worker/src/render-resume-pdf.ts:79`). Caps: three submits per run by default, a
circuit breaker on the first unknown outcome or captcha. The DB refuses a second apply to the same posting
(`guard_one_application_per_posting`).

### Tracker

Reads mail pushed by Teja's Apps Script, classifies it, and moves the matched row along the post-apply edges. It may
also confirm `applying -> applied` from a verified ATS receipt.

### Sweeper

Not a process: the identity `sweep_stale_claims()` acts as. A stale `applying` row goes to `needs_verification`,
never back to the queue, because nobody knows whether the submit landed.

### Keepalive and jobs tombstone

Ops agents. `keepalive` keeps the Supabase project from pausing. `jobs_tombstone` slims old rejected `jobs` rows so
scouts do not re-insert them (`docs/db/2026-11-05-jobs-tombstone-policy.md`).

---

## 5. Which agents spend Gemini calls

matcher, tailor, scout-web, resume-assist, job-link-intake (parsing), jd-refetch (via the chain), cover-letter,
follow-up, interview-prep, referral. All go through `supabase/functions/_shared/gemini/client.ts` and the key pool in
`gemini_key_state`. The live model is the `GEMINI_MODEL` secret; `GEMINI_FALLBACK_MODEL` takes over after a 503 and,
since 515985a1, any transient failure on the fallback switches back (S30; on main, deploy pending).

```sql
select agent, count(*) from gemini_usage where created_at > now() - interval '1 day' group by 1;
```
