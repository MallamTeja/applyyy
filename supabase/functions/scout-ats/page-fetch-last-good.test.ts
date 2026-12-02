// Policy C wiring in fetchPage (S16, 2026-11-24). page-fetch.ts calls checkRobots directly
// (robots.txt must go through the SSRF-pinned hop), so it does not inherit transport.ts's
// wiring: it reads the isolate's last-good store itself, and maps a `deferred` refusal (no
// robots GET made) to the skip type, like every other robots consumer.
import { afterEach, test } from "node:test";
// Strict, so null and undefined never compare equal.
import assert from "node:assert/strict";
// The unit under test.
import { fetchPage, type PageProbeDeps } from "./page-fetch.ts";
// The skip type the mapping must produce.
import { RobotsUnavailableError } from "../_shared/http/robots-unavailable.ts";
// The isolate seam scout-ats sets.
import { setRobotsLastGoodStore } from "../_shared/robots/last-good-store.ts";
// The store and cache shapes, so the fakes are type-checked against the real seams.
import type { LastGoodStore, RobotsCache } from "../../../packages/master-robots/src/index.ts";

// The store is module state shared by every test file in this process: always reset it.
afterEach(() => {
  // Policy C off again.
  setRobotsLastGoodStore(null);
});

test("fetchPage policy C: a deferred robots refusal throws RobotsUnavailableError (status null) and no request is made", async () => {
  // Every hop requested, robots.txt included.
  const calls: string[] = [];
  // Public address, any request recorded and answered 200.
  const deps: PageProbeDeps = {
    // 93.184.216.34 is public, so the SSRF guard lets the hop through.
    resolve: async () => ["93.184.216.34"],
    // Recorded; the backoff path must make no request at all.
    hop: async (url) => { calls.push(url); return new Response("<html>posting</html>", { status: 200 }); },
    // Isolated from every other test.
    robotsCache: new Map() as RobotsCache,
  };
  // A failed read one second ago and no copy: the gate's backoff branch.
  const store: LastGoodStore = {
    // No good copy, a fresh failure stamp.
    get: async () => ({ good: null, lastFailedAttemptAtMs: Date.now() - 1_000 }),
    // Never reached on the backoff path.
    putGood: async () => { throw new Error("putGood must not be called on a backoff skip"); },
    // Never reached on the backoff path.
    markFailedAttempt: async () => { throw new Error("markFailedAttempt must not be called on a backoff skip"); },
  };
  // scout-ats's wiring, done by the test.
  setRobotsLastGoodStore(store);
  // Caught so the fields can be asserted.
  const outcome = await fetchPage("https://jobs.example.com/1", deps).then(() => null, (err: unknown) => err);
  // The skip type, not the plain refusal.
  assert.ok(outcome instanceof RobotsUnavailableError, `expected RobotsUnavailableError, got ${String(outcome)}`);
  // The backoff source, and no status because no GET was made.
  assert.deepEqual([outcome.source, outcome.status], ["deferred", null]);
  // Proves the store reached checkRobots: without it robots.txt would have been fetched.
  assert.deepEqual(calls, []);
});
