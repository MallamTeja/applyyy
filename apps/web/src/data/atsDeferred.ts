/* Read the scout's "boards deferred per provider" count back out of agent_runs.error_detail.
 *
 * WHY THIS EXISTS. On 2026-12-04 Workday answered HTTP 429 to the scout's IP and 71 of its 73
 * boards were deferred on every run, yet the Health page read "ran and succeeded": the run DID
 * succeed, on the 2 boards that answered. The worker now writes one segment saying how many boards
 * of each provider it deferred, and this module turns that back into numbers the page can judge.
 *
 * THE WRITER'S SHAPE (contract fixed 2026-12-04 with the worker writer), validated, never searched:
 *   ...; ats_deferred: <provider>=<deferred>/<attempted>[,<provider>=<deferred>/<attempted>...]; ...
 * Exactly one such segment; since 2026-12-04 the CLI scout ALWAYS writes it, as `ats_deferred: none`
 * when nothing was deferred, so "no segment" means "this run is not the scout's reading" (the edge
 * scout-ats logs under the same `scout_ats` agent without one). Agent-agnostic: whichever agent
 * writes it, its row shows the warning.
 *
 * MALFORMED IS IGNORED, NEVER A READING (CLAUDE.md §6). A bad count ("71/0", "x/73", 74/73, -1,
 * an empty provider) makes the WHOLE segment unreadable, so the page shows no number it cannot
 * trust. The cost: a writer bug hides the warning rather than inventing one. */

// The writer's label, at the start of a segment.
const LABEL = 'ats_deferred:';
// The writer's cap (run-summary.ts MAX_DETAIL_LENGTH); at it, the last characters may be cut.
const WRITER_CAP = 1000;
// One provider item: a lowercase id, then two plain non-negative integers. Anchored, so nothing extra rides along.
const ITEM = /^([a-z0-9_-]+)=(\d+)\/(\d+)$/;
// Below this many attempted boards a ratio is noise, not a blocked provider.
const MIN_ATTEMPTED = 5;

/** One provider's deferral count from the latest run. */
export interface AtsDeferral {
  // The provider id exactly as the worker wrote it ("workday").
  readonly provider: string;
  // Boards skipped this run (rate-limited or refused).
  readonly deferred: number;
  // Boards the run tried; always > 0 and >= deferred once parsed.
  readonly attempted: number;
}

/* The detail's trimmed segments. Segments are ';'-joined; the worker's db-error list is
   '\n'-joined inside one of them, so both split. Null when the column holds no text. */
function segmentsOf(detail: unknown): readonly string[] | null {
  // The column is text or null; anything else carries no segment.
  if (typeof detail !== 'string') return null;
  // Trimmed, so "; ats_deferred:" and a leading "ats_deferred:" read the same.
  return detail.split(/;|\n/).map((segment) => segment.trim());
}

/** True when the detail carries an `ats_deferred:` segment at all, valid, `none` or malformed. */
export function carriesAtsDeferred(detail: unknown): boolean {
  // Malformed still counts: a newer unreadable reading must not be replaced by an older valid one.
  return (segmentsOf(detail) ?? []).some((segment) => segment.startsWith(LABEL));
}

/** Parse the `ats_deferred:` segment. [] = the writer's `none` (nothing deferred, a real
 *  reading); null = absent OR malformed (no trustworthy reading). */
