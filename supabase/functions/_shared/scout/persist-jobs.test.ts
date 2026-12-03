// Edge cases for the ONE shared job-persist loop (D5, moved here 2026-11-23).
//
// WHY THIS FILE EXISTS BESIDE worker/test/persist-jobs.test.ts: that suite is vitest and drives the loop
// through the worker's re-export. This one runs under node --test with the rest of supabase/functions, so
// the functions gate alone proves the loop's contract: a failed write group is RECORDED in `errors`
// while the other groups still write (the behaviour change of the move), raced ids are looked up, and
// the watchlist record only resets a failure streak on success.
//
// THE FAKE BEHAVES LIKE supabase-js (repo rule, CLAUDE.md §5): every answer is `{ data, error }` and
// nothing throws. A fake that threw would certify a catch path the real client never takes.

// The node:test runner, matching every other suite in supabase/functions.
import { describe, it } from "node:test";
// Strict, so a loose equality cannot hide a wrong count or a stray key.
import assert from "node:assert/strict";
// The module under test, by relative path (no package resolution, works in both runtimes).
import { persistJobBatch, watchlistPollUpdate, type PreparedJob } from "./persist-jobs.ts";
// The Workday run shape, so the workdayRun cases build the same object the scouts build.
import type { WorkdayDetailRun } from "./workday-detail.ts";

// One recorded call on the fake, so tests can assert both WHAT was sent and in WHAT order.
type Call =
  // A lookup: which columns, and which fingerprints were asked for.
  | { op: "select"; columns: string; values: readonly string[] }
  // A write: the rows sent and the conflict options (insert vs refresh is told apart by ignoreDuplicates).
  | { op: "upsert"; rows: Record<string, unknown>[]; ignoreDuplicates: boolean; onConflict: string };

// What one fake answer looks like: the supabase-js result shape, never a throw.
type Answer = { data: unknown[] | null; error: { message: string } | null };

// The knobs a test turns. Each defaults to the happy path so a case states only what it changes.
interface FakeOptions {
  // Rows the first lookup (stored sighting facts) returns.
  stored?: Record<string, unknown>[];
  // Overrides the first lookup's whole answer (an error, or `data: null`).
  storedAnswer?: Answer;
  // Rows that exist in the DB but were not in `stored` (raced in by a concurrent run).
  raced?: { id: string; fingerprint: string }[];
  // Overrides the raced lookup's answer (an error).
  racedAnswer?: Answer;
  // Decides each upsert's answer from the rows, the options and the upsert's index; default: success.
  upsert?: (rows: Record<string, unknown>[], ignoreDuplicates: boolean, index: number) => Answer;
}

