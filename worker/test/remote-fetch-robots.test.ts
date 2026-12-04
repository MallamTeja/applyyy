// The remote scout's feed GET must ask robots.txt first (T2, 2026-12-03; Teja 2026-11-01: scouts
// honor robots). Before T2, cli/scout-remote.ts fetched the feeds with a plain fetch, so a Disallow was
// never read. Each case scripts robots.txt and the feed through a fake fetch that behaves like the real
// one: an HTTP error RESOLVES with a Response, only a network failure REJECTS.
import { describe, expect, it } from 'vitest';
// The unit under test.
import { fetchFeedJson } from '../src/scout/remote-fetch.ts';
// The refusal types the shared gate throws (the subclass marks robots 429/5xx).
import { RobotsDisallowedError } from '../../supabase/functions/_shared/http/errors.ts';
// The real run, to prove a refused feed is skipped with a NAMED reason end to end.
import { runRemoteScout } from '../src/scout/remote-run.ts';
// The real feed URLs, so the test exercises the hosts production asks.
import { REMOTE_FEED_URLS } from '../src/scout/remote-feeds.ts';
// A fresh pacer per call, so no test waits on another's lane.
import { createRequestPacer } from '../../supabase/functions/_shared/http/request-pacer.ts';

// A real feed URL (RemoteOK), the origin whose robots.txt each case scripts.
const FEED = REMOTE_FEED_URLS.remoteok;
// Where the gate reads the policy.
const ROBOTS = new URL('/robots.txt', FEED).href;

// What robots.txt answers: a Response, or a rejection (network failure / timeout).
type RobotsAnswer = Response | Error;

