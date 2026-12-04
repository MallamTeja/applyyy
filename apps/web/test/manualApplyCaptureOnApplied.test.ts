/* "I applied" captures the answers Teja typed on the form before it marks the row applied (2026-12-04).
 *
 * WHY. Teja ruled 2026-11-07 that his Manual-lane answers must grow answer_bank. The per-question Save
 * existed, but the bank had not grown since 2026-11-10: of 98 human moves to applied, only 2 had a bank
 * write within an hour. He clicks "I applied" and never the Save. So "I applied" on a card with unsaved
 * open questions now opens an inline panel first; with none it stays one click.
 *
 * No DOM lib in apps/web, so the click logic is pure (botCantApply.ts pressApplied / finishApplied) and the
 * panel is rendered statically. The fakes return { ok, error } as saveBankAnswer does; they never throw. */

// The .tsx loader; must be the first import so it runs before any component loads.
import './support/registerTsxHooks.ts';
// Strict asserts, like every web test.
import assert from 'node:assert/strict';
// node:test, the web suite's runner.
import { describe, it, before } from 'node:test';

// The pure module under test.
let mod: typeof import('../src/features/manual-apply/botCantApply.ts');
// The page module, for the panel.
let page: typeof import('../src/features/manual-apply/ManualApplyPage.tsx');
// The worker planner: the save key must be its questionKey.
let planner: typeof import('../../../worker/src/plan-fill.ts');
// Static markup, no DOM.
let render: (element: unknown) => string;
// Element factory, so this .ts file needs no JSX.
let h: typeof import('react').createElement;

before(async () => {
  // Plain .ts.
  mod = await import('../src/features/manual-apply/botCantApply.ts');
  // Transpiled by the hook.
  page = await import('../src/features/manual-apply/ManualApplyPage.tsx');
  // Relative import, as the web module does it.
  planner = await import('../../../worker/src/plan-fill.ts');
  // From the installed react-dom.
  render = (await import('react-dom/server')).renderToStaticMarkup as (element: unknown) => string;
  // React's factory.
  h = (await import('react')).createElement;
});

// One kit field as applyKit.ts parses it; `over` changes it per case.
const field = (label: string, over: Record<string, unknown> = {}) => ({ label, value: null, source: 'unanswered', required: true, inputType: 'text', options: [], ...over });

// A parsed kit state holding `fields`.
const kitOf = (fields: readonly unknown[]) => ({
  kind: 'kit',
  kit: { generatedAt: '2026-12-04T08:00:00Z', runId: null, formUrl: 'https://job-boards.greenhouse.io/acme/jobs/1', resume: null, fields, warnings: [] },
});

// Two answerable facts and one never-fill consent, as a real kit lists them.
const GRADING = 'What grading system does your degree use?';
// A second fact, so "once per non-empty answer" is measurable.
const NOTICE = 'What is your notice period?';
// The planner refuses consent labels: never a capture target.
const CONSENT = 'Do you consent to our privacy notice?';

// The capture targets for that kit against an empty, loaded bank.
const targets = () => mod.captureTargets(mod.openQuestions(kitOf([field(GRADING), field(NOTICE), field(CONSENT)]) as never), []);

// A save fake shaped like saveBankAnswer: records each call, answers { ok } or { ok:false, error }, never throws.
const fakeSave = (failKeys: readonly string[] = []) => {
  // Every call, in order: the bank row's key and the value saved.
  const calls: { key: string; value: unknown }[] = [];
  // The fake itself.
  const save = async (q: { key: string }, value: unknown) => {
    // Recorded before answering, as a real upsert would be sent.
    calls.push({ key: q.key, value });
    // supabase-js reports failure as data, so the store does too.
    return failKeys.includes(q.key) ? { ok: false, error: 'remote sync warning' } : { ok: true };
  };
  // Both handed back.
  return { calls, save };
};