// A recording fake of the jobs-table builder chain persistJobBatch uses: select().in(), upsert(), upsert().select().
function fakeClient(opts: FakeOptions = {}) {
  // Every call in order; the tests read this to prove which round trips happened.
  const calls: Call[] = [];
  // How many from() calls were made; "no DB call" is asserted on this, not on calls alone.
  let fromCount = 0;
  // How many upserts so far, so a test can fail exactly the first group.
  let upsertIndex = 0;
  // The default insert answer: postgres returns an id for every row it inserted.
  const defaultUpsert = (rows: Record<string, unknown>[], ignoreDuplicates: boolean): Answer =>
    // Refreshes are awaited bare, so their data is never read; inserts return id pairs.
    ignoreDuplicates
      // Ids derived from the fingerprint so a test can predict them.
      ? { data: rows.map((r) => ({ id: `new-${String(r.fingerprint)}`, fingerprint: r.fingerprint })), error: null }
      // A refresh answer carries no rows, like `upsert()` without `.select()`.
      : { data: null, error: null };
  // The client: only from() is structural, exactly what persistJobBatch accepts.
  const client = {
    // Every table call lands here; the loop only ever asks for "jobs".
    from(table: string) {
      // Counted so the empty-batch case can prove zero round trips.
      fromCount += 1;
      // A wrong table name would be a real bug; fail loudly rather than answer it.
      assert.equal(table, "jobs");
      // The builder slice the loop chains.
      return {
        // Both lookups go through select().in(); the columns tell them apart.
        select(columns: string) {
          // The chained filter.
          return {
            // Resolves (never throws) with the lookup's answer.
            in(_column: string, values: readonly string[]) {
              // Recorded so tests can see which fingerprints each lookup asked for.
              calls.push({ op: "select", columns, values: [...values] });
              // The stored-facts lookup selects first_seen_at; the raced lookup does not.
              if (columns.includes("first_seen_at")) {
                // An override wins, so error and null-data cases are expressible.
                return Promise.resolve(opts.storedAnswer ?? { data: opts.stored ?? [], error: null });
              }
              // The raced lookup: an override, or the raced rows filtered to what was asked for (like .in()).
              return Promise.resolve(
                // Filtering keeps the fake honest: the DB never returns a fingerprint nobody asked for.
                opts.racedAnswer ?? { data: (opts.raced ?? []).filter((r) => values.includes(r.fingerprint)), error: null },
              );
            },
          };
        },
        // Both writes go through upsert(); the refresh awaits it bare, the insert chains select().
        upsert(rows: Record<string, unknown>[], o: { onConflict: string; ignoreDuplicates: boolean }) {
          // Recorded with a copy so later in-place edits cannot rewrite history.
          calls.push({ op: "upsert", rows: rows.map((r) => ({ ...r })), ignoreDuplicates: o.ignoreDuplicates, onConflict: o.onConflict });
          // Decided once per upsert, whichever way it is awaited.
          const answer = (opts.upsert ?? defaultUpsert)(rows, o.ignoreDuplicates, upsertIndex++);
          // Thenable for the bare await, and chainable for the insert's ids.
          return {
            // The insert path: .select("id, fingerprint").
            select: (_columns: string) => Promise.resolve(answer),
            // The refresh path: `await db.from("jobs").upsert(...)`.
            then: (onFulfilled: (v: Answer) => unknown, onRejected?: (e: unknown) => unknown) =>
              // Delegates to a real promise so await semantics match supabase-js's builder.
              Promise.resolve(answer).then(onFulfilled, onRejected),
          };
        },
      };
    },
  };
  // The client plus the recorders the tests assert on.
  return { client, calls, fromCount: () => fromCount };
}

// A minimal jobs row: only the columns the loop and the blanking guard read are real.
function job(fingerprint: string, extra: Record<string, unknown> = {}): PreparedJob {
  // Every row carries a description by default, so all rows share one key-set (one upsert group).
  const row = { user_id: "u1", fingerprint, title: `SDE ${fingerprint}`, description_raw: "<p>JD</p>", first_seen_at: "FIRST", ...extra };
  // Rebuild mimics toJobInsert: it always emits first_seen_at, from the stored sighting it is given.
  return { row: row as never, rebuild: async (d: Date) => ({ ...row, first_seen_at: d.toISOString() }) as never };
}

// The scout's clock for every case unless a case is about the clock.
const NOW = new Date("2026-11-23T10:00:00.000Z");

// Only the upserts, in order, so assertions do not have to skip lookups by hand.
const upserts = (calls: Call[]) => calls.filter((c): c is Extract<Call, { op: "upsert" }> => c.op === "upsert");
// Only the lookups, in order.
const selects = (calls: Call[]) => calls.filter((c): c is Extract<Call, { op: "select" }> => c.op === "select");

