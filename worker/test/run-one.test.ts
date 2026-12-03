// run-one: the pure id parser and the stop-on-failure pipeline, with every effect faked.
import { describe, expect, it } from 'vitest';
import { parseId, parseMode, runPipeline, selectStalled, partitionStalled, STEPS, RESUME_STEPS, RESUME_CUTOVER_ISO, RESUME_MAX_ROWS, RESUME_MAX_STALL_MS, RESUME_STALE_MS, type StepResponse, type StalledCandidate } from "../src/cli/run-one.ts";

// A valid v4-shaped id.
const ID = '123e4567-e89b-42d3-a456-426614174000';

// Builds deps from scripted responses and a status sequence; records calls.
function fake(responses: StepResponse[], statuses: (string | null)[]) {
  // Which steps were actually invoked: the stop assertions read this.
  const called: string[] = [];
  // Everything printed.
  const logs: string[] = [];
  // Index into the scripted status sequence.
  let s = 0;
  return {
    called,
    logs,
    deps: {
      callFunction: async (step: string) => {
        called.push(step);
        return responses[called.length - 1]!;
      },
      readStatus: async () => statuses[s++] ?? null,
      log: (l: string) => {
        logs.push(l);
      },
    },
  };
}
// A clean response.
const ok: StepResponse = { ok: true, body: { success: true, failures: [] } };

describe('parseId', () => {
  it('accepts a UUID', () => expect(parseId(['--id', ID])).toBe(ID));
  it('rejects a malformed id', () => expect(() => parseId(['--id', 'abc'])).toThrow(/usage/));
  it('rejects a missing flag', () => expect(() => parseId([])).toThrow(/usage/));
});

describe('runPipeline', () => {
  it('runs all three steps and points at /approvals', async () => {
    const f = fake([ok, ok, ok], ['passed_filters', 'scored', 'tailored', 'awaiting_approval']);
    const r = await runPipeline(f.deps, STEPS);
    expect(f.called).toEqual(['matcher', 'tailor', 'auditor']);
    expect(r).toEqual({ completed: true, finalStatus: 'awaiting_approval' });
    expect(f.logs).toContain('open /approvals to review');
  });

  it('stops at the first step reporting failures and prints the body', async () => {
    const bad: StepResponse = { ok: true, body: { success: true, failures: [{ applicationId: ID, error: 'x' }] } };
    const f = fake([ok, bad, ok], ['passed_filters', 'scored', 'scored']);
    const r = await runPipeline(f.deps, STEPS);
    expect(f.called).toEqual(['matcher', 'tailor']);
    expect(r.completed).toBe(false);
    expect(f.logs.join('\n')).toContain('"error": "x"');
  });

  it('stops when the status did not move (targeted found:0)', async () => {
    const none: StepResponse = { ok: true, body: { success: true, targeted: true, found: 0 } };
    // Starts at the matcher's own input status, so the matcher IS called and finds nothing.
    const f = fake([none, ok], ['passed_filters', 'passed_filters']);
    const r = await runPipeline(f.deps, STEPS);
    expect(f.called).toEqual(['matcher']);
    expect(r).toEqual({ completed: false, finalStatus: 'passed_filters' });
    expect(f.logs.join('\n')).toContain('"found": 0');
  });

  // The live case on 2026-10-05: matcher succeeded, tailor failed, row left at 'scored'.
  // A re-run must resume at the tailor, never stop at the matcher.
  it('resumes a row at scored: skips matcher, runs tailor then auditor', async () => {
    const f = fake([ok, ok], ['scored', 'tailored', 'awaiting_approval']);
    const r = await runPipeline(f.deps, STEPS);
    // The matcher was never invoked: its queue is passed_filters only.
    expect(f.called).toEqual(['tailor', 'auditor']);
    expect(r).toEqual({ completed: true, finalStatus: 'awaiting_approval' });
    // The skip is logged, not silent.
    expect(f.logs.join('\n')).toContain('matcher: skipped (row at scored');
  });

  // A row the auditor left mid-way (audit_clean) resumes at the auditor alone.
  it('resumes a row at audit_clean: only the auditor runs', async () => {
    const f = fake([ok], ['audit_clean', 'awaiting_approval']);
    const r = await runPipeline(f.deps, STEPS);
    expect(f.called).toEqual(['auditor']);
    expect(r).toEqual({ completed: true, finalStatus: 'awaiting_approval' });
  });

  // A row past every step (e.g. already awaiting_approval) calls nothing and spends no Gemini.
  it('calls nothing for a row past every step', async () => {
    const f = fake([], ['awaiting_approval']);
    const r = await runPipeline(f.deps, STEPS);
    expect(f.called).toEqual([]);
    expect(r.finalStatus).toBe('awaiting_approval');
  });

  it('stops on an HTTP error', async () => {
    const f = fake([{ ok: false, body: { error: 'invalid_application_id' } }], ['passed_filters', 'scored']);
    const r = await runPipeline(f.deps, STEPS);
    expect(r.completed).toBe(false);
    expect(f.called).toEqual(['matcher']);
  });
});

