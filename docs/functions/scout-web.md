# scout-web (edge function)

Current state from `origin/main` 515985a1 (2026-12-03). Line numbers point at that commit.

## What it does

Asks Gemini (with Google Search grounding) for open Greenhouse, Lever or Ashby posting URLs that
fit Teja's master profile, then checks every URL against the live board before storing anything.
The rule is in the file header: **the LLM proposes, deterministic code disposes**
(`supabase/functions/scout-web/index.ts:5`). Verified postings are stored as `jobs` rows and get an
`applications` row at `discovered`. It does not screen: the normalizer and screener take those rows
later. Started by hand from the Discovered page.

## Where the code lives

| What | Where |
| --- | --- |
| Entry point and real seams (DB, Gemini, robots-gated fetch) | `supabase/functions/scout-web/index.ts:92` |
| Grounded Gemini search; no model named, the shared client owns it | `supabase/functions/scout-web/index.ts:53`, tool at `:64` |
| Request lifecycle: auth, kill switch, search, verify, insert | `supabase/functions/scout-web/handler.ts:148` (order stated at `:2`) |
| Body check: `query` up to 200 chars, `limit` 1..`MAX_CANDIDATES` | `supabase/functions/scout-web/handler.ts:119` |
| Kill switch, fail closed | `supabase/functions/scout-web/handler.ts:197` |
| Quota exhausted = `skipped_quota`, HTTP 429 | `supabase/functions/scout-web/handler.ts:245` |
| Candidate cap per call | `supabase/functions/scout-web/core.ts:18` |
| Search prompt from the master profile; the target location and level are fixed prompt text (`core.ts:126`) | `supabase/functions/scout-web/core.ts:84` |
| Propose, shape-check, verify on the live board | `supabase/functions/scout-web/core.ts:144` |
| A URL whose id is not on the live board is rejected (`not_in_live_board`) | `supabase/functions/scout-web/core.ts:258` |
| Strict URL shape check: exact hosts, anchored paths | `supabase/functions/scout-web/urls.ts:31` |
| Grounding redirect resolver (Google redirect host only) | `supabase/functions/scout-web/redirects.ts` |
| Board fetch, robots policy `scouting` | `supabase/functions/scout-web/fetch-board.ts:37`, `:54` |
| The only insert status, a constant | `supabase/functions/scout-web/core.ts:276` |
| Writes: `jobs` upsert, then `applications` | `supabase/functions/scout-web/index.ts:160` |
| Board-identity guard on tracked boards | `supabase/functions/scout-web/handler.ts:13` (import), check in `handleScoutWeb` |

Caller: `apps/web/src/features/discovery/WebScoutPanel.tsx:189` (`invokeEdge(client, 'scout-web', { body })`).

## DB

- Reads: `master_profiles` (latest version), `company_watchlist` (names for tracked boards, so
  fingerprints match scout-ats), `system_settings` (kill switch).
- Writes: `jobs` (`ignoreDuplicates: true`, never overwrites an existing row),
  `applications` at `discovered` only (`core.ts:276`), `company_watchlist.consecutive_failures`
  on an identity mismatch, `agent_runs` (`agent = 'scout_web'`, with `gemini_calls`).
- Status edges: none. Inserts at `discovered`; `discovered -> deduped` is the
  [normalizer](normalizer.md)'s edge and the verdict is the [screener](screener.md)'s.

## Robots

The board API read goes through the shared transport with policy `scouting`
(`fetch-board.ts:54`), the same rule scout-ats uses: a 401 robots.txt is no rules; 403 and a
real Disallow refuse. A refusal comes back as reason `robots_refuse` / `robots_wait`, not a
crash. Policy C (last-good store) is not set in this function. See
[Robots gate](../robots/robots-gate.md).

## Config and secrets (names only)

- Gemini keys through the shared client (`_shared/gemini/client.ts`); daily cap
  `system_settings.gemini_daily_call_budget` (enforced by `claim_gemini_key`).
- `system_settings.system_enabled` (kill switch).
- `supabase/config.toml` `[functions.scout-web]` `verify_jwt = true`.

## Teja rulings that shape it

- 2026-11-01: "honor robots" for scouting, 401 = no rules for board reads only.
- 2026-11-10 (W10): never drop a job for its age. scout-web has no age filter.

## Edge cases and failure modes

All lines are in `supabase/functions/scout-web/` on the snapshot.

**Missing or malformed data**
- Not a POST: 405 (`handler.ts:152`). Body not JSON: 400 (`handler.ts:182`). `query` over 200 chars or `limit` out of range (a string `"5"` is refused, not coerced): 400 (`handler.ts:119`, `:187`).
- Master profile unreadable: 503 (`handler.ts:221`). No profile and no query: 409 (`handler.ts:230`).
- Malformed grounding metadata: misshapen chunks are ignored, never coerced (`index.ts:32`).
- A URL that is not one of the exact host/path shapes is rejected before any request (`urls.ts:31`).
- A posting id absent from the live board: rejected `not_in_live_board` (`core.ts:258`). Board 404 (dead token): `board_not_found` (`fetch-board.ts:56`).
- Watchlist name lookup fails: boards are treated as untracked and named from their own payload; recorded as an error entry (`handler.ts:285`, `index.ts:148`).
- Every verified posting failed to save: 500 `persist_failed`, not an empty success (`handler.ts:409`).

**Timeout**
- Board reads use the shared transport's per-attempt timeout (`_shared/http/transport.ts:69`) with up to 2 retries (`fetch-board.ts:54`). A failure becomes a `fetch_failed` rejection, not a crash (`fetch-board.ts:66`).
- Gemini timeouts and retries live in the shared client; exhausted retries surface as `upstream_unavailable` (`index.ts:75`). No separate function-level deadline. Not handled beyond that (checked `handler.ts:148`).

**403 / 429 / 5xx from upstream**
- Gemini: all keys cooling or daily budget spent: `skipped_quota`, HTTP 429 (`handler.ts:245`, `:247`). Overloaded through every retry: `failed`, HTTP 503 with `Retry-After` (`handler.ts:258`). Any other Gemini error: `failed`, HTTP 502 (`handler.ts:267`).
- Board robots refusal (403, Disallow, robots 429/5xx): rejection reason `robots_refuse` / `robots_wait` (`fetch-board.ts:63`). Board non-2xx after retries: `fetch_failed` (`fetch-board.ts:66`).
- Kill switch unreadable: 503 (`handler.ts:211`); disabled: 409 (`handler.ts:204`).

**Duplicate row or request**
- `jobs` upsert with `ignoreDuplicates` on `(user_id, fingerprint)`: an existing (richer) row is never overwritten (`index.ts:166`).
- `applications` upsert with `ignoreDuplicates` on `(user_id, job_id)`: an existing application at any status is untouched (`index.ts:180`).
- Identity-mismatch counter is read-then-write; a concurrent scout-ats poll can lose one +1 (accepted in the comment, `index.ts:190`).
- Two clicks at once: no lock. Not handled beyond the conflict rules above (checked `handler.ts:148`).

## How to check it live

```sql
select started_at, status, gemini_calls, rows_in, rows_out, left(error_detail, 300)
from agent_runs where agent = 'scout_web' order by started_at desc limit 10;
```

```bash
node --test supabase/functions/scout-web/*.test.ts
cd supabase/functions && deno check --reload scout-web/index.ts
```
