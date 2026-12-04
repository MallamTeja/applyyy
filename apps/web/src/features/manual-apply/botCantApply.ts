/* Why the bot cannot apply to a row, and which of its open questions Teja can answer from the card
 * (Teja, 2026-11-07 22:55 IST: "if something is not able to apply by bots, take the kit and push the
 * job into the manual section ... I will answer those questions ... so the answer bank grows").
 *
 * THE REASON LINE reads only what was recorded: the row's own block_reason (while it is parked), the
 * kit's skip code, the job's Workday signal, and the kit's open required fields. Nothing recorded means
 * no reason, and the card prints "—": a guessed reason would send Teja to fix the wrong thing (§6).
 *
 * THE QUESTIONS come from the kit's FIELDS (no answer; required first, optional too since 2026-12-04, but an
 * optional one only when a saved answer would fill it), never from parsing its warning strings,
 * which are free text that also carries walls, drift and resume notes. Whether a question gets an input
 * is asked of the worker's REAL planner (savedAnswerWouldClear, the Answer bank page's own check): the
 * planner never fills consent/certify/birth/pay-history labels or any checkbox, and an input whose
 * answer the bot never uses would be a dead control (orchestrator ruling, 2026-11-07 23:31). The save
 * key is the planner's questionKey, so an answer saved here is exactly the one the next kit fills.
 *
 * "I APPLIED" CAPTURES (2026-12-04): captureTargets / pressApplied / finishApplied are the card's "I applied" logic,
 * pure so it is tested without a DOM: with unsaved open questions the press opens an inline panel that saves
 * his answers before the mark; with none it stays one click.
 *
 * Pure: tested in test/manualApplyBotCantApply.test.ts without a DOM. */

// The planner's own key for a label (accents folded, then normalised): what the bank row must be saved under.
import { questionKey } from '../../../../../worker/src/plan-fill.ts';
// The one Workday predicate, shared with apply-one's guard and the rehearse CLI (zero imports, browser-safe).
import { isWorkdayJob } from '../../../../../worker/src/workday.ts';
// The Answer bank page's planner check, input choice, answered rule and save row, reused so the two pages agree.
import { cardToBankQuestion, inputFor, isAnswered, savedAnswerWouldClear } from '../settings/unansweredQuestionsView.ts';
// Types only: the input kinds the card renders.
import type { CardInput } from '../settings/unansweredQuestionsView.ts';
// Type only: the bank's question shape.
import type { BankQuestion, KitRefresh } from '../settings/answerBankStore.ts';
// Types only: the shared enums for the save type, the park reason and the planner's field kind.
import type { AnswerType, BlockReason, UnansweredFieldKind } from '@applyy/shared-types';
// Types only: the parsed kit.
import type { KitField, KitInputType, KitState } from './applyKit';
// Type only: the card's row.
import type { ManualApplyRow } from './manualApplyData';

// The Workday line: one reason, whichever signal (host, provider, login_required park) found it.
const WORKDAY = 'Workday needs a candidate account';
// The robots line: the kit worker's skip and the applier's park say the same thing.
const ROBOTS = "the site's robots.txt refuses bots";

/* Words for each park reason. A Record over the closed union, so a new enum value fails tsc here until it is
   given words. robots_refused and login_required are listed for completeness; the function folds them into
   ROBOTS and (on a Workday job) WORKDAY so a reason is never said twice. */
const PARK_WORDS: Readonly<Record<BlockReason, string>> = {
  // An anti-bot challenge the bot must never solve.
  captcha: 'a captcha stops the bot',
  // A code sent to Teja's phone or email.
  mfa: 'the site asks for a verification code',
  // Covered by the question count when the kit lists them; said plainly when it does not.
  unanswerable_question: 'a required question has no answer',
  // A form shape no adapter handles.
  unsupported_form: 'the bot cannot read this form',
  // An account wall (a password field on the page, or the Workday guard).
  login_required: 'the site asks for a candidate account',
  // Submitted, outcome unknown: Teja checks the receipt.
  submission_unconfirmed: 'the bot could not confirm its submit',
  // The worker named no category; System health holds its detail.
  other: 'the worker parked it (see System health)',
  // Folded into ROBOTS.
  robots_refused: ROBOTS,
};

// The real park reasons, for the shape check on the untrusted column value.
const PARK_KEYS: ReadonlySet<string> = new Set(Object.keys(PARK_WORDS));

