# Robots gate (current state)

Current state from `origin/main` 515985a1 (2026-12-03). Line numbers point at that commit.
Design history: [2026-09-17 design](2026-09-17-robots-gate-design.md),
[first caller](2026-09-17-robots-gate-first-caller.md).

## What it is

Every automated fetch of a third-party site asks that host's `robots.txt` first, and only an
explicit **allow** lets the request go out. One package decides:
`packages/master-robots/` (`checkRobots`, `packages/master-robots/src/gate.ts:282`). Callers
choose a **policy**; the package keeps the host's answer and the policy apart, so a strict and a
scouting caller can share one cache.

## Who asks, with which policy

| Caller | What it fetches | Policy | Where |
| --- | --- | --- | --- |
| scout-ats (edge) | Board list pages, Workday detail, queue posting checks | `scouting` | `supabase/functions/scout-ats/poll-fetch.ts:50` |
| scout-ats feed liveness | One posting page (SSRF-pinned) | `scouting` | `supabase/functions/scout-ats/page-fetch.ts:77` |
| scout-web (edge) | Board list API for a proposed URL | `scouting` | `supabase/functions/scout-web/fetch-board.ts:54` |
| Worker board scout (cron) | Board pages, Workday detail | `scouting` | `worker/src/scout/board-pages.ts:200` |
| Any other `httpFetch` caller (jd-refetch JD read, ...) | Whatever it requests | `strict` (default) | `supabase/functions/_shared/http/transport.ts:379` |
| Applier (worker) | The application form URL, before the page opens | `strict` | `worker/src/apply-one.ts:81`, gate at `:703` |
| job-link-intake | The link Teja pasted, and its redirects | **not checked** | `supabase/functions/job-link-intake/fetch-page.ts:84` |
| Remote-feed scout (worker) | RemoteOK, Jobicy, Arbeitnow JSON feeds | **not checked** (plain `fetch`) | `worker/src/cli/scout-remote.ts:34` |

The transport gate is ON by default (`_shared/http/transport.ts:163`); a caller opts out only by
passing `robots: false`.

## The rules

**What the host said** is a closed union (`packages/master-robots/src/types.ts:58`): a parsed
policy, definitively absent (404/410), refused by host (401/403), indeterminate (timeout, 5xx,
redirect), not-robots-txt (soft-200 HTML), rate-limited (429 with a short Retry-After), or
deferred (policy C backoff, no request made).

**Verdict:**

- 404/410: allow (the host publishes no policy).
- A parsed policy: allow or refuse by its rules for our product token. The scouts send one
  User-Agent on both the robots.txt and the page request (`_shared/http/transport.ts:400`,
  worker `board-pages.ts:189`), never a browser-like one.
- 403, WAF challenge, soft-200, indeterminate: refuse.
- 401: refuse under `strict`; **allow under `scouting`** (`gate.ts:205`). Reason: RFC 9309 reads
  a 4xx as "no file", and `api.ashbyhq.com/robots.txt` answers 401 while its board API answers
  200. Policy definition: `gate.ts:71`.
- 429 or 5xx on robots.txt, a short `wait`, or a policy C deferral: refused, but as
  `RobotsUnavailableError` (`supabase/functions/_shared/http/robots-unavailable.ts:20`), a
  subclass of the refusal. A scout reads it as "policy unknown, skip this board this run" and
  does NOT count a failure (`scout-ats/index.ts:1228`; worker `board-pages.ts:205`). Any caller
  that only knows the parent type still refuses.

### Policy C: the last-good robots.txt (S16)

Teja, 2026-11-24: "Keep the last good robots.txt per host for 7 days and obey it; a host never
read gets one slow retry per day." (`packages/master-robots/src/last-good.ts:3`). Shipped in
515985a1: on main; deploy pending as of 2026-12-03.

- A good read is stored raw. For 24 h it answers with no network request
  (`LAST_GOOD_FRESH_MS`, `last-good.ts:32`).
- When a live read gets **no answer** (indeterminate or rate-limited), the failure is stamped and a
  copy under 7 days answers instead (`LAST_GOOD_MAX_AGE_MS`, `last-good.ts:27`).
- After a failed read, no new request for 24 h (`FAILED_ATTEMPT_BACKOFF_MS`, `last-good.ts:37`).
  With no copy, the verdict is `deferred`: refused as unknown, never allowed.
- A 404/410, 401/403 or soft-200 is the host speaking; an old copy never overrides it
  (`gate.ts:495`).
- A stored body goes through the same shape check as a live one; a store error falls back to
  the pre-S16 fail-closed behaviour.
- Storage: table `applyy_internal.robots_last_good` and RPCs `robots_last_good_get`,
  `robots_last_good_put_good`, `robots_last_good_mark_failed`
  (`supabase/migrations/20261124170000_robots_last_good.sql`). Writes need the agent key
  (`agent_key_state()`); a browser is refused with 42501. Adapter:
  `supabase/functions/_shared/robots/last-good-store.ts:104`.
- **Where it is switched on.** Per isolate, by `setRobotsLastGoodStore`
  (`last-good-store.ts:134`). Only `supabase/functions/jd-refetch/index.ts:171` and
  `worker/src/cli/scout.ts:107` call it. scout-ats and scout-web never do, so on those edge
  functions policy C is off. Two comments claim scout-ats sets it
  (`_shared/http/transport.ts:43`, `last-good-store.ts:133`); the code does not.

## Teja rulings (2026-11-01)

