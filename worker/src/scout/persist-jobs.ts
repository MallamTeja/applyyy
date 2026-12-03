// Job persistence for the scheduled scout: dedupe -> insert-new -> refresh-existing.
//
// WHY THIS EXISTS. cli/scout.ts used one `upsert ... ON CONFLICT DO UPDATE` per batch.
// The fingerprint is company+title+location, NOT the posting id, so two live postings can
// share one (10 pairs on Stripe's board alone). Postgres rejects the WHOLE statement when
// one batch holds the same conflict key twice ("cannot affect row a second time"), which
// failed 4 of the last 5 scheduled runs. The same DO UPDATE also overwrote first_seen_at
// on every poll and never moved seen_count. Mirrors the edge twin (scout-ats/index.ts).

// Type only: the real client is injected, so tests pass a fake and no network is touched.
// The client is only used for its type, so this import is erased at runtime and tests stay offline.
import type { SupabaseClient } from '@supabase/supabase-js';
// Row shape from the schema owner; redefining it would drift rather than fail.
// The shared row type keeps this module in step with the schema owner instead of drifting.
import type { JobInsert } from '../../../packages/shared-types/src/tables.ts';
// The Workday detail read (2026-11-05): new title-passing Workday rows get the description the
// list endpoint never carries, from the same module scout-ats uses, so both scouts fill alike.
import { fillWorkdayDescriptions, type WorkdayDetailRun } from '../../../supabase/functions/_shared/scout/workday-detail.ts';

// THE PERSIST LOOP LIVES IN _shared/scout/persist-jobs.ts since 2026-11-23 (D5): scout-ats carried an inline
// copy of it, so every fix had to land twice. Re-exported here so this module stays the worker's one import
// point (cli/scout.ts, remote-run.ts, remote-feeds.ts and the tests import from here, unchanged).
// watchlistPollUpdate moved with it: scout-ats wrote the same success telemetry inline.
export { persistJobBatch, watchlistPollUpdate, type JobRefresh, type PersistResult, type PreparedJob } from '../../../supabase/functions/_shared/scout/persist-jobs.ts';
// The type dedupeByFingerprint below works on, from the same shared module.
import type { PreparedJob } from '../../../supabase/functions/_shared/scout/persist-jobs.ts';

// Keeps ONE posting per fingerprint, chosen deterministically so reruns agree:
// latest posted_at wins, then the lowest ats_job_id. Collisions are returned, never silent.
// Pure and synchronous so the collision rule can be tested without a client.
export function dedupeByFingerprint(jobs: readonly PreparedJob[]): { kept: PreparedJob[]; collisions: number } {
  // fingerprint -> current winner.
  const winners = new Map<string, PreparedJob>();
  // Counted so the caller can log it; a dropped row nobody hears about is data loss.
  let collisions = 0;
  for (const job of jobs) {
    const current = winners.get(job.row.fingerprint);
    // First sighting of this fingerprint in the poll.
    // Distinguishes 'no winner yet' from a real collision.
    if (current === undefined) {
      // Stored before continuing so the loop never counts the first posting as a collision.
      winners.set(job.row.fingerprint, job);
      continue;
    }
    // Every second sighting is one collision, whichever side loses.
    collisions += 1;
    // Replacement is decided by the total order, so the result does not depend on adapter output order.
    if (beats(job.row, current.row)) winners.set(job.row.fingerprint, job);
  }
  // Map insertion order keeps the output stable between runs.
  return { kept: [...winners.values()], collisions };
}

// Whether `a` is the more informative posting. Total order, so input order cannot matter.
// Not exported: the ordering is an implementation detail of dedupe.
function beats(a: JobInsert, b: JobInsert): boolean {
  // ISO-8601 strings compare correctly as text; a later posting is the fresher listing.
  if (a.posted_at !== b.posted_at) return a.posted_at > b.posted_at;
  // Tie-break on the lowest posting id; a missing id sorts last so a real id wins.
  return (a.ats_job_id ?? '￿') < (b.ats_job_id ?? '￿');
}

// D10 (2026-11-18): a board this far into a failure streak is polled once a day, not every run.
// On 11-18, 62 of 64 Workday boards sat at >= 5, and every run spent its 12-min budget on them (the budget is 16 min since 2026-11-21, S10).
export const FAILING_BOARD_STREAK = 5;
// How long a failing board rests between polls.
export const FAILING_BOARD_REST_MS = 24 * 60 * 60 * 1000;

