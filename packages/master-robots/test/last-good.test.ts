// Policy C (Teja, S16, 2026-11-24): "Keep the last good robots.txt per host for 7 days
// and obey it; a host never read gets one slow retry per day."
//
// WHY THIS SUITE EXISTS. Workday hosts answer robots.txt with a Cloudflare 429 and no
// Retry-After, which the gate reads as `indeterminate` and refuses — so 58 of 64
// Workday boards were deferred in one run. The last-good store lets ONE good read
// serve a week. Every test below pins one branch of that flow, including the ones
// that must still REFUSE: a cache that widened what we may fetch would turn a
// politeness fix into a robots bypass.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRobots, type RobotsCache } from '../src/gate.ts';
import type { RobotsFetcher, RobotsResponse } from '../src/fetch.ts';
import {
  FAILED_ATTEMPT_BACKOFF_MS,
  LAST_GOOD_FRESH_MS,
  LAST_GOOD_MAX_AGE_MS,
  LAST_GOOD_MAX_BODY_BYTES,
  type LastGoodRecord,
  type LastGoodStore,
} from '../src/last-good.ts';

// The product token, required by the gate with no default.
const TOKEN = 'applyy-scout';
// One Workday-shaped origin; the robots URL is what the store is keyed by.
const ROBOTS_URL = 'https://acme.wd1.myworkdayjobs.com/robots.txt';
// A permitted job URL on that origin.
const OPEN_URL = 'https://acme.wd1.myworkdayjobs.com/en-US/careers/job/1';
// A URL the stored policy disallows, so "obeys the stored copy" is provable by a refusal.
const PRIVATE_URL = 'https://acme.wd1.myworkdayjobs.com/private/x';
// A real robots.txt with one Disallow: a refusal from it proves the copy was obeyed.
const STORED_BODY = 'User-agent: *\nDisallow: /private/\n';
// A fixed "now" so every age below is exact arithmetic, not wall-clock.
const NOW = Date.UTC(2026, 10, 24, 12, 0, 0);
// One hour, for readable offsets.
const HOUR = 60 * 60 * 1000;
// One day, for readable offsets.
const DAY = 24 * HOUR;

// A fetcher that counts calls and answers each one from a fixed status/body. Counting
// is the point: "no network" is only provable by a call count of zero.
function countingFetcher(status: number, body = '', headers: Record<string, string> = { 'content-type': 'text/plain' }) {
  // Mutable on purpose, so the test reads the count after the gate ran.
  const calls = { count: 0 };
  // The fetcher itself, structurally a RobotsFetcher.
  const fetcher: RobotsFetcher = async () => {
    // One increment per real request.
    calls.count += 1;
    // A response shaped like the seam's minimal type.
    const response: RobotsResponse = {
      status,
      // Case-insensitive lookup, like real headers.
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      // A fresh read each call, like a one-shot body stream.
      text: async () => body,
    };
    // Handed to the classifier unchanged.
    return response;
  };
  // Both returned: the seam for the gate, the counter for the assertion.
  return { fetcher, calls };
}

// An in-memory LastGoodStore that records every call, so a test can assert both what
// was persisted and that nothing was persisted.
function memoryStore(initial: LastGoodRecord | null = null) {
  // The one row this fake holds, for the single origin under test.
  let row: LastGoodRecord | null = initial;
  // Every putGood, so "oversized body not stored" is an empty array, not an assumption.
  const puts: Array<{ body: string; atMs: number }> = [];
  // Every markFailedAttempt, for the backoff tests.
  const failures: number[] = [];
  // Every get, so an in-memory cache hit can be shown to skip the store.
  const gets = { count: 0 };
  // The store seam the gate consumes.
  const store: LastGoodStore = {
    // Returns the current row; the robotsUrl is checked so a wrong key fails loudly.
    async get(robotsUrl) {
      // Counted before anything else.
      gets.count += 1;
      // A gate that asked for another origin's copy is a cross-host bug.
      assert.equal(robotsUrl, ROBOTS_URL);
      // The row as held.
      return row;
    },
    // Records the body and replaces the good copy, clearing the failure like the SQL does.
    async putGood(robotsUrl, body, atMs) {
      // Same cross-host guard as get.
      assert.equal(robotsUrl, ROBOTS_URL);
      // Logged for assertions.
      puts.push({ body, atMs });
      // The new good copy; a success ends the failure streak.
      row = { good: { body, fetchedAtMs: atMs }, lastFailedAttemptAtMs: null };
    },
    // Records the failed attempt and keeps any good copy.
    async markFailedAttempt(robotsUrl, atMs) {
      // Same cross-host guard as get.
      assert.equal(robotsUrl, ROBOTS_URL);
      // Logged for assertions.
      failures.push(atMs);
      // The good copy survives a failed read; only the attempt time moves.
      row = { good: row?.good ?? null, lastFailedAttemptAtMs: atMs };
    },
  };
  // The seam plus its logs.
  return { store, puts, failures, gets, read: () => row };
}