// STALLED-ROW RESUME (orch round 4, 2026-11-23): a row Teja started that stalls > 6 h after the matcher is finished
// automatically; a scouted row he never started is not. Live shapes from 957991ec / 8a6bc0d6 / e2588ebc (11-20/21).
describe('selectStalled', () => {
  // "Now" pinned to 2026-11-23 15:00 UTC, so every age below is exact.
  const NOW = Date.parse('2026-11-23T15:00:00Z');
  // A candidate builder; each test overrides only what it is about.
  const row = (over: Partial<StalledCandidate>): StalledCandidate => ({
    // A valid id.
    id: ID,
    // The 8a6bc0d6 case by default: tailored, no auditor run since.
    status: 'tailored',
    // Last moved 11-20 17:51 UTC (Postgres text form, space and "+00"), ~2.9 days before NOW.
    statusChangedAt: '2026-11-20 17:51:34.949576+00',
    // First scored after the cutover: a one-row (human-chosen) matcher call.
    firstScoredAt: '2026-11-20 17:51:18.18555+00',
    // The overrides.
    ...over,
  });

  // The named case from the brief: a Teja-started tailored row older than 6 h IS selected.
  it('selects a Teja-started tailored row stalled > 6 h (8a6bc0d6 shape)', () => expect(selectStalled([row({})], NOW)).toEqual([ID]));
  // The 957991ec shape: scored, the tailor failed, nothing since.
  it('selects a started row left at scored after a tailor failure (957991ec shape)', () =>
    expect(selectStalled([row({ status: 'scored', statusChangedAt: '2026-11-20 17:41:21.620078+00', firstScoredAt: '2026-11-20 17:41:21.620078+00' })], NOW)).toEqual([ID]));
  // The named negative: a scouted row at passed_filters is never selected (Teja 11-18: stop at Ready to tailor).
  it('never selects a scouted passed_filters row, however old', () =>
    expect(selectStalled([row({ status: 'passed_filters', statusChangedAt: '2026-11-01 00:00:00+00', firstScoredAt: null })], NOW)).toEqual([]));
  // The named negative: a row scored BEFORE the cutover (the old batch drain, 6df33d5b at 11-18 00:04 UTC) is not Teja's.
  it('never selects a row scored before the cutover (batch-drain era)', () =>
    expect(selectStalled([row({ status: 'scored', statusChangedAt: '2026-11-18 00:04:33.463473+00', firstScoredAt: '2026-11-18 00:04:33.463473+00' })], NOW)).toEqual([]));
  // A scored row with no -> scored event at all reads as not started (fail closed).
  it('never selects a row with no scored event', () => expect(selectStalled([row({ firstScoredAt: null })], NOW)).toEqual([]));
  // A row that moved within 6 h may still be in flight.
  it('leaves a row that moved less than 6 h ago', () => expect(selectStalled([row({ statusChangedAt: '2026-11-23 10:00:00+00' })], NOW)).toEqual([]));
  // Already at the approval queue or beyond: nothing to finish.
  it('ignores awaiting_approval and approved rows', () =>
    expect(selectStalled([row({ status: 'awaiting_approval' }), row({ status: 'approved' })], NOW)).toEqual([]));
  // Malformed timestamps are no answer (CLAUDE.md section 6: Date.parse("-5") is a year): not resumed.
  it('refuses malformed timestamps instead of reading them as dates', () =>
    expect(selectStalled([row({ statusChangedAt: '-5' }), row({ firstScoredAt: '' })], NOW)).toEqual([]));
  // The exact cutover instant counts as after it.
  it('treats a row scored exactly at the cutover as started', () => expect(selectStalled([row({ firstScoredAt: RESUME_CUTOVER_ISO })], NOW)).toEqual([ID]));
  // Oldest stall first, then the cap.
  it('orders oldest stall first and caps at RESUME_MAX_ROWS', () => {
    // Seven stalled rows, each an hour apart, ids ending 0..6 (6 is the oldest).
    const rows = Array.from({ length: 7 }, (_, i) => row({ id: ID.slice(0, -1) + String(i), statusChangedAt: `2026-11-21T0${9 - i}:00:00Z` }));
    // Picked.
    const ids = selectStalled(rows, NOW);
    // Capped.
    expect(ids).toHaveLength(RESUME_MAX_ROWS);
    // The oldest (id ...6) first.
    expect(ids[0]).toBe(ID.slice(0, -1) + '6');
  });
  // The resume window: run-one writes nothing on a failed resume, so without it a row that always fails is re-picked on
  // every tick forever, and oldest-first lets five such rows hold every slot.
  it('a row stalled past RESUME_MAX_STALL_MS is not resumed but named as expired', () => {
    // Stalled 4 days before NOW (11-19 15:00 UTC), scored after the cutover.
    const old = row({ id: ID.slice(0, -1) + '9', statusChangedAt: '2026-11-19T15:00:00Z', firstScoredAt: '2026-11-19T14:00:00Z' });
    // Split.
    const out = partitionStalled([old], NOW);
    // Not retried.
    expect(out.resume).toEqual([]);
    // Reported for a human.
    expect(out.expired).toEqual([old.id]);
  });
  it('five permanently failing old rows cannot starve a newer stall', () => {
    // Five rows stalled 4-5 days (past the window), plus one stalled 8 h (inside it).
    const stuck = Array.from({ length: RESUME_MAX_ROWS }, (_, i) => row({ id: ID.slice(0, -1) + String(i), statusChangedAt: `2026-11-1${8 + (i % 2)}T1${i}:00:00Z`, firstScoredAt: '2026-11-18T18:00:00Z' }));
    // The new stall.
    const fresh = row({ id: ID.slice(0, -1) + 'f', statusChangedAt: '2026-11-23T07:00:00Z' });
    // The new stall gets a slot.
    expect(selectStalled([...stuck, fresh], NOW)).toEqual([fresh.id]);
  });
  it('the window boundary is inclusive (exactly RESUME_MAX_STALL_MS old is still resumed)', () => {
    // Stalled exactly 72 h before NOW.
    const edge = row({ statusChangedAt: new Date(NOW - RESUME_MAX_STALL_MS).toISOString() });
    // Still inside.
    expect(selectStalled([edge], NOW)).toEqual([ID]);
  });

  // ---- U7 edge cases (2026-12-03). Each pins one boundary a one-character change would silently move. ----

  // A quiet day: the read found nothing, so the run must select nothing and expire nothing (not crash on empty).
  it('selects and expires nothing when there are no candidate rows', () => expect(partitionStalled([], NOW)).toEqual({ resume: [], expired: [] }));
  // Cap boundary from below: exactly RESUME_MAX_ROWS stalled rows are all taken, none dropped by an off-by-one slice.
  it('takes all rows when exactly RESUME_MAX_ROWS are stalled', () => {
    // Five stalled rows an hour apart, ids ending 0..4.
    const rows = Array.from({ length: RESUME_MAX_ROWS }, (_, i) => row({ id: ID.slice(0, -1) + String(i), statusChangedAt: `2026-11-21T0${9 - i}:00:00Z` }));
    // Every one selected.
    expect(selectStalled(rows, NOW)).toHaveLength(RESUME_MAX_ROWS);
  });
  // Cap boundary from above: one row over the cap is the NEWEST stall, which waits for the next tick (oldest-first).
  it('drops only the newest stall when RESUME_MAX_ROWS + 1 are stalled', () => {
    // Six stalled rows; id ...0 is the newest (09:00), ...5 the oldest (04:00).
    const rows = Array.from({ length: RESUME_MAX_ROWS + 1 }, (_, i) => row({ id: ID.slice(0, -1) + String(i), statusChangedAt: `2026-11-21T0${9 - i}:00:00Z` }));
    // Picked.
    const ids = selectStalled(rows, NOW);
    // Capped at five.
    expect(ids).toHaveLength(RESUME_MAX_ROWS);
    // The newest one is the one left out.
    expect(ids).not.toContain(ID.slice(0, -1) + '0');
  });
  // Stale boundary: the check is `< 6 h`, so a row exactly 6 h still is stalled. Flipping it to `<=` would leave it.
  it('selects a row that moved exactly RESUME_STALE_MS ago', () =>
    expect(selectStalled([row({ statusChangedAt: new Date(NOW - RESUME_STALE_MS).toISOString() })], NOW)).toEqual([ID]));
  // One millisecond younger may still be mid-chain (a live tailor run): it must not be resumed twice.
  it('leaves a row that moved RESUME_STALE_MS - 1 ms ago', () =>
    expect(selectStalled([row({ statusChangedAt: new Date(NOW - RESUME_STALE_MS + 1).toISOString() })], NOW)).toEqual([]));
  // Window boundary from above: 1 ms past 72 h leaves resume and lands in expired, so a human is told by id.
  it('expires a row stalled RESUME_MAX_STALL_MS + 1 ms', () => {
    // Just outside the window.
    const late = row({ statusChangedAt: new Date(NOW - RESUME_MAX_STALL_MS - 1).toISOString() });
    // Not retried, but named.
    expect(partitionStalled([late], NOW)).toEqual({ resume: [], expired: [ID] });
  });
  // An expired row must ALSO be a started one: a pre-cutover row past 72 h is not Teja's, so it is not reported either.
  it('never reports a pre-cutover row as expired', () =>
    expect(partitionStalled([row({ statusChangedAt: '2026-11-10T00:00:00Z', firstScoredAt: '2026-11-10T00:00:00Z' })], NOW)).toEqual({ resume: [], expired: [] }));
  // Cutover boundary: 1 ms before it may be the old batch drain, so it is not provably human-started.
  it('never selects a row scored 1 ms before the cutover', () =>
    expect(selectStalled([row({ firstScoredAt: new Date(Date.parse(RESUME_CUTOVER_ISO) - 1).toISOString() })], NOW)).toEqual([]));
  // The other halves of the malformed-input matrix (CLAUDE.md section 6). Asserted on BOTH halves of partitionStalled:
  // a garbage time that parses as "long ago" lands in expired, and selectStalled alone would hide that.
  it.each([
    // V8 on this machine reads Date.parse('-5') as 2001-04-30 (local), not NaN: garbage that looks like a date.
    ['firstScoredAt "-5"', { firstScoredAt: '-5' }],
    // Same garbage on the other field: without the shape check it reads as a 25-year stall and is reported as expired.
    ['statusChangedAt "-5"', { statusChangedAt: '-5' }],
    // Blank status_changed_at: Date.parse('') is NaN today, but the shape check must refuse it on its own.
    ['statusChangedAt ""', { statusChangedAt: '' }],
    // Date only, inside the window: bare Date.parse reads it as UTC midnight 11-22 (39 h old), an invented instant. The
    // shape check refuses it; so, by accident, does the "+00" normaliser (it rewrites the trailing "-22" to "-22:00").
    ['statusChangedAt date-only', { statusChangedAt: '2026-11-22' }],
    // Free-text date after the cutover: Date.parse accepts it, so ONLY the ISO shape check refuses it. This case (and
    // statusChangedAt "-5") goes red if the regex in isoMs is deleted (proved in a scratch copy, 2026-12-03).
    ['firstScoredAt free text', { firstScoredAt: 'Nov 20 2026 18:00 UTC' }],
    // Right shape, impossible values: passes the regex, so the NaN guard after Date.parse is what refuses it.
    ['statusChangedAt impossible', { statusChangedAt: '2026-13-45T99:99:00Z' }],
    // No zone, 8 h before NOW (stale enough to resume): Date.parse would read it as LOCAL time, so the 6 h window would
    // depend on the machine's timezone. The zone is required (2026-12-03); this goes red if the regex drops it.
    ['statusChangedAt with no zone', { statusChangedAt: new Date(NOW - 8 * 3_600_000).toISOString().slice(0, 16) }],
  ] as const)('refuses %s (neither resumed nor expired)', (_name, over) =>
    expect(partitionStalled([row(over)], NOW)).toEqual({ resume: [], expired: [] }));
  // A clock-skewed future status_changed_at gives a negative age: it must read as "just moved", never as stalled.
  it('leaves a row whose status_changed_at is in the future', () => expect(selectStalled([row({ statusChangedAt: '2026-11-24T15:00:00Z' })], NOW)).toEqual([]));
});

