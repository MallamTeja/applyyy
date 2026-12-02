// The Supabase adapter for robots policy C. What it must prove: a failed RPC REJECTS
// (supabase-js resolves `{ error }`, it never throws), and a malformed row is "no copy".
// Both matter because master-robots falls back to fail-closed only on a rejection, and
// obeys a stored copy for up to 7 days.
import { describe, test } from "node:test";
// Strict asserts, so 0 and null are never equal by coercion.
import assert from "node:assert/strict";
// The unit under test.
import {
  getRobotsLastGoodStore,
  makeLastGoodStore,
  recordFromRpcData,
  ROBOTS_LAST_GOOD_RPC,
  setRobotsLastGoodStore,
  type RobotsRpcClient,
} from "./last-good-store.ts";
// The real gate, to prove end to end that an RPC error lands on today's refusal.
import { checkRobots, type RobotsFetcher } from "../../../../packages/master-robots/src/index.ts";

// A fake client that behaves like supabase-js: it RESOLVES with {data, error} and never
// throws (CLAUDE.md §5: a double that throws certifies a path that never runs).
function fakeClient(answer: { data: unknown; error: { message: string } | null }) {
  // Every call, for asserting names and arguments.
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  // The structural client.
  const client: RobotsRpcClient = {
    // Records the call and resolves with the canned answer.
    rpc(fn, args) {
      // Logged before answering.
      calls.push({ fn, args });
      // Resolved, like supabase-js, even when `error` is set.
      return Promise.resolve(answer);
    },
  };
  // Both, so a test can read the log.
  return { client, calls };
}

// A real robots.txt body for the shape tests.
const BODY = "User-agent: *\nDisallow: /private/\n";
// The key the gate uses.
const ROBOTS_URL = "https://acme.wd1.myworkdayjobs.com/robots.txt";

describe("recordFromRpcData: shape before trust", () => {
  test("a good row becomes a good copy plus its failure stamp", () => {
    // What PostgREST returns for one row of `returns table`.
    const record = recordFromRpcData([{ body: BODY, fetched_at_ms: 1_700_000_000_000, last_failed_attempt_at_ms: 1_700_000_100_000 }]);
    // The closed shape master-robots consumes.
    assert.deepEqual(record, { good: { body: BODY, fetchedAtMs: 1_700_000_000_000 }, lastFailedAttemptAtMs: 1_700_000_100_000 });
  });

  test("a never-read host (no body, failure only) has no good copy but keeps the backoff", () => {
    // A row written only by mark_failed.
    const record = recordFromRpcData([{ body: null, fetched_at_ms: null, last_failed_attempt_at_ms: 1_700_000_100_000 }]);
    // No copy, backoff kept.
    assert.deepEqual(record, { good: null, lastFailedAttemptAtMs: 1_700_000_100_000 });
  });

  test("no rows is nothing stored", () => {
    // Empty result set.
    assert.equal(recordFromRpcData([]), null);
  });

  test("malformed rows are no copy", () => {
    // Not an array (a row of nulls from a scalar-returning function, say).
    assert.equal(recordFromRpcData({ body: BODY }), null);
    // Null data.
    assert.equal(recordFromRpcData(null), null);
    // Two rows from a primary-key lookup cannot be trusted.
    assert.equal(recordFromRpcData([{ body: null, fetched_at_ms: null, last_failed_attempt_at_ms: null }, { body: null, fetched_at_ms: null, last_failed_attempt_at_ms: null }]), null);
    // A stamp as an ISO string is not parsed (the Date.parse trap), it is refused.
    assert.equal(recordFromRpcData([{ body: BODY, fetched_at_ms: "2026-11-24T00:00:00Z", last_failed_attempt_at_ms: null }]), null);
    // A string "-5" would be the year -5 under Date.parse; here it is simply malformed.
    assert.equal(recordFromRpcData([{ body: BODY, fetched_at_ms: "-5", last_failed_attempt_at_ms: null }]), null);
    // A float is not epoch milliseconds from a bigint column.
    assert.equal(recordFromRpcData([{ body: BODY, fetched_at_ms: 1.5, last_failed_attempt_at_ms: null }]), null);
    // NaN is not a stamp.
    assert.equal(recordFromRpcData([{ body: BODY, fetched_at_ms: Number.NaN, last_failed_attempt_at_ms: null }]), null);
    // A body with no time cannot be aged.
    assert.equal(recordFromRpcData([{ body: BODY, fetched_at_ms: null, last_failed_attempt_at_ms: null }]), null);
    // A time with no body has nothing to obey.
    assert.equal(recordFromRpcData([{ body: null, fetched_at_ms: 1_700_000_000_000, last_failed_attempt_at_ms: null }]), null);
    // A non-string body.
    assert.equal(recordFromRpcData([{ body: 42, fetched_at_ms: 1_700_000_000_000, last_failed_attempt_at_ms: null }]), null);
    // A missing column is undefined, which is neither null nor a valid value.
    assert.equal(recordFromRpcData([{ body: BODY, fetched_at_ms: 1_700_000_000_000 }]), null);
  });
});

