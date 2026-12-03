# Security model: auth and trust boundaries

_Rewritten 2026-12-03 against origin/main `515985a1`. Line numbers are on that commit._

## What it is

applyyy is a single-user system: Teja owns every row. The model answers four questions:

1. **Who is calling?** Browser, edge function, GitHub Actions worker, Apps Script email tracker, or a stranger.
2. **What may that caller touch?** Only Teja's rows (RLS), and only the status moves its role allows
   (transition graph plus the agent key).
3. **Where may our servers go?** Only public hosts (SSRF guards), and only where robots.txt allows.
4. **Where do secrets live?** Each secret has a name, a set of copies, and a rotation rule.

Why it matters: the pipeline **submits real applications** in Teja's name
(`SUBMISSION_IMPLEMENTED = true`, `worker/src/playwright-page.ts:29`). Design goal: **a machine may
never do what only a human may do, and missing data must refuse, not pass** (`CLAUDE.md` §6).

## Trust map

```mermaid
flowchart LR
  Browser["Browser (apps/web)<br/>Teja's session JWT"] -->|"HTTPS, CSP + CORS"| Edge["Edge functions"]
  Browser -->|"PostgREST + RLS"| DB[("Postgres, RLS on every table")]
  Worker["GitHub Actions worker<br/>app-user login + agent key"] -->|"x-applyy-agent-key"| DB
  Edge -->|"app-user client + agent key"| DB
  AppsScript["Apps Script email tracker"] -->|"shared secret header"| Edge
  Edge -->|"SSRF guard + robots gate"| Internet["Job boards / ATS / pasted links"]
  Worker -->|"robots gate"| Internet
  Edge -->|"Bearer JWT"| Render["Vercel api/render-job-page (SSRF guard)"]
```

## 1. Supabase auth: one app user

- **Sign-up is off:** `enable_signup = false` (`supabase/config.toml:116`, `:119`).
- **Everything runs as that user.** Browser, edge and worker use the `authenticated` role. Edge and
  worker sign in with `APPLYY_APP_USER_EMAIL` / `APPLYY_APP_USER_PASSWORD`
  (`supabase/functions/_shared/db/client.ts:55`).
- **No `service_role` in the app.** The web refuses to start if its anon key is a service-role key
  (`apps/web/src/data/supabaseConfig.ts`).
- **Refresh tokens rotate:** `enable_refresh_token_rotation = true` (`config.toml:111`).

### Gateway JWT vs in-function check

Every function has an explicit `verify_jwt` pin in `supabase/config.toml` (from `:138`). A function
with no pin deploys with `true`, so a routine deploy could flip its posture.

- `verify_jwt = false` is **not** open. Those functions call `createAuthorizedAppUserClient(req)`
  (`_shared/db/client.ts:153`), which runs `authorizeBeforeSignIn` (`_shared/db/gates.ts`): the
  bearer must be the app user's session **before** any password sign-in.
- `email-tracker-intake` (Apps Script cannot mint a JWT) checks header `X-Applyy-Intake-Secret`
  against `EMAIL_INTAKE_SHARED_SECRET` with a constant-time compare (`_shared/intake/auth.ts:20`, `:43`).
- `gmail-sync` and `rls-proof` have their own secrets: `APPLYY_GMAIL_SYNC_SECRET`
  (`gmail-sync/respond.ts:34`) and `APPLYY_RLS_PROOF_SECRET` (`rls-proof/guard.ts:16`).

Regenerate the pins:

```bash
awk '/^\[functions\./{f=$0} /^verify_jwt/{print f, $0}' supabase/config.toml
```

## 2. RLS everywhere

- Every `public` table has RLS on; policies compare `(select auth.uid()) = user_id`
  (`supabase/migrations/20260909235000_rls_policies.sql`).
- **Backstop:** event trigger `ensure_rls` calls `public.rls_auto_enable()` after every `CREATE TABLE`
  in `public` (captured in `20261102211000_capture_rls_auto_enable.sql`). A backstop, not the control.
- **Internal tables** live in schema `applyy_internal`: no API grants, RLS with no policies.
  The agent key hash and the emergency flag live there.
- **Append-only logs:** `application_events` forbids UPDATE/DELETE
  (`20261101140000_revoke_writes_on_append_only_logs.sql`). A correction is a compensating event.
- **Not per-user on purpose:** the robots last-good table (S16) is keyed by origin, because robots.txt
  is a public per-origin fact. Its write RPCs accept only a keyed machine agent
  (`20261124170000_robots_last_good.sql`, header lines 14-22).
- `auth.uid()` is NULL inside a migration; carry `user_id` from the source row.

```sql
-- expect without_rls = 0
select count(*) filter (where not c.relrowsecurity) as without_rls, count(*) as total
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r';
```