// The resume path can never call the matcher, even for a row that sits at passed_filters by the time it runs.
describe('runPipeline with RESUME_STEPS', () => {
  // Resume steps are exactly tailor and auditor.
  it('RESUME_STEPS excludes the matcher', () => expect(RESUME_STEPS).toEqual(['tailor', 'auditor']));
  // A row that somehow reads passed_filters: no step's input matches, so nothing is called.
  it('calls nothing for a passed_filters row (the matcher is not in the list)', async () => {
    // Status stays passed_filters.
    const f = fake([], ['passed_filters']);
    // Resume steps only.
    await runPipeline(f.deps, RESUME_STEPS);
    // No call at all.
    expect(f.called).toEqual([]);
  });
  // The 8a6bc0d6 path: tailored -> auditor only.
  it('runs only the auditor for a tailored row', async () => {
    // tailored, then awaiting_approval after the auditor.
    const f = fake([ok], ['tailored', 'awaiting_approval']);
    // Resume steps.
    const r = await runPipeline(f.deps, RESUME_STEPS);
    // Only the auditor ran.
    expect(f.called).toEqual(['auditor']);
    // And it reached the queue.
    expect(r).toEqual({ completed: true, finalStatus: 'awaiting_approval' });
  });
  // Double-run: a second runner reaches a row another run is still tailoring. The tailor's queue finds nothing it can
  // take (found:0) and the row has not moved, so this run must stop rather than fall through to the auditor.
  it('stops when a concurrent run holds the row (tailor found:0, status unchanged)', async () => {
    // The server's answer when the row is not takeable by this call.
    const none: StepResponse = { ok: true, body: { success: true, targeted: true, found: 0 } };
    // Still at scored before and after.
    const f = fake([none], ['scored', 'scored']);
    // Resume steps.
    const r = await runPipeline(f.deps, RESUME_STEPS);
    // Only the tailor was tried; the auditor was never reached.
    expect(f.called).toEqual(['tailor']);
    // Reported as stopped, so the run goes red instead of claiming success.
    expect(r).toEqual({ completed: false, finalStatus: 'scored' });
  });
});

