# Local development and testing

_Rewritten 2026-12-03 against origin/main `515985a1`. Repo `CLAUDE.md` §5 is the authority for
verification; the long trap catalogue is [docs/verification-traps.md](../verification-traps.md)._

## What it is

How to check and test each part of the repo on Windows without breaking the shared working tree.
There are four separately checked projects: edge functions (Deno), web (`apps/web`, Vite), worker
(`worker`, vitest), shared packages (`packages/*`), plus the Vercel render function (`api/`).
CI (`.github/workflows/ci.yml`) runs every check below; nothing here needs secrets.

## Tools and versions

| Tool | Pinned version | Where |
|---|---|---|
| Node | `>=24.0.0 <25.0.0` | `package.json:9` |
| pnpm | `11.25.0` | `package.json:7`, `:10` |
| TypeScript | `5.9.3`, forced for every package | `pnpm-workspace.yaml:32` |
| Deno | `v2.9.6` | `.github/workflows/ci.yml:125` |
| Playwright | `1.55.1` (bump both together) | `worker/package.json:27`, `apps/web/package.json:27` |
| Supabase CLI | v2 `2.119.0` (only for live reads and deploys) | `CLAUDE.md` §3 |

Node 24 strips TypeScript types natively, so `node --test "*.test.ts"` runs with no build step.

Windows: run `npm` only **outside** the repo (inside it fails `EBADDEVENGINES`). `corepack enable
pnpm` fails `EPERM` without elevation.

## Installing dependencies

**Never `pnpm install` unless the orchestrator scheduled it.** It rewrites `pnpm-lock.yaml` and
`node_modules` for every session at once. You can usually check without installing: package-local
binaries exist (`apps/web/node_modules/.bin/{tsc,vite}`, `worker/node_modules/.bin/{tsc,vitest}`),
and the edge-function tests import only Node built-ins. CI runs `pnpm install --frozen-lockfile`
(`ci.yml:146`), so lockfile drift fails CI.

Env files: `apps/web/.env.example` (template, committed), `apps/web/.env.local` (gitignored; local
URL + **anon** key), `apps/web/.env.e2e` (committed; public URL + unsigned placeholder anon JWT, for
`vite build --mode e2e`). The web refuses to boot if the key's role is not `anon`.

## Command reference

Run each from the folder shown; a root-relative glob from the wrong cwd matches nothing.

### Edge functions (Deno)

```bash
cd supabase/functions
files=$(ls */index.ts; find _shared -name '*.ts' ! -name '*.test.ts')
echo "$files" | wc -l                                                              # files passed
deno check --reload $files 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -c "^Check"   # files checked: must be EQUAL
cd ../.. && node --test "supabase/functions/**/*.test.ts"                          # unit tests, from repo root
```

Same logic as CI step `ci.yml:187-212`. `--reload` defeats the cache (an unchanged tree prints
nothing); `sed` strips colour codes (else `^Check` counts zero). Test files are excluded from
`deno check` by `deno.json`: `deno check x.test.ts` prints "No matching files found" and exits 0.

### Web (`apps/web`)

```bash
cd apps/web
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/tsc --noEmit -p tsconfig.test.json   # the tests' own typecheck
./node_modules/.bin/vite build                           # what Vercel ships
./node_modules/.bin/vite build --mode e2e                # the bundle e2e tests use; run LAST
cd ../.. && pnpm --filter @applyy/web test               # node --test "test/**/*.test.ts"
```

The filter is `@applyy/web`. `pnpm --filter web` matches nothing and exits 0.

### Worker (`worker`)

```bash
cd C:/Users/tejam/OneDrive/myproj/applyyy/worker   # Git Bash: uppercase C:/ path, see traps
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/vitest run
pnpm --filter @applyy/worker test:e2e              # worker/test/e2e-runner.mjs, needs the e2e-mode web build
```

vitest exits non-zero on a failure **and** on "no test files found".

### Shared packages and `api/`

```bash
node --test "packages/shared-types/test/**/*.test.ts"   # from root; Row-type parity tests
node --test "packages/<pkg>/test/**/*.test.ts"          # each package; a bare folder arg fails MODULE_NOT_FOUND
apps/web/node_modules/.bin/tsc -p api/tsconfig.json
node --test "api/_render/*.test.ts"                     # SSRF + auth rules of api/render-job-page.ts
```

Add a DB table: add its `XRow` to `packages/shared-types` and run the parity test by hand.

### Root scripts are not the gate

| Script (`package.json`) | Trap |
|---|---|
| `typecheck` (`:15`) | Misses `supabase/functions` (separate Deno project); can rewrite `pnpm-lock.yaml` when an unlinked workspace package exists. Typecheck per package. |
| `test` (`:16`) | CI does not call it; CI runs each glob itself with count asserts. |
| `lint` (`:20`) | No package defines `lint`: checks nothing. |

## End-to-end suites

**Web e2e** (`apps/web/test/*E2e.test.ts`, `e2eSuite.test.ts`; list: `git ls-files apps/web/test | grep -i e2e`):
serve `apps/web/dist`, start Chromium, seed a fake session, stub Supabase with `page.route`. No live
writes. Helper `apps/web/test/support/e2eDist.ts` refuses a bad bundle by name:
`E2E_DIST_MISSING`, `E2E_DIST_STALE`, `E2E_DIST_UNCONFIGURED`. Fix for all three:
`cd apps/web && ./node_modules/.bin/vite build --mode e2e`. `apps/web` has no DOM test library, so a
`useEffect` bug is proved only in an e2e file with a `page.route` gate.

**Worker e2e runner** (CI step `ci.yml:359`, right after the e2e-mode build): renders an invented
resume to a real PDF through the production print path, then clicks through `apps/web/dist`.

