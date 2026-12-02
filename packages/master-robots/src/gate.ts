// THE DECISION TABLE. One function, total over RobotsSource, and it is the only
// place in this package where a verdict is produced.
//
// WHY TOTAL-OVER-A-UNION RATHER THAN A CHAIN OF IFS: the compiler refuses to build
// if a new RobotsSource arm is added without a verdict for it. A chain of ifs with a
// trailing `return allow` would compile forever and silently permit every fact
// nobody thought about yet. The exhaustiveness check at the bottom is the control;
// the comments here are only its explanation.
//
// THE 404/403 PAIR, WHICH LOOKS INCONSISTENT AND IS NOT. Both are 4xx. They get
// opposite verdicts:
//   404 -> ALLOW.  The host SUCCESSFULLY answered, and its answer was "I publish no
//                  policy". Absence of a restriction is permission.
//   403 -> REFUSE. The host answered "I am refusing you". That is the opposite fact.
// RFC 9309 says "4xx means allow all" and so would grant us access on a 403 — at
// precisely the moment we have been actively blocked, which is when a WAF returns
// one. We deviate on 403 deliberately. The principle that makes these ONE rule
// rather than two exceptions: READ WHAT THE HOST SAID, NOT WHAT CLASS ITS NUMBER
// FALLS IN. Applying that principle is also why 404 does NOT fail closed — a gate
// that refuses the majority of the web is not stricter, it is broken, and safety
// that halts the system is a different product rather than a safer one.
import { fetchRobotsSource, sourceFromStoredBody, DEFAULT_TIMEOUT_MS, type RobotsFetcher } from './fetch.ts';
// Policy C's constants and seam; the flow that uses them is checkWithLastGood below.
import {
  bodyBytes,
  FAILED_ATTEMPT_BACKOFF_MS,
  isUsableStamp,
  LAST_GOOD_FRESH_MS,
  LAST_GOOD_MAX_AGE_MS,
  LAST_GOOD_MAX_BODY_BYTES,
  type LastGoodRecord,
  type LastGoodStore,
} from './last-good.ts';
import { isPathAllowed, selectGroup } from './match.ts';
import type { RobotsSource, RobotsVerdict } from './types.ts';

// How long a good policy stays trustworthy. An hour balances politeness against
// picking up a site's policy change within a working session.
export const DEFAULT_SUCCESS_TTL_MS = 60 * 60 * 1000;
// Failures expire far sooner, so a host that was briefly down is retried rather than
// staying refused for an hour. Not zero, or the gate itself hammers a broken host.
export const DEFAULT_FAILURE_TTL_MS = 5 * 60 * 1000;
// The longest 429 wait worth honouring; beyond this, refusing beats blocking.
export const DEFAULT_MAX_WAIT_MS = 5_000;

// One cached classification plus the moment it stops being trustworthy.
export interface CacheEntry {
  readonly source: RobotsSource;
  readonly expiresAtMs: number;
}

// The cache is a plain Map the caller owns. Passing it in rather than holding a
// module-level singleton keeps the package free of global state, which is what makes
// two tests in the same process unable to contaminate each other.
export type RobotsCache = Map<string, CacheEntry>;

// WHICH READING OF A 401 ROBOTS.TXT APPLIES. A closed union, not a boolean, so a third
// purpose has to be named and decided here rather than smuggled in as `true`.
//   'strict'   — 401 and 403 both refuse (the deviation explained above). The DEFAULT,
//                so every caller that says nothing (the applier) keeps exactly the rule
//                it had. job-link-intake no longer calls this gate for the pasted page:
//                Teja ruled 2026-11-01 (~17:19 IST) that a link the human pastes is a
//                user-triggered fetch, so robots.txt is not consulted for it.
//   'scouting' — board-list reads only. A 401 counts as "no robots file", RFC 9309's own
//                reading of a 4xx. Teja ruled this 2026-11-01 after api.ashbyhq.com's
//                robots.txt was measured answering 401 while its public board API
//                answers 200: strict refused all 75 Ashby boards. 403 still refuses
//                (a WAF block is the case the deviation exists for) and a published
//                Disallow still refuses (SmartRecruiters' "User-agent: * Disallow: /").
// See docs/robots/2026-09-17-robots-gate-design.md §4.
export type RobotsPolicy = 'strict' | 'scouting';