// A store whose every method throws, standing in for a DB outage or a revoked grant.
const throwingStore: LastGoodStore = {
  // A synchronous-looking throw inside an async method arrives as a rejection.
  async get() {
    throw new Error('store down');
  },
  // Same failure on writes.
  async putGood() {
    throw new Error('store down');
  },
  // Same failure on the backoff write.
  async markFailedAttempt() {
    throw new Error('store down');
  },
};

// A clock the test can move between calls.
function clockAt(startMs: number) {
  // Mutable on purpose: a test advances it to cross the 24 h boundary.
  const clock = { ms: startMs };
  // The injected `now` reads the mutable value on every call.
  return { clock, now: () => clock.ms };
}

describe('policy C constants say what Teja ruled', () => {
  test('7 days kept, 24 h fresh, 24 h failed-attempt backoff, 500 KiB body cap', () => {
    // Pinned so a "tidy-up" that changes the ruling's numbers goes red here.
    assert.equal(LAST_GOOD_MAX_AGE_MS, 7 * DAY);
    // Under a day, the copy is used with no network at all.
    assert.equal(LAST_GOOD_FRESH_MS, DAY);
    // One slow retry per day.
    assert.equal(FAILED_ATTEMPT_BACKOFF_MS, DAY);
    // RFC 9309 lets parsers stop at 500 KiB, so we never persist more.
    assert.equal(LAST_GOOD_MAX_BODY_BYTES, 500 * 1024);
  });
});

describe('a fresh good copy (< 24 h) is used with no network', () => {
  test('stored copy 2 h old: no fetch, and its Disallow refuses', async () => {
    // A fetcher that would answer 429 if called; it must not be called.
    const { fetcher, calls } = countingFetcher(429);
    // A good copy fetched two hours ago.
    const { store } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 2 * HOUR }, lastFailedAttemptAtMs: null });
    // The disallowed path, so the verdict can only come from the stored rules.
    const verdict = await checkRobots(PRIVATE_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // No network: the whole point of a fresh copy.
    assert.equal(calls.count, 0);
    // Refused by the stored policy, not by a fetch failure.
    assert.equal(verdict.kind, 'refuse');
    // The source names the policy, so a fetch-failure refusal cannot pass this test.
    if (verdict.kind === 'refuse') assert.equal(verdict.source, 'policy');
  });

  test('stored copy 2 h old: a permitted path is allowed with no fetch', async () => {
    // Same 429-if-called fetcher.
    const { fetcher, calls } = countingFetcher(429);
    // Same fresh copy.
    const { store } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 2 * HOUR }, lastFailedAttemptAtMs: null });
    // A path the stored policy permits.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // Still no network.
    assert.equal(calls.count, 0);
    // Allowed by the stored group.
    assert.equal(verdict.kind, 'allow');
  });
});

