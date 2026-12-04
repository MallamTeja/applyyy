/* atsDeferred: the scout's "most of a provider's boards were deferred" signal on the Health page.
 *
 * WHY THESE TESTS EXIST. On 2026-12-04 Workday deferred 71 of its 73 boards on every scout run
 * (HTTP 429 from the runner's IP) and the Health page still read "ran and succeeded": the run did
 * succeed, on 2 boards. The only carrier of the deferral count is one `ats_deferred:` segment in
 * the free-text error_detail column, so the reader must validate its SHAPE (CLAUDE.md §6): a
 * malformed count must be ignored, never rendered as a reading. The render block at the bottom
 * pins the end the operator sees: a mostly-deferred provider shows a named warning on its row. */

// The .tsx loader; must be the first import so it runs before any component loads.
import './support/registerTsxHooks.ts';
import assert from 'node:assert/strict';
import { describe, it, before } from 'node:test';

// The reader under test, plain .ts.
import { parseAtsDeferred, mostlyDeferred, pickDeferralRun, carriesAtsDeferred } from '../src/data/atsDeferred.ts';
// The rule-warnings reader, to prove the deferral segment does not break it in a real close.
import { parseRuleWarnings } from '../src/data/ruleWarnings.ts';
// The real worker writers, by relative path (no dependency), so writer and reader cannot drift.
import { atsDeferredSegment, providerTally } from '../../../worker/src/scout/deferral-trace.ts';
// The real close builder that places the segment inside error_detail.
import { scoutRunClose } from '../../../worker/src/scout/run-outcome.ts';

// The page module, loaded after the hooks are in place, for the rendered note.
let page: typeof import('../src/features/health/HealthPage.tsx');
// Static markup, no DOM.
let render: (element: unknown) => string;
// Element factory, so this .ts file needs no JSX.
let h: typeof import('react').createElement;

before(async () => {
  // Transpiled by the hook.
  page = await import('../src/features/health/HealthPage.tsx');
  // From the installed react-dom.
  render = (await import('react-dom/server')).renderToStaticMarkup as (element: unknown) => string;
  // React's factory.
  h = (await import('react')).createElement;
});

describe('parseAtsDeferred: the writer shape reads back', () => {
  it('a lone segment reads as one provider', () => {
    // The exact contract string from the worker writer.
    assert.deepEqual(parseAtsDeferred('ats_deferred: workday=71/73'), [
      // Provider id as written, counts as numbers.
      { provider: 'workday', deferred: 71, attempted: 73 },
    ]);
  });

  it('several providers, after other segments, read in writer order', () => {
    // The segment can sit among a failure summary and other labelled segments.
    const detail = '2 boards failed; ats_deferred: workday=71/73,icims=1/4; rule_warnings: x skipped';
    // Both providers, nothing from the neighbouring segments.
    assert.deepEqual(parseAtsDeferred(detail), [
      // First provider.
      { provider: 'workday', deferred: 71, attempted: 73 },
      // Second provider, below threshold but still a valid reading.
      { provider: 'icims', deferred: 1, attempted: 4 },
    ]);
  });

  it('no segment, or no detail at all, is null (nothing deferred)', () => {
    // Every non-carrier the column or a fixture can hold.
    for (const value of [null, undefined, 42, {}, '', 'ran fine', 'workday=71/73']) {
      // Null: no claim about deferral at all.
      assert.equal(parseAtsDeferred(value), null, `expected null for ${JSON.stringify(value)}`);
    }
  });
});

describe('parseAtsDeferred: malformed segments are ignored, never a reading', () => {
  // Each body is NOT the writer's shape; a lenient parser would turn several into numbers.
  const malformed = [
    // Zero attempted: a ratio over nothing.
    'workday=71/0',
    // Non-numeric deferred: Number('x') is NaN, parseInt-style readers would skip it.
    'workday=x/73',
    // More deferred than attempted: impossible.
    'workday=74/73',
    // Negative count.
    'workday=-1/73',
    // Empty provider.
    '=71/73',
    // Empty body.
    '',
    // Decimal count.
    'workday=7.5/73',
    // One bad item poisons the whole segment: it is not the writer's shape.
    'workday=71/73,icims=x/4',
    // A trailing comma: an empty item.
    'workday=71/73,',
    // Same provider twice: the writer emits each once.
    'workday=1/73,workday=71/73',
  ];
  for (const body of malformed) {
    it(`"ats_deferred: ${body}" is ignored`, () => {
      // Null, exactly as if no segment existed: the page shows no number it cannot trust.
      assert.equal(parseAtsDeferred(`ats_deferred: ${body}`), null);
    });
  }

  it('two ats_deferred segments are ambiguous and ignored', () => {
    // The contract is ONE segment; two cannot both be the run's answer.
    assert.equal(parseAtsDeferred('ats_deferred: workday=71/73; ats_deferred: workday=2/73'), null);
  });

  it('at the 1000-char cap the last item of a final segment is distrusted', () => {
    // A summary padded so the whole detail is exactly at the writer's cap.
    const tail = '; ats_deferred: icims=4/4,workday=1/7';
    // The real "workday=1/73" may have been cut to "1/7", which would pass every other check.
    const detail = 'e'.repeat(1000 - tail.length) + tail;
    // Only the untouched first item survives.
    assert.deepEqual(parseAtsDeferred(detail), [{ provider: 'icims', deferred: 4, attempted: 4 }]);
  });
});