export interface RobotsOptions {
  // Which reading of a 401 applies; absent = 'strict'. Decided per call, never cached:
  // the cache holds what the host SAID, so a strict and a scouting caller can share one.
  readonly policy?: RobotsPolicy;
  // The structural fetch seam. Injected rather than imported so the package stays
  // dependency-free and every test runs with no network.
  readonly fetcher?: RobotsFetcher;
  // Omitting it disables caching entirely, which is the right default for a one-shot
  // caller and keeps two tests in one process from contaminating each other.
  readonly cache?: RobotsCache;
  // Injected clock, so TTL expiry is testable in milliseconds rather than by waiting.
  readonly now?: () => number;
  // Per-request ceiling; a slow host must not become a slow pipeline.
  readonly timeoutMs?: number;
  // How long a good policy is trusted.
  readonly successTtlMs?: number;
  // Deliberately shorter than success, so an outage is not sticky.
  readonly failureTtlMs?: number;
  // The longest 429 wait worth honouring before refusing instead.
  readonly maxWaitMs?: number;
  // POLICY C (last-good.ts): a persistent per-host store of the last good robots.txt.
  // Absent = the gate behaves exactly as it did before policy C. Optional so the
  // applier and every test keep their behaviour unless a caller opts in.
  readonly lastGood?: LastGoodStore;
}

/**
 * Derive the robots.txt URL for a target URL.
 *
 * Returns null on input we cannot parse, rather than a guessed origin — guessing
 * would fetch some other host's policy and apply it here.
 */
export function robotsUrlFor(targetUrl: string): string | null {
  try {
    // `origin` carries scheme, host AND port. Dropping the port would read a
    // different origin's policy, which is a cross-host fail-open.
    return `${new URL(targetUrl).origin}/robots.txt`;
  } catch {
    return null;
  }
}

// The default fetcher, used when the caller injects none. Kept tiny and at the edge
// so the rest of the package stays pure and testable with no network.
const defaultFetcher: RobotsFetcher = async (url, init) => {
  // The global fetch exists in Node 24, Deno 2 and every browser, so no import and
  // no polyfill — which is what keeps this package's dependency list empty.
  const response = await fetch(url, { signal: init.signal, headers: init.headers });
  // Narrowed to RobotsResponse on the way out rather than passed through whole: the
  // package must not start depending on the full Response type, which would drag DOM
  // lib into every consumer's typecheck.
  return {
    status: response.status,
    // Wrapped rather than handed over, so only `get` is reachable and no caller can
    // start mutating headers through a seam meant to be read-only.
    headers: { get: (name: string) => response.headers.get(name) },
    // Passed unread; fetch.ts decides whether the body is worth reading at all.
    text: () => response.text(),
  };
};

/**
 * Turn a fact about what the host said into a verdict.
 *
 * Exported because the decision table is the part most worth testing directly, and
 * because a caller holding a cached RobotsSource can re-decide without refetching.
 */
