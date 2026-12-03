# Workspace packages (`packages/*`)

One section per workspace package. Every `path:LINE` citation was checked against commit
`515985a1` (origin/main, 2026-12-02). If the code moved, the code wins: re-run the command
below and fix this file.

Regenerate the package list and each package's imports by consumers:

```bash
# Which packages exist (one package.json per package)
ls packages/*/package.json
# Who imports a package (repeat per name). Catches the bare name AND relative paths.
git grep -nE "(@applyy/master-robots|packages/master-robots)" -- supabase/functions worker apps/web/src ':!*.test.ts'
```

## Rules shared by every package

- **Source-only, no build step.** Each `package.json` `exports` points at `./src/index.ts`.
  Node 24 strips types, Deno reads `.ts`, Vite transpiles. A `dist/` would be a second,
  stale copy of the logic (stated in each `package.json` `"// exports"` key).
- **Pure ESM, erasable TypeScript only** (no `enum`, no `namespace`), because one file must
  load in Node, Deno and the browser.
- **`src/` uses no Node API.** `@types/node` is a devDependency for the tests only.
- **Import from the index, never a deep path** (each `src/index.ts` header says so). Four
  edge-function files break it: three deep-import `resume-template/src/page-fit.ts` (see
  that section) and `supabase/functions/job-link-intake/extract.ts:16` deep-imports
  `shared-types/src/enums.ts`.
- **Two ways in.** Node code (`worker/`, `apps/web/`) can use the bare `@applyy/<name>`
  through the pnpm workspace link. Deno edge functions use a **relative path**
  (`../../../../packages/<name>/src/index.ts`), because `supabase/functions/deno.json` maps
  only `@applyy/shared-types` (`supabase/functions/deno.json:7`). Many Node files also use
  relative paths. Either form loads the same file.
- **Test glob is required:** `node --test "test/**/*.test.ts"`. A bare `node --test test`
  fails on Node 24 with `MODULE_NOT_FOUND`, which reads like missing fixtures.
- **Typecheck:** each package has its own `tsc` link. From `packages/<name>/`:
  `./node_modules/.bin/tsc --noEmit`. There is no root `node_modules/.bin/tsc`.
  Do not use `pnpm -r` or a root `pnpm run typecheck`: both can rewrite `pnpm-lock.yaml`
  (repo `CLAUDE.md` §5).
- **CI runs every package's tests, not its tsc.** `shared-types` runs in its own step
  (`.github/workflows/ci.yml:246`); every other `packages/*/test` runs in one loop
  (`.github/workflows/ci.yml:275`, loop at `:285`). Both fail on `tests 0`, any cancelled
  test, or any `✖` line. CI has no per-package `tsc` step. Run it by hand.
- **Edge-function deploys lag main.** Packages imported by edge functions reach
  production only when that function is redeployed. Work merged on 2026-12-02 is
  **on main; deploy pending as of 2026-12-03.** Check live with the Supabase MCP
  `list_edge_functions` (compare `updated_at`, never the version number).

Summary:

| Package | What it is | Runtimes | Workspace deps |
|---|---|---|---|
| `shared-types` | DB + profile type contract, status graph mirror | Deno, Node, browser | none |
| `master-ingest` | Carry master-profile node ids across re-uploads | Deno, Node, browser | `shared-types` |
| `master-pdf` | Resume PDF to draft `MasterProfile` | browser (web), Node tests | `shared-types`, `master-ingest` |
| `master-robots` | robots.txt gate for every outbound fetch | Deno, Node | none, by rule |
| `resume-template` | `ResolvedResume` to print HTML; one-page fit model | Deno, Node, browser | `shared-types` |

---

## `@applyy/shared-types`

**What it does.** The type contract every other part of the repo compiles against: the
Postgres enum mirrors, Row/Insert/Update shapes for each table, RPC signatures, the
master-profile node types (the anti-fabrication defence is a type, not a checker), and a
TypeScript mirror of the status graph. It holds no runtime logic beyond the graph helpers.
Postgres stays the authority: the mirror cannot permit a move the DB refuses.