// A fake fetch: robots.txt answers as scripted, the feed answers 200 JSON. Records every URL.
function fakeFetch(robots: () => RobotsAnswer) {
  // Every requested URL in order, so "the feed was never contacted" is checkable.
  const requested: string[] = [];
  // Shaped like fetch; the init is irrelevant to these assertions.
  const impl = (async (input: RequestInfo | URL) => {
    // The URL as a string, whatever form fetch got it in.
    const url = String(input);
    // Recorded before answering, so a rejected request still counts as contacted.
    requested.push(url);
    // robots.txt: the scripted answer.
    if (url === ROBOTS) {
      // Fresh per call, so a Response body is never read twice.
      const answer = robots();
      // A network failure REJECTS, as real fetch does.
      if (answer instanceof Error) throw answer;
      // An HTTP answer, error statuses included, RESOLVES.
      return answer;
    }
    // The feed itself: a tiny valid JSON array.
    return new Response('[{"id":"1"}]', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  // Both, for the assertions.
  return { impl, requested };
}

// One gated call with a fresh verdict cache and pacer, so cases never share state.
function call(impl: typeof fetch) {
  // Fresh cache: each case reads its own robots.txt.
  return fetchFeedJson(FEED, impl, new Map(), createRequestPacer(0));
}

// A plain-text robots.txt with the given body, as a real host serves it.
function robotsTxt(body: string) {
  // text/plain is the shape master-robots accepts as a robots file.
  return new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
}

describe('fetchFeedJson: robots.txt gate on remote feeds', () => {
  it('robots Disallow: no feed request, refusal thrown', async () => {
    // The host disallows the whole site, as SmartRecruiters does.
    const { impl, requested } = fakeFetch(() => robotsTxt('User-agent: *\nDisallow: /\n'));
    // The gate's own refusal type, not a generic error.
    await expect(call(impl)).rejects.toBeInstanceOf(RobotsDisallowedError);
    // Only robots.txt was read; the feed never was. This is the line that fails on the plain fetch.
    expect(requested).toEqual([ROBOTS]);
  });

  it('robots allows: the feed is fetched and parsed', async () => {
    // Rules that permit everything.
    const { impl, requested } = fakeFetch(() => robotsTxt('User-agent: *\nAllow: /\n'));
    // The parsed JSON comes back.
    await expect(call(impl)).resolves.toEqual([{ id: '1' }]);
    // robots.txt first, then the feed.
    expect(requested).toEqual([ROBOTS, FEED]);
  });

  it('robots 401: no rules under the scouting (board-read) policy, feed fetched', async () => {
    // A feed URL is a public job-list API, the board-read class Teja's 401 ruling covers.
    const { impl, requested } = fakeFetch(() => new Response('unauthorized', { status: 401 }));
    // Allowed, as for Ashby boards.
    await expect(call(impl)).resolves.toEqual([{ id: '1' }]);
    // Both requests made.
    expect(requested).toEqual([ROBOTS, FEED]);
  });

  it('robots soft-200 HTML: not a robots file, refused (fail closed)', async () => {
    // A 200 HTML page parses to zero rules; reading that as "allow everything" is the §6 fail-open.
    const { impl, requested } = fakeFetch(() => new Response('<!doctype html><html><body>Welcome</body></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }));
    // Refused by the gate.
    await expect(call(impl)).rejects.toBeInstanceOf(RobotsDisallowedError);
    // The feed was never contacted.
    expect(requested).toEqual([ROBOTS]);
  });

  it('robots network error: refused (fail closed), feed never contacted', async () => {
    // DNS failure or reset: real fetch rejects with a TypeError.
    const { impl, requested } = fakeFetch(() => new TypeError('fetch failed'));
    // An unknown policy is never treated as permission.
    await expect(call(impl)).rejects.toBeInstanceOf(RobotsDisallowedError);
    // Only the failed robots.txt attempt.
    expect(requested).toEqual([ROBOTS]);
  });

  it('robots timeout: refused (fail closed), feed never contacted', async () => {
    // AbortSignal.timeout rejects with a TimeoutError DOMException.
    const { impl, requested } = fakeFetch(() => new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    // Same as any unreadable policy.
    await expect(call(impl)).rejects.toBeInstanceOf(RobotsDisallowedError);
    // The feed was never asked.
    expect(requested).toEqual([ROBOTS]);
  });

  it('robots 503: refused as unavailable, feed never contacted', async () => {
    // A 5xx means the policy is unknown, so the feed waits for the next run.
    const { impl, requested } = fakeFetch(() => new Response('down', { status: 503 }));
    // Still a refusal (RobotsUnavailableError extends RobotsDisallowedError).
    await expect(call(impl)).rejects.toBeInstanceOf(RobotsDisallowedError);
    // The feed was never asked.
    expect(requested).toEqual([ROBOTS]);
  });

  it('robots 404: no robots file means no rules, feed fetched', async () => {
    // RFC 9309: a host that answers "no such file" publishes no restriction.
    const { impl, requested } = fakeFetch(() => new Response('not found', { status: 404 }));
    // Allowed.
    await expect(call(impl)).resolves.toEqual([{ id: '1' }]);
    // Both requests made.
    expect(requested).toEqual([ROBOTS, FEED]);
  });
});

// End to end through the real run: a refused feed is failed BY NAME, with the robots reason in the log.
describe('runRemoteScout with the gated fetch', () => {
  it('a Disallowed feed is logged as failed with a robots reason, never parsed as empty', async () => {
    // Every feed origin disallows everything.
    const requested: string[] = [];
    // Real-fetch-shaped fake: robots.txt Disallow for every host; a feed request would be recorded.
    const impl = (async (input: RequestInfo | URL) => {
      // Recorded so the assertion can prove no feed was hit.
      requested.push(String(input));
      // Every request here is a robots.txt read, because the gate stops before the feed.
      return robotsTxt('User-agent: *\nDisallow: /\n');
    }) as typeof fetch;
    // Log lines, to find the named reason.
    const lines: string[] = [];
    // A client whose every call fails loudly: the run must stop at the feeds, never reach the DB beyond the kill-switch read.
    const client = fakeClient();
    // The run, with the gated fetch on fresh state.
    const result = await runRemoteScout({ client, fetchJson: (url) => fetchFeedJson(url, impl, new Map(), createRequestPacer(0)), now: new Date('2026-12-03T00:00:00Z'), dryRun: true, force: false, log: (l) => lines.push(l) });
    // All three feeds failed, by name.
    expect([...result.failedFeeds].sort()).toEqual(['arbeitnow', 'jobicy', 'remoteok']);
    // Each failure line names robots.txt as the reason.
    expect(lines.filter((l) => l.includes('feed failed: robots.txt gate refused'))).toHaveLength(3);
    // Only robots.txt URLs were ever requested.
    expect(requested.every((u) => u.endsWith('/robots.txt'))).toBe(true);
  });
});

// A minimal supabase-js double for the run's bookkeeping: inserts and reads resolve with { data, error }
// (supabase-js never throws), the kill switch reads enabled, every list is empty.
function fakeClient(): Parameters<typeof runRemoteScout>[0]['client'] {
  // A chainable builder that resolves like a supabase-js query.
  const builder: Record<string, unknown> = {};
  // Every chain method returns the same builder.
  for (const m of ['select', 'insert', 'update', 'upsert', 'eq', 'neq', 'in', 'is', 'gte', 'lte', 'order', 'limit', 'range', 'not', 'or', 'filter', 'match']) builder[m] = () => builder;
  // Single-row reads: the kill switch on, an agent_runs id.
  builder.single = async () => ({ data: { id: 'run-1', system_enabled: true }, error: null });
  // Same for maybeSingle.
  builder.maybeSingle = builder.single;
  // Awaiting the builder itself: an empty list.
  builder.then = (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null, count: 0 });
  // The client surface the run touches.
  return { from: () => builder, rpc: async () => ({ data: null, error: null }) } as unknown as Parameters<typeof runRemoteScout>[0]['client'];
}