export function verdictFor(
  // What the host said, as fetch.ts classified it.
  source: RobotsSource,
  // Our product token, for group selection.
  productToken: string,
  // Path plus query, the part rules match against.
  path: string,
  // Defaults to the stricter reading, so an omitted policy can only ever refuse more.
  policy: RobotsPolicy = 'strict',
): RobotsVerdict {
  switch (source.kind) {
    case 'policy': {
      // Which group addresses us. Null means the file named neither our token nor
      // `*`, so the site placed no restriction on anyone like us.
      const selection = selectGroup(source.ruleset, productToken);
      if (selection === null) {
        return {
          // Nobody addressed us, so nobody restricted us.
          kind: 'allow',
          // Says WHY it allowed, so "allowed" and "unaddressed" stay distinguishable in a log.
          reason: 'robots.txt addresses no group matching this token',
          // No group means no published delay; null is unknown, never zero.
          crawlDelayMs: null,
        };
      }
      // The path test, against the selected group only.
      if (!isPathAllowed(selection.group, path)) {
        // The matched group is named in the reason so a refusal is auditable — a
        // verdict that cannot say WHICH rule refused cannot be reviewed, and a test
        // asserting only "not allowed" cannot tell a correct refusal from a
        // coincidental one.
        return {
          kind: 'refuse',
          reason: `robots.txt group "${selection.matchedToken}" disallows ${path}`,
          source: 'policy',
        };
      }
      return {
        kind: 'allow',
        // Naming the group on the ALLOW path too, so an over-permissive match is as
        // auditable as an over-strict one. Only logging refusals hides the worse bug.
        reason: `robots.txt group "${selection.matchedToken}" permits ${path}`,
        // The site's own politeness window, passed through untouched. This package
        // does not invent a floor — that is the caller's policy, not ours.
        crawlDelayMs: selection.group.crawlDelayMs,
      };
    }

    // THE ONE PERMITTING NON-200, and the deliberate exception to fail-closed. See
    // the 404/403 pair at the top of this file for why this is not an inconsistency.
    case 'definitively-absent':
      return {
        kind: 'allow',
        // The status is quoted so a reviewer can tell a 404 from a 410 without
        // re-running anything, and can see this was an ANSWER rather than a silence.
        reason: `host published no robots.txt (HTTP ${source.status}), which is permission`,
        // No file means no published delay. Unknown, not zero.
        crawlDelayMs: null,
      };

    // THE DELIBERATE DEVIATION FROM RFC 9309. Reasoning at the top of this file.
    case 'refused-by-host':
      // THE ONE SCOUTING EXCEPTION (RobotsPolicy above): a 401 is an auth wall on the
      // file, not a statement about bots, so a board-list read treats it as no file.
      // 403 never reaches this branch's allow, under any policy.
      if (policy === 'scouting' && source.status === 401) {
        return {
          // The same answer a 404 gets: nothing published, nothing restricted.
          kind: 'allow',
          // Names the status AND the policy, so a log can tell this allow from a 404's.
          reason: `robots.txt answered HTTP 401; the scouting policy reads that as no robots file (RFC 9309)`,
          // No file read means no published delay. Unknown, not zero.
          crawlDelayMs: null,
        };
      }
      return {
        kind: 'refuse',
        // The reason states the principle inline, because this is the verdict most
        // likely to be challenged as a bug by someone holding a copy of RFC 9309.
        reason: `host refused the robots.txt request (HTTP ${source.status}); a refusal is not permission`,
        // Machine-readable cause, so a caller can distinguish being blocked from
        // being unable to reach the host without parsing the human string.
        source: 'refused-by-host',
      };

    // We never learned the policy. Distinct from `definitively-absent` so the two
    // can never be collapsed into one NOT_FETCHED state that silently flips 404.
    case 'indeterminate':
      return { kind: 'refuse', reason: source.reason, source: 'indeterminate' };

    // The soft-200. Distinct from `indeterminate` because a broken host and a dead
    // host need different fixes, even though both refuse.
    case 'not-robots-txt':
      return {
        kind: 'refuse',
        // The shape check's own reason is nested rather than replaced, because
        // "which layer rejected it" is the first thing an operator needs.
        reason: `robots.txt was fetched but is not a robots.txt (${source.reason})`,
        source: 'not-robots-txt',
      };

    // The host will answer, just not yet. fetch.ts has already confirmed the wait is
    // readable and within the ceiling; an unreadable or over-long one arrives here
    // as `indeterminate` instead.
    case 'rate-limited':
      return {
        kind: 'wait',
        reason: `host asked us to retry robots.txt in ${source.retryAfterMs}ms`,
        // The caller does the sleeping, not this package: a gate that blocks is a
        // gate callers wrap in a timeout that swallows it and proceeds anyway.
        waitMs: source.retryAfterMs,
      };

    // Policy C's backoff: no read was attempted, so nothing is known. Refused like an
    // unknown, under its own source so a caller can skip-and-retry instead of counting
    // a failure (see the arm's comment in types.ts).
    case 'deferred':
      return { kind: 'refuse', reason: source.reason, source: 'deferred' };

    default: {
      // EXHAUSTIVENESS CHECK, AND IT IS THE ACTUAL CONTROL. Adding an arm to
      // RobotsSource without deciding its verdict fails to compile here, because
      // `never` accepts nothing. Without this the new arm would fall through to a
      // default verdict nobody chose — which is the whole disease this package
      // exists to prevent, reappearing in the code meant to prevent it.
      const unhandled: never = source;
      return { kind: 'refuse', reason: `unhandled robots source: ${JSON.stringify(unhandled)}`, source: 'indeterminate' };
    }
  }
}

