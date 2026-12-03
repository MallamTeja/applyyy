# Edge functions: index

_Verified against `origin/main` 515985a1 on 2026-12-03._

One row per directory in `supabase/functions/` that has an `index.ts`. Each function has its own page,
`docs/functions/<fn>.md`, with its code map, tables, secrets and checks. This page is the map.

List the functions:

```bash
ls supabase/functions/*/index.ts
```

Read the legal status edges from the live table, never from this page:

```sql
select * from application_status_transitions where from_status = '<s>';
```

Deploy: the orchestrator deploys from a clean `git archive` export pinned to a SHA, with `--import-map`. See
[`docs/technical/deploy-and-release.md`](../technical/deploy-and-release.md) and CLAUDE.md §3.
**Deploy state:** every function was last deployed on or before 2026-11-24. Work committed 2026-12-02 is on main,
**deploy pending as of 2026-12-03**. Check `updated_at` with the Supabase MCP `list_edge_functions`, and order versions
by `updated_at`, never by version number.

---

## 1. The functions

"Edges" is what the function itself moves, as the named agent. `verify_jwt` is pinned per function in
`supabase/config.toml`; `false` means the function checks the caller itself.

| Function | Purpose | Edges it takes (agent) | `verify_jwt` | Page |
|---|---|---|---|---|
| `scout-ats` | Polls watchlist ATS boards, writes `jobs`, inserts screened `applications`; `?mode=liveness` marks closed postings. | inserts at `passed_filters` / `dropped_filter`, or `discovered` if screening could not run (`scout_ats`) | false | [scout-ats.md](scout-ats.md) |
| `scout-web` | Asks Gemini (web search) for posting URLs, verifies each on the live board, inserts. | inserts at `discovered` | true | [scout-web.md](scout-web.md) |
| `job-link-intake` | "Add a job by link": reads one pasted posting, inserts or revives it, then runs matcher -> tailor -> auditor server-side. | insert at `passed_filters`; `discovered` / `dropped_filter` / `failed` / ... -> `passed_filters` (`human`) | true | [job-link-intake.md](job-link-intake.md) |
| `normalizer` | Fingerprints jobs and drops duplicates. | `discovered -> deduped / dropped_duplicate / failed` (`normalizer`) | false | [normalizer.md](normalizer.md) |
| `screener` | Deterministic gates and the filter cascade. | `deduped -> passed_filters / dropped_filter / failed` (`screener`) | false | [screener.md](screener.md) |
| `matcher` | Pre-gate re-check, Gemini fit score, floor 30; `?mode=pregate_only` prunes without Gemini. | `passed_filters -> scored / dropped_filter / failed` (`matcher`) | true | [matcher.md](matcher.md) |
| `tailor` | Rewrites the master for one job, validates every line, fits one page. | `scored -> tailored / failed` (`tailor`) | true | [tailor.md](tailor.md) |
| `auditor` | Anti-fabrication audit into the approval queue; `?mode=regate_queue` re-checks the queue. | `tailored -> audit_clean / audit_flagged / failed`; `audit_* -> awaiting_approval`; `awaiting_approval -> dropped_filter` with a listed `drop_reason` (`auditor`) | false | [auditor.md](auditor.md) |
| `jd-refetch` | For a row with no job description: re-reads the page, re-screens, then runs the chain to `awaiting_approval`. One row per call. | `-> failed` (`matcher`), then the chain's edges | true | [jd-refetch.md](jd-refetch.md) |
| `resume-assist` | The review-page resume chat; applies edits server-side and logs `resume_chat_messages`. | none of its own (edits go through `human` saves) | true | [resume-assist.md](resume-assist.md) |
| `dispatch-apply` | After an approve: dispatches `apply-kit.yml`, and `apply.yml` as a live drain only when `auto_apply_on_approve` is true. | none | true | [dispatch-apply.md](dispatch-apply.md) |
| `email-tracker-intake` | Webhook for the Gmail Apps Script; classifies mail and moves matched rows. Shared-secret auth. | `applying -> applied`; post-apply edges (`tracker`) | false | [email-tracker-intake.md](email-tracker-intake.md) |
| `gmail-sync` | "Sync now": proxies to the Apps Script so its secret stays server-side. | none | true | [gmail-sync.md](gmail-sync.md) |
| `cover-letter` | Writes `applications.cover_letter` for tailored rows. | none | true | [cover-letter.md](cover-letter.md) |
| `follow-up` | Drafts nudges for `applied` rows older than seven days into `follow_up_nudges`. | none | true | [follow-up.md](follow-up.md) |
| `interview-prep` | Builds a prep pack for `interview` rows into `interview_prep_packs`. | none | true | [interview-prep.md](interview-prep.md) |
| `referral` | Drafts referral outreach for `awaiting_approval` / `approved` rows. | none | true | [referral.md](referral.md) |
| `skill-gap` | Aggregates missing skills into `skill_gap_reports`. No Gemini. | none | true | [skill-gap.md](skill-gap.md) |
| `rls-proof` | One-shot diagnostic: proves RLS from outside as the app user. Not part of the pipeline. Refuses the production project (409, `supabase/functions/rls-proof/guard.ts:60`). | none | true | [rls-proof.md](rls-proof.md) |