describe('a stale good copy (1-7 days) is obeyed when the live read fails', () => {
  test('3-day-old copy + 429 without Retry-After: fetches once, marks the failure, obeys the stored Disallow', async () => {
    // Workday's real failure: 429, no Retry-After.
    const { fetcher, calls } = countingFetcher(429);
    // A copy three days old: past fresh, inside the 7-day keep.
    const { store, failures, puts } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 3 * DAY }, lastFailedAttemptAtMs: null });
    // The disallowed path.
    const verdict = await checkRobots(PRIVATE_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // The daily retry happened.
    assert.equal(calls.count, 1);
    // And was recorded, so the next 24 h make no request.
    assert.deepEqual(failures, [NOW]);
    // A failed read never overwrites the good copy.
    assert.deepEqual(puts, []);
    // The stored Disallow is obeyed: the copy restricts, not just permits.
    assert.equal(verdict.kind, 'refuse');
    // Refused by policy, proving the stored rules were applied.
    if (verdict.kind === 'refuse') assert.equal(verdict.source, 'policy');
  });

  test('3-day-old copy + 429: a permitted path is allowed and the reason names the stored copy', async () => {
    // Same failing host.
    const { fetcher } = countingFetcher(429);
    // Same stale copy.
    const { store } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 3 * DAY }, lastFailedAttemptAtMs: null });
    // The permitted path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // The point of policy C: the board read proceeds.
    assert.equal(verdict.kind, 'allow');
    // The provenance is auditable in a log line.
    assert.match(verdict.reason, /last good robots\.txt/);
  });

  test('3-day-old copy + 503: same fallback (5xx is indeterminate too)', async () => {
    // A server error is the other common indeterminate.
    const { fetcher } = countingFetcher(503);
    // Same stale copy.
    const { store, failures } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 3 * DAY }, lastFailedAttemptAtMs: null });
    // The permitted path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // Allowed from the copy.
    assert.equal(verdict.kind, 'allow');
    // And recorded as a failed attempt.
    assert.equal(failures.length, 1);
  });

  test('3-day-old copy + 429 with a short Retry-After (rate-limited): copy obeyed instead of waiting', async () => {
    // A readable 1 s Retry-After, which alone would be a `wait` verdict.
    const { fetcher } = countingFetcher(429, '', { 'retry-after': '1' });
    // Same stale copy.
    const { store, failures } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 3 * DAY }, lastFailedAttemptAtMs: null });
    // The permitted path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // The copy answers; nobody sleeps.
    assert.equal(verdict.kind, 'allow');
    // A rate limit counts as a failed attempt.
    assert.equal(failures.length, 1);
  });

  test('no copy + 429 with a short Retry-After: the normal wait verdict', async () => {
    // Same short Retry-After.
    const { fetcher } = countingFetcher(429, '', { 'retry-after': '1' });
    // Nothing stored.
    const { store } = memoryStore(null);
    // Any path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // Unchanged from today when there is no copy to fall back on.
    assert.equal(verdict.kind, 'wait');
  });
});

describe('a copy older than 7 days is never obeyed', () => {
  test('8-day-old copy + 429: refuses indeterminate', async () => {
    // Failing host.
    const { fetcher, calls } = countingFetcher(429);
    // A copy past the 7-day keep.
    const { store, failures } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 8 * DAY }, lastFailedAttemptAtMs: null });
    // The permitted path, so an allow here would be the expired copy leaking through.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // It did try.
    assert.equal(calls.count, 1);
    // And recorded the failure.
    assert.equal(failures.length, 1);
    // Refused: an expired copy is no copy.
    assert.equal(verdict.kind, 'refuse');
    // As an unknown, the same as today.
    if (verdict.kind === 'refuse') assert.equal(verdict.source, 'indeterminate');
  });
});

describe('a never-read host gets one slow retry per day', () => {
  test('429 marks a failure; within 24 h no fetch; after 24 h one fetch again', async () => {
    // Failing host, counted across all three calls.
    const { fetcher, calls } = countingFetcher(429);
    // Nothing ever stored.
    const { store, failures } = memoryStore(null);
    // A movable clock.
    const { clock, now } = clockAt(NOW);
    // First call: the one attempt.
    const first = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now });
    // One request went out.
    assert.equal(calls.count, 1);
    // It was recorded.
    assert.deepEqual(failures, [NOW]);
    // Deferred, as today.
    assert.equal(first.kind, 'refuse');
    // One hour later, a fresh isolate (no in-memory cache passed) asks again.
    clock.ms = NOW + HOUR;
    // Second call inside the backoff.
    const second = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now });
    // No request: the slow retry is per day, not per isolate.
    assert.equal(calls.count, 1);
    // Still refused: nothing is known about the host.
    assert.equal(second.kind, 'refuse');
    // As `deferred`, NOT `indeterminate`: no GET was made, so a scout that classifies skips
    // by the robots.txt status would otherwise count this as a failed poll.
    if (second.kind === 'refuse') assert.equal(second.source, 'deferred');
    // Just past 24 h.
    clock.ms = NOW + DAY + 1;
    // Third call outside the backoff.
    await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now });
    // The daily retry happened.
    assert.equal(calls.count, 2);
    // And its failure was recorded too.
    assert.equal(failures.length, 2);
  });

  test('a never-read host that answers 200 stores the body and allows', async () => {
    // A good read.
    const { fetcher } = countingFetcher(200, STORED_BODY);
    // Nothing stored yet.
    const { store, puts } = memoryStore(null);
    // The permitted path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // Allowed by the live policy.
    assert.equal(verdict.kind, 'allow');
    // The RAW body was persisted, stamped with the gate's clock.
    assert.deepEqual(puts, [{ body: STORED_BODY, atMs: NOW }]);
  });
});