/**
 * Decide whether `targetUrl` may be fetched.
 *
 * `productToken` is REQUIRED and has NO DEFAULT. That is deliberate: a default would
 * be a fail-open with extra steps, because the caller who omitted it would still get
 * an answer and the answer would be the permissive one, with nothing raised. Making
 * it required turns the omission into a compile error instead of a silent verdict.
 * It is the PRODUCT TOKEN (`applyy-scout`), not the User-Agent header — pass a header
 * here and every named group fails to match, selection falls through to `*`, and
 * nothing throws. Use tokenFromUserAgentHeader() if you only hold a header.
 */
export async function checkRobots(
  targetUrl: string,
  productToken: string,
  options: RobotsOptions = {},
): Promise<RobotsVerdict> {
  // Resolved once so every later reference reads the same value.
  const now = options.now ?? Date.now;
  const cache = options.cache;
  const successTtlMs = options.successTtlMs ?? DEFAULT_SUCCESS_TTL_MS;
  const failureTtlMs = options.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS;

  // A URL we cannot parse has no origin to ask, and no path to test. Refusing is the
  // only honest answer; defaulting to permitted would grant access on malformed input.
  const robotsUrl = robotsUrlFor(targetUrl);
  if (robotsUrl === null) {
    return { kind: 'refuse', reason: `cannot derive a robots.txt URL from ${targetUrl}`, source: 'indeterminate' };
  }

  // The path plus query, which is what RFC 9309 matches rules against.
  const parsed = new URL(targetUrl);
  const path = `${parsed.pathname}${parsed.search}`;

  // KEYED BY THE ROBOTS URL, WHICH IS THE ORIGIN. A key any broader would apply one
  // site's policy to another — a cross-host fail-open that a single-host test cannot
  // detect, which is why there is a test asserting two hosts fetch separately.
  const cached = cache?.get(robotsUrl);
  if (cached !== undefined && cached.expiresAtMs > now()) {
    // The caller's policy applies to the cached fact, so a strict entry never leaks
    // its refusal into a scouting read of the same 401 (or the reverse).
    return verdictFor(cached.source, productToken, path, options.policy);
  }

  // The one network call, behind the injected seam. A closure so policy C can decide
  // WHETHER to make it without restating its arguments.
  const fetchLive = (): Promise<RobotsSource> =>
    fetchRobotsSource(
      robotsUrl,
      options.fetcher ?? defaultFetcher,
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      productToken,
      now,
      options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS,
    );

  // A good policy is trusted for longer than a failure, so a transient outage does
  // not stick to a host for the full success window.
  const ttlFor = (source: RobotsSource): number =>
    source.kind === 'policy' || source.kind === 'definitively-absent' ? successTtlMs : failureTtlMs;

  // No store: exactly the pre-policy-C path, so every caller that does not opt in is
  // byte-for-byte unchanged.
  const resolution: Resolution =
    options.lastGood === undefined
      ? { source: await fetchLive(), ttlMs: null, copyFetchedAtMs: null }
      : await resolveWithLastGood(options.lastGood, robotsUrl, now, fetchLive, successTtlMs, failureTtlMs);

  // The caller's TTL when policy C chose one (a stored copy must not outlive its 7
  // days), otherwise the usual split.
  const ttl = resolution.ttlMs ?? ttlFor(resolution.source);
  cache?.set(robotsUrl, { source: resolution.source, expiresAtMs: now() + ttl });

  // Same policy pass-through as the cached branch; undefined falls to verdictFor's 'strict'.
  const verdict = verdictFor(resolution.source, productToken, path, options.policy);
  // A verdict from a stored copy says so, so a log line can tell it from a live read.
  return resolution.copyFetchedAtMs === null ? verdict : withCopyNote(verdict, resolution.copyFetchedAtMs);
}