1. **Honor robots for scouting** (16:00 IST). SmartRecruiters' `robots.txt` is
   `User-agent: * Disallow: /`, so SmartRecruiters is fully off: never seed or re-enable an SR
   watchlist row. The adapter is out of the registry (`_shared/ats/registry.ts:55`), so no scout
   selects an SR row.
2. **401 = no rules for board reads only** (16:14 IST). Applies to `api.ashbyhq.com`. The Ashby
   FORM host `jobs.ashbyhq.com` answers 200 with `Disallow: /api/`; whether the bot may render an
   Ashby form is an open Teja question (memory note, 2026-11-10). The applier stays `strict`.
3. **A pasted link is a user-triggered fetch: no robots check** (~17:19 IST). Only the pasted URL
   and its redirect hops skip robots, in job-link-intake. The SSRF guard stays.

Related rule: Workday robots rules are per site. Check the exact site path of a token before
adding it; some tenants disallow the site their token reads.

## What a refusal does

- Scouts: a real refusal (Disallow, 403, soft-200) is a failed board (`failureMark`); an unknown
  (429/5xx/wait/deferred) is a skip with no failure count.
- Applier: the row is parked at `blocked_needs_human` with `block_reason = 'robots_refused'`
  (`supabase/migrations/20261009233000_block_reason_robots_refused.sql`), for Teja to apply by hand.

## Edge cases and failure modes

**Missing or malformed data**
- A 200 body that is not a robots.txt (HTML soft-200): its own source kind, `not-robots-txt`, and it refuses. It can never become an empty ruleset (`packages/master-robots/src/types.ts:76`).
- No product token can be derived from the User-Agent: refuse, never match as `*` (`supabase/functions/_shared/http/transport.ts:358`; feed probe `scout-ats/page-fetch.ts:71`).
- Malformed policy C row (non-integer stamp, body without time, two rows): read as "no copy" (`supabase/functions/_shared/robots/last-good-store.ts:56`). A stored body over 500 KiB is not used (`packages/master-robots/src/gate.ts:384`) and never persisted (`gate.ts:469`).
- A stored body is re-parsed through the same shape check as a live one (`packages/master-robots/src/last-good.ts:15`).

**Timeout**
- robots.txt fetch timeout, DNS failure or reset: `indeterminate`, refuse (`packages/master-robots/src/fetch.ts:102`). Failure verdicts are cached only `DEFAULT_FAILURE_TTL_MS` (`gate.ts:42`); good ones `DEFAULT_SUCCESS_TTL_MS` (`gate.ts:39`).
- In the scouts a thrown robots fetch has no HTTP status, so it stays a counted board failure, not a skip (worker `worker/src/scout/board-pages.ts:218`; edge `_shared/http/transport.ts:426`).

**403 / 429 / 5xx from upstream**
- 403: refuse under every policy (`gate.ts:201`). 401: refuse under `strict`, allow under `scouting` (`gate.ts:205`).
- 429 with a readable Retry-After up to `DEFAULT_MAX_WAIT_MS`: `wait`; the transport never sleeps on it and throws the skip type (`gate.ts:44`, `transport.ts:409`).
- 429 without a usable Retry-After, or 5xx: `indeterminate`, thrown as the skip type `RobotsUnavailableError` (`transport.ts:426`, `_shared/http/robots-unavailable.ts:38`).
- Policy C: no answer + a copy under 7 days = obey the copy; no copy = record the failure and refuse; then no request for 24 h (`deferred`, `transport.ts:417`).
- A robots.txt redirect on the feed-liveness path is never followed: refuse (`scout-ats/page-fetch.ts:90`).

**Store failures (policy C)**
- An RPC error rejects, never resolves as "nothing stored" or "persisted" (`last-good-store.ts:93`).
- `get` throws: behave as if no store, one live read (`gate.ts:430`). `putGood` throws: the live answer still governs (`gate.ts:473`). `markFailedAttempt` throws: today's fail-closed verdict, the copy is not trusted (`gate.ts:487`).
- Writes without the agent key are refused with 42501 (`supabase/migrations/20261124170000_robots_last_good.sql:129`).

**Duplicate row or request**
- One verdict per origin per cache: a batch of boards on one host asks robots.txt once per TTL (`scout-web/fetch-board.ts:37`, applier `worker/src/apply-one.ts:77`).
- Concurrent writes to one origin's row upsert on the primary key (`20261124170000_robots_last_good.sql:142`, `:191`); last writer wins. Not otherwise handled.

## How to check it live

```sql
-- Policy C store (run as postgres via the Supabase MCP execute_sql; the table is not exposed).
select robots_url, fetched_at, last_failed_attempt_at
from applyy_internal.robots_last_good order by coalesce(fetched_at, last_failed_attempt_at) desc limit 20;
-- Robots skips and refusals in recent scout runs.
select agent, started_at, left(error_detail, 400) from agent_runs
-- The worker cron scout and the edge scout-ats both write agent = 'scout_ats'.
where agent in ('scout_ats', 'scout_web') and error_detail ilike '%robots%'
order by started_at desc limit 10;
-- Rows the applier parked for robots.
select count(*) from applications where block_reason = 'robots_refused';
```

```bash
# Probe one host's robots.txt by hand.
curl -s -o /dev/null -w "%{http_code}\n" https://api.ashbyhq.com/robots.txt
node --test packages/master-robots/test/*.test.ts
node --test supabase/functions/_shared/robots/*.test.ts supabase/functions/scout-ats/page-fetch-last-good.test.ts
```
