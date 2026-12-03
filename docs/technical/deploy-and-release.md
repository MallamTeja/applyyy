# Deploy and release

_Rewritten 2026-12-03 against origin/main `515985a1`. Repo `CLAUDE.md` §3 is the authority if this copy drifts._

## What it is

Three things run in production. Each reaches prod a different way.

| Part | Runs on | How it reaches prod | Who starts it |
|---|---|---|---|
| Web dashboard (`apps/web/`) + Vercel function `api/render-job-page.ts` | Vercel, https://applyyy.vercel.app/ | Automatic: Vercel builds every push to `main` | Anyone who pushes `main` |
| Edge functions (`supabase/functions/<fn>/`) | Supabase project `xynqxekcqizwhtskzqrq` | Manual `supabase functions deploy` from a `git archive` export pinned to a SHA | The orchestrator only |
| Migrations (`supabase/migrations/`) | Supabase Postgres | Manual `supabase db push --linked`, after a `--dry-run` gate | The orchestrator only |
| Worker (`worker/`) + scheduled jobs | GitHub Actions | No deploy step: each run checks out its ref | The schedule or `gh workflow run` |

No workflow deploys functions or migrations. Regenerate:
`grep -rn -e "functions deploy" -e "db push" .github/workflows` (empty on `515985a1`).
CI (`ci.yml`) only checks code.

**Push, deploy and migrate are three separate steps.** A commit on `main` is not live code until the
step for its part has run. As of 2026-12-03, edge functions are not deployed past the 2026-11-24
work: everything from `05585479` to `515985a1` is **on main; deploy pending**. Check:

```bash
env -u SUPABASE_ACCESS_TOKEN supabase functions list --project-ref xynqxekcqizwhtskzqrq   # or MCP list_edge_functions; read updated_at
```

```mermaid
flowchart LR
  C[commit on local main] -->|git push origin SHA:main| O[origin/main]
  O -->|automatic| V[Vercel build: web + api/]
  O -->|automatic| CI[ci.yml]
  CI -->|green, read by full SHA| W[orchestrator: git archive export of SHA]
  W -->|db push --linked --dry-run, then db push --linked| DB[(Postgres)]
  W -->|functions deploy --use-api --import-map| EF[Edge functions]
  O -->|next run checks out ref| GA[GitHub Actions worker]
```

## Who deploys

Teja, 2026-10-08 15:37: "do this by yourself, do not give me this type of tasks". So the
**orchestrator** runs deploys and `db push` itself. This is not delegable: a peer never deploys, and
never on a relayed "Teja approved". If the auto-mode classifier blocks a deploy, stop and tell Teja;
never route around it. Only then may Teja run the commands himself, each step guarded so a failure
stops the next (`if ($LASTEXITCODE -ne 0) { return }`).

## Pushing to `main`

Global git form (`~/.claude/CLAUDE.md`) plus two repo rules:

- Read `git log origin/main..main` as its own step before every push. You may carry a peer's commit.
- Push the SHA you reviewed: `git push origin <sha>:main`.

Since 2026-11-09 22:49 the orchestrator makes one bundled commit per 15-30 min; peers never add,
commit or push.

## Web: Vercel auto-deploy

Settings in `vercel.json`:

| Key | Line | Why |
|---|---|---|
| `outputDirectory: apps/web/dist` | `vercel.json:3` | Web package is a workspace sub-folder. |
| `ignoreCommand` | `vercel.json:4` | Skips a build when no web-relevant path changed (incl. `supabase/functions/_shared`, which the web imports by relative path). Ends `\|\| exit 1`: any git error means "build". |
| `git.deploymentEnabled.automation-keepalive: false` | `vercel.json:7` | No preview builds for the keepalive branch. |
| `functions."api/render-job-page.ts"` (`maxDuration` 60) | `vercel.json:11-14` | Headless Chromium render fallback for "add a job by link". Ships with the web. |
| `rewrites` to `/index.html` | `vercel.json:16-21` | SPA routing. |
| `headers` incl. Content-Security-Policy | `vercel.json:22-35` | `connect-src` names only the Supabase project. A new browser network target needs a CSP change in the same push. |

Roll back the web with a revert commit. Never rewrite `main`.

### Is prod web current? Two sentinels

1. `curl https://applyyy.vercel.app/` and read the entry chunk name.
2. Routes are code-split (`React.lazy`): page code is in `/assets/<Page>-<hash>.js`. Grep the chunk
   that holds your change, not only `index-*.js`.
3. Grep two strings: one that **must be present** (new code) and one that **must be absent** (old
   code). First prove the absent one existed in the old source, or the check passes vacuously.

## Edge functions: export pinned to a SHA

`supabase functions deploy` uploads what is on disk, which in the shared tree includes peers'
uncommitted edits. So every deploy runs from a `git archive` export of an exact SHA. An export
registers nothing in `.git/worktrees` (worktrees piled up before 2026-11-10, and the classifier
blocks deleting them).

```bash
# Bash. Pin a SHA, never origin/main. cygpath is required: tar reads "C:" as a remote host -> empty export.
set -o pipefail   # before any `deploy ... | tail` loop, or a failed deploy reads as success
D="$(cygpath -u "$TEMP")/applyyy-export-<sha>"; mkdir -p "$D" && git archive <sha> | tar -x -C "$D"
# Copy the link files into the export: supabase/.temp/{project-ref,pooler-url,linked-project.json,postgres-version}
cd "$D"
```

```powershell
# The user-level SUPABASE_ACCESS_TOKEN belongs to the WRONG account (403). Clear it for this shell.
$env:SUPABASE_ACCESS_TOKEN = $null
# --use-api bundles server-side. --import-map is mandatory since bb55391 (2026-11-05).
supabase functions deploy <fn> --project-ref xynqxekcqizwhtskzqrq --use-api --import-map supabase/functions/deno.json
```