// What policy C decided to act on. `ttlMs` null = use the usual success/failure split;
// `copyFetchedAtMs` non-null = the source came from the stored copy read at that time.
interface Resolution {
  readonly source: RobotsSource;
  readonly ttlMs: number | null;
  readonly copyFetchedAtMs: number | null;
}

// A stored copy that passed every check, with the age it was judged at.
interface UsableCopy {
  readonly source: RobotsSource;
  readonly fetchedAtMs: number;
  readonly ageMs: number;
}

// Append the stored copy's provenance to a verdict's human reason. Only `reason`
// changes; kind, source and delay are what the decision table produced.
function withCopyNote(verdict: RobotsVerdict, fetchedAtMs: number): RobotsVerdict {
  // ISO time, so a reviewer can see how old the obeyed copy was without a DB query.
  return { ...verdict, reason: `${verdict.reason} (from the last good robots.txt read ${new Date(fetchedAtMs).toISOString()})` };
}

// Turn whatever the store returned into a copy we may obey, or null. EVERY CHECK HERE
// REFUSES ON DOUBT (CLAUDE.md §6): a store row is data from outside this package, and
// a malformed one must read as "no copy", never as a permissive policy.
function usableCopy(record: LastGoodRecord | null, nowMs: number): UsableCopy | null {
  // The good half, defensively read: a buggy store could hand back anything.
  const good = record !== null && typeof record === 'object' ? record.good : null;
  // Nothing stored, or a non-object where the copy should be.
  if (good === null || typeof good !== 'object') return null;
  // A body that is not a string cannot be shape-checked, so it is not a copy.
  if (typeof good.body !== 'string') return null;
  // A NaN, Infinity or far-future time cannot be aged honestly.
  if (!isUsableStamp(good.fetchedAtMs, nowMs)) return null;
  // Over the persistence cap: the DB would never have stored it, so it is not ours.
  if (bodyBytes(good.body) > LAST_GOOD_MAX_BODY_BYTES) return null;
  // The same shape check and parser as a live 200.
  const source = sourceFromStoredBody(good.body);
  // A stored HTML page (planted or corrupted) is no policy.
  if (source.kind !== 'policy') return null;
  // A copy stamped up to the skew allowance ahead of us counts as age 0, not negative.
  const ageMs = Math.max(0, nowMs - good.fetchedAtMs);
  // At or past 7 days the copy is expired (strictly under is kept).
  if (ageMs >= LAST_GOOD_MAX_AGE_MS) return null;
  // Safe to obey.
  return { source, fetchedAtMs: good.fetchedAtMs, ageMs };
}

// The resolution that obeys a stored copy. Its in-memory TTL is capped so the cached
// copy never outlives the 7-day keep.
function fromCopy(copy: UsableCopy, ttlMs: number): Resolution {
  // Whichever comes first: the usual TTL, or the moment the copy expires.
  return { source: copy.source, ttlMs: Math.min(ttlMs, LAST_GOOD_MAX_AGE_MS - copy.ageMs), copyFetchedAtMs: copy.fetchedAtMs };
}

// The resolution for a source produced the pre-policy-C way.
function asToday(source: RobotsSource): Resolution {
  // Usual TTL split, no provenance note.
  return { source, ttlMs: null, copyFetchedAtMs: null };
}