describe('mostlyDeferred: the warning threshold', () => {
  it('needs >= 5 attempted AND >= half deferred', () => {
    // The motivating case.
    assert.equal(mostlyDeferred({ provider: 'workday', deferred: 71, attempted: 73 }), true);
    // Exactly half, at the minimum size: warns.
    assert.equal(mostlyDeferred({ provider: 'p', deferred: 3, attempted: 6 }), true);
    // Under half: a few flaky boards, not a blocked provider.
    assert.equal(mostlyDeferred({ provider: 'p', deferred: 2, attempted: 6 }), false);
    // Too few boards for a ratio to mean much.
    assert.equal(mostlyDeferred({ provider: 'icims', deferred: 4, attempted: 4 }), false);
  });
});

describe('pickDeferralRun: newest CLOSED run of the agent that carries the segment', () => {
  it('skips other agents, open runs and segment-less runs, takes the newest close', () => {
    // A row shape like the read returns.
    const runs = [
      // Older closed run of the agent.
      { agent: 'scout_aggregator', finished_at: '2026-12-03T10:00:00Z', error_detail: 'ats_deferred: workday=1/73' },
      // Newest closed run of the agent: the answer.
      { agent: 'scout_aggregator', finished_at: '2026-12-04T10:00:00Z', error_detail: 'ats_deferred: workday=71/73' },
      // Newer, closed, no segment: the edge scout-ats run under the same agent; it says nothing.
      { agent: 'scout_aggregator', finished_at: '2026-12-04T12:00:00Z', error_detail: null },
      // Still open: no detail written yet, so it must not hide the last reading.
      { agent: 'scout_aggregator', finished_at: null, error_detail: null },
      // Another agent, newer still.
      { agent: 'screener', finished_at: '2026-12-04T11:00:00Z', error_detail: 'ats_deferred: none' },
      // Unparseable close time: cannot be ordered, cannot win.
      { agent: 'scout_aggregator', finished_at: 'garbage', error_detail: 'ats_deferred: none' },
    ];
    // The newest closed scout run.
    assert.equal(pickDeferralRun(runs, 'scout_aggregator')?.error_detail, 'ats_deferred: workday=71/73');
    // No run at all: null.
    assert.equal(pickDeferralRun(runs, 'tracker'), null);
  });
});

describe('Health renders the deferral warning on the agent row', () => {
  // A scout run as the read returns it; only error_detail varies.
  const run = (error_detail: unknown) => ({
    // Any agent: the parser is agent-agnostic.
    agent: 'scout_aggregator',
    // Succeeded: the misleading case.
    status: 'succeeded',
    // Part of the row's shape.
    started_at: '2026-12-04T00:00:00Z',
    // Closed.
    finished_at: '2026-12-04T00:10:00Z',
    // The column under test.
    error_detail,
  });
  // The note exactly as the freshness table draws it.
  const note = (r: unknown) => render(h(page.AtsDeferredNote as never, { run: r }));

  it('Workday 71 of 73 deferred renders a named warning', () => {
    // The live 12-04 shape.
    const html = note(run('ats_deferred: workday=71/73,icims=1/4'));
    // The provider and both counts, in words the operator reads.
    assert.match(html, /workday: 71 of 73 boards deferred/);
    // The consequence, so "succeeded" cannot be read as fine.
    assert.match(html, /their jobs are not being read/);
    // Below-threshold icims is not shouted about.
    assert.doesNotMatch(html, /icims/);
  });

  it('nothing renders below threshold, for a malformed segment, or with no run', () => {
    // Under the threshold.
    assert.equal(note(run('ats_deferred: workday=2/73')), '');
    // Malformed: ignored, not a reading.
    assert.equal(note(run('ats_deferred: workday=71/0')), '');
    // No run chosen.
    assert.equal(note(null), '');
  });
});

