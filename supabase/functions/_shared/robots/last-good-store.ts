// The Supabase-backed LastGoodStore for robots policy C (Teja, S16, 2026-11-24: "Keep
// the last good robots.txt per host for 7 days and obey it; a host never read gets one
// slow retry per day").
//
// WHY A SEPARATE ADAPTER. packages/master-robots must stay dependency-free (its tests
// run with no install), so it only defines the LastGoodStore seam. This file fills the
// seam with the three RPCs from migration 20261124170000_robots_last_good.sql.
//
// THE TWO TRAPS IT GUARDS (CLAUDE.md §5 and §6):
//   - supabase-js does NOT throw on a failed RPC; it resolves `{ data: null, error }`.
//     Every call checks `error` and REJECTS, so master-robots sees a store failure and
//     falls back to its pre-policy-C, fail-closed behaviour. Resolving instead would
//     read as "nothing stored" on get, and as "persisted" on a write that never landed.
//   - A row is data from outside. Its SHAPE is checked (string-or-null body, integer
//     epoch-ms stamps, body and time both set or both null) before it is trusted. A
//     malformed row is "no copy", never a good copy.
//
// No supabase-js import at runtime: the client is a structural type, so `node --test`
// runs this file with no install and the tests can hand it a plain fake.
import type { LastGoodRecord, LastGoodStore } from "../../../../packages/master-robots/src/index.ts";
// NO "@supabase/supabase-js" import here, not even type-only: the worker imports this file
// by relative path, and its tsc cannot resolve that bare name from supabase/functions/.
// The proof that the real client fits RobotsRpcClient lives in supabase-client-fit.ts,
// which only `deno check` reads.

// The slice of a supabase-js client this adapter calls. Structural, like
// _shared/screen/persist-verdict.ts, so tests pass a fake that returns {data, error}.
export interface RobotsRpcClient {
  // One RPC call. supabase-js resolves (never rejects) with data or error.
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

// The RPC names, once, so a rename in the migration has one place to follow.
export const ROBOTS_LAST_GOOD_RPC = {
  // Read: zero or one row.
  get: "robots_last_good_get",
  // Write a good read (agent key required).
  putGood: "robots_last_good_put_good",
  // Write a failed attempt (agent key required).
  markFailed: "robots_last_good_mark_failed",
} as const;

// An epoch-ms stamp as the RPC returns it: a safe integer, or null. A string, a float or
// NaN is malformed (never Date.parse'd: "-5" parses as a year).
function readStamp(value: unknown): number | null | "malformed" {
  // Absent stamp: a legitimate null.
  if (value === null) return null;
  // Only an integer number of milliseconds is a stamp.
  return typeof value === "number" && Number.isSafeInteger(value) ? value : "malformed";
}

/**
 * Turn the RPC's `data` into a LastGoodRecord, or null when nothing usable is stored.
 * Exported for tests. Never throws: a malformed row is "no copy".
 */
export function recordFromRpcData(data: unknown): LastGoodRecord | null {
  // `returns table` arrives as an array; anything else is not this RPC's answer.
  if (!Array.isArray(data)) return null;
  // Nothing stored for this origin.
  if (data.length === 0) return null;
  // A primary-key lookup cannot return two rows; if it does, trust neither.
  if (data.length !== 1) return null;
  // The single row.
  const row: unknown = data[0];
  // A row must be an object.
  if (row === null || typeof row !== "object") return null;
  // Read by name; extra columns are ignored, missing ones fail the checks below.
  const { body, fetched_at_ms, last_failed_attempt_at_ms } = row as Record<string, unknown>;
  // A body is text or nothing.
  if (body !== null && typeof body !== "string") return null;
  // Both stamps must be integers or null.
  const fetchedAtMs = readStamp(fetched_at_ms);
  // Same check for the failure stamp.
  const failedAtMs = readStamp(last_failed_attempt_at_ms);
  // One malformed stamp poisons the row.
  if (fetchedAtMs === "malformed" || failedAtMs === "malformed") return null;
  // Body and read time are both set or both null (the DB CHECK); a mismatch is malformed.
  if ((body === null) !== (fetchedAtMs === null)) return null;
  // The closed shape master-robots expects.
  return {
    // Narrowed: body and fetchedAtMs are both non-null here or both null.
    good: body !== null && fetchedAtMs !== null ? { body, fetchedAtMs } : null,
    // The failure stamp, or null.
    lastFailedAttemptAtMs: failedAtMs,
  };
}

// One RPC, with supabase-js's `{ error }` turned into a rejection.
async function callRpc(client: RobotsRpcClient, fn: string, args: Record<string, unknown>): Promise<unknown> {
  // supabase-js resolves even on failure, so the error has to be read, not caught.
  const { data, error } = await client.rpc(fn, args);
  // A failed call REJECTS, so master-robots falls back to fail-closed behaviour.
  if (error !== null) throw new Error(`${fn} failed: ${error.message}`);
  // The raw data, for the caller to shape-check.
  return data;
}

/**
 * A LastGoodStore over the policy C RPCs.
 *
 * Timestamps passed in by the gate (`atMs`) are deliberately ignored: the DB stamps
 * with its own now(), so a caller's clock cannot make a copy look fresh.
 */
export function makeLastGoodStore(client: RobotsRpcClient): LastGoodStore {
  // The three seam methods, each one RPC.
  return {
    // Read and shape-check the stored row.
    async get(robotsUrl) {
      // The raw rows.
      const data = await callRpc(client, ROBOTS_LAST_GOOD_RPC.get, { p_robots_url: robotsUrl });
      // Malformed reads as nothing stored.
      return recordFromRpcData(data);
    },
    // Persist a good read; the server stamps the time.
    async putGood(robotsUrl, body) {
      // Rejects on error so the gate knows the write did not land.
      await callRpc(client, ROBOTS_LAST_GOOD_RPC.putGood, { p_robots_url: robotsUrl, p_body: body });
    },
    // Persist a failed attempt; the server stamps the time.
    async markFailedAttempt(robotsUrl) {
      // Rejects on error, and master-robots then refuses rather than trusting the copy.
      await callRpc(client, ROBOTS_LAST_GOOD_RPC.markFailed, { p_robots_url: robotsUrl });
    },
  };
}

// The isolate's store, set once by an entry point that has a signed-in client. Module
// state on purpose: transport.ts calls checkRobots deep inside httpFetch with no client
// in reach, and threading a client through every httpFetch caller would touch every
// scout. Null = policy C off, which is exactly today's behaviour.
let isolateStore: LastGoodStore | null = null;

// Called by an entry point right after it creates its client. Callers today: jd-refetch/index.ts
// and the worker's cli/scout.ts. scout-ats does not call it (its page-fetch.ts reads the store, gets
// null, and runs without policy C).
export function setRobotsLastGoodStore(store: LastGoodStore | null): void {
  // Replaces any earlier store; null turns policy C off for this isolate.
  isolateStore = store;
}

// Read by transport.ts when it calls checkRobots.
export function getRobotsLastGoodStore(): LastGoodStore | null {
  // Whatever the entry point set, or null.
  return isolateStore;
}