/** True for a kit field that is still Teja's to answer: no answer, and not the resume upload (a file field
 * takes the downloaded resume; it is not a question). OPTIONAL fields count since 2026-12-04: his answers to
 * them grow the bank too (Teja's 2026-11-07 ruling), so the next form that asks them is filled. */
function isOpen(field: KitField): boolean {
  // Unanswered, required or not; files left out.
  return (field.source === 'unanswered' || field.value === null) && field.inputType !== 'file';
}

/** The open questions of a kit, required ones first (they stop the submit), each group in form order; none for
 * any other kit state. */
function openFields(kit: KitState): readonly KitField[] {
  // Only a real kit has fields.
  if (kit.kind !== 'kit') return [];
  // The open fields, in form order.
  const open = kit.kit.fields.filter(isOpen);
  // Required first: a stable split keeps form order inside each group.
  return [...open.filter((f) => f.required), ...open.filter((f) => !f.required)];
}

/** The reasons the bot cannot apply to this row, in the order Teja acts on them; empty when none is recorded. */
export function botCantApplyReasons(row: Pick<ManualApplyRow, 'status' | 'blockReason' | 'applyUrl' | 'atsProvider'>, kit: KitState): readonly string[] {
  // A Set keeps first-insertion order and drops a reason two signals both found.
  const reasons = new Set<string>();
  // Workday by host or provider: known before the worker ever claims the row.
  const workday = isWorkdayJob(typeof row.applyUrl === 'string' ? row.applyUrl : null, typeof row.atsProvider === 'string' ? row.atsProvider : null);
  // Said first: nothing else on a Workday form matters to the bot.
  if (workday) reasons.add(WORKDAY);
  // The kit worker refused to read the form for robots.txt.
  if (kit.kind === 'skipped' && kit.code === 'robots_refused') reasons.add(ROBOTS);
  // W29: the kit worker found no form URL on the job, so the bot has nothing to open either.
  if (kit.kind === 'skipped' && kit.code === 'no_apply_url') reasons.add('the job has no form link');
  // The open REQUIRED questions, counted from the kit's fields: an optional gap never stops the bot.
  const open = openFields(kit).filter((f) => f.required).length;
  // The park reason, only while parked (the column may outlive the park) and only a real enum value.
  const park = row.status === 'blocked_needs_human' && typeof row.blockReason === 'string' && PARK_KEYS.has(row.blockReason) ? (row.blockReason as BlockReason) : null;
  // Folded: a Workday job's account wall is the Workday line; listed questions are the count below.
  if (park !== null && !(park === 'login_required' && workday) && !(park === 'unanswerable_question' && open > 0)) reasons.add(PARK_WORDS[park]);
  // The count, singular or plural.
  if (open > 0) reasons.add(`${open} question${open === 1 ? '' : 's'} need${open === 1 ? 's' : ''} you`);
  // In insertion order.
  return [...reasons];
}

/* One open question on the card. */
export interface OpenQuestion {
  // The planner's key for the label: the answer_bank key the save writes.
  readonly key: string;
  // UNTRUSTED form label, rendered as text only.
  readonly label: string;
  // True when a saved answer would make the planner fill it; false = "answer it on the form".
  readonly answerable: boolean;
  // Which input the card draws.
  readonly input: CardInput;
  // Whether the form requires it: an optional one is labelled "optional", so Teja knows a blank is fine.
  readonly required: boolean;
  // The answer_bank type the save writes.
  readonly answerType: AnswerType;
  // The form's options; empty when none were read.
  readonly options: readonly string[];
}

/* The kit's input type as the planner's field kind. A kit 'select' may have been a native select or a
   combobox; the planner treats both alike when no options are passed (savedAnswerWouldClear passes none). */
const PLANNER_KIND: Readonly<Record<Exclude<KitInputType, 'file'>, UnansweredFieldKind>> = {
  // Typed answer.
  text: 'text',
  // Long answer.
  textarea: 'textarea',
  // A dropdown.
  select: 'native_select',
  // One radio group.
  radio: 'radio_group',
  // A single box: the planner refuses every one.
  checkbox: 'checkbox',
  // Unknown control: asked as plain text, the planner's most permissive kind, so it is never wrongly hidden.
  other: 'text',
};

