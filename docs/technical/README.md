# Technical docs — applyyy

_Rewritten 2026-12-03 against origin/main `515985a1`._

How applyyy is built, tested, deployed and secured. For what the product does and why, start at
[../product/README.md](../product/README.md). Code wins over docs: if they disagree, trust the code
and fix the doc.

## Docs in this folder

| Doc | What it covers |
|-----|----------------|
| [ai-and-llm.md](ai-and-llm.md) | Every Gemini caller, model selection (`GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`, S30 switch-back), key pool, retries, 503 vs 429, usage log, edge cases. |
| [deploy-and-release.md](deploy-and-release.md) | Vercel auto-deploy, edge-function deploys from a `git archive` export pinned to a SHA, `--use-api --import-map`, CLI v2 pin, `db push --linked --dry-run`, deploy order, orchestrator-only deploys. |
| [security-model.md](security-model.md) | Auth, RLS, the fail-closed agent key, `anon` privileges, status guards, SSRF and robots guards (incl. last-good robots), CORS and CSP, secrets by name, gitleaks. |
| [local-dev-and-testing.md](local-dev-and-testing.md) | Tools and versions, per-package check commands, e2e suites, CI parity, traps that pass while doing nothing, shared-tree rules. |

## Other technical references

| Doc | What it covers |
|-----|----------------|
| [../ops/ci-and-workflows.md](../ops/ci-and-workflows.md) | Every GitHub Actions workflow: triggers, real start times, inputs, secrets by name, failure modes. |
| [../verification-traps.md](../verification-traps.md) | Long catalogue of verification traps. |
| [../line-endings-determinism.md](../line-endings-determinism.md) | CRLF/LF behaviour and deterministic output. |
| [../SYSTEM_ARCHITECTURE.md](../SYSTEM_ARCHITECTURE.md) | The whole system on one page. |
| [../db/schema-and-status-graph.md](../db/schema-and-status-graph.md) | Tables, status graph, transition guards, RLS. |
| [../product/decisions-and-rulings.md](../product/decisions-and-rulings.md) | Every standing Teja ruling, dated. |

## Facts to regenerate, not copy

| Fact | Command |
|------|---------|
| Status counts | `select status, count(*) from applications group by 1` |
| Allowed status moves | `select * from application_status_transitions where from_status = '<s>'` |
| Edge functions in the repo | `ls supabase/functions/*/index.ts` |
| Which functions are live, and from when | MCP `list_edge_functions` (read `updated_at`) |
| Migrations applied live | MCP `list_migrations` vs `ls supabase/migrations` |
| CI result for a commit | `gh run list --commit <full-sha> --workflow=ci.yml` |
| Live Gemini model | hash candidate ids vs `supabase secrets list` digests (see ai-and-llm.md) |
| Repo variables | `gh variable list` |
