# `rls-proof`: prove from outside that RLS keeps two users apart

_Checked against code at 515985a1 (2026-12-03). Live copy last deployed 2026-11-23 14:59Z._

## What it does

A one-shot diagnostic, not part of the pipeline. It signs in as two separate test users (never the
app user), seeds one `company_watchlist` row for each, and checks that:

1. each user sees its own row and not the other's;
2. no user-scoped table shows the other user's rows;
3. user A cannot update B's row or insert a row owned by B (`with check`, not only `using`);
4. a client with no session sees nothing (zero rows or SQLSTATE 42501);
5. cleanup removed every seeded row. A dirty database is reported as a failure even when every check
   passed.

Why it exists: every function runs under RLS as the app user, so a broken policy looks like "the agent
found no work". Only a test from outside can tell the two apart (`supabase/functions/rls-proof/index.ts:3-8`).

**It refuses to run on production.** On the live project every call answers 409 (or 500/401 earlier in
the gate). It is still deployed there because it is the low-traffic function deployed first whenever the
import map changes (repo `CLAUDE.md` section 3).

## Caller

Manual only: a `POST` with the header `X-Applyy-Rls-Proof-Secret`, against a throwaway project. No
workflow and no web page calls it. Gateway: `verify_jwt = true` (`supabase/config.toml:242`); the secret
is a second lock.

## Code

| What | Where |
|---|---|
| Entry | `supabase/functions/rls-proof/index.ts:132` |
| Entry gate, pure and node-tested | `supabase/functions/rls-proof/guard.ts:48` |
| Production ref, refused whatever the marker says | `supabase/functions/rls-proof/guard.ts:23` |
| Only a project whose ref equals `APPLYY_RLS_PROOF_TARGET_REF` | `supabase/functions/rls-proof/guard.ts:62` |
| Tables swept (`application_status_transitions` excluded on purpose: it holds rules, readable by all) | `supabase/functions/rls-proof/index.ts:55` |
| Second safeguard: `jobs` and `applications` must be exactly zero as user A | `supabase/functions/rls-proof/index.ts:194` |
| Cleanup in `finally`, then re-counted | `supabase/functions/rls-proof/index.ts:377` |

Gate order (cheapest first): not `POST` is 405; secret unset is 500; secret absent or wrong is 401
(constant-time compare); `SUPABASE_URL` not a hosted project is 500; production ref is 409; ref not
equal to the marker is 409.

Dead constant: `MAX_INCIDENTAL_ROWS` (`supabase/functions/rls-proof/index.ts:78`) is declared and never
read. The emptiness check only uses the exact-zero rule.

## Database

On a throwaway project only: inserts, updates and deletes `company_watchlist` rows owned by the two test
users; reads every table in the sweep list. Takes no status edge. Writes no `agent_runs` row.

## Secrets (names only)

- `APPLYY_RLS_PROOF_SECRET` (`guard.ts:16`), its own since W16 (2026-11-02); it used to reuse the intake
  secret.
- `APPLYY_RLS_PROOF_TARGET_REF` (`guard.ts:20`): the throwaway marker (W34, 2026-11-02).
- `APPLYY_RLS_TEST_A_EMAIL`, `APPLYY_RLS_TEST_A_PASSWORD`, `APPLYY_RLS_TEST_B_EMAIL`,
  `APPLYY_RLS_TEST_B_PASSWORD` (`index.ts:44-47`).
- `SUPABASE_URL`, `SUPABASE_ANON_KEY` (platform-injected).

It does not use the app-user secrets or the agent key.

## Live checks

```bash
node --test "supabase/functions/rls-proof/*.test.ts"
# On prod every call must be refused: 500 if APPLYY_RLS_PROOF_SECRET is unset there, 401 without the
# right secret, 409 with it (production ref). Never a 200.
```

```sql
-- RLS is on for every public table (the catalogue view; this proves policies exist, not that they scope).
select relname, relrowsecurity from pg_class
 where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1;
```

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| Wrong method; secret unset, absent or wrong; unknown or production project | 405 / 500 / 401 / 500 / 409, before any sign-in | `supabase/functions/rls-proof/guard.ts:50-62` |
| `SUPABASE_URL` or `SUPABASE_ANON_KEY` unset | 500 | `supabase/functions/rls-proof/index.ts:158` |
| Any of the four test-user secrets unset | 500 naming all four | `supabase/functions/rls-proof/index.ts:167` |
| Test-user sign-in fails (Supabase auth 4xx/5xx) | 500 with the reason | `supabase/functions/rls-proof/index.ts:115`, `:173`, `:176` |
| Count query errors | In the emptiness check: 500. In the sweep the error is reported, not read as zero. | `supabase/functions/rls-proof/index.ts:126`, `:198` |
| Count is null with no error | Read as **zero** (`count ?? 0`). A lenient read: it can make a table look empty. | `supabase/functions/rls-proof/index.ts:128` |
| `jobs` or `applications` not empty | 409 `REFUSING TO RUN: the database is not empty` | `supabase/functions/rls-proof/index.ts:203` |
| Seeding fails | 500 `seeding failed`; `finally` still removes what was seeded | `supabase/functions/rls-proof/index.ts:252-256`, `:377` |
| Anon probe errors with anything but 42501 | Counted as a failure, not as proof of a block | `supabase/functions/rls-proof/index.ts:368` |
| Cleanup leaves rows | 500 even if every check passed | `supabase/functions/rls-proof/index.ts:398`, `:408` |
| Timeout on a Supabase call | **Not handled**: the file has no abort or timeout. The platform wall clock ends the call, and the `finally` cleanup may not run. | `supabase/functions/rls-proof/index.ts:105-128` (`signIn`, `countVisible`: no `AbortSignal`) |
| Duplicate or concurrent run | **Not handled**: both runs seed the same tokens, so the "exactly one each" check fails. That fails loud, not open. | `supabase/functions/rls-proof/index.ts:247`, `:302` |
