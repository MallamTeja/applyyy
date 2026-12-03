// Job persistence for BOTH ATS scouts: look up -> insert-new -> refresh-existing -> raced-id lookup.
//
// WHY THIS EXISTS. The loop was written twice: worker/src/scout/persist-jobs.ts (cron scout, CLI) and
// inline in scout-ats/index.ts (the web Scan button). Same algorithm, two hand-written copies, so any
// fix had to land twice or the scouts drifted (D5, docs/audit/2026-11-18-discovery-channels.md). Moved
// here on 2026-11-23 from the worker copy, which was the tested one; the worker re-exports it and the
// edge function calls it, so there is one loop to fix.
//
// The history the loop encodes (kept from the worker header): the fingerprint is company+title+location,
// NOT the posting id, so two live postings can share one. One `upsert ... ON CONFLICT DO UPDATE` per
// batch failed whole ("cannot affect row a second time") and also rewrote first_seen_at on every poll and
// never moved seen_count. Hence: callers dedupe first, new rows are insert-only, existing rows are
// refreshed against their STORED first sighting.

// THE CLIENT IS TAKEN STRUCTURALLY, not as a `SupabaseClient` (the _shared/screen/supabase-queries.ts
// rule): the callers are two runtimes (the worker's npm supabase-js 2.50, the edge's jsr 2.58), and the
// worker's tsc cannot even resolve the bare name from a file under supabase/functions. The port below is
// all this loop uses.
// The jobs row shape, through the functions' contract re-export so Deno never resolves a package path.
import type { JobInsert } from "../contracts/shared-types.ts";
// The blanking guard: an omitted field must never overwrite a stored one. One guard for every scout path.
import { planJobUpsertGroups } from "../screen/upsert-plan.ts";
// The Workday detail read: new title-passing Workday rows get the description the list endpoint never carries.
import { fillWorkdayDescriptions, type WorkdayDetailRun } from "./workday-detail.ts";
// The failed-poll update every scout path writes; shared so a job-write failure and a refused board can
// never mark a board two different ways.
import { failureMark } from "../ats/registry.ts";

// A refresh payload: a job row with write-once first_seen_at gone and the sighting counters set.
// Named so the refresh path's type says what it writes, instead of hiding it behind a cast.
export type JobRefresh = JobInsert & { seen_count: number; last_seen_at: string };

// A posting paired with how to rebuild its row against a STORED first sighting.
// Exported because each scout builds these (from its own posting type) and the tests build fakes.
export interface PreparedJob {
  // The row as built for a first sighting (first_seen_at = now).
  // Needed as-is for dedupe, screening and the insert path.
  row: JobInsert;
  // Rebuilds the row with the stored first_seen_at so derived posted_at stays stable.
  // A function, not a second row, because the rebuilt row depends on a stored value known only after the lookup.
  rebuild: (firstSeenAt: Date) => Promise<JobInsert & { first_seen_at?: string }>;
}

// What one persist call learned; the caller owns logging and the board's failure handling.
// Returned as a value so each scout decides how loudly a failure is reported (the CLI logs and marks
// the board; scout-ats throws into its per-board catch).
export interface PersistResult {
  // fingerprint -> job id, for the applications insert.
  // The applications insert needs job ids and the upsert response omits ignored rows.
  idByFingerprint: Map<string, string>;
  // Write failures as messages; non-empty means the board must count as failed.
  // Strings, not throws, so one bad group does not abandon the other groups' writes.
  errors: string[];
}

// What a postgrest read answers: rows or an error, never a throw (supabase-js returns `{ error }`).
type Answer<T> = { data: T[] | null; error: { message: string } | null };
// The stored sighting facts the lookup selects.
type StoredRow = { id: string; fingerprint: string; first_seen_at: string; seen_count: number };
// The id pair the insert and the raced lookup select.
type IdRow = { id: string; fingerprint: string };
// The slice of the query builder this loop chains: select().in(), and upsert() optionally followed by select().
interface JobsTablePort {
  // The two lookups: stored facts, then raced ids.
  select(columns: string): { in(column: string, values: readonly string[]): PromiseLike<Answer<StoredRow & IdRow>> };
  // Awaited bare for the refresh; chained to select() for the insert's ids.
  upsert(rows: readonly unknown[], options: { onConflict: string; ignoreDuplicates: boolean }): PromiseLike<Answer<never>> & {
    // The insert's returned ids.
    select(columns: string): PromiseLike<Answer<IdRow>>;
  };
}