describe('a real answer from the host beats the stored copy', () => {
  test('404 after a stored copy: the absent verdict wins', async () => {
    // The host now says "no robots.txt".
    const { fetcher } = countingFetcher(404);
    // A stale copy whose Disallow would refuse the path.
    const { store, failures } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 3 * DAY }, lastFailedAttemptAtMs: null });
    // The path the old copy disallowed.
    const verdict = await checkRobots(PRIVATE_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // The host has spoken: no policy is permission.
    assert.equal(verdict.kind, 'allow');
    // A real answer is not a failed attempt.
    assert.deepEqual(failures, []);
  });

  test('403 after a stored copy: the refusal wins even where the copy permits', async () => {
    // The host now refuses us.
    const { fetcher } = countingFetcher(403);
    // A stale copy that permits OPEN_URL.
    const { store } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 3 * DAY }, lastFailedAttemptAtMs: null });
    // The permitted-by-copy path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // Refused: a host that now blocks us is never overruled by an old copy.
    assert.equal(verdict.kind, 'refuse');
    // By the host, not by policy.
    if (verdict.kind === 'refuse') assert.equal(verdict.source, 'refused-by-host');
  });

  test('soft-200 HTML after a stored copy: refuses not-robots-txt', async () => {
    // A 200 HTML error page.
    const { fetcher } = countingFetcher(200, '<html>oops</html>', { 'content-type': 'text/html' });
    // A stale copy that permits OPEN_URL.
    const { store, puts } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 3 * DAY }, lastFailedAttemptAtMs: null });
    // The permitted-by-copy path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // Refused as today.
    assert.equal(verdict.kind, 'refuse');
    // And the HTML was never stored as a policy.
    assert.deepEqual(puts, []);
  });
});

describe('a broken store fails to today\'s behaviour, never to an allow', () => {
  test('store.get throws + 429: same refusal as with no store', async () => {
    // Failing host.
    const { fetcher } = countingFetcher(429);
    // Store down.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: throwingStore, now: () => NOW });
    // The no-store verdict for the same host.
    const baseline = await checkRobots(OPEN_URL, TOKEN, { fetcher, now: () => NOW });
    // Identical, field for field.
    assert.deepEqual(verdict, baseline);
  });

  test('store.get throws + 200: same allow as with no store (the live read still counts)', async () => {
    // A good host.
    const { fetcher } = countingFetcher(200, STORED_BODY);
    // Store down; putGood would throw too.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: throwingStore, now: () => NOW });
    // Allowed by the live read, exactly as with no store.
    assert.equal(verdict.kind, 'allow');
  });

  test('markFailedAttempt rejects while a stale copy exists: refuses rather than trusting the copy', async () => {
    // Failing host.
    const { fetcher } = countingFetcher(429);
    // A readable stale copy, but writes fail.
    const { store } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 3 * DAY }, lastFailedAttemptAtMs: null });
    // Writes broken: the store is not healthy, so it is not trusted for an allow.
    const broken: LastGoodStore = { ...store, markFailedAttempt: async () => { throw new Error('write denied'); } };
    // The permitted-by-copy path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: broken, now: () => NOW });
    // Today's behaviour: refuse as an unknown.
    assert.equal(verdict.kind, 'refuse');
    // Indeterminate, exactly as with no store.
    if (verdict.kind === 'refuse') assert.equal(verdict.source, 'indeterminate');
  });
});

describe('malformed store rows are no copy', () => {
  test('a stored HTML body is never parsed into a policy', async () => {
    // Failing host, so a fallback would be taken if the row were trusted.
    const { fetcher } = countingFetcher(429);
    // A "good" copy that is not a robots.txt at all.
    const { store } = memoryStore({ good: { body: '<html>planted</html>', fetchedAtMs: NOW - HOUR }, lastFailedAttemptAtMs: null });
    // Any path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // Refused: the shape check runs on stored bodies too.
    assert.equal(verdict.kind, 'refuse');
  });

  test('a NaN fetchedAtMs is no copy (fetches instead of trusting it)', async () => {
    // Failing host.
    const { fetcher, calls } = countingFetcher(429);
    // A copy with an unusable timestamp.
    const { store } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: Number.NaN }, lastFailedAttemptAtMs: null });
    // Any path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // Not treated as fresh: a real request went out.
    assert.equal(calls.count, 1);
    // And with no usable copy, refused.
    assert.equal(verdict.kind, 'refuse');
  });

  test('a copy stamped in the future is no copy (cannot be fresh forever)', async () => {
    // Failing host.
    const { fetcher, calls } = countingFetcher(429);
    // Fetched "two days from now".
    const { store } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW + 2 * DAY }, lastFailedAttemptAtMs: null });
    // Any path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // Fetched rather than trusted.
    assert.equal(calls.count, 1);
    // Refused.
    assert.equal(verdict.kind, 'refuse');
  });

  test('a NaN lastFailedAttemptAtMs does not suppress the retry', async () => {
    // Failing host.
    const { fetcher, calls } = countingFetcher(429);
    // A failure time that cannot be compared.
    const { store } = memoryStore({ good: null, lastFailedAttemptAtMs: Number.NaN });
    // Any path.
    await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // The retry happened: garbage cannot buy a permanent backoff.
    assert.equal(calls.count, 1);
  });
});