describe('ats_deferred: none and carrying', () => {
  it('"ats_deferred: none" is a real zero reading, not "no reading"', () => {
    // [] (nothing deferred), never null: the CLI scout always writes the segment since 2026-12-04.
    assert.deepEqual(parseAtsDeferred('ats_deferred: none'), []);
  });

  it('carriesAtsDeferred is true for valid, none AND malformed, false without the label', () => {
    // A valid reading carries it.
    assert.equal(carriesAtsDeferred('ats_deferred: workday=71/73'), true);
    // The zero reading carries it.
    assert.equal(carriesAtsDeferred('x; ats_deferred: none'), true);
    // Malformed still carries it, so it is not skipped for an older valid run.
    assert.equal(carriesAtsDeferred('ats_deferred: workday=71/0'), true);
    // No label, or no text: does not.
    for (const value of [null, undefined, '', 'deadline: attempted 3 of 5']) assert.equal(carriesAtsDeferred(value), false);
  });

  it('a newer MALFORMED reading wins the pick, so an older valid one is not shown in its place', () => {
    // Older valid reading, newer malformed one.
    const runs = [
      // Older: would warn if picked.
      { agent: 'scout_ats', finished_at: '2026-12-03T10:00:00Z', error_detail: 'ats_deferred: workday=71/73' },
      // Newer: malformed, so the page shows nothing rather than stale data.
      { agent: 'scout_ats', finished_at: '2026-12-04T10:00:00Z', error_detail: 'ats_deferred: workday=x/73' },
    ];
    // The newer run is the answer.
    assert.equal(pickDeferralRun(runs, 'scout_ats')?.finished_at, '2026-12-04T10:00:00Z');
  });
});

describe('parity: the worker writer round-trips through parseAtsDeferred', () => {
  // A tally like scout.ts builds: two deferring providers and one clean one.
  const tally = () => {
    // The worker's own Map type.
    const t = new Map();
    // Workday: the motivating 71 of 73.
    Object.assign(providerTally(t, 'workday'), { attempted: 73, deferred: 71 });
    // icims: a below-threshold deferral.
    Object.assign(providerTally(t, 'icims'), { attempted: 4, deferred: 1 });
    // Greenhouse: attempted, nothing deferred.
    Object.assign(providerTally(t, 'greenhouse'), { attempted: 10, deferred: 0 });
    // Handed to the writer.
    return t;
  };

  it('atsDeferredSegment output parses back to the same counts', () => {
    // Writer order (sorted by name); a zero-deferral provider is either omitted or 0/10, never invented.
    const readings = parseAtsDeferred(atsDeferredSegment(tally()));
    // Every deferring provider survives, with its exact counts.
    assert.deepEqual(readings?.filter((r) => r.deferred > 0), [
      // Sorted by name by the writer.
      { provider: 'icims', deferred: 1, attempted: 4 },
      // The blocked provider.
      { provider: 'workday', deferred: 71, attempted: 73 },
    ]);
  });

  it('an empty tally writes "ats_deferred: none", which parses as zero', () => {
    // The contract since 2026-12-04: always a segment, never null.
    assert.deepEqual(parseAtsDeferred(atsDeferredSegment(new Map())), []);
  });

  it('scoutRunClose places it so both readers still read their segment', () => {
    // A close with db errors and rule warnings riding along: the worst-case neighbours.
    const close = scoutRunClose({
      // Two failed writes, newline-joined by the writer.
      dbErrors: ['insert: dup', 'update: timeout'],
      // The screener ran.
      screenerNotRun: null,
      // The loop finished.
      budget: { processed: 73, skippedForDeadline: 0, stoppedEarly: false },
      // The segment under test.
      atsDeferred: atsDeferredSegment(tally()),
      // One rule warning, which must stay readable after the deferral segment.
      screenWarnings: ['experience_ceiling skipped: x'],
      // Counts irrelevant here.
      rowsIn: 5,
      // Same.
      rowsOut: 1,
      // Fixed time.
      finishedAt: new Date('2026-12-04T00:00:00Z'),
    });
    // The deferral reads back out of the real error_detail.
    const readings = parseAtsDeferred(close.update.error_detail);
    // Workday is there with its counts.
    assert.deepEqual(readings?.find((r) => r.provider === 'workday'), { provider: 'workday', deferred: 71, attempted: 73 });
    // And the rule warnings did not turn 'unreadable' because of it.
    assert.deepEqual(parseRuleWarnings(close.update.error_detail), {
      // The list, intact.
      kind: 'warnings',
      // The one warning.
      warnings: ['experience_ceiling skipped: x'],
      // Far under the cap.
      truncated: false,
    });
  });
});