describe('captureTargets', () => {
  // Only questions a saved answer clears, and only those the bank does not hold yet.
  it('lists answerable unbanked questions and drops never-fill and banked ones', () => {
    // The banked row for the grading question.
    const bank = [{ key: planner.questionKey(GRADING), asks: 'x', type: 'text', category: 'general', value: 'CGPA', defaultValue: null, why: '', needsHuman: false, timesUsed: 0, lastUsedAt: null, isCustom: true, attestedByHuman: true }];
    // Grading is banked, consent is never-fill: notice alone remains.
    const left = mod.captureTargets(mod.openQuestions(kitOf([field(GRADING), field(NOTICE), field(CONSENT)]) as never), bank as never);
    // By label.
    assert.deepEqual(left.map((q) => q.label), [NOTICE]);
  });

  // An unattested row (an agent's guess) does not fill eligibility questions, so Teja is still asked.
  it('offers a question whose bank row is not attested by a human', () => {
    // The grading row, written by an agent (attestedByHuman false).
    const bank = [{ key: planner.questionKey(GRADING), asks: 'x', type: 'text', category: 'general', value: 'CGPA', defaultValue: null, why: '', needsHuman: false, timesUsed: 0, lastUsedAt: null, isCustom: true, attestedByHuman: false }];
    // Still a target.
    const left = mod.captureTargets(mod.openQuestions(kitOf([field(GRADING)]) as never), bank as never);
    // By label.
    assert.deepEqual(left.map((q) => q.label), [GRADING]);
  });

  // Review fix 1: an essay answer keyed by its label would be pasted into every later form that asks the same words.
  it('never captures a textarea (essay / cover letter) answer', () => {
    // A long-answer question beside a short one.
    const left = mod.captureTargets(mod.openQuestions(kitOf([field('Why do you want to work here?', { inputType: 'textarea' }), field(NOTICE, { required: false })]) as never), []);
    // Only the short one, which is optional and still offered.
    assert.deepEqual(left.map((q) => q.label), [NOTICE]);
  });
});

describe('captureWaiting', () => {
  // Review fix 2: while the bank is still loading, a capturable question must not let "I applied" skip capture.
  it('waits while the bank is loading and a capturable question exists', () => {
    // The kit's questions.
    const qs = mod.openQuestions(kitOf([field(GRADING)]) as never);
    // Loading (null, no error): wait. Failed (error): no wait. Loaded: no wait.
    assert.deepEqual([mod.captureWaiting(qs, null, null), mod.captureWaiting(qs, null, 'network down'), mod.captureWaiting(qs, [], null)], [true, false, false]);
  });

  // Nothing capturable: never wait.
  it('does not wait when only never-fill or essay questions are open', () => {
    // A consent and an essay.
    const qs = mod.openQuestions(kitOf([field(CONSENT), field('Why us?', { inputType: 'textarea' })]) as never);
    // No wait.
    assert.equal(mod.captureWaiting(qs, null, null), false);
  });
});

describe('pressApplied', () => {
  // (a) Open questions: the panel opens and nothing is marked yet.
  it('opens the capture step instead of marking applied when questions are open', () => {
    // Counts mark calls.
    let marked = 0;
    // Pressed with two targets.
    const outcome = mod.pressApplied(targets(), () => { marked += 1; });
    // The capture step, no write.
    assert.deepEqual([outcome, marked], ['capture', 0]);
  });

  // (d) Nothing open: one click, as before.
  it('marks applied at once when there are no open questions', () => {
    // Counts mark calls.
    let marked = 0;
    // Pressed with no targets.
    const outcome = mod.pressApplied([], () => { marked += 1; });
    // Marked on the click.
    assert.deepEqual([outcome, marked], ['marked', 1]);
  });
});