// Writes one batch. Rows are assumed already deduped to one per fingerprint (the caller's rule).
// Takes the client as a parameter so it can be faked.
export async function persistJobBatch(
  // Anything with a `from()`: a bare shape matches both supabase-js versions without TS2589 overflow.
  client: { from(table: string): unknown },
  batch: readonly PreparedJob[],
  now: Date,
  // The scout run's Workday detail reads; absent means none (an unscreened run has no title gate).
  workdayRun?: WorkdayDetailRun,
): Promise<PersistResult> {
  // ONE CAST HERE so neither scout needs one. What it costs: no compile-time proof the real builder fits
  // the port. What replaces it: worker/test/persist-jobs.test.ts fakes written to this same chain.
  const db = client as { from(table: "jobs"): JobsTablePort };
  // Result accumulators, returned even on failure so the caller can still log.
  const idByFingerprint = new Map<string, string>();
  // Collected per write so a caller sees every failed step, not only the first.
  const errors: string[] = [];
  // Nothing to write; an empty .in() list is a pointless round trip.
  if (batch.length === 0) return { idByFingerprint, errors };

  // WHICH FINGERPRINTS EXIST, read before writing so first_seen_at is write-once.
  // A single lookup per batch keeps the cost at one round trip however many rows exist.
  const { data: stored, error: storedErr } = await db
    // The jobs table, RLS-bound to the signed-in user.
    .from("jobs")
    // Only the sighting facts the split and the refresh need.
    .select("id, fingerprint, first_seen_at, seen_count")
    // This batch's fingerprints only.
    .in("fingerprint", batch.map((j) => j.row.fingerprint));
  // An unreadable lookup would make every job look new and rewrite history; stop here.
  if (storedErr) return { idByFingerprint, errors: [`look up stored jobs: ${storedErr.message}`] };
  // fingerprint -> stored sighting facts.
  // A Map gives O(1) membership tests for the insert/refresh split below.
  const storedByFingerprint = new Map(
    // Typed by the port; the select above names exactly these columns.
    (stored ?? []).map((r) => [r.fingerprint, r] as const),
  );
  // Existing rows already have their id.
  // Seeded first so existing jobs resolve to ids even if no write happens.
  for (const r of storedByFingerprint.values()) idByFingerprint.set(r.fingerprint, r.id);

  // NEW fingerprints: insert-only, so a row a concurrent run just created is left alone.
  // Only genuinely new fingerprints may take the insert path, or first_seen_at would be rewritten.
  const fresh = batch.filter((j) => !storedByFingerprint.has(j.row.fingerprint)).map((j) => j.row);
  // NEW Workday rows get their description here, after the stored lookup (a re-sighted posting is
  // never re-read) and before the insert, so the text is stored. In place: both scouts screen
  // these same row objects after this call returns.
  if (workdayRun !== undefined) await fillWorkdayDescriptions(fresh, workdayRun);
  // One request per key-set, as the blanking guard requires.
  // Per group, because the guard can split a batch by key-set.
  for (const group of planJobUpsertGroups(fresh)) {
    // Chained select asks Postgres for the ids the applications insert needs.
    const { data, error } = await db
      // The same table as the lookup.
      .from("jobs")
      // ignoreDuplicates: a row raced in by a concurrent run keeps its first sighting.
      .upsert(group, { onConflict: "user_id,fingerprint", ignoreDuplicates: true })
      // Ids for the rows this insert actually created.
      .select("id, fingerprint");
    // Recorded, not thrown: the other groups and the id fallback should still run.
    if (error) errors.push(`insert jobs: ${error.message}`);
    // Only rows actually inserted come back.
    else for (const j of data ?? []) idByFingerprint.set(j.fingerprint, j.id);
  }

  // EXISTING fingerprints: refresh only. first_seen_at is stripped so DO UPDATE cannot touch it.
  // Collected first so the guard sees every refresh row and can group them.
  const refreshed: JobRefresh[] = [];
  // Walks the whole batch; the stored map decides which rows belong here.
  for (const j of batch) {
    // Absent means the row is new and was handled above.
    const s = storedByFingerprint.get(j.row.fingerprint);
    // Skipping here keeps new rows out of the refresh payload.
    if (s === undefined) continue;
    // Rebuilt against the stored first sighting so posted_at and source_refs stay stable.
    // Typed destructure: first_seen_at is named only to be discarded, so it can never reach DO UPDATE.
    const { first_seen_at: _dropped, ...rest } = await j.rebuild(new Date(s.first_seen_at));
    // ponytail: read-then-write increment; two concurrent polls of one board can lose a count.
    // Ceiling: concurrent polls undercount. Upgrade: an atomic RPC doing `seen_count = seen_count + 1`; none exists yet.
    refreshed.push({ ...rest, seen_count: s.seen_count + 1, last_seen_at: now.toISOString() });
  }
  // Same guard as inserts, so a thin re-poll cannot blank a stored description.
  for (const group of planJobUpsertGroups(refreshed)) {
    // ignoreDuplicates false is deliberate: refreshing an existing row is the point of this write.
    const { error } = await db.from("jobs").upsert(group, { onConflict: "user_id,fingerprint", ignoreDuplicates: false });
    // A failed refresh makes the board failed, same as a failed insert.
    if (error) errors.push(`refresh jobs: ${error.message}`);
  }

  // Fallback for rows a concurrent run inserted between our lookup and our insert.
  // Anything still unresolved was raced or ignored, and needs its id looked up.
  const missing = batch.map((j) => j.row.fingerprint).filter((f) => !idByFingerprint.has(f));
  // Skips the query in the common case where nothing raced.
  if (missing.length > 0) {
    // Selects only the two columns the caller consumes.
    const { data, error } = await db.from("jobs").select("id, fingerprint").in("fingerprint", missing);
    // Unresolved ids would silently drop applications, so this counts as a failure.
    if (error) errors.push(`look up raced jobs: ${error.message}`);
    // Resolved ids join the map the applications insert reads.
    else for (const j of data ?? []) idByFingerprint.set(j.fingerprint, j.id);
  }
  // Always returns both parts so a partial failure still yields usable ids.
  return { idByFingerprint, errors };
}