// Whether a board should be polled this run. Pure, so the rule is testable without the CLI.
// Uses last_polled_at, which failureMark stamps on every failed attempt, so no new column is
// needed. A robots-unavailable skip writes nothing, so it never moves this clock.
export function dueForPoll(
  // The two watchlist columns the rule reads.
  board: { consecutive_failures: number | null; last_polled_at: string | null },
  // The run's clock.
  now: Date,
): boolean {
  // Under the streak: polled every run, as before.
  if ((board.consecutive_failures ?? 0) < FAILING_BOARD_STREAK) return true;
  // Never polled: due. Missing data never RESTS a board (CLAUDE.md §6: a missing value
  // must not become the answer that hides the board).
  if (board.last_polled_at === null) return true;
  // Milliseconds since the epoch, or NaN for an unreadable stamp.
  const last = Date.parse(board.last_polled_at);
  // Unreadable: due, for the same reason. A lenient mis-parse lands far in the past, also due.
  if (!Number.isFinite(last)) return true;
  // Due once a full rest has passed; inside the rest window the board sits this run out.
  return now.getTime() - last >= FAILING_BOARD_REST_MS;
}

// D3 (2026-11-18): stored Workday rows read per run, besides new ones. Teja's design: 20 oldest.
export const WORKDAY_BACKFILL_LIMIT = 20;
// The application statuses whose job is worth a detail read: rows still before tailoring, where
// a description can change the matcher's score and the tailor's input. On 11-18, 8,495 of the
// 8,539 blank Workday rows were dropped_filter; reading those would spend the cap for nothing.
export const WORKDAY_BACKFILL_STATUSES = ['passed_filters', 'scored'] as const;

// What one backfill pass did, for the scout log.
export interface WorkdayBackfillResult {
  // Rows the SELECT returned.
  selected: number;
  // Rows whose description was written.
  written: number;
  // Failed statements, as messages; supabase-js reports these as { error }, never a throw.
  errors: string[];
}

// Fill descriptions on up to `limit` stored blank Workday jobs, oldest first, through the same
// run (cap, deadline, pacing, robots gate) the new-row fill uses. Called BEFORE the board loop:
// every run ends on the run budget (SCOUT_BUDGET_MS, 16 min since 2026-11-21), so a pass after the loop would never get time.
export async function backfillWorkdayDescriptions(
  // The scout's service client.
  db: SupabaseClient,
  // The run's detail-read allowance; this pass spends from the same cap as new rows.
  run: WorkdayDetailRun,
  // How many stored rows to try.
  limit: number = WORKDAY_BACKFILL_LIMIT,
): Promise<WorkdayBackfillResult> {
  // Blank, live-pipeline, untombstoned Workday jobs, oldest first. !inner keeps only jobs with a
  // matching application; a tombstoned job must keep a NULL description (jobs_tombstone check).
  const { data, error } = await db
    .from('jobs')
    .select('id, ats_provider, title, apply_url, location_raw, description_raw, applications!inner(status)')
    .eq('ats_provider', 'workday')
    .is('description_raw', null)
    .is('tombstoned_at', null)
    .in('applications.status', [...WORKDAY_BACKFILL_STATUSES])
    .order('first_seen_at', { ascending: true })
    .limit(limit);
  // A failed SELECT reads nothing and says so.
  if (error) return { selected: 0, written: 0, errors: [`select workday backfill rows: ${error.message}`] };
  // The rows as the fill reads them (it touches ats_provider, description_raw, title, apply_url,
  // location_raw); the id rides along for the UPDATE. Copies, so the fill's in-place writes are ours.
  const rows = (data ?? []).map((row) => ({ ...(row as Record<string, unknown>) })) as unknown as (JobInsert & { id: string })[];
  // The shared fill: robots-gated, paced, capped, deadline-aware. Mutates rows in place.
  await fillWorkdayDescriptions(rows, run);
  // Statements that failed.
  const errors: string[] = [];
  // Rows written.
  let written = 0;
  // One UPDATE per filled row.
  for (const row of rows) {
    // A read with no text leaves the null; nothing to write.
    if (typeof row.description_raw !== 'string') continue;
    // Guarded on description_raw still NULL, so text written meanwhile (a pasted link, scout-ats)
    // is never overwritten. location_raw is the fill's own "N Locations" replacement, or unchanged.
    const { error: updateError } = await db
      .from('jobs')
      .update({ description_raw: row.description_raw, location_raw: row.location_raw })
      .eq('id', row.id)
      // The guard: matches nothing once another writer has filled the text.
      .is('description_raw', null);
    // Recorded, and the next row still tried.
    if (updateError) errors.push(`backfill description for job ${row.id}: ${updateError.message}`);
    // Counted only when the statement succeeded.
    else written += 1;
  }
  // Everything the scout log needs.
  return { selected: rows.length, written, errors };
}