**Entry points** (`packages/shared-types/src/index.ts` star-exports four files):
- `src/enums.ts` — const tuples + unions (`APPLICATION_STATUSES`, `AGENT_NAMES`, ...).
- `src/status-flow.ts:78` `STATUS_TRANSITIONS`; `:259` `canTransition`; `:272`
  `nextStatuses`; `:283` `isTerminal`.
- `src/profile-nodes.ts` — `MasterProfile`, `TailoredProfile`, `ResolvedResume`, `NodeId`.
- `src/tables.ts` — `XRow` / `XInsert` / `XUpdate` per table. Example of a recent column:
  `SearchPreferencesRow.graduation_year` (`src/tables.ts:969`, migration `20261123220000`,
  added in `515985a1`).
- Long-form reference: `packages/shared-types/SCHEMA_CONTRACT.md`.

**Who imports it.**
- Deno: `supabase/functions/_shared/contracts/shared-types.ts` re-exports it by relative
  path (`:123`, `:153`). Edge code imports the types from there, e.g.
  `supabase/functions/_shared/audit/detector.ts:36`. One direct deep import:
  `supabase/functions/job-link-intake/extract.ts:16` (`.../shared-types/src/enums.ts`).
- Node: `worker/` declares it (`worker/package.json:25`) and imports the bare name
  (e.g. `worker/src/claim-loop.ts:17`).
- Browser: `apps/web/package.json:17`; `apps/web/src/data/contract.ts` re-exports it for
  the app.
- Other packages: `master-ingest`, `master-pdf`, `resume-template` (the last by relative
  path, `packages/resume-template/src/render-resume-html.ts:54`).