- **`--import-map`:** `supabase/functions/deno.json:6` maps the bare `@supabase/supabase-js`.
  `--use-api` does not read `deno.json` by itself; without the flag the bundle fails ("Relative
  import path ... not prefixed with / or ./"). When the import map changes, deploy `rls-proof` first.
- **Gateway JWT:** every function has an explicit `verify_jwt` entry in `supabase/config.toml`
  (`:138` onward). A function with no entry would deploy with the default `true` and could flip a
  live setting. `email-tracker-intake`, `normalizer`, `screener`, `auditor`, `scout-ats` are `false`
  (`config.toml:149`, `:177`, `:182`, `:187`, `:193`); the rest are `true`. Check every function is
  pinned: `ls supabase/functions | grep -v '^_'` vs the `[functions.*]` headers.
- **Before deploying:** CI green for that SHA, read by full SHA and workflow:
  `gh run list --commit <full-40-char-sha> --workflow=ci.yml`. A docs-only commit runs no CI, so an
  empty result there means "not triggered". Confirm the commit you need is an ancestor of the SHA.
- **After deploying:** order function versions by `updated_at`, never by version number.
- **Moving an exported name out of a function file:** `worker/` and `apps/web/` import function code
  by relative path. `git grep` the whole repo and run worker tsc + vitest too.

## Supabase CLI pin: v2 (2.119.0)

Stays on v2 until a planned upgrade (decided 2026-11-09). v3 points `db push` and `migration list`
at the LOCAL stack unless a target is passed, needs `--yes` for hosted writes, and refuses a
`config.toml` with an `[inbucket]` section (`supabase/config.toml:54` has one). Always pass
`--linked`. v3 edit list: [`docs/status/2026-11-09-supabase-cli-v3.md`](../status/2026-11-09-supabase-cli-v3.md).
Check: `supabase --version`.

## Database: `db push` with a dry-run gate

1. In the pinned export, token cleared: `supabase db push --linked --dry-run`.
2. Push only if it lists **exactly** the expected migrations. An extra file is someone else's.
3. `supabase db push --linked`.
4. Verify by **shape** with a read-only SELECT (the column, function or policy exists and behaves),
   never by "the command printed success".

Applied vs repo: MCP `list_migrations` vs `ls supabase/migrations`.

## Deploy order

| Change | Ship first | Then |
|---|---|---|
| Code calls a new DB parameter or column | The migration | The caller |
| A migration enforces a new rule | The code that obeys it | Switch enforcement on |
| An edge function emits a new response shape | The consumer (the strict reader) | The producer |

Find the strict reader; it is not always "server first". `apps/web/src/features/approval/aiEdit.ts`
refuses a whole AI answer over one unknown op kind, so a new `resume-assist` op ships web first
(2026-11-04, `remove_skill` / `remove_entry`). New `gemini_usage` columns: migration first.

## Worker and GitHub Actions

A push to `main` is the release for workflows; each run checks out its ref.

- Scheduled `apply.yml` runs stay dry unless repo variable `APPLYY_CRON_LIVE` is `true`.
  Check: `gh variable list`.
- One real submit: `gh workflow run apply.yml --ref main -f dry_run=false -f apply_only_id=<uuid>`.
- GitHub cron is best-effort; read real start times with `gh run list`.
- `playwright` is declared in both `worker/package.json` and `apps/web/package.json`; bump both plus
  the lockfile together.
- supabase-js differs by runtime: `2.58.0` in `supabase/functions/deno.json:6`, `2.50.0` in
  `worker/package.json:26` and `apps/web/package.json:18`.

Details per workflow: [CI and workflows](../ops/ci-and-workflows.md).

## Rules and guardrails

| Rule | Source |
|---|---|
| Only the orchestrator deploys and runs `db push`; never a peer, never on a relay. | Teja 2026-10-08; `CLAUDE.md` §2-§3 |
| Classifier block: stop and tell Teja. | `CLAUDE.md` §3 |
| Deploy from a `git archive` export pinned to a SHA. | `CLAUDE.md` §3 |
| Clear `SUPABASE_ACCESS_TOKEN` for every CLI call. | `CLAUDE.md` §3-§4 |
| `--use-api --import-map supabase/functions/deno.json` on every function deploy. | `bb55391` |
| `db push --linked --dry-run` first; CLI pinned to 2.119.0; always `--linked`. | `CLAUDE.md` §3 |
| CI green by full SHA and `--workflow=ci.yml` before deploying. | `CLAUDE.md` §4 |
| Live-data writes only by the session that heard Teja approve. | `CLAUDE.md` §2 |
| Forward-only git; no `--force`, no `--amend`. | global + repo `CLAUDE.md` |
| Verify prod by evidence (bundle sentinels, `updated_at`, SQL shape). | memory `applyyy-committed-is-not-deployed` |

## Known gaps

- No automated function or migration deploy: live functions can lag `main` by days (they do as of
  2026-12-03). The only record of what is live is `functions list` `updated_at`.
- No version stamp in a deployed function. Matching a live function to a commit relies on timestamps.
- Memory `applyyy-deploy-from-clean-worktree` lacks `--import-map` in its command; use `CLAUDE.md` §3.

## Related docs

- [CI and workflows](../ops/ci-and-workflows.md)
- [AI and LLM](ai-and-llm.md)
- [Security model](security-model.md)
- [Local dev and testing](local-dev-and-testing.md)
- [Self-hosted runner](../ops/2026-11-05-self-hosted-runner.md)