// POLICY C, step by step (Teja's ruling in last-good.ts). Never throws: every store
// error lands on asToday(), which is the fail-closed behaviour the gate had before.
async function resolveWithLastGood(
  // The persistent store.
  store: LastGoodStore,
  // The key: one robots.txt per origin.
  robotsUrl: string,
  // The injected clock.
  now: () => number,
  // The live read, made at most once per call.
  fetchLive: () => Promise<RobotsSource>,
  // The usual TTLs, for the in-memory entry of whatever is decided.
  successTtlMs: number,
  failureTtlMs: number,
): Promise<Resolution> {
  // Read the store. A throwing store is no store: today's path, one live read.
  let record: LastGoodRecord | null;
  try {
    // The stored record for this origin.
    record = await store.get(robotsUrl);
  } catch {
    // Store down, grant revoked, malformed RPC: behave exactly as with no store.
    return asToday(await fetchLive());
  }
  // One clock reading for every age below, so two checks cannot straddle a boundary.
  const nowMs = now();
  // The copy we may obey, or null.
  const copy = usableCopy(record, nowMs);

  // (b) Fresh copy: no network at all. This is what turns one good read into a day of
  // board reads with zero robots traffic.
  if (copy !== null && copy.ageMs < LAST_GOOD_FRESH_MS) return fromCopy(copy, successTtlMs);

  // The last failed attempt, if its stamp is usable. Garbage cannot buy a backoff.
  const failedAt = record !== null && typeof record === 'object' ? record.lastFailedAttemptAtMs : null;
  // Narrowed to a usable number or null once, so the branch below reads a plain number.
  const failedAtMs = isUsableStamp(failedAt, nowMs) ? failedAt : null;

  // (c) Backing off: inside the 24 h after a failed read ("one slow retry per day"),
  // no network. Obey a copy under 7 days, else defer as an unknown.
  if (failedAtMs !== null && nowMs - failedAtMs < FAILED_ATTEMPT_BACKOFF_MS) {
    // A stale-but-kept copy answers.
    if (copy !== null) return fromCopy(copy, failureTtlMs);
    // No copy: a `deferred` refusal, NOT `indeterminate`. No GET was made, so a caller
    // that classifies skips by the robots.txt status would otherwise count this as a
    // failed poll. Cached for the failure TTL (asToday's split) like any unknown.
    return asToday({
      kind: 'deferred',
      reason: `robots.txt read deferred: the last attempt failed at ${new Date(failedAtMs).toISOString()}; policy C retries once per 24h`,
      lastFailedAtMs: failedAtMs,
    });
  }

  // (d) The live read, at most once per call.
  const live = await fetchLive();

  // A good read: persist the raw body, then act on the live answer.
  if (live.kind === 'policy') {
    // Over the RFC 9309 500 KiB parse limit: used live, never persisted.
    if (bodyBytes(live.body) <= LAST_GOOD_MAX_BODY_BYTES) {
      try {
        // Stamped with the gate's clock; the DB adapter uses the server's instead.
        await store.putGood(robotsUrl, live.body, now());
      } catch {
        // A failed write loses only the persistence; the live answer is still today's.
      }
    }
    // The live policy governs, exactly as before policy C.
    return asToday(live);
  }

  // No answer from the host (a 429 with no or long Retry-After, a 5xx, a timeout, or
  // a short Retry-After we would otherwise wait on): record it, then fall back.
  if (live.kind === 'indeterminate' || live.kind === 'rate-limited') {
    try {
      // Starts the 24 h backoff.
      await store.markFailedAttempt(robotsUrl, now());
    } catch {
      // A store that cannot write is not trusted to answer: today's verdict.
      return asToday(live);
    }
    // A copy under 7 days answers in place of the unknown.
    if (copy !== null) return fromCopy(copy, failureTtlMs);
  }

  // 404/410, 401/403 and soft-200 are the HOST SPEAKING: never replaced by an old copy.
  // An indeterminate with no copy also lands here, as today's refusal.
  return asToday(live);
}