describe("persistJobBatch: empty and failed lookup", () => {
  it("an empty batch makes no DB call and returns empty results", async () => {
    // A fresh fake, so any call at all is visible.
    const fake = fakeClient();
    // Zero rows: the common "board had nothing" path.
    const result = await persistJobBatch(fake.client, [], NOW);
    // No from() at all: an empty .in() list is a pointless round trip.
    assert.equal(fake.fromCount(), 0);
    // Nothing resolved and nothing failed.
    assert.equal(result.idByFingerprint.size, 0);
    // An empty batch is not a failure; the board must still count as healthy.
    assert.deepEqual(result.errors, []);
  });

  it("a failed stored lookup stops before any write and reports one error", async () => {
    // The lookup answers an error, the way supabase-js reports a network drop (no throw).
    const fake = fakeClient({ storedAnswer: { data: null, error: { message: "fetch failed" } } });
    // Two rows that would otherwise be inserted.
    const result = await persistJobBatch(fake.client, [job("a"), job("b")], NOW);
    // Writing without knowing what exists would treat every job as new and rewrite first_seen_at.
    assert.equal(upserts(fake.calls).length, 0);
    // Exactly the lookup error, prefixed so the log says which step failed.
    assert.deepEqual(result.errors, ["look up stored jobs: fetch failed"]);
    // No id is invented for an unread state.
    assert.equal(result.idByFingerprint.size, 0);
  });

  it("a lookup answering data:null with no error treats every row as new", async () => {
    // supabase-js can answer null data without an error; `?? []` must read that as "nothing stored".
    const fake = fakeClient({ storedAnswer: { data: null, error: null } });
    // One row.
    const result = await persistJobBatch(fake.client, [job("a")], NOW);
    // It took the insert path (ignoreDuplicates true), not the refresh path.
    assert.deepEqual(upserts(fake.calls).map((u) => u.ignoreDuplicates), [true]);
    // And resolved its id from the insert answer.
    assert.equal(result.idByFingerprint.get("a"), "new-a");
  });
});