## CI parity

CI is one job (`ci.yml:97`); every check step runs even after an earlier one fails. Steps in order:
deno check (`:187`), edge tests (`:217`), shared-types tests (`:246`), package tests (`:275`), web tsc
(`:317`), web tests tsc (`:327`), vite build (`:335`), vite build e2e (`:349`), worker e2e runner
(`:359`), web tests (`:369`), render function (`:395`), worker tsc (`:422`), worker vitest (`:431`),
gitleaks (`:444`, CI only).

Every `node --test` step asserts three things from the log, not just the exit code (`ci.yml:226-242`):
`ℹ tests N` with N > 0; `ℹ cancelled 0`; no line starting with `✖`. Read local runs the same way.

Read CI for a commit by full SHA **and** workflow:
`gh run list --commit <full-40-char-sha> --workflow=ci.yml`. A docs-only push runs no CI
(`paths-ignore`, `ci.yml:41-`), so empty there means "not triggered".

## Traps that report success while doing nothing

From `CLAUDE.md` §5; full catalogue in [verification-traps.md](../verification-traps.md).

| Trap | What you see | Do |
|---|---|---|
| `deno check` over zero files | exit 0 | count `Check` lines = file count |
| `node --test` glob matched nothing | `tests 0` + `fail 0` | report both together; right cwd |
| `before()` hook cannot import | tests `cancelled`, `fail 0` | `cancelled` must be 0 |
| `describe()` body throws | `fail 0`, `cancelled 0`, exit 0 | look for `✖` lines |
| `$?` after a pipe | code of the last command | run the checker bare, or `set -o pipefail` |
| `pnpm --filter web` | exit 0, nothing ran | `@applyy/web` |
| stale `apps/web/dist` | e2e green on old code | `E2E_DIST_STALE`; rebuild `--mode e2e` |
| `--lockfile-only` bump | green local run | old version still installed; verify on CI |
| test count changed | N differs | peers land tests; compare only `fail 0` |
| `deno check` writes `deno.lock` | stray diff | never commit it as a side effect |
| test double throws where supabase-js returns `{ error }` | green on a path that never runs | fake the real shape |

**Prove the gate ran:** inject an error and see it caught; revert the fix and see a **named** test go
red. A test that stays green on revert guards nothing.

## Moving code between parts

`worker/` and `apps/web/` import edge-function code by **relative path**. Moving or renaming an
exported name in `supabase/functions/`: `git grep -n "<name>"` the whole repo, then worker tsc +
vitest, plus the functions suite and `deno check` (`7a98b79` broke the worker on main this way).

## Shared working tree

Several sessions share one working tree, one index, one `.git` (`CLAUDE.md` §2).

- One writer per file. Reading is fine.
- Since 2026-11-09 22:49 the orchestrator makes one bundled commit per 15-30 min; peers never add,
  commit or push. A peer stops with files unstaged and reports the file list + gate proof.
- Commit form: `git add <paths>`; `git diff --cached --name-status`; `git commit -F - -- <paths>`;
  `git log origin/main..main` as its own step; `git push origin <sha>:main`. No attribution lines.
- Never: `git stash`, `git commit --amend`, `git add -A`/`.`, `git checkout -- <file>` outside your
  files, `pnpm install` unscheduled, clearing a peer's changes.
- "Uncommitted" is not "abandoned". Stage late: a peer can commit what you staged.
- Gate only your files in an isolated worktree when peers have half-done edits (memory
  `applyyy-isolated-worktree-junctions`): add a detached worktree, copy your files + `.env.local`,
  junction `node_modules`, run gates, unlink junctions before removing. Junctioned
  `node_modules/@applyy/*` still point at the main tree's `packages/*`.

## Windows and Git Bash traps

| Trap | Fix |
|---|---|
| Working copies are CRLF; Git Bash `grep` is blind to `\r` | measure EOL with node; EOL-aware edit scripts |
| Git Bash rewrites `rev:path` and leading-`/` args | prefix `MSYS_NO_PATHCONV=1` |
| vitest fails "reading 'config'" from a lowercase `/c/` cwd | `cd C:/...` (uppercase) in Git Bash |
| `TZ=Asia/Kolkata` silently UTC in Git Bash | plain `date`/`git` already show IST |
| PowerShell 5.1 `@'..'@ \| git commit -F -` adds a BOM | commit via a Bash heredoc |
| `\\` collapses to `\` in the Bash tool | build backslashes with `String.fromCharCode(92)` |
| User env `SUPABASE_ACCESS_TOKEN` is the wrong account | `env -u SUPABASE_ACCESS_TOKEN supabase db query --linked "<select>"` |
| SQL starting with `--` passed as an argument | pass it with `-f <file>` |

## Before you report "done"

- Every gate for every part you touched ran, with counts read (tests > 0, cancelled 0, no `✖`, deno
  count equal).
- `apps/web/dist` rebuilt with `--mode e2e` after your last source edit.
- Moved an export: `git grep` + worker gates ran.
- No unintended `deno.lock` or `pnpm-lock.yaml` change.
- `/ponytail-review` over your diff (`CLAUDE.md` §9).
- "Written, not applied" when a command never ran your code.

## Known gaps

- No local CI wrapper: the log asserts (tests > 0, cancelled 0, no `✖`) live only in `ci.yml`.
- `pnpm run lint` checks nothing.
- gitleaks runs only in CI; docs-only pushes skip it.

## Related docs

- [Verification traps](../verification-traps.md)
- [Deploy and release](deploy-and-release.md)
- [CI and workflows](../ops/ci-and-workflows.md)
- [Line endings](../line-endings-determinism.md)