/** The kit's open questions, required first, each with whether the card offers an input. An optional question
 * the planner never fills (consent, declaration, checkbox) is dropped: nothing requires it and a saved answer
 * would never be used, so listing it is noise. A required one stays, with its "answer it on the form" line. */
export function openQuestions(kit: KitState): readonly OpenQuestion[] {
  // Built per field, then filtered on the planner's verdict for the optional ones.
  const all = openFields(kit).map((field) => {
    // isOpen dropped files, so the cast only narrows what the filter already proved.
    const kind = PLANNER_KIND[field.inputType as Exclude<KitInputType, 'file'>];
    // The key the planner looks this label up by.
    const key = questionKey(field.label);
    // The form's options; a kit field without any carries null, which is "none read", never a list.
    const options = field.options ?? [];
    // Input and save type, by the Answer bank page's own rule (null options = free text); copied, its param is mutable.
    const { input, answerType } = inputFor({ field_kind: kind, options: options.length > 0 ? [...options] : null });
    // Asked of the real planner: would an attested answer under this key fill it?
    const answerable = savedAnswerWouldClear({ question_key: key, question_text: field.label, field_kind: kind });
    // The card's question.
    return { key, label: field.label, answerable, input, answerType, options, required: field.required };
  });
  // Required always; optional only when a saved answer would fill it.
  return all.filter((q) => q.required || q.answerable);
}

/** True for a question "I applied" may capture: answerable and not a textarea. An essay or cover-letter answer
 * saved under its label key would be pasted into every later form that asks the same words, for another company
 * (review, 2026-12-04); those stay on the per-question Save, where saving one is a deliberate act. */
function capturable(q: OpenQuestion): boolean {
  // Answerable by the planner, and short.
  return q.answerable && q.input !== 'textarea';
}

/** The questions "I applied" asks Teja to save before it marks the row: capturable, not yet banked (an unattested
 * row does not count as banked, so it is still asked). A bank that did not load gives none, because saveBankAnswer
 * refuses every write after a failed read; captureWaiting covers the still-loading case. */
export function captureTargets(questions: readonly OpenQuestion[], bank: readonly BankQuestion[] | null): readonly OpenQuestion[] {
  // No bank, no saves.
  if (bank === null) return [];
  // Capturable and not in the bank yet (isBanked is the Answer bank page's attested rule).
  return questions.filter((q) => capturable(q) && !isBanked(bank, q));
}

/** True while "I applied" must wait: the bank is still loading (no rows, no error) and a capturable question is
 * open. Without it a click during the load would mark applied with no capture, silently (review, 2026-12-04).
 * A FAILED read does not wait: saving is off then, the card's alert says so, and one click stays. */
export function captureWaiting(questions: readonly OpenQuestion[], bank: readonly BankQuestion[] | null, error: string | null): boolean {
  // Loading, and something would be asked once it lands.
  return bank === null && error === null && questions.some(capturable);
}

/** The "I applied" press (2026-12-04). Open questions open the capture panel, so his typed answers reach the bank
 * (98 applied moves since 11-07, 2 with a bank write: the per-question Save was never pressed). None: marked on
 * the click, as Teja's one-click ruling (2026-11-21 14:45) says. */
export function pressApplied(targets: readonly OpenQuestion[], mark: () => void): 'capture' | 'marked' {
  // Something to capture: no write yet, the panel asks first.
  if (targets.length > 0) return 'capture';
  // Nothing to capture: one click.
  mark();
  // Said, so the caller does not open the panel.
  return 'marked';
}

/* The bank write the panel uses: saveBankAnswer's shape, injected so the test drives it with a fake. */
type SaveAnswer = (question: BankQuestion, value: string) => Promise<{ readonly ok: boolean; readonly error?: string }>;

/** The panel's two actions. 'skip' marks applied with no bank write (the old behaviour). 'save' saves each
 * non-empty answer (trimmed: the worker types the stored text exactly; a blank is never stored as ""), re-reads
 * the bank when any landed (so a landed one leaves the panel), then marks applied ONLY when every save landed.
 * On a failure the row is not marked: marking re-reads the page and the card (with the failure notice) would
 * vanish; the panel names the failed labels, with the store's first error, and keeps "Mark applied without saving". */