describe("makeLastGoodStore: RPC calls and the { error } trap", () => {
  test("get calls the read RPC with the robots URL and returns the shaped record", async () => {
    // One good row.
    const { client, calls } = fakeClient({ data: [{ body: BODY, fetched_at_ms: 1_700_000_000_000, last_failed_attempt_at_ms: null }], error: null });
    // The store under test.
    const record = await makeLastGoodStore(client).get(ROBOTS_URL);
    // The exact RPC name and argument name from the migration.
    assert.deepEqual(calls, [{ fn: ROBOTS_LAST_GOOD_RPC.get, args: { p_robots_url: ROBOTS_URL } }]);
    // The copy came through.
    assert.equal(record?.good?.body, BODY);
  });

  test("an RPC error REJECTS on get, put and mark (never a silent resolve)", async () => {
    // supabase-js shape for a refused call (e.g. 42501 for a browser).
    const { client } = fakeClient({ data: null, error: { message: "permission denied" } });
    // The store under test.
    const store = makeLastGoodStore(client);
    // A read error is not "nothing stored".
    await assert.rejects(store.get(ROBOTS_URL), /robots_last_good_get failed: permission denied/);
    // A write error is not "persisted".
    await assert.rejects(store.putGood(ROBOTS_URL, BODY, 0), /robots_last_good_put_good failed/);
    // A failure-stamp error is not "backoff started".
    await assert.rejects(store.markFailedAttempt(ROBOTS_URL, 0), /robots_last_good_mark_failed failed/);
  });

  test("writes send only the URL and body: the client clock is never sent", async () => {
    // A successful void RPC.
    const { client, calls } = fakeClient({ data: null, error: null });
    // The store under test.
    const store = makeLastGoodStore(client);
    // A good read, with a clock value that must not travel.
    await store.putGood(ROBOTS_URL, BODY, 123);
    // A failed attempt, same.
    await store.markFailedAttempt(ROBOTS_URL, 456);
    // The server stamps time; no p_at argument exists.
    assert.deepEqual(calls, [
      { fn: ROBOTS_LAST_GOOD_RPC.putGood, args: { p_robots_url: ROBOTS_URL, p_body: BODY } },
      { fn: ROBOTS_LAST_GOOD_RPC.markFailed, args: { p_robots_url: ROBOTS_URL } },
    ]);
  });
});

describe("end to end with the real gate", () => {
  test("an RPC error on get + a Workday 429 gives exactly the no-store refusal", async () => {
    // Workday's 429 with no Retry-After.
    const fetcher: RobotsFetcher = async () => ({
      status: 429,
      // No headers at all.
      headers: { get: () => null },
      // Never read for a 429.
      text: async () => "",
    });
    // A store whose every RPC fails.
    const { client } = fakeClient({ data: null, error: { message: "boom" } });
    // With the broken store.
    const withStore = await checkRobots("https://acme.wd1.myworkdayjobs.com/x", "applyy-scout", { fetcher, lastGood: makeLastGoodStore(client), now: () => 0 });
    // Without any store.
    const without = await checkRobots("https://acme.wd1.myworkdayjobs.com/x", "applyy-scout", { fetcher, now: () => 0 });
    // Identical: a store error is never an allow.
    assert.deepEqual(withStore, without);
  });

  test("a stored 3-day copy via the RPC answers a 429", async () => {
    // A fixed now.
    const now = 1_700_000_000_000;
    // A good copy read three days earlier.
    const { client } = fakeClient({ data: [{ body: BODY, fetched_at_ms: now - 3 * 86_400_000, last_failed_attempt_at_ms: null }], error: null });
    // Workday's 429.
    const fetcher: RobotsFetcher = async () => ({ status: 429, headers: { get: () => null }, text: async () => "" });
    // The disallowed path, so a refusal can only come from the stored rules.
    const verdict = await checkRobots("https://acme.wd1.myworkdayjobs.com/private/1", "applyy-scout", { fetcher, lastGood: makeLastGoodStore(client), now: () => now });
    // Refused by the stored policy.
    assert.equal(verdict.kind, "refuse");
    // By policy, proving the copy was parsed and obeyed.
    if (verdict.kind === "refuse") assert.equal(verdict.source, "policy");
  });
});

describe("the isolate store holder", () => {
  test("starts null, holds what is set, and clears on null", () => {
    // Clean slate for this process.
    setRobotsLastGoodStore(null);
    // Policy C off by default.
    assert.equal(getRobotsLastGoodStore(), null);
    // A store built over a fake client.
    const store = makeLastGoodStore(fakeClient({ data: [], error: null }).client);
    // Turned on.
    setRobotsLastGoodStore(store);
    // The same object comes back.
    assert.equal(getRobotsLastGoodStore(), store);
    // Turned off again.
    setRobotsLastGoodStore(null);
    // Back to off.
    assert.equal(getRobotsLastGoodStore(), null);
  });
});