describe("persistJobBatch: insert, refresh and raced ids", () => {
  it("new rows are insert-only on user_id,fingerprint and resolve ids without a raced lookup", async () => {
    // Nothing stored, so both rows are new.
    const fake = fakeClient();
    // Two new rows with one key-set.
    const result = await persistJobBatch(fake.client, [job("a"), job("b")], NOW);
    // One write: same key-set means one group.
    const [insert] = upserts(fake.calls);
    // ignoreDuplicates true: a row a concurrent run created keeps its first sighting.
    assert.equal(insert.ignoreDuplicates, true);
    // The conflict target the unique index enforces.
    assert.equal(insert.onConflict, "user_id,fingerprint");
    // Both rows in that one request.
    assert.deepEqual(insert.rows.map((r) => r.fingerprint), ["a", "b"]);
    // Only the stored lookup ran: every id came back from the insert, so nothing raced.
    assert.equal(selects(fake.calls).length, 1);
    // Ids from the insert answer.
    assert.deepEqual([...result.idByFingerprint], [["a", "new-a"], ["b", "new-b"]]);
    // A clean run.
    assert.deepEqual(result.errors, []);
  });

  it("an existing row is refreshed without first_seen_at, seen_count +1, last_seen_at = now", async () => {
    // The stored sighting facts for "old".
    const fake = fakeClient({ stored: [{ id: "id-old", fingerprint: "old", first_seen_at: "2026-10-01T00:00:00.000Z", seen_count: 4 }] });
    // One re-sighted row.
    const result = await persistJobBatch(fake.client, [job("old")], NOW);
    // No insert for a known fingerprint; one refresh.
    const writes = upserts(fake.calls);
    // ignoreDuplicates false: refreshing the stored row is the point of this write.
    assert.deepEqual(writes.map((u) => u.ignoreDuplicates), [false]);
    // The one refreshed row.
    const [row] = writes[0].rows;
    // Write-once: first_seen_at must never reach DO UPDATE, or history is rewritten every poll.
    assert.equal("first_seen_at" in row, false);
    // Counted against the STORED count, not reset.
    assert.equal(row.seen_count, 5);
    // Stamped with the injected clock.
    assert.equal(row.last_seen_at, NOW.toISOString());
    // The id comes from the lookup even though the refresh returns none.
    assert.equal(result.idByFingerprint.get("old"), "id-old");
    // No raced lookup: the stored id already resolved it.
    assert.equal(selects(fake.calls).length, 1);
  });

  it("rebuild receives the STORED first sighting, so derived fields stay stable", async () => {
    // Captures what rebuild was handed.
    let seen: Date | undefined;
    // A row whose rebuild records its argument.
    const prepared: PreparedJob = { ...job("old"), rebuild: async (d: Date) => { seen = d; return job("old").row as never; } };
    // Stored first sighting differs from now, so a wrong argument is visible.
    const fake = fakeClient({ stored: [{ id: "id-old", fingerprint: "old", first_seen_at: "2026-10-01T00:00:00.000Z", seen_count: 1 }] });
    // Runs the refresh path.
    await persistJobBatch(fake.client, [prepared], NOW);
    // The stored date, not NOW: posted_at derives from it.
    assert.equal(seen?.toISOString(), "2026-10-01T00:00:00.000Z");
  });

  it("a row the insert ignored (raced in) is resolved by the raced lookup, asking only for it", async () => {
    // The insert returns only "a": "b" was inserted by a concurrent run, so DO NOTHING skipped it.
    const fake = fakeClient({
      // Mimics ON CONFLICT DO NOTHING: ignored rows are absent from the returned ids.
      upsert: (rows) => ({ data: rows.filter((r) => r.fingerprint === "a").map((r) => ({ id: "new-a", fingerprint: r.fingerprint })), error: null }),
      // The racer's row, present in the DB.
      raced: [{ id: "racer-b", fingerprint: "b" }],
    });
    // Both rows looked new at lookup time.
    const result = await persistJobBatch(fake.client, [job("a"), job("b")], NOW);
    // The second lookup asked only for the unresolved fingerprint.
    assert.deepEqual(selects(fake.calls)[1], { op: "select", columns: "id, fingerprint", values: ["b"] });
    // Without this id the applications insert would silently drop "b".
    assert.equal(result.idByFingerprint.get("b"), "racer-b");
    // A race is not a failure.
    assert.deepEqual(result.errors, []);
  });

  it("an insert answering data:null with no error falls back to the raced lookup", async () => {
    // Null data, no error: the loop must not treat that as "ids resolved".
    const fake = fakeClient({ upsert: () => ({ data: null, error: null }), raced: [{ id: "db-a", fingerprint: "a" }] });
    // One new row.
    const result = await persistJobBatch(fake.client, [job("a")], NOW);
    // Resolved by the fallback lookup instead.
    assert.equal(result.idByFingerprint.get("a"), "db-a");
  });

  it("a failed raced lookup is an error, and the row stays unresolved", async () => {
    // The insert returns no ids, and the fallback lookup fails.
    const fake = fakeClient({ upsert: () => ({ data: [], error: null }), racedAnswer: { data: null, error: { message: "timeout" } } });
    // One new row.
    const result = await persistJobBatch(fake.client, [job("a")], NOW);
    // Unresolved ids would silently drop applications, so the board must count as failed.
    assert.deepEqual(result.errors, ["look up raced jobs: timeout"]);
    // No id invented.
    assert.equal(result.idByFingerprint.has("a"), false);
  });
});