`supabase/functions/_shared/` holds the code the functions share (`db/`, `screen/`, `filter/`, `match/`, `tailor/`,
`audit/`, `gemini/`, `email/`, `robots/`, `pipeline/`, `resume-edit/`). `worker/` and `apps/web/` import some of it
by relative path, so moving an export there needs a whole-repo grep (CLAUDE.md §3).

---

## 2. Rules every function follows

| Rule | Where it lives |
|---|---|
| Signs in as the one app user and runs under RLS. No function holds a service-role key. | `_shared/db/client.ts` |
| Checks the caller BEFORE the password sign-in (W15). | `createAuthorizedAppUserClient` in `_shared/db/client.ts`; `authorizeBeforeSignIn` / `authorizeCaller` in `_shared/db/gates.ts:59,115` |
| Machine agents send `x-applyy-agent-key`; the DB tells a browser from an agent only by this header. | `_shared/db/agent-key.ts:20` |
| Every status change goes through `advance_application_status`. | `git grep -n advance_application_status -- supabase/functions` |
| Pipeline and satellite agents stop when the kill switch is off; a missing settings row reads as off. | `readKillSwitch`, `_shared/db/gates.ts:173` |
| Each run is recorded in `agent_runs`. | `git grep -n 'from("agent_runs")' -- supabase/functions` |
| Gemini calls go through one client: key pool, pacing, fallback. | `_shared/gemini/client.ts`, `_shared/gemini/pool.ts` |

## 3. Secrets (names only)

| Secret | Read at | Used for |
|---|---|---|
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | `_shared/db/client.ts:40,43` | The project. Supabase provides them. |
| `APPLYY_APP_USER_EMAIL`, `APPLYY_APP_USER_PASSWORD` | `_shared/db/client.ts:55,57` | The app-user sign-in. |
| `APPLYY_AGENT_KEY` | `_shared/db/agent-key.ts:20` | The agent header. Must match the GitHub secret and Teja's Windows user env (CLAUDE.md §7). |
| `GEMINI_API_KEY_<NN>` | `_shared/gemini/pool.ts:40` | The key pool, found by prefix scan. |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | `_shared/gemini/client.ts:764,778` | The live model; the secret wins over the code default. |

Function-specific secrets are on each function's page. List what is set (digests only):
`supabase secrets list --project-ref xynqxekcqizwhtskzqrq`.

## 4. Who calls the functions

No pg_cron job calls a function (`grep -l "cron.schedule" supabase/migrations/*.sql` finds none). Callers:

- the web app, through `invokeEdge` (`apps/web/src/data/edgeCall.ts:145`);
- GitHub Actions workflows that POST to `/functions/v1/<name>`: `postscreen-drain.yml` (matcher, tailor, auditor;
  its schedule runs only `auditor?mode=regate_queue`), `prescreen-drain.yml` (normalizer, screener; manual),
  `pregate-sweep.yml` (matcher; manual), `satellites.yml` (the five satellites), `jd-refetch.yml`,
  `scout-ats-daily.yml` (`scout-ats?mode=liveness`);
- `worker/src/cli/run-one.ts` (matcher, tailor, auditor for one row; `run-one.yml`);
- the Gmail Apps Script (`email-tracker-intake` only).

```bash
grep -n "functions/v1" .github/workflows/*.yml
```