**Test / typecheck** (from `packages/shared-types/`):
```bash
node --test "test/**/*.test.ts"
./node_modules/.bin/tsc --noEmit
```
`test/enum-parity.test.ts` reads the migration **files** (no database needed) and checks:
enum parity, table parity (`test/enum-parity.test.ts:275`, "every table in the migrations
has a Row type"), status-graph parity against the seeded `application_status_transitions`
(`:316`), and column parity (`:674`).

**Rule: a new table needs a Row type.** Any migration with `create table public.X` ships
an `XRow` (+ `XInsert`) in `src/tables.ts`. History: `4f53c25` added `resume_chat_messages`
without one and main stayed green; `7c182f6` fixed it. CI now runs this suite
(`.github/workflows/ci.yml:246`, added 2026-11-01), so the omission turns CI red. Still run
it locally before you push a migration.

**Gotchas.**
- `src/` must stay free of Node builtins. A leak breaks Deno and the browser at runtime,
  not at compile time.
- Do not put `"// key"` comment pseudo-keys inside `compilerOptions` (TS5025) or inside
  `dependencies` (`ERR_PNPM_INVALID_DEPENDENCY_NAME`). See `SCHEMA_CONTRACT.md` §2.
- Table parity checks only that a Row type EXISTS. Column parity is the separate test.

### Edge cases and failure modes

- **Same-status move:** `canTransition(s, s)` returns false (`src/status-flow.ts:261`).
- **Unknown edge:** an edge missing from `STATUS_TRANSITIONS` returns false
  (`src/status-flow.ts:264`), so the mirror never permits what the DB would refuse.
- **No actor passed:** `canTransition` answers only "does the edge exist" and returns true
  (`src/status-flow.ts:266`). Pass `agent` before you enable a button.
- **Malformed DB data at runtime:** not handled. This package is types only; it validates
  nothing that a query returns. JD-derived text is typed `Untrusted` (`src/tables.ts:123`),
  which is a label, not a check.
- **Parity test reading nothing:** handled. The test fails when it finds no migration files
  (`test/enum-parity.test.ts:122`), no enums (`:193`), no tables (`:286`) or no seeded
  transitions (`:336`).
- **Timeouts and upstream errors:** none apply. No network or DB access.

---

## `@applyy/master-ingest`

**What it does.** The back half of the master-profile upload. Given the stored
`MasterProfile` and a freshly parsed one, it carries node ids forward for nodes that are
the same thing and mints ids only for new ones. The tailor may return only references to
existing ids, so id stability is what keeps "invent a skill" impossible. Pure functions:
no network, no DB, no clock, no randomness (`src/index.ts:8-11`).

**Entry points** (all re-exported from `packages/master-ingest/src/index.ts`):
- `reconcileMasterProfile` — `src/reconcile.ts:1149`. Start here. Throws
  `ReconciliationError` (`src/reconcile.ts:97`).
- `nonExactCarries` — `src/report.ts:237`: every non-exact match a human must see.
  `reviewableRows` — `src/report.ts:302`: the one review policy the UI gates on.
- `findDuplicateNodeIds` — `src/node-id-uniqueness.ts:240`; `collectNodeIds` — `:127`.
  NodeId uniqueness is global across the whole profile, never per section.
- `DEFAULT_BULLET_SIMILARITY_THRESHOLD = 0.6` — `src/similarity.ts:85`.
- `normaliseKey`, `tokenise`, `tokenSet` (`src/normalise.ts`), the per-kind match keys
  (`src/match-keys.ts`), `assignDeterministically` (`src/assign.ts`).
- Long-form reference: `packages/master-ingest/README.md`.

**Who imports it.**
- Browser (bare name, `apps/web/package.json:15`):
  `apps/web/src/features/settings/MasterUploadReview.tsx` (reconcile) and
  `apps/web/src/features/settings/masterReview.ts` (review rows).
- Deno (relative path): `supabase/functions/_shared/resume-edit/master-check.ts:65`
  imports `findDuplicateNodeIds`, so the server-side resume-chat apply uses the same
  uniqueness rule as the web. Inside the package, `@applyy/shared-types` is a bare import;
  Deno resolves it through `supabase/functions/deno.json:7` (added for this, S9i
  2026-11-21) or, when run in the package, through `packages/master-ingest/deno.json`.
- `master-pdf` declares it as a dependency, but its `src/` imports no code from it.

**Runtimes.** Deno, Node (tests), browser.

**Test / typecheck** (from `packages/master-ingest/`):
```bash
node --test "test/**/*.test.ts"
./node_modules/.bin/tsc --noEmit
```
Needs the gitignored `node_modules/@applyy/shared-types` link. If it is missing, the fix is
a root `pnpm install`, which writes the lockfile: only the orchestrator schedules it.

**Gotchas.**
- **The threshold fails silently in both directions.** A reworded bullet scores 0.667;
  two different bullets score 0.75 (asserted in `test/similarity.test.ts`). No number
  separates them. The defence is the review list (`nonExactCarries`), never a count.
- **Line endings are a correctness control.** `packages/master-ingest/.gitattributes`
  forces LF: a CRLF checkout puts `\r` into fixture strings and changes Dice scores.

### Edge cases and failure modes

- **Duplicate ids in the stored profile:** throws `ReconciliationError` before matching
  (`src/reconcile.ts:1159-1163`). It refuses rather than minting new ids for everything.
- **Duplicate ids in the output** (for example a bad injected `mintId`): throws
  (`src/reconcile.ts:1432-1435`).
- **Duplicate match key** (two incoming nodes with the same key): reported as `ambiguous`
  with reason `duplicate_match_key` (`src/reconcile.ts:681`). No id is carried.
- **Tied bullet similarity:** reported as `ambiguous` with reason `tied_similarity`
  (`src/reconcile.ts:469`). No id is carried.
- **No stored profile (first upload):** `previous === null` sets `firstUpload` in the
  output (`src/reconcile.ts:1182`).
- **Malformed `incoming` shape:** not handled at runtime. The input is destructured as typed
  (`src/reconcile.ts:1150`); only TypeScript guards it.
- **Timeouts and upstream errors:** none apply. Pure functions with no I/O.

---

## `@applyy/master-pdf`

**What it does.** The front half of the master-profile upload: resume PDF bytes in, a
DRAFT `MasterProfile` plus an extraction report out. The parse runs in the browser, so
the resume never leaves Teja's machine before he accepts the draft
(`packages/master-pdf/src/index.ts:22-24`). The package declares no PDF library; the
caller passes a pdfjs-shaped object (`src/load-pdf.ts`, header).

**Entry points** (`packages/master-pdf/src/index.ts`):
- `extractProfile(snapshot)` — `src/extract.ts:121`. The pure core.
- `extractPdf(bytes, pdfjs?)` — `src/extract.ts:575`; `extractPdfWithReport` — `:583`.
- `loadPdfSnapshot(pdfjs, bytes)` — `src/load-pdf.ts:139`. The seam to a pdfjs instance.
- Also exported: `measureDocument` / `measurePage` (`src/layout.ts`),
  `resolveLinks` (`src/links.ts`), `needsHumanReview` / `reviewableRows` (`src/report.ts`).

**Who imports it.** Browser only:
`apps/web/src/features/profile/pdfExtractor.ts:12` (bare name, `apps/web/package.json:16`),
re-exported by `apps/web/src/features/settings/pdfExtractor.ts:12`, used by
`MasterProfilePage.tsx` and `MasterUploadReview.tsx`. No edge function or worker imports it.

**Runtimes.** Browser in production; Node for tests. `deno.json` maps both workspace deps
for Deno, but no Deno caller exists.

**Test / typecheck** (from `packages/master-pdf/`):
```bash
node --test "test/**/*.test.ts"
./node_modules/.bin/tsc --noEmit
```
Tests: `test/extract.test.ts`, `test/layout.test.ts`, `test/links.test.ts` (fixtures are
hand-built snapshots, no real PDF).

**Gotchas.**
- **Silent raw-text fallback.** `extractPdfWithReport` tries to `import()` `pdfjs-dist`
  when the caller passes no pdfjs (`src/extract.ts:506`, `@vite-ignore`), and the web
  caller passes none. `pdfjs-dist` is not an `apps/web` dependency (only `worker/` has it).
  When no pdfjs loads, or `loadPdfSnapshot` throws (caught at `src/extract.ts:596`), it
  returns a `RawTextFallback` profile with EMPTY `extracted` / `dropped` lists
  (`src/extract.ts:601`). An empty report reads as "nothing lost". See open question 1.
- `extract.ts` falls below the repo comment floor (CLAUDE.md §8), e.g. `resolvePdfjs`.

### Edge cases and failure modes

- **pdfjs not loadable:** both `import()` attempts swallow errors, then it tries
  `globalThis.pdfjsLib`, then returns null (`src/extract.ts:506-526`). The result is the
  raw-text fallback.
- **Malformed or encrypted PDF:** `loadPdfSnapshot` throws, the throw is swallowed
  (`src/extract.ts:596`), and the raw-text fallback runs (`src/extract.ts:601`). The report
  then says `producer: 'RawTextFallback'` with empty lists. No error reaches the user.
- **Empty bytes:** not handled specially. `extractPdfWithReport` has no length check
  (`src/extract.ts:583-601`).
- **Unparseable link URL:** the label falls back to `'Link'` (`src/extract.ts:116`).
- **Duplicate links:** not handled. `src/links.ts` has no de-duplication (no
  `dedup`/`duplicate`/`seen` in the file); annotations are pushed as found, e.g.
  `src/links.ts:123`.
- **Timeout:** not handled. `loadPdfSnapshot` awaits pdfjs with no time limit
  (`src/load-pdf.ts:140`). No network is involved.

---

## `@applyy/master-robots`

**What it does.** The robots.txt compliance gate. One function, `checkRobots`, that every
outbound fetch path crosses before it reads a job board, a JD page or an apply form. It
fails closed: an HTML soft-200, an unreadable body, a 403, an unparseable URL or a failed
read never becomes "allow". It never retries under a different User-Agent
(`packages/master-robots/src/index.ts:31-34`).

**Entry points** (`packages/master-robots/src/index.ts`):
- `checkRobots(targetUrl, productToken, options)` — `src/gate.ts:282`. `productToken` is
  required with no default.
- `verdictFor(source, token, path, policy = 'strict')` — `src/gate.ts:140`. Total over the
  `RobotsSource` union: a new arm will not compile until someone decides its verdict.
- `RobotsPolicy = 'strict' | 'scouting'` — `src/gate.ts:71`.
- `robotsUrlFor` — `src/gate.ts:105` (returns null rather than guessing an origin).
- `fetchRobotsSource` — `src/fetch.ts:70`, behind the injected `RobotsFetcher` seam.
- `classifyRobotsBody` (`src/shape.ts:83`), `parseRobotsTxt` (`src/parse.ts:52`),
  `selectGroup` / `isPathAllowed` / `tokenFromUserAgentHeader` (`src/match.ts`).

**The robots rulings it encodes** (Teja, 2026-11-01; memory
`applyyy-robots-ruling-sr-off-ashby-401.md`):
- **Strict is the default** and is what the applier uses: 401 and 403 both refuse.
- **`'scouting'` is for board-list reads only:** a 401 counts as "no robots file".
  Measured trigger: "`api.ashbyhq.com/robots.txt` answers 401 while its board API answers
  200". 403 and a published `Disallow` still refuse (`src/gate.ts:56-70`).
- **SmartRecruiters is off:** "`api.smartrecruiters.com/robots.txt` is `Disallow: /` for
  every agent but LinkedInBot". Never seed an SR board.
- **A link Teja pastes skips robots** (2026-11-01 ~17:19 IST): "A link Teja PASTES is a
  user-triggered fetch: no robots check". `job-link-intake` no longer calls the gate for
  the pasted page (`src/gate.ts:60-62`). Scouts, the ATS board path and the applier stay
  strict about published rules.
- **Host trap (2026-11-10):** the 401 is `api.ashbyhq.com` only. `jobs.ashbyhq.com` serves
  robots.txt 200 with `Disallow: /api/`. Name the host when citing the ruling.

**Policy C: robots last-good (S16, in `515985a1`).** Teja's ruling, 2026-11-24: "Keep the
last good robots.txt per host for 7 days and obey it; a host never read gets one slow retry
per day." (`src/last-good.ts:3-4`). Trigger: Workday hosts answer robots.txt with a
Cloudflare 429 and no Retry-After, so the gate deferred them forever.
- Constants: `LAST_GOOD_MAX_AGE_MS` 7 days (`src/last-good.ts:27`), `LAST_GOOD_FRESH_MS`
  1 day without a network read (`:32`), `FAILED_ATTEMPT_BACKOFF_MS` 1 day (`:37`),
  `LAST_GOOD_MAX_BODY_BYTES` 500 KiB (`:43`, equals the DB CHECK).
- The stored copy is used only when the live read gave NO answer (indeterminate or rate
  limited). A 404, 401/403 or soft-200 is the host speaking, and it wins. A stored body
  passes the same shape check as a live one. A store error falls back to today's
  fail-closed path (`src/gate.ts:410-411`, `resolveWithLastGood` at `:412`).
- Opt-in: `RobotsOptions.lastGood` (`src/gate.ts:96`). Absent = old behaviour.
- The store is a seam, not an import. The Supabase implementation is
  `supabase/functions/_shared/robots/last-good-store.ts` (`makeLastGoodStore` at `:104`),
  calling RPCs `robots_last_good_get`, `robots_last_good_put_good`,
  `robots_last_good_mark_failed` on table `applyy_internal.robots_last_good` (migration
  `20261124170000_robots_last_good.sql`, applied live 2026-12-02 per the `515985a1`
  message).
- Wired in: `supabase/functions/jd-refetch/index.ts:41`,
  `supabase/functions/scout-ats/page-fetch.ts:26`,
  `supabase/functions/_shared/http/transport.ts:44`, `worker/src/cli/scout.ts:53`,
  `worker/src/scout/board-pages.ts:61`. Edge side: **on main; deploy pending as of
  2026-12-03.**

**Who imports it** (all by relative path; no package declares it as a dependency):
- Deno: `supabase/functions/_shared/http/transport.ts:54` (call at `:375`),
  `supabase/functions/scout-ats/page-fetch.ts:19` (`policy: "scouting"` at `:77`),
  `supabase/functions/scout-ats/poll-fetch.ts:12`, `supabase/functions/scout-web/fetch-board.ts:27`,
  `supabase/functions/_shared/robots/last-good-store.ts:20`.
- Node: `worker/src/apply-one.ts:49` (strict, `:81`), `worker/src/scout/board-pages.ts:18`
  (scouting, `:200`), `worker/src/assist/assisted-submit.ts:20`,
  `worker/src/assist/rehearse.ts:37`, `worker/scripts/capture-fixture.ts:46`.

**Runtimes.** Deno and Node. `src/` uses only `fetch`, `URL`, `TextEncoder`,
`AbortSignal` and `RegExp`.

**Test / typecheck** (from `packages/master-robots/`):
```bash
node --test "test/**/*.test.ts"
./node_modules/.bin/tsc --noEmit
```
Tests: `test/gate.test.ts`, `test/last-good.test.ts`, `test/rules.test.ts`,
`test/shape.test.ts`. No network; the fetcher is injected.

**Gotchas.**
- **Dependencies must stay empty** (`package.json` `"// dependencies"`). That is what lets
  `node --test` run it with no install. Add a workspace dep and the gate that guards every
  fetch becomes the hardest package to check.
- One cross-tree import: `src/fetch.ts:30` imports `parseRetryAfterMs` from
  `supabase/functions/_shared/http/retry-after.ts`, so the `Date.parse("-5")` trap has one
  implementation. Moving that file breaks this package.
- The in-memory cache is keyed by the robots URL (the origin). The policy applies per
  call, so a strict and a scouting caller can share one cache.

### Edge cases and failure modes

How a live robots.txt read is classified (`src/fetch.ts`), then judged (`src/gate.ts`
`verdictFor`):

| Input | Classified as | Verdict |
|---|---|---|
| Unparseable target URL | n/a | refuse (`src/gate.ts:296`) |
| Timeout (default 12 s, `src/fetch.ts:53`; `AbortSignal.timeout` at `:85`), DNS failure, reset, fetcher throws | `indeterminate` (`src/fetch.ts:97-102`) | refuse (`src/gate.ts:227`) |
| 404 / 410 | `definitively-absent` (`src/fetch.ts:109`) | allow (`src/gate.ts:190`) |
| 401, policy `'scouting'` | `refused-by-host` (`src/fetch.ts:115`) | allow (`src/gate.ts:205`) |
| 401 strict, or 403 | `refused-by-host` | refuse (`src/gate.ts:201`) |
| 429, no readable Retry-After | `indeterminate` (`src/fetch.ts:130`) | refuse |
| 429, Retry-After over the max wait (default 5 s) | `indeterminate` (`src/fetch.ts:135`) | refuse |
| 429, short Retry-After | `rate-limited` (`src/fetch.ts:138`) | `wait`; the caller sleeps (`src/gate.ts:244`) |
| 5xx or any other non-200 | `indeterminate` (`src/fetch.ts:144`) | refuse |
| 200, body unreadable | `indeterminate` (`src/fetch.ts:152`) | refuse |
| 200, soft-200 HTML, XML content type, over 512 KiB, or a non-directive line | `not-robots-txt` (`src/fetch.ts:165`; checks at `src/shape.ts:53`, `:86`, `:107`, `:126`) | refuse (`src/gate.ts:232`) |
| A future source kind nobody decided | n/a | refuse (`src/gate.ts:266`) |

Last-good fallback (only when `lastGood` is passed, `src/gate.ts:334`):
- **Store read throws:** behaves as if there were no store, one live read
  (`src/gate.ts:430-431`).
- **Copy under 1 day old:** obeyed with no network request (`src/gate.ts:441`).
- **Within 24 h of a failed read:** a copy under 7 days answers. With no copy the gate
  refuses as `deferred` and makes no request (`src/gate.ts:457`).
- **Live 200:** saved, then obeyed. A failed save is swallowed and the live answer still
  holds (`src/gate.ts:472-473`).
- **Live timeout / 429 / 5xx:** the failed attempt is recorded, then a copy under 7 days
  answers (`src/gate.ts:483`). If recording the failure throws, the live refusal stands.
- **404/410, 401/403, soft-200:** the host's live answer wins and the copy is never used
  (`src/gate.ts:495`).
- **Stored copy is HTML, too big, badly stamped or 7+ days old:** treated as no copy
  (`src/gate.ts:388`, `:392`).

Duplicate input:
- **Repeat check of one origin:** served from the cache while the TTL lasts
  (`src/gate.ts:307`).
- **Concurrent checks of one origin:** not handled. Each call that misses the cache does
  its own fetch. There is no in-flight map between the cache read (`src/gate.ts:307`) and
  the fetch (`src/gate.ts:334`).

---

## `@applyy/resume-template`

**What it does.** Turns a `ResolvedResume` into one self-contained print HTML document.
The web preview, the worker's PDF and the edge tailor all import the same renderer, so
"what you approved is byte-for-byte what gets sent" holds for the HTML
(`packages/resume-template/src/index.ts:4-8`). It also owns the one-page fit model: a
typography ladder and a width model for skill lines.

**Entry points** (`packages/resume-template/src/index.ts`):
- `renderResumeHtml(resume)` — `src/render-resume-html.ts:588`. Throws `ResumeRenderError`
  (`:75`) on a contract violation such as a stale `schema_version`.
- `fitsOnePage(resume)` — `src/render-resume-html.ts:702`. Fails closed: an unrenderable
  resume answers false.
- `TYPOGRAPHY_LADDER` — `src/page-fit.ts:65`; `pickStepIndex` — `:489`;
  `stepStylesheet` — `:497`.
- Skill-line width model (Teja, 2026-11-12): `skillGroupLineCount` `src/page-fit.ts:551`,
  `skillGroupFitsOneLine` `:569`, `fillSkillLine` `:579`. Not in the index:
  `fillSkillLines` `:605` and `SKILL_GROUP_MAX_LINES` `:597`.
- `RESUME_STYLESHEET` (`src/print-styles.ts:409`), `escapeHtml` / `safeHref`
  (`src/escape-html.ts:21`, `:51`).
- Long-form reference: `packages/resume-template/README.md`.

**Teja's one-page rule** (2026-11-07 22:43 IST, memory `applyyy-resume-one-page-rule.md`):
"the tailored resume AND the resume after applying AI-chat edits must be ONE page only.
'This is rule.'" Shrink type first, then trim content. Enforcement has three owners:

| Step | Owner |
|---|---|
| 1. Shrink type: pick the widest rung that fits | this package, `src/render-resume-html.ts:667` |
| 2. Trim content when even the minimum rung overflows | `supabase/functions/_shared/tailor/page-trim.ts:243` (`fitToOnePage`, calls `fitsOnePage`) |
| 3. Refuse to send a 2-page PDF | `worker/src/render-resume-pdf.ts:126` (`ResumeNotOnePageError`) |

**Visible URLs (c0fcebe4, 2026-12-02).** The contact line prints each link as its short URL
(`linkedin.com/in/...`), not the label, so a text-layer ATS parser can read it
(`src/render-resume-html.ts:557`). Project links print short URLs too (`:222`).
Certifications and achievements keep their label. The `href` is unchanged. The same commit
stacks Achievements and Certifications (side by side only when stacking misses one page).

**The PDF send gate from the same commit is NOT in this package.** It lives in the worker:
`worker/src/render-resume-pdf.ts:137` (ATS readability) and `:141`
(`BANNED_RESUME_PATTERNS`, defined at `worker/src/ats-parse-check.ts:207`), both throwing
`ResumeGateError`.

**Who imports it.**
- Node: `worker/package.json:24` (bare name), `worker/src/render-resume-pdf.ts:24`,
  `worker/src/cli/resume-pages.ts:17`.
- Browser (relative path; not declared in `apps/web/package.json`):
  `apps/web/src/features/resume-preview/renderPreview.ts:22`, `:24`.
- Deno (relative path): `supabase/functions/_shared/tailor/page-trim.ts:29` (index),
  `supabase/functions/resume-assist/assist.ts:76` (index) and `:78` (deep `page-fit.ts`),
  `supabase/functions/_shared/tailor/tailorer.ts:39` (deep `page-fit.ts`, for
  `fillSkillLines`), `supabase/functions/_shared/resume-edit/tailored-edits.ts:54` (deep).
- Inside the package, `shared-types` is imported by relative path
  (`src/render-resume-html.ts:50-54`), because `supabase/functions/deno.json` had no entry
  for the bare name when the tailor started importing this renderer (2026-11-07).

**Deploy state.** The worker and the web run from main, so the visible URLs reach them on
the next apply run / Vercel deploy. The edge tailor and resume-assist import this package:
**on main; deploy pending as of 2026-12-03.**

**Test / typecheck** (from `packages/resume-template/`):
```bash
node --test "test/**/*.test.ts"
./node_modules/.bin/tsc --noEmit
# cross-runtime check: both must print the same SHA-256 and byte count
node test/cross-runtime-hash.ts
deno run --allow-read=. --config deno.json test/cross-runtime-hash.ts
```
Tests: `render-resume-html`, `page-fit`, `cert-layout`, `ats-parse` (`*.test.ts`); golden
fixture `test/fixtures/zomato-backend-intern.golden.html`.

**Gotchas.**
- The golden HTML is compared byte for byte; `.gitattributes` sets `*.golden.html -text`.
  A template change means a deliberate golden update in the same commit.
- The guarantee is on the HTML, not the PDF: Chromium on Ubuntu may break lines
  differently from Teja's browser. The page-fit tables take the wider of Georgia and
  Times New Roman, and the worker counts real PDF pages, so a font difference cannot send
  two pages.
- Three edge files import `page-fit.ts` by deep path. Renaming or moving it breaks the
  tailor, resume-assist and tailored-edits; `git grep` the whole repo first.
- `escapeHtml` / `safeHref` are the repo's one HTML-escaping implementation. `safeHref`
  collapses any non-http(s)/mailto URL to `#`.

### Edge cases and failure modes

- **Missing optional text:** `undefined`, `null` and `''` all mean "none"
  (`src/render-resume-html.ts:122-125`), so the field is omitted and the output stays the
  same whichever form the writer used.
- **Stale `schema_version`:** throws `ResumeRenderError` (`src/render-resume-html.ts:592`).
- **Unknown section kind:** throws `ResumeRenderError` (`src/render-resume-html.ts:534`).
- **`javascript:` or other unsafe link:** `safeHref` returns `#`; only http(s) and mailto
  pass (`src/escape-html.ts:57-59`).
- **Content too long even at the smallest rung:** `pickStepIndex` returns the minimum
  rung (`src/page-fit.ts:489-494`) and the render still succeeds at 2 pages. Refusal
  happens elsewhere: `fitsOnePage` returns false (`src/render-resume-html.ts:702`) and the
  worker refuses the PDF (`worker/src/render-resume-pdf.ts:126`).
- **Renderer throws inside `fitsOnePage`:** returns false, never "fits"
  (`src/render-resume-html.ts:706`).
- **Duplicate skill name in one category:** not handled. `renderSkills` adds every name
  (`src/render-resume-html.ts:444-454`, push at `:452`).
- **Duplicate section kind in `section_order`:** not handled on the normal path. Each
  entry renders (`src/render-resume-html.ts:628`). Only a duplicated achievements/
  certifications slot is dropped in the side-by-side layout (`:629-630`).
- **Timeouts and upstream errors:** none apply. Pure string rendering.

---

## Open questions for Teja

1. **master-pdf raw-text fallback.** The web never passes a pdfjs instance
   (`apps/web/src/features/profile/pdfExtractor.ts:16`), `pdfjs-dist` is not in
   `apps/web/package.json`, and the fallback returns empty `extracted`/`dropped` lists
   (`packages/master-pdf/src/extract.ts:601`). Has a real PDF upload on prod been checked
   for which path ran (`report.producer`)?