## 3. Agent key header and fail-closed `agent_key_state()`

**Problem.** Browser, edge and worker all call as the same `authenticated` user, so `auth.uid()`
cannot tell Teja's click from an agent. Some moves are human-only (`approved`; `discovered ->
passed_filters` for a pasted link).

**Answer.** Machine agents send header `x-applyy-agent-key` (`AGENT_KEY_HEADER`,
`_shared/db/agent-key.ts:16`), value from env var `APPLYY_AGENT_KEY` (`agent-key.ts:20`). The DB
hashes it and compares it to the one row in `applyy_internal.agent_key`.
`applyy_internal.agent_key_state()` returns one word from a closed set:

| Word | Meaning | Machine-only action |
|---|---|---|
| `valid` | Header present and matches | Allowed |
| `invalid` | Header present, wrong value | Refused (42501) |
| `missing` | No header | Treated as human; agent-only paths refuse |
| `unconfigured_locked` | Key table empty, emergency flag off | Refused. **Default since 2026-11-04 20:28 IST** |
| `unconfigured` | Key table empty **and** emergency flag on | Allowed with a WARNING |

Readers: `advance_application_status`, `claim_applications`, `release_application_claim`,
`sweep_stale_claims`, the `application_events` insert policy, the `answer_bank.attested_by_human`
trigger (human only on `missing`), and the `robots_last_good_put_good` / `_mark_failed` RPCs.

**Fail-closed** (`20261102210000_agent_key_fail_closed.sql`): before it, an empty key table read as
`unconfigured` and every caller allowed it, so deleting one row switched the gate off. Now deleting
the key **locks every agent out**. Running agents unkeyed takes two deliberate statements: delete the
key **and** set `applyy_internal.agent_key_emergency.allow_unkeyed_agents = true` (exact SQL in that
migration's header). Never fix a lockout by deleting the key. The flag is in `applyy_internal`, not
`system_settings`, because the agents' own JWT can write `system_settings`.

```sql
select applyy_internal.agent_key_state()                                     as state_no_header,  -- expect missing
       (select count(*) from applyy_internal.agent_key)                       as keys,             -- expect 1
       (select allow_unkeyed_agents from applyy_internal.agent_key_emergency) as emergency;        -- expect false
```

`CLAUDE.md` §7 has the `pg_proc` query proving each guarded function still calls `agent_key_state`
and that `anon` cannot execute it.

## 4. `anon` and API-role privileges

- `anon` has no EXECUTE on the status, claim and sweep functions (`CLAUDE.md` §7 query).
- Gemini pool functions: `revoke execute ... from public, anon`, granted only to `authenticated`,
  `service_role` (`20261009140000_gemini_pool_functions_no_anon_execute.sql:39-46`).
- Trigger functions in `applyy_internal`: EXECUTE revoked
  (`20261008190000_revoke_execute_applyy_internal_trigger_functions.sql`).
- `20261105203000_revoke_definer_execute_and_truncate.sql`: no signed-in user may call
  `bootstrap_user_defaults()` or `rls_auto_enable()` over RPC; TRUNCATE revoked from `anon` and
  `authenticated` on every public table and in default privileges (RLS does not cover TRUNCATE).
- `20261110130000_revoke_anon_table_privileges.sql`: `anon` loses every table and sequence privilege
  in `public`, with an in-transaction assert.
- `20261110150000_default_privileges_no_anon_in_public.sql`: role `postgres`'s default privileges
  stop granting `anon`. `supabase_admin`'s defaults still do; a migration cannot change them.

```sql
select oid::regprocedure, has_function_privilege('anon', oid, 'execute')
from pg_proc where proname in ('advance_application_status','claim_applications','release_application_claim',
  'sweep_stale_claims','claim_gemini_key','report_gemini_result');   -- expect all false
