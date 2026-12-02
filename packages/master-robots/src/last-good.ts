// POLICY C: THE PERSISTENT LAST-GOOD robots.txt.
//
// Teja's ruling (S16, 2026-11-24): "Keep the last good robots.txt per host for 7 days
// and obey it; a host never read gets one slow retry per day."
//
// WHY IT EXISTS. Workday hosts answer robots.txt with a Cloudflare 429 and no
// Retry-After. fetch.ts reads that as `indeterminate`, the gate refuses, and the board
// read and JD fetch are deferred forever: 58 of 64 Workday boards were deferred in one
// run. Reads DO succeed sometimes (Deno got 5/5 robots 200s where Node got 0/6), so a
// store that keeps one good read lets it serve a week instead of an hour.
//
// WHAT IT MUST NEVER DO. Widen what we may fetch beyond what the host last said. So:
//   - the stored copy is used only when the live read gave NO answer (indeterminate or
//     rate-limited). A 404, 401/403 or soft-200 is the host speaking, and it wins;
//   - a stored body is re-run through the same shape check as a live one, so a planted
//     or corrupted HTML body can never become a ruleset;
//   - a store that errors makes the gate behave as if no store were passed, which is
//     today's fail-closed behaviour, never an allow.
//
// THE STORE IS A SEAM, NOT AN IMPORT. This package stays dependency-free (see
// package.json "// dependencies"); the Supabase-backed implementation lives in
// supabase/functions/_shared/robots/last-good-store.ts.

// How long a stored good copy may still be obeyed after the live read fails. Teja's
// ruling: 7 days. Past this the copy is treated as absent and the gate refuses as an
// unknown, exactly as it did before policy C.
export const LAST_GOOD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// How long a stored good copy is used WITHOUT any network request. One day: a host's
// policy is re-read at most daily, which is the "slow" in the ruling, and still picks
// up a policy change within a day.
export const LAST_GOOD_FRESH_MS = 24 * 60 * 60 * 1000;

// After a failed robots.txt read, how long before the next one. Teja's ruling: "one
// slow retry per day". Without it every isolate would re-ask a host that rate-limits
// us, which is the traffic that earned the 429 in the first place.
export const FAILED_ATTEMPT_BACKOFF_MS = 24 * 60 * 60 * 1000;

// The largest body we persist. RFC 9309 §2.5 lets a parser stop at 500 KiB, so a
// longer file may be read differently by the host's own tooling; storing it would keep
// a week-long copy of something we cannot claim to read the way the host meant.
// Equals the DB CHECK in migration 20261124170000 (octet_length(body) <= 512000).
export const LAST_GOOD_MAX_BODY_BYTES = 500 * 1024;

// How far in the future a stored timestamp may sit before it is called malformed. The
// DB stamps with the server clock and the gate reads with the caller's; a few minutes
// of skew is normal. Anything further would make a copy "fresh" forever.
export const LAST_GOOD_CLOCK_SKEW_MS = 5 * 60 * 1000;

// The last good read of one host. Both fields or neither: a body with no time cannot be
// aged, and a time with no body has nothing to obey.
export interface LastGoodCopy {
  // The RAW robots.txt body exactly as the host served it. Raw, not parsed, so the
  // stored copy goes through the same shape check and parser as a live read.
  readonly body: string;
  // When it was read, epoch ms.
  readonly fetchedAtMs: number;
}

// What the store holds for one robots URL. A CLOSED SHAPE rather than nullable
// body/fetchedAt fields side by side, so "a time with no body" cannot be expressed.
export interface LastGoodRecord {
  // The last good copy, or null when the host was never read successfully.
  readonly good: LastGoodCopy | null;
  // When the last read FAILED (indeterminate or rate-limited), epoch ms, or null.
  readonly lastFailedAttemptAtMs: number | null;
}

// The persistence seam. Async because the real one is a database round trip.
export interface LastGoodStore {
  // The record for one robots URL, or null when nothing is stored.
  get(robotsUrl: string): Promise<LastGoodRecord | null>;
  // Store a body that just passed the shape check, read at `atMs`.
  putGood(robotsUrl: string, body: string, atMs: number): Promise<void>;
  // Record that a read failed at `atMs`, keeping any good copy.
  markFailedAttempt(robotsUrl: string, atMs: number): Promise<void>;
}

// The byte length the DB CHECK measures (octet_length), not UTF-16 code units.
export function bodyBytes(body: string): number {
  // TextEncoder exists in Node 24, Deno 2 and browsers, so no import.
  return new TextEncoder().encode(body).length;
}

// Whether a timestamp read back from a store can be aged at all. A NaN, an Infinity or
// a time well in the future is malformed: each would otherwise compare as "recent"
// or "old" by accident, and either accident changes a verdict.
export function isUsableStamp(atMs: unknown, nowMs: number): atMs is number {
  // A finite number, not too far ahead of our clock.
  return typeof atMs === 'number' && Number.isFinite(atMs) && atMs <= nowMs + LAST_GOOD_CLOCK_SKEW_MS;
}