describe('finishApplied', () => {
  // (b) One save per non-empty answer, under the planner key, then the mark.
  it('saves each non-empty answer under questionKey(label), then marks applied', async () => {
    // A recording save.
    const { calls, save } = fakeSave();
    // Order of events, save vs mark.
    const order: string[] = [];
    // Grading typed (with padding), notice left blank.
    const drafts = { [planner.questionKey(GRADING)]: '  CGPA out of 10 ', [planner.questionKey(NOTICE)]: '   ' };
    // The save choice.
    const result = await mod.finishApplied('save', targets(), drafts, async (q, v) => { order.push('save'); return save(q, v); }, () => { order.push('mark'); }, () => { order.push('reread'); }, async () => { order.push('rebuild'); });
    // Exactly one save, trimmed, under the planner's key; blank skipped.
    assert.deepEqual(calls, [{ key: planner.questionKey(GRADING), value: 'CGPA out of 10' }]);
    // Saved first, the bank re-read (review fix 4: a landed save always re-reads), the one kit rebuild, marked last.
    assert.deepEqual(order, ['save', 'reread', 'rebuild', 'mark']);
    // The result says so.
    assert.deepEqual([result.saved, result.failed, result.error], [1, [], null]);
  });

  // A failed save: say which, and leave the mark to Teja (the card would vanish with the notice otherwise).
  it('reports the failed question and does not mark applied on its own', async () => {
    // The notice save fails.
    const { calls, save } = fakeSave([planner.questionKey(NOTICE)]);
    // Counts mark calls.
    let marked = 0;
    // Both typed.
    const drafts = { [planner.questionKey(GRADING)]: 'CGPA', [planner.questionKey(NOTICE)]: '30 days' };
    // The save choice.
    // Counts re-reads.
    let reread = 0;
    const result = await mod.finishApplied('save', targets(), drafts, save, () => { marked += 1; }, () => { reread += 1; }, async () => undefined);
    // Both tried, one failed, by label, no mark, one re-read for the landed one, and the store's words carried (fix 5).
    assert.deepEqual([calls.length, result.saved, result.failed, marked, reread, result.error], [2, 1, [NOTICE], 0, 1, 'remote sync warning']);
  });

  // (c) Skip: the old behaviour, no bank write at all.
  it('marks applied with no bank write on the skip choice', async () => {
    // A recording save.
    const { calls, save } = fakeSave();
    // Counts mark calls.
    let marked = 0;
    // Typed answers are present but skipped.
    const drafts = { [planner.questionKey(GRADING)]: 'CGPA' };
    // The skip choice.
    await mod.finishApplied('skip', targets(), drafts, save, () => { marked += 1; }, () => undefined, async () => undefined);
    // No save, one mark.
    assert.deepEqual([calls.length, marked], [0, 1]);
  });

  // P14b (2026-12-04): the batch makes one dispatch-apply call, not one per landed save.
  it('finishApplied requests exactly one kit rebuild for N landed saves', async () => {
    // A recording save; both answers land.
    const { calls, save } = fakeSave();
    // Counts rebuild calls.
    let rebuilds = 0;
    // Both typed, so N = 2.
    const drafts = { [planner.questionKey(GRADING)]: 'CGPA', [planner.questionKey(NOTICE)]: '30 days' };
    // The save choice.
    await mod.finishApplied('save', targets(), drafts, save, () => undefined, () => undefined, async () => { rebuilds += 1; });
    // Two saves, ONE rebuild.
    assert.deepEqual([calls.length, rebuilds], [2, 1]);
  });

  // Nothing landed: nothing changed in the bank the worker reads, so no rebuild.
  it('no rebuild when nothing landed', async () => {
    // Every save fails.
    const { calls, save } = fakeSave([planner.questionKey(GRADING), planner.questionKey(NOTICE)]);
    // Counts rebuild calls.
    let rebuilds = 0;
    // Both typed, both fail.
    const drafts = { [planner.questionKey(GRADING)]: 'CGPA', [planner.questionKey(NOTICE)]: '30 days' };
    // The save choice.
    await mod.finishApplied('save', targets(), drafts, save, () => undefined, () => undefined, async () => { rebuilds += 1; });
    // Two tries, zero rebuilds.
    assert.deepEqual([calls.length, rebuilds], [2, 0]);
  });

  // Skip writes nothing, so it asks for nothing.
  it('skip makes no rebuild', async () => {
    // A recording save.
    const { save } = fakeSave();
    // Counts rebuild calls.
    let rebuilds = 0;
    // A typed answer that skip ignores.
    const drafts = { [planner.questionKey(GRADING)]: 'CGPA' };
    // The skip choice.
    await mod.finishApplied('skip', targets(), drafts, save, () => undefined, () => undefined, async () => { rebuilds += 1; });
    // No rebuild.
    assert.equal(rebuilds, 0);
  });

  // A rebuild that rejects never fails the capture: the answers are stored, the mark still happens.
  it('a failed rebuild still marks applied', async () => {
    // A recording save; it lands.
    const { save } = fakeSave();
    // Counts mark calls.
    let marked = 0;
    // One typed answer.
    const drafts = { [planner.questionKey(GRADING)]: 'CGPA' };
    // A rebuild that rejects, as a network drop past the store's own catch would.
    const result = await mod.finishApplied('save', targets(), drafts, save, () => { marked += 1; }, () => undefined, async () => { throw new Error('offline'); });
    // Saved, marked, no error surfaced.
    assert.deepEqual([result.saved, marked, result.error], [1, 1, null]);
  });
});