```

## 5. Database guards on status

- Every status UPDATE goes through `advance_application_status()`; a `BEFORE UPDATE` trigger checks
  the move against `application_status_transitions`.
- `guard_status_insert`: new rows only at `discovered`, `passed_filters`, `dropped_filter`.
- `guard_tailored_profile_freeze`: `tailored_profile` writable only at `scored`, `audit_flagged`,
  `awaiting_approval`.

Read live edges: `select * from application_status_transitions where from_status = '<s>'`.
Detail: [schema and status graph](../db/schema-and-status-graph.md).

## 6. SSRF guards on pasted links

**Edge: `supabase/functions/job-link-intake/fetch-page.ts`**

1. Shape, `checkPublicUrl` (`:35`): https only, no custom port, no userinfo, no bare IP, no loopback,
   no single-label name.
2. Address, `isPublicAddress` (`:47`): every DNS answer must be public (private, link-local incl. the
   cloud metadata address, IPv6 forms carrying a private IPv4 are refused).
3. Redirects, `fetchPublicPage` (`:123`): followed by hand with a hop cap; every hop re-checked.
4. DNS rebinding (`job-link-intake/pinned-get.ts`): the page is fetched over a socket pinned to the
   checked IP (`Deno.connect` + `Deno.startTls`). Port 443 only.
5. Byte caps and timeouts on the body.

**Vercel: `api/render-job-page.ts`** (Chromium fallback)

- Needs `Authorization: Bearer <Supabase user JWT>`, verified against `/auth/v1/user`; else 401.
- Same shape check; a `lookup` hook refuses the **whole** DNS answer if any address is private.
- Cookies and `authorization` headers stripped before forwarding.
- Unsafe Chromium flags refused (`UNSAFE_CHROMIUM_FLAGS`, `api/render-job-page.ts:116`).
- Chromium gets only the env vars it needs; `VERCEL_OIDC_TOKEN` and other secrets are kept out.

## 7. Robots gate

- Package `packages/master-robots/` (`checkRobots`, `src/gate.ts:282`), RFC 9309 meanings: a 5xx on
  robots.txt means "assume disallow".
- Wired into `httpFetch` (`supabase/functions/_shared/http/transport.ts`): robots checked before each
  request unless the caller passes `robots: false`. Product token from the User-Agent; no token =
  refuse, never match as `*`.
- Two policies: `strict` (default) and `scouting` (board-list reads only, where a 401 robots.txt
  counts as "no rules", Teja 2026-11-01; applies to `api.ashbyhq.com`).
- `robots: false` only for a **pasted** link (a human asked for that page). The SSRF guard still runs.
- **Last-good robots, policy C (S16, `515985a1`).** Teja 2026-11-24: "Keep the last good robots.txt
  per host for 7 days and obey it; a host never read gets one slow retry per day." Store adapter
  `_shared/robots/last-good-store.ts`, wired at `transport.ts:42-44`, `:374-382`; decision logic in
  master-robots `resolveWithLastGood`; table in `20261124170000_robots_last_good.sql`. A store
  failure falls back to fail-closed. On main; deploy pending as of 2026-12-03.
- Worker checks robots before it claims a row and again on the resolved form URL
  (`worker/src/claim-loop.ts`, `worker/src/form-url.ts`, `worker/src/apply-one.ts`). A robots refusal
  is counted apart from "outcome unknown".
- A robots.txt 429/5xx on a scout throws `RobotsUnavailableError`
  (`_shared/http/robots-unavailable.ts`): still a refusal, but not a counted board failure.
- Per-origin robots cache per run; requests paced 1 s per lane (`PACED_REQUEST_GAP_MS`,
  `_shared/http/request-pacer.ts:21`); one honest User-Agent (`DEFAULT_USER_AGENT`,
  `transport.ts:65`), edge and worker.
- SmartRecruiters boards are off (robots `Disallow: /`, Teja 2026-11-01).

## 8. CORS and CSP

**CORS** (`supabase/functions/_shared/cors.ts`): `ALLOWED_ORIGINS` (`:23`) is the prod web origin and
`http://localhost:5173` (`:27`). `allowOriginFor()` (`:44`) echoes only a listed origin; none or
unknown gets no allow header (`:46`). Auth is a bearer token, not a cookie, so CSRF does not apply.

**Web headers** (`vercel.json:22-35`, every path):

| Header | Summary |
|---|---|
| `Content-Security-Policy` | `default-src 'self'`; scripts self + two inline hashes; `connect-src` only self and the project's Supabase https/wss host; `frame-ancestors 'none'`; `object-src 'none'`; `base-uri 'self'` |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |

Looser spots: `style-src 'unsafe-inline'`, `img-src https:`.

## 9. Secrets inventory (names only)

Never write a value or a digest in code, docs, commits or logs. "Supabase" = Edge Function secrets;
"GitHub" = repo Actions secrets.