describe('body size cap', () => {
  test('a valid body over 500 KiB (but under the 512 KiB shape cap) is used live but not stored', async () => {
    // One comment line repeated past 500 KiB but under 512 KiB: valid robots.txt syntax.
    const big = `User-agent: *\nDisallow: /private/\n${'# pad\n'.repeat(Math.ceil((LAST_GOOD_MAX_BODY_BYTES + 1000) / 6))}`;
    // Sanity: the body really sits between the two caps.
    assert.ok(big.length > LAST_GOOD_MAX_BODY_BYTES && big.length < 512 * 1024);
    // A good read of that body.
    const { fetcher } = countingFetcher(200, big);
    // Empty store.
    const { store, puts } = memoryStore(null);
    // The permitted path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // The live read still answers.
    assert.equal(verdict.kind, 'allow');
    // But nothing over the RFC 9309 parse limit is persisted.
    assert.deepEqual(puts, []);
  });
});

describe('caching and the no-store path', () => {
  test('an in-memory cache hit never touches the store', async () => {
    // A good host.
    const { fetcher } = countingFetcher(200, STORED_BODY);
    // Empty store.
    const { store, gets } = memoryStore(null);
    // One shared in-memory cache.
    const cache: RobotsCache = new Map();
    // First call fills the cache (and reads the store once).
    await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, cache, now: () => NOW });
    // Second call within the TTL.
    await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, cache, now: () => NOW + 1000 });
    // Only the first call read the store.
    assert.equal(gets.count, 1);
  });

  test('a fallback to the stored copy is cached, so the next call in the isolate does not refuse', async () => {
    // Failing host.
    const { fetcher, calls } = countingFetcher(429);
    // A stale copy.
    const { store } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 3 * DAY }, lastFailedAttemptAtMs: null });
    // One shared in-memory cache.
    const cache: RobotsCache = new Map();
    // First call: fetch fails, copy used.
    await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, cache, now: () => NOW });
    // Second call a minute later, same isolate.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, cache, now: () => NOW + 60_000 });
    // Still allowed from the copy, not refused from a cached 429.
    assert.equal(verdict.kind, 'allow');
    // And no second request.
    assert.equal(calls.count, 1);
  });

  test('without a store, a 429 still refuses indeterminate (today\'s behaviour)', async () => {
    // Failing host.
    const { fetcher } = countingFetcher(429);
    // No lastGood option at all.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, now: () => NOW });
    // Refused.
    assert.equal(verdict.kind, 'refuse');
    // As an unknown.
    if (verdict.kind === 'refuse') assert.equal(verdict.source, 'indeterminate');
  });
});

// The 7-day boundary is tested at the edge, so an off-by-one in "<" vs "<=" is visible.
describe('boundaries', () => {
  test('a copy exactly LAST_GOOD_MAX_AGE_MS old is expired', async () => {
    // Failing host.
    const { fetcher } = countingFetcher(429);
    // Exactly seven days.
    const { store } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - LAST_GOOD_MAX_AGE_MS }, lastFailedAttemptAtMs: null });
    // The permitted-by-copy path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // Strictly under 7 days is kept; at 7 days it is gone.
    assert.equal(verdict.kind, 'refuse');
  });

  test('a stale copy inside the failure backoff is used with no fetch', async () => {
    // A host that would answer, to prove the backoff skipped it.
    const { fetcher, calls } = countingFetcher(200, 'User-agent: *\nDisallow: /\n');
    // A 3-day copy and a failed attempt 2 h ago.
    const { store } = memoryStore({ good: { body: STORED_BODY, fetchedAtMs: NOW - 3 * DAY }, lastFailedAttemptAtMs: NOW - 2 * HOUR });
    // The permitted-by-copy path.
    const verdict = await checkRobots(OPEN_URL, TOKEN, { fetcher, lastGood: store, now: () => NOW });
    // No request inside the backoff.
    assert.equal(calls.count, 0);
    // The copy answered.
    assert.equal(verdict.kind, 'allow');
  });
});
