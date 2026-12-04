/* The freshness table's real wiring for the scout deferral warning: run pick, note and row emphasis.
 *
 * WHY. The edge scout-ats and the CLI scout both log as agent `scout_ats`. The edge run comes daily
 * at 01:41 UTC with no `ats_deferred:` segment, so a picker that took "the newest closed run" read
 * the edge run and hid the Workday warning every day. Rendering the whole panel from a hand-built
 * read pins the behaviour the operator sees, not just the parser. */

// The .tsx loader; must be the first import so it runs before any component loads.
import './support/registerTsxHooks.ts';
import assert from 'node:assert/strict';
import { describe, it, before } from 'node:test';

// The page module, loaded after the hooks are in place.
let page: typeof import('../src/features/health/HealthPage.tsx');
// The pure summariser, so the read's freshness entries are built the way the hook builds them.
let fresh: typeof import('../src/data/agentFreshness.ts');
// Static markup, no DOM.
let render: (element: unknown) => string;
// Element factory, so this .ts file needs no JSX.
let h: typeof import('react').createElement;

before(async () => {
  // Transpiled by the hook.
  page = await import('../src/features/health/HealthPage.tsx');
  // Plain .ts.
  fresh = await import('../src/data/agentFreshness.ts');
  // From the installed react-dom.
  render = (await import('react-dom/server')).renderToStaticMarkup as (element: unknown) => string;
  // React's factory.
  h = (await import('react')).createElement;
});

// "Now": 15 minutes after the edge run, so scout_ats is fresh and its verdict alone would be "fine".
const NOW = Date.parse('2026-12-04T02:00:00Z');

// One closed, succeeded scout_ats run with the given close time and detail.
const run = (finished_at: string, error_detail: string | null) => ({
  // Both scouts log under this agent.
  agent: 'scout_ats',
  // Succeeded: the case that read as fine.
  status: 'succeeded',
  // A minute before the close.
  started_at: new Date(Date.parse(finished_at) - 60_000).toISOString(),
  // Closed.
  finished_at,
  // The column under test.
  error_detail,
});

// The scout_ats table row from the panel rendered over these rows, as the hook would hand them.
const scoutRow = (rows: readonly ReturnType<typeof run>[]): string => {
  // Same summariser the hook uses, so verdicts are real.
  const freshness = fresh.summarizeAgentRuns(rows as never, NOW);
  // A conclusive read with no rule-warning runs.
  const read = { state: { kind: 'rows', rows }, freshness, measuredAt: NOW, ruleWarningRuns: new Map() };
  // The whole panel.
  const html = render(h(page.AgentFreshnessPanel as never, { read }));
  // The one <tr> whose row header is scout_ats.
  const match = /<tr(?:(?!<\/tr>)[\s\S])*?>scout_ats<\/th>(?:(?!<\/tr>)[\s\S])*<\/tr>/.exec(html);
  // Fail loudly rather than assert against nothing.
  assert.ok(match, 'scout_ats row not rendered');
  // The row's markup.
  return match[0];
};

describe('scout_ats row: the CLI reading survives a newer edge run', () => {
  it('older CLI run with workday=71/73 + newer edge run without the segment: warning and attention', () => {
    // The daily shape: CLI scout yesterday, edge scout-ats at 01:41 today.
    const row = scoutRow([
      // The CLI scout's reading.
      run('2026-12-03T14:00:00Z', 'ats_deferred: workday=71/73'),
      // The edge run: newer, no segment.
      run('2026-12-04T01:45:00Z', null),
    ]);
    // The warning is shown.
    assert.match(row, /workday: 71 of 73 boards deferred/);
    // And the row is emphasised, so it cannot be scanned past as healthy.
    assert.match(row, /^<tr class="table__row--attention"/);
  });

  it('a newer CLI run with "ats_deferred: none" clears it: no warning, no attention', () => {
    // The block lifted.
    const row = scoutRow([
      // The old blocked reading.
      run('2026-12-03T14:00:00Z', 'ats_deferred: workday=71/73'),
      // The newer CLI run deferred nothing.
      run('2026-12-04T01:50:00Z', 'ats_deferred: none'),
    ]);
    // No warning.
    assert.doesNotMatch(row, /boards deferred/);
    // A fresh, succeeding agent with nothing deferred is not emphasised.
    assert.doesNotMatch(row, /table__row--attention/);
  });
});
