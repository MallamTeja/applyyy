// Policy C wiring in the transport (S16, 2026-11-24). Two claims: the isolate's last-good
// store reaches checkRobots, and a `deferred` refusal (backoff skip, NO robots GET, so no
// status) surfaces as RobotsUnavailableError. Without the mapping it falls to the plain
// RobotsDisallowedError branch, which scout-ats counts with failureMark: the 11-18
// consecutive_failures bug, this time with no 429 ever sent.
import { afterEach, test } from "node:test";
// Strict, so null and undefined never compare equal.
import assert from "node:assert/strict";
// The unit under test and the parent refusal type.
import { httpFetch, RobotsDisallowedError } from "./index.ts";
// The skip type the mapping must produce.
import { RobotsUnavailableError } from "./robots-unavailable.ts";
// The isolate seam the entry points set.
import { setRobotsLastGoodStore } from "../robots/last-good-store.ts";
// The store shape, so the fake is type-checked against the real seam.
import type { LastGoodStore } from "../../../../packages/master-robots/src/index.ts";

// Captured at load, so a stub never outlives its test.
const originalFetch = globalThis.fetch;

// The store is module state shared by every test file in this process: always reset it.
afterEach(() => {
  // Policy C off again, as in production before an entry point sets it.
  setRobotsLastGoodStore(null);
  // The real fetch back.
  globalThis.fetch = originalFetch;
});

// A store whose only record is a failed read one second ago and no copy: the gate's
// backoff branch, which must answer `deferred` without any network.
function backingOffStore(): LastGoodStore {
  // get answers like the RPC adapter would for that row; writes are never reached.
  return {
    // No good copy, a fresh failure stamp.
    get: async () => ({ good: null, lastFailedAttemptAtMs: Date.now() - 1_000 }),
    // Not reached on the backoff path; recorded as a failure if it ever is.
    putGood: async () => { throw new Error("putGood must not be called on a backoff skip"); },
    // Not reached on the backoff path either.
    markFailedAttempt: async () => { throw new Error("markFailedAttempt must not be called on a backoff skip"); },
  };
}

test("policy C: a deferred robots refusal (no GET made) is RobotsUnavailableError with status null, and nothing is fetched", async () => {
  // Every request the transport makes, robots.txt included.
  const requested: string[] = [];
  // Any request at all is a failure of this test: the backoff path makes none.
  globalThis.fetch = (async (input: RequestInfo | URL) => { requested.push(String(input)); return new Response("{}", { status: 200 }); }) as typeof fetch;
  // The entry point's wiring, done by the test.
  setRobotsLastGoodStore(backingOffStore());
  // Caught so the fields can be asserted.
  const outcome = await httpFetch("https://wd.example.test/wday/cxs/t/s/jobs", { robots: { cache: new Map() } }).then(() => null, (err: unknown) => err);
  // The skip type, never the counted plain refusal.
  assert.ok(outcome instanceof RobotsUnavailableError, `expected RobotsUnavailableError, got ${String(outcome)}`);
  // Still a refusal for a parent-type reader (fail closed).
  assert.ok(outcome instanceof RobotsDisallowedError);
  // The source names the backoff, and no status exists because no GET was made.
  assert.deepEqual([outcome.verdict, outcome.source, outcome.status], ["refuse", "deferred", null]);
  // Proves the store was passed: without it the gate would have fetched robots.txt.
  assert.deepEqual(requested, []);
});
