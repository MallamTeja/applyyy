// Robots policy C wiring in the worker scout's gate (S16, 2026-11-24, board-pages.ts gateRobots).
// Two claims: the process's last-good store (set by cli/scout.ts) reaches checkRobots, and a
// `deferred` refusal (the 24 h backoff: NO robots GET, so no status) is RobotsUnavailableError.
// Without the mapping it falls to the plain RobotsDisallowedError, which scout.ts counts with
// failureMark: the 11-18 consecutive_failures bug, with no 429 ever sent.
import { afterEach, describe, expect, it } from 'vitest';
// The unit under test: the detail GET shares gateRobots with every board page.
import { robotsGatedGet, RobotsUnavailableError } from '../src/scout/board-pages.ts';
// The process seam cli/scout.ts sets.
import { setRobotsLastGoodStore } from '../../supabase/functions/_shared/robots/last-good-store.ts';
// The store shape, so the fake is checked against the real seam.
import type { LastGoodStore } from '../../packages/master-robots/src/index.ts';

// A store whose record is a failed read one second ago with no copy: the backoff branch.
function backingOffStore(): LastGoodStore {
  // get answers as the RPC adapter would for that row; writes are never reached.
  return {
    // No good copy, a fresh failure stamp.
    get: async () => ({ good: null, lastFailedAttemptAtMs: Date.now() - 1_000 }),
    // Never reached on the backoff path.
    putGood: async () => { throw new Error('putGood must not be called on a backoff skip'); },
    // Never reached on the backoff path.
    markFailedAttempt: async () => { throw new Error('markFailedAttempt must not be called on a backoff skip'); },
  };
}

describe('gateRobots: robots policy C', () => {
  // Module state shared across files in the worker: always switch policy C off again.
  afterEach(() => setRobotsLastGoodStore(null));

  it('a deferred robots refusal throws RobotsUnavailableError (status null, source deferred) and makes no request', async () => {
    // Every URL requested, robots.txt included.
    const requested: string[] = [];
    // Any request answers 200; the backoff path must make none.
    const impl = (async (input: RequestInfo | URL) => { requested.push(String(input)); return new Response('{}', { status: 200 }); }) as typeof fetch;
    // cli/scout.ts's wiring, done by the test.
    setRobotsLastGoodStore(backingOffStore());
    // Refused; caught so the fields can be asserted.
    const err = await robotsGatedGet('https://fake.test/wday/cxs/t/s/job/1', impl, new Map()).catch((e: unknown) => e);
    // The skip type scout.ts branches on, never the counted plain refusal.
    expect(err).toBeInstanceOf(RobotsUnavailableError);
    // The backoff source, and no status because no GET was made.
    expect([(err as RobotsUnavailableError).source, (err as RobotsUnavailableError).status]).toEqual(['deferred', null]);
    // Proves the store reached checkRobots: without it robots.txt would have been fetched.
    expect(requested).toEqual([]);
  });
});