export async function finishApplied(
  // Which button was pressed.
  choice: 'save' | 'skip',
  // The panel's questions.
  targets: readonly OpenQuestion[],
  // What Teja typed, by planner key.
  drafts: Readonly<Record<string, string>>,
  // saveBankAnswer in the page, a fake in the test.
  save: SaveAnswer,
  // The card's applied move.
  mark: () => void,
  // The page's bank re-read, after any landed save.
  reread: () => void,
  // The ONE kit rebuild for the whole batch (requestKitRebuild in the page, a fake in the test). Required, not
  // defaulted: `save` must be a no-rebuild save, and a forgotten rebuild here would silently leave kits stale.
  rebuild: () => Promise<unknown>,
): Promise<{ readonly saved: number; readonly failed: readonly string[]; readonly error: string | null }> {
  // Skip: no bank write at all.
  if (choice === 'skip') {
    // The old one-click move.
    mark();
    // Nothing saved, nothing failed.
    return { saved: 0, failed: [], error: null };
  }
  // Landed saves, counted so the caller can re-read the bank.
  let saved = 0;
  // Labels whose save did not land, for the panel's alert.
  const failed: string[] = [];
  // The store's first failure text, shown in the alert so Teja knows what broke (a blocked read, a sync error).
  let error: string | null = null;
  /* Sequential only for simplicity: order does not matter. `save` makes no kit rebuild of its own (the page passes
     saveBankAnswer with rebuild=false, P14b 2026-12-04), so N answers make ONE dispatch-apply call, after the loop. */
  for (const q of targets) {
    // Trimmed draft; '' when untouched.
    const value = (drafts[q.key] ?? '').trim();
    // Empty: skipped, never saved as "".
    if (value === '') continue;
    // The store reports failure as data; a throw (a broken client) is treated the same, never lost.
    const res: { readonly ok: boolean; readonly error?: string } = await save(openQuestionToBankQuestion(q), value).catch((err: unknown) => ({ ok: false, error: String(err) }));
    // Counted on success.
    if (res.ok) saved += 1;
    // On failure: named for the alert.
    else failed.push(q.label);
    // The first failure's words kept; later ones usually repeat it.
    if (!res.ok && error === null) error = res.error ?? 'Save failed.';
  }
  // Any landed: re-read, so the bank and the panel show what is stored.
  if (saved > 0) reread();
  /* One rebuild for the batch, only when a save landed. "saved > 0" is enough, no landed-remote signal needed:
     a save is local-only only when the client is null, and the page's rebuild uses the same module client, so
     requestKitRebuild(null) returns without a call. A signed-in tab's client is never null. */
  if (saved > 0) {
    // Swallowed: the answers are stored and the daily sweep still runs, so a rebuild failure never fails the capture.
    await rebuild().catch(() => undefined);
  }
  // Marked only when nothing failed, so the failure stays on screen.
  if (failed.length === 0) mark();
  // Both counts and the first error back to the panel.
  return { saved, failed, error };
}

/** True when the loaded bank already holds the answer the worker will use for this question. */
export function isBanked(bank: readonly BankQuestion[], question: OpenQuestion): boolean {
  // The Answer bank page's rule, so a question hidden there is hidden here.
  return isAnswered(new Map(bank.map((q) => [q.key, q])), question.key);
}

/** The BankQuestion the card's Save hands to saveBankAnswer: the Answer bank page's own builder. */
export function openQuestionToBankQuestion(question: OpenQuestion): BankQuestion {
  // Same row shape as an Unanswered-questions save, marked as answered on Manual apply.
  return cardToBankQuestion({ key: question.key, text: question.label, answerType: question.answerType }, 'Manual apply');
}

/** The card's line after a Save that landed, saying whether the kit rebuild it asked for started (peer 4, 2026-11-08).
 *  `undefined` is a local-only save (no Supabase client): the worker never reads it, so no rebuild was asked. */
export function savedLine(kitRefresh: KitRefresh | undefined): string {
  // Started: the sweep rebuilds every stale kit; a run takes 1-2.5 min (apply-kit.yml runs, 2026-11-07).
  if (kitRefresh === 'requested') return 'Saved to your answer bank. Kit rebuild started; press Refresh kits in about 3 minutes.';
  // Not started: the answer is stored, and the next scheduled sweep still uses it.
  if (kitRefresh === 'failed') return 'Saved to your answer bank, but the kit rebuild could not be started; the next scheduled kit run fills it.';
  // Local only: say what is true and no more.
  return 'Saved in this browser only. The bot reads your answer bank, so sign in and save again.';
}