describe("persistJobBatch: a failed write group does not abandon the others", () => {
  it("an { error } on the FIRST insert group still writes the second group and the refresh, and lists the error", async () => {
    // Two key-sets: "thin" has a null description (the guard strips it), "rich" carries one. Two insert groups.
    const batch = [job("thin", { description_raw: null }), job("rich"), job("old")];
    // "old" exists, so a refresh follows the inserts.
    const fake = fakeClient({
      // Stored facts for the refresh row only.
      stored: [{ id: "id-old", fingerprint: "old", first_seen_at: "2026-10-01T00:00:00.000Z", seen_count: 1 }],
      // Upsert #0 (the first insert group) fails like a postgrest error; every other upsert succeeds.
      upsert: (rows, ignoreDuplicates, index) =>
        // The first group answers an error, never a throw.
        index === 0
          ? { data: null, error: { message: "duplicate key" } }
          // Inserts return ids; the refresh returns none.
          : { data: ignoreDuplicates ? rows.map((r) => ({ id: `new-${String(r.fingerprint)}`, fingerprint: r.fingerprint })) : null, error: null },
    });
    // Runs the whole batch.
    const result = await persistJobBatch(fake.client, batch, NOW);
    // All three writes happened: insert group 1 (failed), insert group 2, refresh.
    assert.deepEqual(upserts(fake.calls).map((u) => [u.ignoreDuplicates, u.rows.map((r) => r.fingerprint)]), [
      // The failed group: the thin row, first in batch order.
      [true, ["thin"]],
      // Still written after the failure: the behaviour change of the D5 move.
      [true, ["rich"]],
      // The refresh still ran too.
      [false, ["old"]],
    ]);
    // The failure is reported, so the caller marks the board failed.
    assert.deepEqual(result.errors, ["insert jobs: duplicate key"]);
    // The failed row has NO id: the raced lookup asked for it and the DB does not have it.
    assert.equal(result.idByFingerprint.has("thin"), false);
    // The raced lookup did try the failed row, and only it.
    assert.deepEqual(selects(fake.calls)[1].values, ["thin"]);
    // The second group and the refreshed row both resolved.
    assert.equal(result.idByFingerprint.get("rich"), "new-rich");
    // Seeded from the lookup.
    assert.equal(result.idByFingerprint.get("old"), "id-old");
  });

  it("the blanking guard strips a null description from the payload instead of sending it", async () => {
    // A thin re-poll of a stored row: a sent null would overwrite the stored JD.
    const fake = fakeClient({ stored: [{ id: "id-old", fingerprint: "old", first_seen_at: "2026-10-01T00:00:00.000Z", seen_count: 1 }] });
    // The row's description is null.
    await persistJobBatch(fake.client, [job("old", { description_raw: null })], NOW);
    // The key is absent, so DO UPDATE leaves the stored value alone.
    assert.equal("description_raw" in upserts(fake.calls)[0].rows[0], false);
  });

  it("a failed refresh is recorded, and the row keeps its stored id", async () => {
    // The refresh (the only upsert here) fails.
    const fake = fakeClient({
      // One stored row.
      stored: [{ id: "id-old", fingerprint: "old", first_seen_at: "2026-10-01T00:00:00.000Z", seen_count: 1 }],
      // The refresh answers an error.
      upsert: () => ({ data: null, error: { message: "statement timeout" } }),
    });
    // One re-sighted row.
    const result = await persistJobBatch(fake.client, [job("old")], NOW);
    // Reported with its step name.
    assert.deepEqual(result.errors, ["refresh jobs: statement timeout"]);
    // The id came from the lookup, so the applications insert can still use it.
    assert.equal(result.idByFingerprint.get("old"), "id-old");
  });
});

describe("persistJobBatch: duplicate fingerprints (caller's dedupe precondition broken)", () => {
  it("duplicates are not deduped here: a DO UPDATE failure comes back in errors, not as a throw", async () => {
    // Two copies of one stored fingerprint: the loop assumes the caller deduped, and does not.
    const fake = fakeClient({
      // One stored row behind both copies.
      stored: [{ id: "id-dup", fingerprint: "dup", first_seen_at: "2026-10-01T00:00:00.000Z", seen_count: 2 }],
      // Postgres refuses ON CONFLICT DO UPDATE touching one row twice; the fake mirrors that as an { error }.
      upsert: (rows, ignoreDuplicates) =>
        // Only the update path refuses repeats; DO NOTHING tolerates them.
        !ignoreDuplicates && new Set(rows.map((r) => r.fingerprint)).size < rows.length
          ? { data: null, error: { message: "ON CONFLICT DO UPDATE command cannot affect row a second time" } }
          // Anything else succeeds.
          : { data: null, error: null },
    });
    // The broken precondition.
    const result = await persistJobBatch(fake.client, [job("dup"), job("dup")], NOW);
    // Both copies were sent in one refresh group, each counted from the stored value (not +2).
    assert.deepEqual(upserts(fake.calls)[0].rows.map((r) => r.seen_count), [3, 3]);
    // Surfaces as a recorded error, so the board is marked failed rather than crashing the scout.
    assert.deepEqual(result.errors, ["refresh jobs: ON CONFLICT DO UPDATE command cannot affect row a second time"]);
    // The stored id still resolves.
    assert.equal(result.idByFingerprint.get("dup"), "id-dup");
  });

  it("two new copies of one fingerprint go out in one insert group and map to one id", async () => {
    // Nothing stored: both copies take the insert path.
    const fake = fakeClient();
    // The broken precondition on the insert side.
    const result = await persistJobBatch(fake.client, [job("dup"), job("dup")], NOW);
    // Both copies sent: the loop does not dedupe (DO NOTHING tolerates the repeat in postgres).
    assert.equal(upserts(fake.calls)[0].rows.length, 2);
    // One map entry, since the map is keyed by fingerprint.
    assert.equal(result.idByFingerprint.size, 1);
  });
});