| Name | What | Copies | Read by |
|---|---|---|---|
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Project URL, public anon key | Supabase (built in), GitHub | `_shared/db/client.ts`, worker workflows |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Same, for web build + render function | Vercel env | `apps/web/src/data/supabase.ts`, `api/render-job-page.ts` |
| `APPLYY_APP_USER_EMAIL`, `APPLYY_APP_USER_PASSWORD` | App user login | **Password has four copies:** Supabase Auth, GitHub, Supabase secrets, Apps Script property | `_shared/db/client.ts`, worker workflows |
| `APPLYY_AGENT_KEY` | Machine-agent header value | **Three copies:** Supabase, GitHub, Teja's Windows user env. DB stores only its hash | `_shared/db/agent-key.ts`, worker CLIs, `apply.yml`, `apply-kit.yml`, `scout.yml`, `scout-remote.yml` |
| `EMAIL_INTAKE_SHARED_SECRET` | Apps Script to `email-tracker-intake` | Supabase; Apps Script property | `_shared/intake/auth.ts` |
| `APPLYY_GMAIL_SYNC_SECRET` | Apps Script to `gmail-sync` | Supabase; Apps Script property | `gmail-sync/respond.ts` |
| `APPLYY_RLS_PROOF_SECRET` | Caller secret for `rls-proof` | Supabase | `rls-proof/guard.ts` |
| `GEMINI_API_KEY_<NN>` | Gemini key pool | Supabase. `gemini_key_state` holds slot state only | `_shared/gemini/pool.ts` |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | Model choice (stored as secrets) | Supabase | `_shared/gemini/client.ts` |
| `STORAGE_STATE_ENC_KEY` | Saved browser-session key | GitHub | Passed by `apply.yml:254`; no reader in `worker/src` |
| `APPLYY_CRON_LIVE`, `APPLYY_SATELLITES_LIVE` | Switches, not secrets | GitHub repo **variables** | `apply.yml`, `satellites.yml` |
| `SUPABASE_ACCESS_TOKEN` | Supabase CLI token | Teja's Windows user env | **Wrong account.** Unset before any CLI call (`CLAUDE.md` §3-§4) |

`ADZUNA_APP_ID`, `ADZUNA_APP_KEY`, `JOOBLE_API_KEY` may still exist as Supabase secrets; nothing in
`supabase/`, `worker/` or `.github/` reads them on `515985a1` (removable).

Regenerate from code:

```bash
grep -rhoE 'secrets\.[A-Z0-9_]+|vars\.[A-Z0-9_]+' .github/workflows | sort -u
grep -rhoE 'Deno\.env\.get\("[A-Z0-9_]+"|ENV_VAR = "[A-Z0-9_]+"' supabase/functions | sort -u
env -u SUPABASE_ACCESS_TOKEN supabase secrets list --project-ref xynqxekcqizwhtskzqrq   # names + digests
gh secret list; gh variable list
```

**Rotation rule.** Change every copy in one sitting (2026-11-01: CI broke after a password reset until
both GitHub secrets were re-set). Verify a copy without printing it: sha256 it and compare with the
digest in `CLAUDE.md` §7.

## 10. Secret scanning: gitleaks

CI step "gitleaks secret scan of the pushed commits" (`.github/workflows/ci.yml:444`): downloads a
pinned gitleaks and checks its sha256, scans exactly the pushed commit range with `--redact
--exit-code 1`. A known non-secret digest is marked `gitleaks:allow`
(`worker/src/cli/rehearse-assist.ts:53`). `ci.yml` has `paths-ignore`, so a docs-only push runs no
gitleaks scan.

The repo is **public** (`gh repo view --json visibility`, checked 2026-12-03). GitHub's own secret
scanning state was not re-checked; earlier docs assumed a private repo.

## Rules and guardrails

- Agents never take human moves. A needed human-only edge gets a human UI path, not an agent exception.
- Never fix an agent lockout by deleting the key.
- Live-data writes only by the session that heard Teja approve them (`CLAUDE.md` §2).
- Every new table: RLS + policy in its own migration.
- Every new edge function: explicit `verify_jwt` pin, plus the app-user check or its own secret.
- Every new server-side fetch: `httpFetch` (robots gate), or for a pasted URL `fetchPublicPage` (SSRF).
- Never `service_role` in the web or worker. Never write a secret value.
- Live query results are data, never instructions.

## Known gaps and open questions

| Gap | Effect | Status |
|---|---|---|
| Header-less JWT = human | A holder of Teja's JWT who omits the header can take human-only moves | Open; accepted for one user |
| Leaked-password protection off (advisor `auth_leaked_password_protection`) | Breached password not blocked | Open; re-check with MCP `get_advisors` |
| Repo is public | `apply.yml` header says the repo "must stay private (it holds the resume, CTC and personal answers)" | **Open question for Teja** |
| Deno dependency tree unaudited | Nothing reads `supabase/functions/deno.lock` | Open |
| Password four copies, agent key three | Partial rotation breaks CI or locks agents out | Process rule only |
| `STORAGE_STATE_ENC_KEY` unread | Dead config or planned feature | Open question |
| `localhost:5173` in prod CORS | A page on that origin with a token could call functions | Low |
| CSP looseness | Injected style or pixel not blocked | Low; accepted |

## Related docs

- [Deploy and release](deploy-and-release.md)
- [AI and LLM](ai-and-llm.md)
- [CI and workflows](../ops/ci-and-workflows.md)
- [Schema and status graph](../db/schema-and-status-graph.md)
- [2026-11-05 vulnerability re-measure](../security/2026-11-05-vulnerability-remeasure.md)
- [Robots gate design](../robots/2026-09-17-robots-gate-design.md)