// The two modes are a closed union; an ambiguous command line is refused before any network call.
describe('parseMode', () => {
  // Resume alone.
  it('reads --resume-stalled', () => expect(parseMode(['--resume-stalled'])).toEqual({ kind: 'resume_stalled' }));
  // The id path is unchanged.
  it('reads --id', () => expect(parseMode(['--id', ID])).toEqual({ kind: 'one', id: ID }));
  // Both at once is ambiguous.
  it('refuses both flags', () => expect(() => parseMode(['--resume-stalled', '--id', ID])).toThrow(/usage/));
  // Neither is the old usage error, never "run everything".
  it('refuses no flag', () => expect(() => parseMode([])).toThrow(/usage/));
  // An unknown flag must refuse, never be ignored: "--dry-run" does not exist and used to run LIVE (2026-12-03).
  it('refuses an unknown flag beside --resume-stalled', () => expect(() => parseMode(['--resume-stalled', '--dry-run'])).toThrow(/usage/));
  // Same for the id mode: a trailing extra token is a usage error.
  it('refuses an extra token after --id <uuid>', () => expect(() => parseMode(['--id', ID, '--dry-run'])).toThrow(/usage/));
  // Order matters: the value must follow --id, so a reversed pair is not read as an id.
  it('refuses a value before --id', () => expect(() => parseMode([ID, '--id'])).toThrow(/usage/));
});