describe("persistJobBatch: the now boundary", () => {
  it("last_seen_at is now.toISOString() exactly, even at the epoch", async () => {
    // The epoch is the smallest valid clock and a classic falsy-0 trap.
    const epoch = new Date(0);
    // One stored row, so the refresh stamps last_seen_at.
    const fake = fakeClient({ stored: [{ id: "id-old", fingerprint: "old", first_seen_at: "1970-01-01T00:00:00.000Z", seen_count: 0 }] });
    // Runs the refresh with the epoch clock.
    await persistJobBatch(fake.client, [job("old")], epoch);
    // Not skipped or defaulted because getTime() is 0.
    assert.equal(upserts(fake.calls)[0].rows[0].last_seen_at, "1970-01-01T00:00:00.000Z");
    // seen_count 0 + 1 = 1, not NaN or a reset.
    assert.equal(upserts(fake.calls)[0].rows[0].seen_count, 1);
  });

  it("an invalid clock is never read on an insert-only batch", async () => {
    // A NaN date: toISOString would throw RangeError if the insert path touched it.
    const bad = new Date(Number.NaN);
    // Nothing stored, so only the insert path runs.
    const fake = fakeClient();
    // Must resolve normally: now is used only for refreshes.
    const result = await persistJobBatch(fake.client, [job("a")], bad);
    // The insert still resolved its id.
    assert.equal(result.idByFingerprint.get("a"), "new-a");
  });

  it("an invalid clock on a refresh rejects with RangeError (the caller's clock is trusted, not checked)", async () => {
    // A NaN date reaching the refresh stamp.
    const bad = new Date(Number.NaN);
    // One stored row, so the refresh path runs.
    const fake = fakeClient({ stored: [{ id: "id-old", fingerprint: "old", first_seen_at: "2026-10-01T00:00:00.000Z", seen_count: 1 }] });
    // Documents the current contract: a programmer-error clock throws instead of writing "Invalid Date".
    await assert.rejects(persistJobBatch(fake.client, [job("old")], bad), RangeError);
  });
});