// The company_watchlist update for a finished poll. Pure so "a board whose job writes failed is not
// marked healthy" is testable without running either scout. Moved here with the loop (D5, 2026-11-23):
// scout-ats wrote the same five success fields inline, a second copy of the one rule that resets
// consecutive_failures. Takes the board's counters rather than the whole row so the contract is explicit.
export function watchlistPollUpdate(
  // The counters this update derives from; both scouts' watchlist rows carry them.
  board: { poll_count: number; first_polled_at: string | null; consecutive_failures: number },
  // The persist loop's errors for this board; non-empty means the board failed.
  jobWriteErrors: readonly string[],
  // Postings the board listed, the baseline the emptied-board rule compares against next time.
  postingCount: number,
  // The poll's clock, injected so the stamps are assertable.
  now: Date,
): Record<string, unknown> {
  // Failure: count it and move the board back in the rotation, but write NO success field.
  // The shared failed-poll update, so this cannot drift from the scouts' refusal marks.
  if (jobWriteErrors.length > 0) return failureMark(board, now);
  // Success: the only path allowed to reset consecutive_failures.
  return {
    // One more completed poll; a null count from an old row starts at 0.
    poll_count: (board.poll_count || 0) + 1,
    // Set once, on the first successful poll; it arms and then disarms the cold-start guard.
    first_polled_at: board.first_polled_at || now.toISOString(),
    // Moves the board to the back of the last_polled_at rotation.
    last_polled_at: now.toISOString(),
    // The emptied-board baseline (registry boardRefusal).
    last_poll_job_count: postingCount,
    // A healthy poll ends any failure streak (and the worker's 24 h rest).
    consecutive_failures: 0,
  };
}