describe('AppliedCapturePanel', () => {
  // The panel as KitCard draws it after the press.
  const panel = (failed: readonly string[] = []) => render(h(page.AppliedCapturePanel, {
    rowId: 'row-1',
    targets: targets(),
    drafts: { [planner.questionKey(GRADING)]: 'CGPA out of 10' },
    onDraft: () => undefined,
    busy: false,
    failed,
    error: failed.length > 0 ? 'remote sync warning' : null,
    onSave: () => undefined,
    onSkip: () => undefined,
  } as never));

  // (a) What Teja sees instead of an instant mark: the question, both actions, his typed answer kept.
  it('asks to save, lists the open questions with prefilled inputs, and offers both actions', () => {
    // Rendered.
    const html = panel();
    // The prompt and both buttons.
    assert.match(html, /Save the answers you gave on the form\?/);
    // The save action.
    assert.match(html, />Save answers and mark applied</);
    // The skip action.
    assert.match(html, />Mark applied without saving</);
    // One input per target, the typed draft prefilled.
    assert.deepEqual([(html.match(/<input/g) ?? []).length, /value="CGPA out of 10"/.test(html)], [2, true]);
    // The never-fill consent is not offered.
    assert.equal(html.includes('privacy notice'), false);
  });

  // A failed save is named, with the way out.
  it('names the questions whose save failed', () => {
    // One failure.
    const html = panel([NOTICE]);
    // Named, as an alert.
    assert.match(html, /role="alert"[^>]*>[^<]*What is your notice period\?/);
    // With the store's own words (review fix 5).
    assert.match(html, /role="alert"[^>]*>[^<]*remote sync warning/);
  });

  // Review fix 6: an optional question says so, so Teja knows he may leave it blank.
  it('marks an optional question "optional"', () => {
    // NOTICE optional in this kit.
    const ts = mod.captureTargets(mod.openQuestions(kitOf([field(GRADING), field(NOTICE, { required: false })]) as never), []);
    // Rendered.
    const html = render(h(page.AppliedCapturePanel, { rowId: 'r', targets: ts, drafts: {}, onDraft: () => undefined, busy: false, failed: [], error: null, onSave: () => undefined, onSkip: () => undefined } as never));
    // Only the optional one carries the word.
    assert.deepEqual([(html.match(/\(optional\)/g) ?? []).length, /What is your notice period\? \(optional\)/.test(html)], [1, true]);
  });

  // Review fix 7: the heading is the focus target when the panel opens (focusable without joining the tab order).
  it('makes its heading a focus target', () => {
    // Rendered.
    const html = panel();
    // tabindex -1 on the heading.
    assert.match(html, /<h3[^>]*tabindex="-1"[^>]*>Save the answers/);
  });
});

describe('KitCard "I applied" while the bank loads (review fix 2)', () => {
  // The card under a router, with the bank state given.
  const card = async (answers: unknown) => {
    // Router for the card's links.
    const { MemoryRouter } = await import('react-router-dom');
    // An approved row with one capturable question.
    const r = { id: 'row-2', status: 'approved', label: 'SWE at Acme', applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/1', stamp: '2026-12-04T08:00:00+00:00', approvedAt: null, resume: null, jobTitle: 'SWE', company: 'Acme', blockReason: null, atsProvider: 'greenhouse' };
    // Rendered statically.
    return render(h(MemoryRouter, null, h(page.KitCard, { row: r, kit: kitOf([field(GRADING)]), resolve: { locked: false, frozen: false, onMove: () => undefined }, answers } as never)));
  };
  // The "I applied" button's opening tag.
  const appliedButton = (html: string) => html.match(/<button[^>]*aria-label="I applied \(mark applied\): SWE at Acme"[^>]*>/)?.[0] ?? '';

  // Loading: off, with the reason in its note, so capture is never silently skipped.
  it('disables "I applied" with "Reading your answer bank…" while the bank loads', async () => {
    // Loading state.
    const html = await card({ bank: null, error: null, onSaved: () => undefined });
    // Disabled, and the note beside it says why.
    assert.deepEqual([/disabled=""/.test(appliedButton(html)), /id="kit-applied:row-2"[^>]*>Reading your answer bank…/.test(html)], [true, true]);
  });

  // Failed read: saving is off anyway (the card's alert says so), so one click stays.
  it('keeps "I applied" one click when the bank read failed', async () => {
    // Failed state.
    const html = await card({ bank: null, error: 'network down', onSaved: () => undefined });
    // Found and enabled.
    assert.deepEqual([appliedButton(html) !== '', /disabled=""/.test(appliedButton(html))], [true, false]);
  });
});