describe("persistJobBatch: workdayRun", () => {
  // A Workday posting URL in the shape workdayDetailUrl accepts (the workday-detail.test.ts fixture).
  const WD_URL = "https://mastercard.wd1.myworkdayjobs.com/CorporateCareers/job/Pune-India/SDE_R-1";
  // A run whose GET answers one detail body and counts its calls.
  function run(): WorkdayDetailRun & { gets: string[] } {
    // URLs requested, so tests can count reads.
    const gets: string[] = [];
    // The same deps object a scout builds, with a fake GET and no real pause.
    return {
      // The recorder.
      gets,
      // Answers a jobPostingInfo body, the shape parseWorkdayDescription reads.
      get: async (url: string) => {
        // Recorded before answering.
        gets.push(url);
        // A real Response so readDetail's res.ok / res.text() path runs.
        return new Response(JSON.stringify({ jobPostingInfo: { title: "SDE", jobDescription: "<p>Detail JD</p>" } }), { status: 200 });
      },
      // Every title is worth reading here; the gate itself is tested in workday-detail.test.ts.
      worthReading: () => true,
      // Plenty of budget, so the deadline never blocks the read.
      deadline: { remainingMs: () => 600_000 } as never,
      // No real sleep in tests.
      pause: async () => {},
      // One read allowed.
      left: 1,
      // Counters start at zero, as newWorkdayDetailRun makes them.
      fetched: 0,
      // Reads that produced text.
      filled: 0,
      // Reads skipped by cap or deadline.
      skipped: 0,
    };
  }

  it("workdayRun undefined: a blank Workday row is inserted blank, no read", async () => {
    // A new Workday row with no description.
    const fake = fakeClient();
    // No run passed, as an unscreened run does.
    await persistJobBatch(fake.client, [job("wd", { ats_provider: "workday", apply_url: WD_URL, description_raw: null })], NOW);
    // The guard stripped the null; nothing filled it in.
    assert.equal("description_raw" in upserts(fake.calls)[0].rows[0], false);
  });

  it("workdayRun set: only the NEW Workday row is read, and its description is in the insert payload", async () => {
    // The run, with a GET recorder.
    const r = run();
    // "wd-old" is stored, so it must never be read again.
    const fake = fakeClient({ stored: [{ id: "id-wd-old", fingerprint: "wd-old", first_seen_at: "2026-10-01T00:00:00.000Z", seen_count: 1 }] });
    // One new and one re-sighted Workday row, both blank.
    const wd = { ats_provider: "workday", apply_url: WD_URL, description_raw: null };
    // Runs with the detail reads on.
    await persistJobBatch(fake.client, [job("wd-old", wd), job("wd-new", wd)], NOW, r);
    // One read: the new row only, read after the stored lookup.
    assert.equal(r.gets.length, 1);
    // The insert carries the fetched text, so it is stored with the row.
    const insert = upserts(fake.calls).find((u) => u.ignoreDuplicates);
    // The detail body's description, as parseWorkdayDescription renders it (HTML reduced to text).
    assert.equal(insert?.rows[0].description_raw, "Detail JD");
  });
});

describe("watchlistPollUpdate", () => {
  // The run clock for the board stamps.
  const AT = new Date("2026-11-23T10:00:00.000Z");

  it("success with zero jobs writes exactly the five success fields, with count 0", () => {
    // A board polled before, with a failure streak.
    const update = watchlistPollUpdate({ poll_count: 3, first_polled_at: "2026-10-01T00:00:00.000Z", consecutive_failures: 2 }, [], 0, AT);
    // Exactly five keys, so no stray field can ride along into the watchlist update.
    assert.deepEqual(Object.keys(update).sort(), ["consecutive_failures", "first_polled_at", "last_poll_job_count", "last_polled_at", "poll_count"]);
    // The full shape: +1 poll, first sighting kept, stamp = now, count 0 (an emptied board), streak reset.
    assert.deepEqual(update, {
      // One more completed poll.
      poll_count: 4,
      // Set once; a later poll never moves it.
      first_polled_at: "2026-10-01T00:00:00.000Z",
      // The rotation stamp.
      last_polled_at: AT.toISOString(),
      // 0 is a real count, not "missing": the emptied-board baseline.
      last_poll_job_count: 0,
      // Only success resets the streak.
      consecutive_failures: 0,
    });
  });

  it("success with n>0 jobs records n, and a first poll sets first_polled_at to now", () => {
    // A never-polled board: null first_polled_at, and a null poll_count from an old row.
    const update = watchlistPollUpdate({ poll_count: null as never, first_polled_at: null, consecutive_failures: 0 }, [], 17, AT);
    // n postings listed.
    assert.equal(update.last_poll_job_count, 17);
    // Armed on the first successful poll.
    assert.equal(update.first_polled_at, AT.toISOString());
    // A null count starts at 0, so the first poll is 1, not NaN.
    assert.equal(update.poll_count, 1);
  });

  it("job-write errors mark the board failed and write NO success field", () => {
    // Same board, but its job writes failed.
    const update = watchlistPollUpdate({ poll_count: 3, first_polled_at: null, consecutive_failures: 2 }, ["insert jobs: boom"], 5, AT);
    // Only the failure mark: a failed board must not look healthy or arm the cold-start guard.
    assert.deepEqual(update, { consecutive_failures: 3, last_polled_at: AT.toISOString() });
  });
});