export function parseAtsDeferred(detail: unknown): readonly AtsDeferral[] | null {
  // The segments, or null when there is no text to read.
  const segments = segmentsOf(detail);
  // No text: no segment.
  if (segments === null) return null;
  // Every segment that claims to be ours.
  const ours = segments.filter((segment) => segment.startsWith(LABEL));
  // None means no reading; two cannot both be the run's answer, so neither is trusted.
  if (ours.length !== 1) return null;
  // The one segment; bound once because indexed access is typed as possibly undefined here.
  const segment = ours[0] ?? '';
  // The provider list after the label.
  const body = segment.slice(LABEL.length).trim();
  // Since 2026-12-04 the CLI scout always writes the segment; `none` is its exact "zero deferred".
  if (body === 'none') return [];
  // Split into items; an empty item (trailing comma, empty body) fails ITEM below.
  let items = body.split(',');
  // At the cap a FINAL segment may have lost digits ("1/73" cut to "1/7" still parses), so drop its
  // last item. A guard only: NO current writer path reaches it. scoutRunClose puts this segment
  // FIRST and withRuleWarnings keeps `rule_warnings:` last, and a cut head ends in "…" (which ITEM
  // rejects anyway). Kept so a future writer that appends the segment last cannot turn a cut into a count.
  if (typeof detail === 'string' && detail.length >= WRITER_CAP && segments[segments.length - 1] === segment) items = items.slice(0, -1);
  // The validated readings, in writer order.
  const readings: AtsDeferral[] = [];
  // Validate every item; one bad item means this is not the writer's shape.
  for (const item of items) {
    // Shape first: provider, two digit runs, nothing else.
    const match = ITEM.exec(item.trim());
    // Not the shape: the whole segment is unreadable.
    if (match === null) return null;
    // The three groups ITEM guarantees on a match; destructured so each has a name.
    const [, provider = '', deferredText = '', attemptedText = ''] = match;
    // Digit runs only, so Number() cannot see "", "-1" or "7.5" here.
    const deferred = Number(deferredText);
    // Same for the denominator.
    const attempted = Number(attemptedText);
    // A ratio over zero boards, or more deferred than tried, is impossible.
    if (attempted === 0 || deferred > attempted) return null;
    // The writer names each provider once; a repeat means two answers for one question.
    if (readings.some((reading) => reading.provider === provider)) return null;
    // A trustworthy reading.
    readings.push({ provider, deferred, attempted });
  }
  // Nothing left (e.g. the cap ate the only item): no reading, not "zero deferred".
  return readings.length > 0 ? readings : null;
}

/** True when a provider is effectively blocked: >= 5 boards tried and at least half deferred. */
export function mostlyDeferred(reading: AtsDeferral): boolean {
  // Integer math (deferred*2 >= attempted) so "exactly half" never depends on float rounding.
  return reading.attempted >= MIN_ATTEMPTED && reading.deferred * 2 >= reading.attempted;
}

/** The providers a run's detail shows as blocked; empty when none (or when the segment is unreadable). */
export function blockedProviders(detail: unknown): readonly AtsDeferral[] {
  // One definition shared by the note and the row emphasis, so the two can never disagree.
  return (parseAtsDeferred(detail) ?? []).filter(mostlyDeferred);
}

/* The fields `pickDeferralRun` reads. Structural, so the hook's rows and a test's plain objects fit. */
interface RunLike {
  // Which agent wrote the run.
  readonly agent: string;
  // When it closed; null while running or after a crash.
  readonly finished_at: string | null;
  // The free-text detail; optional because the freshness facts type does not declare it.
  readonly error_detail?: unknown;
}

/** The run whose error_detail answers "what did this agent defer?": its newest CLOSED run that
 *  CARRIES an `ats_deferred:` segment (valid, `none`, or malformed). */
export function pickDeferralRun<R extends RunLike>(runs: readonly R[], agent: string): R | null {
  // Best candidate so far, and its close time.
  let best: R | null = null;
  // -Infinity so the first valid candidate wins.
  let bestAt = -Infinity;
  // One pass over a capped read.
  for (const run of runs) {
    // Another agent's deferrals are not this agent's.
    if (run.agent !== agent) continue;
    // An OPEN run has written no detail yet; it must not hide the last reading mid-run.
    if (run.finished_at === null) continue;
    // A run that writes no segment (the edge scout-ats logs as `scout_ats` daily, like the CLI
    // scout) says nothing about deferral, so it must not hide the CLI scout's reading (2026-12-04).
    if (!carriesAtsDeferred(run.error_detail)) continue;
    // Ordered by close time, the moment the detail was written.
    const at = Date.parse(run.finished_at);
    // An unparseable time cannot claim to be newest.
    if (Number.isNaN(at)) continue;
    // Newest wins.
    if (at > bestAt) {
      // Keep it.
      best = run;
      // And its time.
      bestAt = at;
    }
  }
  // Null when the agent has no closed run in hand.
  return best;
}
