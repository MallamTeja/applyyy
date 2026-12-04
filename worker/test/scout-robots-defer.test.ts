// Wiring checks for the 2026-11-18 Workday recovery in worker/src/cli/scout.ts (D1, D3, D10).
//
// scout.ts runs main() on import, so no test can call it. The behaviour lives in tested modules
// (board-pages.ts: RobotsUnavailableError; persist-jobs.ts: dueForPoll, backfill); these checks
// pin that the CRON file actually uses them, in the order that makes them work.
import { readFileSync } from 'node:fs';
// vitest, like every worker suite.
import { describe, expect, it } from 'vitest';

// The cron file's source, read once.
const source = readFileSync(new URL('../src/cli/scout.ts', import.meta.url), 'utf8');

describe('scout.ts wiring: Workday recovery (2026-11-18)', () => {
  it('a robots-unavailable board is skipped BEFORE the catch writes failureMark', () => {
    // The board loop's catch: the LAST `catch (err: unknown)` before the skip (scout.ts has
    // earlier catches of the same text, so the first occurrence is the wrong block).
    const catchStart = source.lastIndexOf('} catch (err: unknown) {', source.indexOf('if (err instanceof RobotsUnavailableError) {'));
    // Found, or this check is vacuous.
    expect(catchStart).toBeGreaterThan(-1);
    // The type check the skip hangs on.
    const skipAt = source.indexOf('if (err instanceof RobotsUnavailableError) {', catchStart);
    // The catch's own failure mark.
    const markAt = source.indexOf('failureMark(board, now)', catchStart);
    // Both present.
    expect(skipAt).toBeGreaterThan(catchStart);
    expect(markAt).toBeGreaterThan(catchStart);
    // The skip comes first...
    expect(skipAt).toBeLessThan(markAt);
    // ...and leaves the iteration before reaching the mark: its own `continue;` comes first...
    const continueAt = source.indexOf('continue;', skipAt);
    expect(continueAt).toBeGreaterThan(skipAt);
    expect(continueAt).toBeLessThan(markAt);
    // ...with no watchlist write between the type check and that continue.
    expect(source.slice(skipAt, continueAt)).not.toMatch(/company_watchlist/);
  });

  it('a list-page 429 (BoardRateLimitedError) takes the same skip, before failureMark', () => {
    // The deferral check, found by the type it opts into (2026-12-04).
    const skipAt = source.indexOf('err instanceof BoardRateLimitedError');
    // Present, or this check is vacuous.
    expect(skipAt).toBeGreaterThan(-1);
    // The catch's own failure mark, after the skip.
    const markAt = source.indexOf('failureMark(board, now)', skipAt);
    // The skip leaves the iteration with its own continue before the mark...
    const continueAt = source.indexOf('continue;', skipAt);
    expect(continueAt).toBeGreaterThan(skipAt);
    expect(continueAt).toBeLessThan(markAt);
    // ...with no watchlist write in between (no failure counted).
    expect(source.slice(skipAt, continueAt)).not.toMatch(/company_watchlist/);
  });

  it('every started board counts as attempted for its provider, and a deferral counts as deferred', () => {
    // The tally entry for this board's provider, taken right after the adapter check.
    expect(source).toMatch(/const deferTally = providerTally\(atsDeferrals, board\.ats_provider\);\s*(\/\/[^\n]*\n\s*)*deferTally\.attempted \+= 1;/);
    // The robots branch bumps it too (between its type check and its continue).
    const robotsAt = source.indexOf('if (err instanceof RobotsUnavailableError) {');
    // Present, or the slice below is vacuous.
    expect(robotsAt).toBeGreaterThan(-1);
    // That branch's continue.
    const robotsContinueAt = source.indexOf('continue;', robotsAt);
    // The bump lies inside it.
    expect(source.slice(robotsAt, robotsContinueAt)).toMatch(/deferTally\.deferred \+= 1;/);
    // Deferred is bumped inside the list-429 branch (between the type check and its continue).
    const skipAt = source.indexOf('err instanceof BoardRateLimitedError');
    // The branch's continue.
    const continueAt = source.indexOf('continue;', skipAt);
    // The bump lies inside it.
    expect(source.slice(skipAt, continueAt)).toMatch(/deferTally\.deferred \+= 1;/);
  });

  it('the run close writes the ats_deferred segment into error_detail', () => {
    // The run's tally reaches scoutRunClose as its segment, which places it in error_detail.
    const passAt = source.indexOf('atsDeferred: atsDeferredSegment(atsDeferrals),');
    // The close call it must sit inside.
    const closeCallAt = source.indexOf('const close = scoutRunClose({');
    // The row write that follows the close.
    const writeAt = source.indexOf('await closeRun(close.update);', closeCallAt);
    // All present, in that order: the segment is an argument of THIS close, which is then written.
    expect(closeCallAt).toBeGreaterThan(-1);
    expect(passAt).toBeGreaterThan(closeCallAt);
    expect(writeAt).toBeGreaterThan(passAt);
  });

  it('the board loop polls only boards dueForPoll keeps (failing boards rest 24 h)', () => {
    // The filter feeds the budget gate...
    expect(source).toMatch(/\.filter\(\(board\) => dueForPoll\(board, now\)\)/);
    // ...and the budget gate is fed the filtered list, not the raw one.
    expect(source).toMatch(/boardsWithinBudget\(dueBoards, deadline\)/);
  });

  it('the stored-row backfill runs before the board loop, which always ends on the budget', () => {
    // Where the backfill is called.
    const backfillAt = source.indexOf('await backfillWorkdayDescriptions(client, workdayRun)');
    // Where the board loop starts.
    const loopAt = source.indexOf('for (const board of budget.boards)');
    // Both present.
    expect(backfillAt).toBeGreaterThan(-1);
    expect(loopAt).toBeGreaterThan(-1);
    // Backfill first.
    expect(backfillAt).toBeLessThan(loopAt);
  });
});
