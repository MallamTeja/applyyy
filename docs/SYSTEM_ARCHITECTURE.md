# applyyy: the system on one page

_Verified against `origin/main` 515985a1 on 2026-12-03._

applyyy is an autonomous job-application pipeline for one user (Teja). It finds postings, screens them
deterministically, scores and tailors a resume with Gemini, audits the resume against the master, waits for a human
approval, submits the application with a browser worker, and tracks the employer's replies by email.

**The product rule:** nothing is submitted without a human approval. The database enforces it: every edge into
`approved` is human-only, and `approved -> applying` is the only edge into `applying`.

## Components

| Part | Where | Runs on | Details |
|---|---|---|---|
| Database | `supabase/migrations/` | Supabase Postgres, project `xynqxekcqizwhtskzqrq` | [db/schema-and-status-graph.md](db/schema-and-status-graph.md) |
| Edge functions (agents and helpers) | `supabase/functions/<fn>/`, shared code in `supabase/functions/_shared/` | Supabase Edge (Deno) | [functions/README.md](functions/README.md) |
| Worker (scouts, applier, kits, keepalive) | `worker/src/`, CLIs in `worker/src/cli/` | GitHub Actions (`.github/workflows/`), or locally for `assist.ts` | [architecture/agents.md](architecture/agents.md) |
| Dashboard | `apps/web/` (React + Vite, package `@applyy/web`) | Vercel, auto-deploys on push to `main` | `docs/ui/` |
| Shared packages | `packages/shared-types`, `master-robots`, `master-pdf`, `master-ingest`, `resume-template` | imported by the parts above | `packages/shared-types/SCHEMA_CONTRACT.md` |
| Email intake | `supabase/functions/_shared/apps-script/email-tracker.gs` | Google Apps Script on Teja's mailbox | [functions/README.md](functions/README.md) |
| LLM | `supabase/functions/_shared/gemini/` | Gemini API, key pool in `gemini_key_state` | [technical/ai-and-llm.md](technical/ai-and-llm.md) |

## The pipeline

```
scouts (insert, screened) -> passed_filters | dropped_filter
scout-web / fallback      -> discovered -> deduped (normalizer) -> passed_filters (screener)
passed_filters -> scored (matcher) -> tailored (tailor) -> audit_clean | audit_flagged (auditor)
  -> awaiting_approval -> approved (HUMAN ONLY) -> applying (applier) -> applied
  -> employer_screening | oa_pending | interview -> offer | rejected (tracker or human)
off-ramps: dropped_filter, dropped_duplicate, blocked_needs_human, needs_verification, failed
```

Scouted passes wait at `passed_filters` (Ready to tailor) until Teja sends them on (Teja, 2026-11-18). A pasted
link runs to the approval queue by itself. Full walk-through: [architecture/pipeline-end-to-end.md](architecture/pipeline-end-to-end.md).
Live edges: `select * from application_status_transitions where from_status = '<s>'`.

## How the parts trust each other

- Everything signs in as the one `authenticated` app user; RLS is on for every table.
- A machine agent proves itself with the `x-applyy-agent-key` header, checked by `applyy_internal.agent_key_state()`,
  which is fail-closed when the key is missing (CLAUDE.md §7).
- Every status change goes through `advance_application_status()`; a trigger checks the edge and the actor, and a
  second trigger writes the append-only `application_events` log.
- Details: [technical/security-model.md](technical/security-model.md).

## Schedules

No database scheduler. Every schedule is a GitHub Actions cron, and GitHub starts them late:
`grep -n "cron:" .github/workflows/*.yml`. The applier's scheduled runs are DRY unless the repo variable
`APPLYY_CRON_LIVE` is `true`.

## Deploy

Web: Vercel on push to `main`. Edge functions and migrations: the orchestrator, from a clean export pinned to a SHA
([technical/deploy-and-release.md](technical/deploy-and-release.md), CLAUDE.md §3). Worker: runs from `main` on each
workflow run. As of 2026-12-03 the edge functions were last deployed 2026-11-24; the 2026-12-02 commits are on main
with **deploy pending**.

## Check it live

| Question | Command |
|---|---|
| Where rows sit | `select status, count(*) from applications group by 1` |
| Migrations applied | MCP `list_migrations` vs `ls supabase/migrations` |
| Functions deployed | MCP `list_edge_functions` (`updated_at`) vs `git log origin/main -- supabase/functions/<fn>` |
| CI green for a commit | `gh run list --commit <full-sha> --workflow=ci.yml` |
| Agents alive | `select agent, max(started_at) from agent_runs group by 1` |

More: [technical/local-dev-and-testing.md](technical/local-dev-and-testing.md), [verification-traps.md](verification-traps.md).
