// Tests for the per-provider deferral trace the CLI scout writes into agent_runs.error_detail
// (worker/src/scout/deferral-trace.ts, 2026-12-04).
//
// The deferral count used to live only in a console.log line, so a run that deferred 71 of 73
// Workday boards closed `succeeded` with a null error_detail: the health page could not tell
// "Workday is blocked" from "Workday is fine". The web reads this exact segment format.
import { describe, expect, it } from 'vitest';
// The unit under test.
import { atsDeferredSegment, providerTally } from '../src/scout/deferral-trace.ts';
// The close that places the segment on the run row.
import { scoutRunClose } from '../src/scout/run-outcome.ts';

describe('atsDeferredSegment', () => {
  it('formats deferred/attempted per provider, omitting providers with none deferred', () => {
    // A fresh tally, filled the way scout.ts fills it.
    const tally = new Map();
    // 73 Workday boards started, 71 deferred (the 12-04 measured shape).
    providerTally(tally, 'workday').attempted = 73;
    providerTally(tally, 'workday').deferred = 71;
    // 4 iCIMS boards, 1 deferred.
    providerTally(tally, 'icims').attempted = 4;
    providerTally(tally, 'icims').deferred = 1;
    // Greenhouse polled, nothing deferred: must not appear.
    providerTally(tally, 'greenhouse').attempted = 40;
    // One segment, providers comma-separated, sorted so the text is stable run to run.
    expect(atsDeferredSegment(tally)).toBe('ats_deferred: icims=1/4,workday=71/73');
  });

  it('is exactly "ats_deferred: none" when nothing was deferred (the CLI always carries the label)', () => {
    // Boards attempted, none deferred.
    const tally = new Map();
    providerTally(tally, 'workday').attempted = 5;
    // Still a segment: the web picks the newest scout_ats run that CARRIES the label, and the edge
    // scout-ats writes the same agent without it, so a silent CLI run would hide behind an older one.
    expect(atsDeferredSegment(tally)).toBe('ats_deferred: none');
    // And an empty tally (no boards) is the same.
    expect(atsDeferredSegment(new Map())).toBe('ats_deferred: none');
  });
});

// Placement on the run row, through the real close (run-outcome.ts) and the real withRuleWarnings.
// Contract with the web (2026-12-04): parseRuleWarnings needs `rule_warnings:` LAST, and the column
// is capped at 1000 chars, so ats_deferred must sit before it and outside the truncated tail.
describe('scoutRunClose places ats_deferred', () => {
  // A clean full run; each test overrides what it exercises.
  const BASE = {
    dbErrors: [] as string[],
    screenerNotRun: null as string | null,
    budget: { processed: 73, skippedForDeadline: 0, stoppedEarly: false },
    atsDeferred: 'ats_deferred: workday=71/73' as string | null,
    screenWarnings: [] as string[],
    rowsIn: 0,
    rowsOut: 0,
    finishedAt: new Date('2026-12-04T06:30:00Z'),
  };

  it('first, before deadline and rule_warnings (which stays last), and the run stays succeeded', () => {
    // A budget stop plus a rule warning, the two segments it shares the column with.
    const close = scoutRunClose({ ...BASE, budget: { processed: 9, skippedForDeadline: 1, stoppedEarly: true }, screenWarnings: ['experience_ceiling: no max_years'] });
    // Exact text: segment order is the contract.
    expect(close.update.error_detail).toBe('ats_deferred: workday=71/73; deadline: attempted 9 of 10; 1 left for next run; rule_warnings: experience_ceiling: no max_years');
    // A deferral is not an error: no count, green run.
    expect(close.update.error_count).toBe(0);
    expect(close.update.status).toBe('succeeded');
  });

  it('survives the 1000-char cap whole when 20 long db errors fill the column', () => {
    // 20 db errors of ~200 chars: far past the cap, so the summary is truncated.
    const dbErrors = Array.from({ length: 20 }, (_, i) => `Board${i}: upsert applications: ${'x'.repeat(180)}`);
    // With a rule warning too, so both the summary cap and the warnings reserve apply.
    const detail = scoutRunClose({ ...BASE, dbErrors, screenWarnings: ['degree_mismatch: null jd'] }).update.error_detail ?? '';
    // Capped as before.
    expect(detail.length).toBeLessThanOrEqual(1000);
    // The segment is intact, at the head.
    expect(detail.startsWith('ats_deferred: workday=71/73; ')).toBe(true);
    // rule_warnings is still the last segment.
    expect(detail.lastIndexOf('; rule_warnings: ')).toBeGreaterThan(detail.indexOf('ats_deferred:'));
  });

  it('null leaves the close exactly as before (a clean run keeps a null column)', () => {
    // No deferrals, no other detail.
    expect(scoutRunClose({ ...BASE, atsDeferred: null }).update.error_detail).toBeNull();
  });
});
