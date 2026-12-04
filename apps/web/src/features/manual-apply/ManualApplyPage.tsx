/* Manual apply: every job the operator must apply to BY HAND, with the whole form pre-answered from
 * our own data, so a captcha-protected application takes a minute (2026-10-24).
 *
 * WHY THIS PAGE. Greenhouse's captcha refuses CI submits, so some applications can only be sent from
 * Teja's own browser. The worker writes a "kit" per application (applyKit.ts has the contract); this
 * page lays it out in FORM ORDER with a Copy button per answer, the resume to download, and the
 * existing resolve buttons, so nothing has to be looked up while the form is open.
 *
 * WHAT IT REUSES (ponytail): the resolves are the System health RecoveryQueue components themselves
 * (same confirm, locks and advance_application_status path), the link guard is safeHref, and the
 * lanes are humanLanes.ts MANUAL_ACTION_STATUSES. Nothing here writes a status except through them.
 *
 * RESOLVE ON THE CARD (2026-11-05, Teja): every card carries "I applied (mark applied)" and
 * "Failed / skip", so a job applied to by hand is recorded where it was applied from. The buttons are
 * RecoveryMoves and the write is useRecoveryMoves, the very pieces the System health queues use; the
 * moves come from the graph (approved gained both human edges in migration 20261105121500), narrowed
 * to those two by kitResolveMoves. A card at `applying` has none: the worker owns that row. A card in a
 * manual-action lane (needs_verification, blocked_needs_human) has them too since 2026-11-07, and the
 * "After you apply" lane queues left this page: two sets of buttons for one row would mean two lock owners
 * that cannot see each other's moves. Those queues, with each row's cause and receipt, stay on System health.
 * ONE CLICK (2026-11-21, Teja 14:45): "I applied" is MarkAppliedButton, which writes on the click (no confirm);
 * only "Failed / skip" still goes through RecoveryMoves' inline confirm. Same write path (useRecoveryMoves).
 * CAPTURE ON APPLIED (2026-12-04): a card with unsaved open questions turns that click into an inline "Save the
 * answers you gave on the form?" panel, because the per-question Save was never pressed and the bank stopped
 * growing; with none it is still one click (botCantApply.ts pressApplied / finishApplied hold the rule).
 *
 * LEFT YOUR QUEUE (2026-11-07): below the cards, a collapsed audit list of approved jobs that left the queue
 * without being applied (leftQueue.ts reads it, LeftQueueSection.tsx draws it). Its one move, Re-open
 * (failed -> needs_verification), is a second useRecoveryMoves logged as 'manual_apply_reopen'. Its rows are
 * never cards (no card status is in it), so each row still has one lock owner on this page. */

// State for the read, the per-field copy feedback and the resume download.
import { useCallback, useEffect, useRef, useState } from 'react';
// Type only: the status union, for the move filter.
import type { ApplicationStatus } from '../../data/contract';
// The component return type, as elsewhere.
import type { ReactElement } from 'react';
// In-app link to the Answer bank, without a full page reload.
import { Link } from 'react-router-dom';
// The page heading, looked up from routes.ts so it matches the rail.
import { PageHeader } from '../../app/PageHeader';
// The one gate between untrusted URLs and an href.
import { safeHref } from '../../app/safeHref';
// The shared client, for the signed resume URL.
import { supabase } from '../../data/supabase';
// The two manual-action lanes whose resolves this page offers, shared with System health and the badge.
import { MANUAL_ACTION_STATUSES, heldReason, screenMoves } from '../../data/humanLanes';
// The working resolve queues, reused whole, and their manual-action wording.
import { RecoveryMoves, RecoveryNotes, manualActionMeaning, manualActionVerb, useRecoveryMoves } from '../health/RecoveryQueue';
// The kit's "Copy all" text.
import { copyAllText } from './applyKit';
// Types only: a kit, a field, the per-application state and a skip code.
import type { ApplyKit, KitField, KitSkipCode, KitState } from './applyKit';
// The Approval page's tailored-resume preview with its Download PDF, reused whole (never forked) so the
// resume printed here is byte-for-byte the one approved.
import { ResumePreview } from '../resume-preview/ResumePreview';
// The page's reads.
import { loadManualApply } from './manualApplyData';
// Why the bot cannot apply, and the open questions the card offers inputs for (pure, unit tested).
import { botCantApplyReasons, captureTargets, captureWaiting, finishApplied, isBanked, openQuestionToBankQuestion, openQuestions, pressApplied, savedLine } from './botCantApply';
// Type only: one open question.
import type { OpenQuestion } from './botCantApply';
// The Answer bank's own read and browser save: no agent key, so the trigger stamps the answer as Teja's (attested).
import { loadAnswerBank, requestKitRebuild, saveBankAnswer } from '../settings/answerBankStore';
// Type only: the loaded bank's question shape.
import type { BankQuestion } from '../settings/answerBankStore';
// The pure rules behind the preview toggle and the select-choices display.
import { pressPreview } from './previewToggle';
// Same, for the choices.
import { choiceView } from './fieldChoices';
// Type only: one row.
import type { ManualApplyRow } from './manualApplyData';
// The "Left your queue" read and its one status rule (failed -> needs_verification), owned by the data module.
import { loadLeftQueue, reopenTarget } from './leftQueue';
// Type only: the section's three read states.
import type { LeftQueueRead } from './leftQueue';
// The pure section view: everything it shows and does arrives as props from this page.
import { LeftQueueSection } from './LeftQueueSection';
// The recovery queues' table styles, reused rather than copied.
import '../health/health.css';
// This page's own styles.
import './ManualApply.css';

// The private bucket the worker uploads attached resumes to (supabase-gateway.ts resumeBucket default).
const RESUME_BUCKET = 'resumes';
// A signed link only needs to outlive one click.
const SIGNED_URL_SECONDS = 60;

/* One copy button. Shows "Copied" on success and says so when the browser refuses, because a silent
   failure would have the operator paste whatever was on the clipboard before. */
export function CopyButton(props: { readonly text: string; readonly what: string }): ReactElement {
  // idle, copied, or failed: the visible feedback.
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  // One click: write, then report.
  const copy = async (): Promise<void> => {
    try {
      // The async clipboard API; rejects without permission or outside a secure context.
      await navigator.clipboard.writeText(props.text);
      // Confirmed.
      setState('copied');
    } catch {
      // Refused: the operator must select the text by hand, and is told so.
      setState('failed');
    }
  };
  return (
    /* The button and its feedback travel together. */
    <span className="kit-copy">
      {/* type=button so it can never submit anything; aria-label names what is copied. */}
      <button type="button" className="kit-copy__button" aria-label={`Copy ${props.what}`} onClick={() => void copy()}>
        {/* The verb, or the confirmation. */}
        {state === 'copied' ? 'Copied' : 'Copy'}
      </button>
      {/* Only on failure: what to do instead. role=status so it is announced. */}
      {state === 'failed' ? <span className="kit-copy__failed" role="status">Copy blocked by the browser: select the text and copy it by hand.</span> : null}
    </span>
  );
}

/* The resume download: a short-lived signed URL from the private bucket, fetched on click so a stale
   link is never on screen. Errors are shown beside the button. */
function ResumeDownload(props: { readonly resume: NonNullable<ApplyKit['resume']> }): ReactElement {
  // The last failure, or null.
  const [error, setError] = useState<string | null>(null);
  // One click: sign, then navigate to the attachment (download) URL.
  const download = async (): Promise<void> => {
    // No client: said.
    if (supabase === null) return setError('Not connected to the database.');
    // Signed for one minute, with the kit's file name as the download name; RLS limits it to the owner's prefix.
    const { data, error: signError } = await supabase.storage.from(RESUME_BUCKET).createSignedUrl(props.resume.storagePath, SIGNED_URL_SECONDS, { download: props.resume.fileName });
    // supabase-js returns the error; it does not throw.
    if (signError || !data?.signedUrl) return setError(signError?.message ?? 'No download link was returned.');
    // Cleared on success.
    setError(null);
    // The URL carries Content-Disposition: attachment, so this downloads and the page stays.
    window.location.assign(data.signedUrl);
  };
  return (
    /* Button plus its error line. */
    <span className="kit-resume">
      {/* Names the file, so the operator knows which version is attached. */}
      <button type="button" className="kit-resume__button" onClick={() => void download()}>Download resume ({props.resume.fileName})</button>
      {/* The failure, when there is one. */}
      {error !== null ? <span className="kit-copy__failed" role="alert">{error}</span> : null}
    </span>
  );
}

/* The id of a row's tailored-resume block: the preview button's aria-controls and its open target, from one
   function so the two can never drift apart. */
const resumeBlockId = (rowId: string): string => `tailored-resume-${rowId}`;

/* "Resume preview" / "Hide preview", beside the download (Teja, 2026-11-06; made a real toggle 2026-11-07
   after pressing it a second time did nothing). The preview sits inline in the card's <details> below: a
   press opens it (and scrolls to it) or closes it, and the label and aria-expanded follow the element, so
   the button also stays right when the operator clicks the <details> summary directly. Shown only when the
   row has a valid snapshot: otherwise it controls nothing. */
function ResumePreviewButton(props: { readonly rowId: string }): ReactElement {
  // Whether the block is open. Starts false because the card renders the block closed (Teja, 2026-11-07
  // 11:11 IST); the effect below still reads the real element in case that ever changes.
  const [open, setOpen] = useState(false);
  // Keep the label in step with the element, whoever toggles it (this button or the native summary).
  useEffect(() => {
    // The block this button controls; absent only if the card was re-rendered away.
    const block = document.getElementById(resumeBlockId(props.rowId));
    // Not a <details>: nothing to follow.
    if (!(block instanceof HTMLDetailsElement)) return undefined;
    // Read the element's real state once (the operator may have collapsed it before this mounted).
    setOpen(block.open);
    // The browser fires "toggle" after every open/close, from the button, the summary or the keyboard.
    const sync = (): void => setOpen(block.open);
    // Listening on the element itself, not the document, so other cards' blocks cannot disturb this label.
    block.addEventListener('toggle', sync);
    // Removed on unmount so a re-rendered card does not leak listeners.
    return () => block.removeEventListener('toggle', sync);
  }, [props.rowId]);
  // One press: toggle the element (pressPreview owns the rule and is unit tested), then show what it reports.
  const press = (): void => {
    // The block this button controls.
    const block = document.getElementById(resumeBlockId(props.rowId));
    // Only a real <details> is toggled; anything else is treated as "no block".
    setOpen(pressPreview(block instanceof HTMLDetailsElement ? block : null));
  };
  return (
    /* Same class as the download button so the two read as a pair; aria-controls names the block, aria-expanded its state. */
    <button type="button" className="kit-resume__button kit-resume__preview" aria-controls={resumeBlockId(props.rowId)} aria-expanded={open} onClick={press}>{open ? 'Hide preview' : 'Resume preview'}</button>
  );
}

/* A select/radio field's choices (Teja, 2026-11-07): a matched answer shows only its own option, no choices
   read shows nothing, and everything else sits behind a native disclosure with its count, never a wall of text.
   Exported (2026-11-07) so the Applied page's prepared answers draw choices exactly as this page does. */
export function FieldChoices(props: { readonly field: KitField }): ReactElement | null {
  // What to show for this answer against these options (pure, unit tested).
  const view = choiceView(props.field.value, props.field.options);
  // No options were read.
  if (view.kind === 'none') return null;
  // The answer names its option: just that, the exact one to pick.
  if (view.kind === 'matched') return <span className="kit-field__options">Choices: {view.picks.join(' | ')}</span>;
  return (
    /* Closed by default: the list is a lookup, not something to read. */
    <details className="kit-field__choices">
      {/* The count says how long the list is before it is opened. */}
      <summary>Show {view.options.length} choices</summary>
      {/* Every option, still reachable for a manual pick. */}
      <span className="kit-field__options">{view.options.join(' | ')}</span>
    </details>
  );
}

/* One field row: label, answer, provenance, and a Copy button where pasting makes sense. */
function KitFieldRow(props: { readonly field: KitField; readonly index: number }): ReactElement {
  // Destructured for readability.
  const { field, index } = props;
  // A required field we have no answer for: the one thing that will stop the submit.
  const missing = field.required && (field.source === 'unanswered' || field.value === null);
  return (
    /* data-field-index pins form order for the tests and for anyone inspecting the page. */
    <li className={missing ? 'kit-field kit-field--missing' : 'kit-field'} data-field-index={index}>
      {/* The form's label, with the required marker the form itself shows. */}
      <span className="kit-field__label">
        {/* The label text. */}
        {field.label}
        {/* Required marker, spelled out for screen readers. */}
        {field.required ? <span className="kit-field__required" aria-label="required"> *</span> : null}
      </span>
      {/* The answer, selectable as plain text so a blocked clipboard still leaves a way to copy it. */}
      <span className="kit-field__value">{field.value ?? 'No answer'}</span>
      {/* Where the answer came from, so trust can be judged before pasting. */}
      <span className="kit-field__source">{field.source.replace('_', ' ')}</span>
      {/* The choices of a select or radio, so a value can be matched to the option list. */}
      <FieldChoices field={field} />
      {/* Copy for typed answers; a file input takes the downloaded resume instead. */}
      {field.inputType !== 'file' && field.value !== null ? <CopyButton text={field.value} what={field.label} /> : null}
      {/* The file input's instruction. */}
      {field.inputType === 'file' ? <span className="kit-field__hint">Attach the downloaded resume.</span> : null}
      {/* A required gap points at where it gets answered once, for every later form. */}
      {missing ? <Link className="kit-field__fix" to="/answer-bank">Answer this in the Answer bank</Link> : null}
    </li>
  );
}

// The only moves a card offers: finishing the application, either way. Other human edges (approved ->
// passed_filters, blocked_needs_human -> dropped_filter) stay on their own screens.
const KIT_RESOLVES: readonly ApplicationStatus[] = ['applied', 'failed'];

/* The resolve moves a card at `status` offers: the graph's human edges, narrowed to KIT_RESOLVES. From the
   graph, so a status without the edge gets no button the database would refuse. Exported for the test.
   LANE ROWS INCLUDED since 2026-11-07: Teja applied to Gushwork 207dd30d (needs_verification) by hand and
   found no way to record it, because the buttons sat in a queue below every card. The card now owns them,
   and the duplicate queue left this page, so each row still has exactly one lock owner here. */
export function kitResolveMoves(status: ApplicationStatus): readonly ApplicationStatus[] {
  // Graph first, then the narrowing; order follows the graph.
  return screenMoves(status).filter((to) => KIT_RESOLVES.includes(to));
}

/* What a card needs to resolve its row: the lock state and the confirmed write. The page owns both. */
export interface KitResolve {
  // A move is in flight on this row, or its last one ended unknown.
  readonly locked: boolean;
  // Its last move ended unknown: reload before moving it again.
  readonly frozen: boolean;
  // The write: "applied" calls it on the click itself, "failed" from the inline confirm's Confirm.
  readonly onMove: (to: ApplicationStatus) => void;
}

/* "I applied (mark applied)" as ONE click (Teja 2026-11-21 14:45: marking applied is one click everywhere, no
   confirm). Same look, name and meaning line as the RecoveryMoves button it replaces, so the card reads the same.
   Still safe without a confirm: the write is useRecoveryMoves.move (a ref lock drops a double click) and
   advance_application_status carries the row's updated_at, so a row that changed meanwhile is refused (PT409). */
/* `onPress` since 2026-12-04: the card decides what a press does (pressApplied), so open questions can open the
   capture panel first; with none it still calls resolve.onMove('applied') on the click. */
/* `wait` (2026-12-04 review): a reason the press must wait (the answer bank still loading), shown in the note and
   keeping the button off, so a click during the load never skips the capture panel silently. */
export function MarkAppliedButton(props: { readonly row: ManualApplyRow; readonly resolve: KitResolve; readonly onPress: () => void; readonly wait: string | null }): ReactElement {
  // Destructured for readability.
  const { row, resolve, onPress, wait } = props;
  // A held edge (HELD_HUMAN_EDGES) keeps the button off with its reason, as RecoveryMoves does.
  const held = heldReason(row.status, 'applied');
  // The id the button's description points at; distinct from RecoveryMoves' `${confirmId}:${to}` ids.
  const noteId = `kit-applied:${row.id}`;
  return (
    /* The recovery move layout, so it lines up with Failed / skip below it. */
    <div className="recovery__move">
      {/* type=button: never a form submit. */}
      <button type="button" className="health-recovery-button" disabled={held !== null || wait !== null || resolve.locked} aria-label={`${manualActionVerb('applied')}: ${row.label}`} aria-describedby={noteId} onClick={onPress}>
        {manualActionVerb('applied')}
      </button>
      {/* The held reason if any, else why it waits, else what the move means. */}
      <span id={noteId} className={held !== null || wait !== null ? 'recovery__held' : 'recovery__why'}>{held ?? wait ?? manualActionMeaning('applied')}</span>
    </div>
  );
}

// The ISO-8601 shape PostgREST returns for a timestamptz. Proven before display because Date.parse is
// lenient ("-5" parses as year -5): a malformed approve time must read "unknown", never a wrong date.
const ISO_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/* An approve time as a <time> (exact stamp in dateTime, readable text in the operator's locale, as the
   Applied page formats times), or the plain words "approve time unknown" when it is missing or malformed. */
function ApproveTime(props: { readonly at: string | null }): ReactElement {
  // Absent or not the ISO shape: said, not guessed.
  if (props.at === null || !ISO_STAMP.test(props.at)) return <>approve time unknown</>;
  // The machine-readable stamp plus the same en-IN medium/short format AppliedJobsPage uses.
  return <time dateTime={props.at}>{new Date(props.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</time>;
}

/* The card's sentence for each skip code. A Record over the closed union, so a new code fails tsc here
   until it is given words. */
const SKIP_WORDS: Readonly<Record<KitSkipCode, string>> = {
  // The site's robots.txt refuses automated visits, so the worker never opened the form.
  robots_refused: 'Site refuses bots: apply by hand.',
  // The worker found the posting closed; it may have reopened, so the form link stays.
  posting_closed: 'Posting closed: check the form, and mark it failed if it is gone.',
  // The job row has no form URL, so no kit could be built: find the posting by hand.
  no_apply_url: 'No form link on this job: find the posting and apply by hand.',
};

/* The row's own tailored resume, kit or no kit (Teja, 2026-11-05: "the tailored resume must be there in
   the Manual apply section, kit or no kit"). Built in the browser from applications.tailored_profile and
   its pinned master by the shared ResumePreview, whose Download PDF prints it. CLOSED by default since
   2026-11-07 (Teja, 11:11 IST): every card's preview open on load buried the page and pushed each card's
   buttons out of reach; "Resume preview" or the summary opens one when it is needed. */
function TailoredResume(props: { readonly row: ManualApplyRow }): ReactElement {
  // Destructured for readability.
  const { row } = props;
  // Whether the block is open (Teja 2026-11-08, "pages are slow"): a CLOSED <details> still mounts its
  // children, so every row paid a master_profiles read, two renders and two iframes on page open.
  // Mirrored from the element's own toggle event, so the summary, the keyboard and the card's
  // "Resume preview" button (which sets block.open) all mount the preview the same way.
  const [open, setOpen] = useState(false);
  // No valid snapshot: said, never a master shown under this job's name (resumeSnapshot.ts explains why).
  if (row.resume === null) return <p className="panel__note" role="note">No tailored resume on this row, so there is nothing to download here.</p>;
  return (
    /* Native details: keyboard-operable, and collapsible once the PDF is saved. onToggle fires after every
       open/close, whatever caused it, so `open` never disagrees with what the operator sees. */
    <details className="kit-card__resume" id={resumeBlockId(row.id)} onToggle={(event) => setOpen(event.currentTarget.open)}>
      {/* Names both things the block offers. */}
      <summary>Tailored resume: preview and Download PDF</summary>
      {/* Mounted only while open; once open it is the same preview as before. Closing unmounts it, so a
          re-open re-reads the pinned master: one small read, on a human click, never at page load. */}
      {open ? (
      <ResumePreview
        /* The row the preview belongs to, for unique element ids. */
        applicationId={row.id}
        /* The shape-checked snapshot. */
        tailoredProfile={row.resume}
        /* Its own pinned master version, so a later master edit cannot change what is printed. */
        masterVersion={row.resume.master_version}
        /* "—" for a missing job embed, never "null". */
        jobTitle={row.jobTitle ?? '—'}
        /* Same fallback as the title. */
        companyName={row.company ?? '—'}
      />
      ) : null}
    </details>
  );
}

/* The loaded answer bank the cards answer into, and the re-read after a save. bank null = not loaded: still
   loading (error null) or failed (error set). The page owns ONE read for every card. */
export interface CardAnswers {
  // The bank as loaded, or null before/without a successful read.
  readonly bank: readonly BankQuestion[] | null;
  // The read's failure, shown instead of a Save (saveBankAnswer refuses every write after a failed read anyway).
  readonly error: string | null;
  // Called after a landed save: the page re-reads the bank, so the question flips to "In your answer bank".
  readonly onSaved: () => void;
}

/* A question's label with "(optional)" on an optional one, so Teja knows a blank there is fine (review 2026-12-04). */
const questionLabel = (q: OpenQuestion): string => (q.required ? q.label : `${q.label} (optional)`);

/* One question's input: a select over the form's options, a textarea for essays, else a text box. One component
   for the question list and the "I applied" panel, so both draw (and store) an answer the same way. */
function AnswerInput(props: { readonly id: string; readonly question: OpenQuestion; readonly value: string; readonly onDraft: (key: string, value: string) => void }): ReactElement {
  // Destructured for readability.
  const { id, question: q, value, onDraft } = props;
  // A select when the form's options were read.
  if (q.input === 'select') {
    return (
      /* The form's options verbatim: the worker types the stored text exactly. */
      <select id={id} value={value} onChange={(e) => onDraft(q.key, e.target.value)}>
        {/* The empty choice, so nothing is pre-picked for Teja. */}
        <option value="">Pick one</option>
        {/* One option per form option. */}
        {q.options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  // Long answers (essays).
  if (q.input === 'textarea') return <textarea id={id} rows={3} value={value} onChange={(e) => onDraft(q.key, e.target.value)} />;
  // Everything else is typed.
  return <input id={id} type="text" value={value} onChange={(e) => onDraft(q.key, e.target.value)} />;
}

/* "Save the answers you gave on the form?" (2026-12-04): drawn in place of "I applied" after a press on a card
   with unsaved open questions. Inline, never a native dialog. Pure view: KitCard owns the drafts and the two
   actions (finishApplied), so this renders statically in the test exactly as the page draws it. */
export function AppliedCapturePanel(props: {
  // The card's row id, for unique input ids.
  readonly rowId: string;
  // The questions to save (captureTargets).
  readonly targets: readonly OpenQuestion[];
  // What Teja typed so far, by key: prefilled from the question list.
  readonly drafts: Readonly<Record<string, string>>;
  // One draft setter, shared with the question list.
  readonly onDraft: (key: string, value: string) => void;
  // A save or move is out: both buttons off so nothing is sent twice.
  readonly busy: boolean;
  // Labels whose save did not land on the last try.
  readonly failed: readonly string[];
  // The store's first error text on the last try, or null.
  readonly error: string | null;
  // "Save answers and mark applied".
  readonly onSave: () => void;
  // "Mark applied without saving".
  readonly onSkip: () => void;
}): ReactElement {
  // Destructured for readability.
  const { rowId, targets, drafts, onDraft, busy, failed, error, onSave, onSkip } = props;
  // The heading, focused when the panel opens: it replaced the button that had focus, which would leave focus lost.
  const headingRef = useRef<HTMLHeadingElement>(null);
  // On mount only: the panel opens once per press.
  useEffect(() => {
    // Moves screen-reader and keyboard users to the question they are now asked.
    headingRef.current?.focus();
  }, []);
  return (
    /* The question-list block's look, so the panel reads as part of the card. role=group names it for screen readers. */
    <div className="kit-card__questions" role="group" aria-label="Save your answers before marking applied">
      {/* The ask, in Teja's words from the brief. */}
      {/* tabIndex -1: focusable by script without joining the tab order. */}
      <h3 className="kit-card__questions-title" ref={headingRef} tabIndex={-1}>Save the answers you gave on the form?</h3>
      {/* Why it is asked, so the extra step is not a mystery. */}
      <p className="panel__note">Saved answers go to your answer bank, so the bot fills these next time. Empty ones are skipped.</p>
      {/* One item per question, required first (openQuestions' order). */}
      <ol className="kit-card__question-list">
        {targets.map((q) => {
          // Distinct from the question list's ids, so each <label> names its own control.
          const inputId = `kit-cap-${rowId}-${q.key}`;
          return (
            /* Keyed by the planner key: one question per key on a form. */
            <li key={q.key} className="kit-card__question">
              {/* The form's own words, as text. */}
              <label className="kit-field__label" htmlFor={inputId}>{questionLabel(q)}</label>
              {/* Prefilled with anything already typed above. */}
              <AnswerInput id={inputId} question={q} value={drafts[q.key] ?? ''} onDraft={onDraft} />
            </li>
          );
        })}
      </ol>
      {/* Which saves failed, one string so it reads as one sentence; the skip button below is the way on. */}
      {failed.length > 0 ? <p className="panel__note" role="alert">{`Not saved: ${failed.join('; ')} (${error ?? 'Save failed.'}). Try again, or mark applied without saving them.`}</p> : null}
      {/* The two ways out; type=button so neither can submit anything. */}
      <div className="kit-card__actions">
        {/* Saves each typed answer, then marks applied when all landed. */}
        <button type="button" className="health-recovery-button" disabled={busy} onClick={onSave}>Save answers and mark applied</button>
        {/* The old one-click behaviour. */}
        <button type="button" className="kit-resume__button" disabled={busy} onClick={onSkip}>Mark applied without saving</button>
      </div>
    </div>
  );
}

/* The kit's open questions, answerable in place (Teja, 2026-11-07: "I will answer those questions ... and add
   those answers to the answer bank, so the answer bank grows"). Only a question a saved answer can clear gets an
   input; a never-fill label or a checkbox says to answer it on the form (orchestrator ruling, 23:31). */
/* Drafts arrive from the card since 2026-12-04, so what Teja typed here is prefilled in the "I applied" panel. */
function OpenQuestions(props: { readonly rowId: string; readonly questions: readonly OpenQuestion[]; readonly answers: CardAnswers | undefined; readonly drafts: Readonly<Record<string, string>>; readonly onDraft: (key: string, value: string) => void; readonly locked: boolean }): ReactElement {
  // Destructured for readability; nothing is written until Save. locked: the "I applied" panel is saving.
  const { rowId, questions, answers, drafts, onDraft: draft, locked } = props;
  // Per-key outcome line of the last Save (or why nothing was saved).
  const [said, setSaid] = useState<Readonly<Record<string, string>>>({});
  // The key mid-save, so a double click cannot send two writes.
  const [saving, setSaving] = useState<string | null>(null);
  // The bank, only when it loaded: every input and Save depends on it.
  const bank = answers?.bank ?? null;
  /* The ONLY write in this component, reached only from a Save click. */
  const save = async (question: OpenQuestion): Promise<void> => {
    // Trimmed: the worker types the stored text exactly.
    const value = (drafts[question.key] ?? '').trim();
    // A blank is never stored as an answer; say why nothing happened.
    if (value === '') return setSaid((s) => ({ ...s, [question.key]: 'Type or pick an answer first.' }));
    // Locks the card's Save buttons.
    setSaving(question.key);
    // try/finally so the buttons always re-enable, even if the save throws.
    try {
      // The Answer bank page's own save path and row shape.
      const res = await saveBankAnswer(openQuestionToBankQuestion(question), value);
      // The store's own words on a failure (a blocked read, a sync error); on success, whether the kit rebuild
      // the save asked for actually started (peer 4, 2026-11-08), so Teja knows when to press Refresh kits.
      setSaid((s) => ({ ...s, [question.key]: res.ok ? savedLine(res.kitRefresh) : res.error ?? 'Save failed.' }));
      // Landed: the page re-reads the bank, and the question shows as banked.
      if (res.ok) answers?.onSaved();
    } finally {
      // Re-enabled either way.
      setSaving(null);
    }
  };
  return (
    /* Its own block between the warnings and the full field list, so the questions are not lost among the fields. */
    <div className="kit-card__questions">
      {/* Names the block. */}
      <h3 className="kit-card__questions-title">Questions the bot needs you to answer</h3>
      {/* No bank: say why there is no Save, never offer one that would be refused. */}
      {bank === null ? <p className="panel__note" role={answers?.error ? 'alert' : 'status'}>{answers?.error ? `Answer bank could not be read (${answers.error}), so saving is off. Reload to try again.` : 'Reading your answer bank…'}</p> : null}
      {/* One item per question, in form order. */}
      <ol className="kit-card__question-list">
        {questions.map((q) => {
          // The input id: unique per card and question, so its <label> points at the right control.
          const inputId = `kit-q-${rowId}-${q.key}`;
          // The current draft, '' before typing.
          const value = drafts[q.key] ?? '';
          // An input is drawn only for a question a saved answer can clear, with the bank loaded and no answer in it yet.
          const editable = q.answerable && bank !== null && !isBanked(bank, q);
          return (
            /* Keyed by the planner key: one question per key on a form. */
            <li key={q.key} className="kit-card__question">
              {/* The form's own words, as text; a <label> only when there is a control for it to name. */}
              {editable ? <label className="kit-field__label" htmlFor={inputId}>{questionLabel(q)}</label> : <span className="kit-field__label">{questionLabel(q)}</span>}
              {!q.answerable ? (
                /* The planner never fills this label: an input here would be a dead control. */
                <span className="kit-field__hint">The bot never fills this one; answer it on the form.</span>
              ) : bank === null ? null : isBanked(bank, q) ? (
                /* Already answered (attested) in the bank: the next kit fills it. */
                <span className="kit-field__hint">In your answer bank; the next kit fills it.</span>
              ) : (
                /* The input and its Save. */
                <span className="kit-card__answer">
                  {/* The question's input, shared with the "I applied" panel. */}
                  <AnswerInput id={inputId} question={q} value={value} onDraft={draft} />
                  {/* type=button: it can never submit anything; disabled while a save on this card (or the panel's) is out. */}
                  <button type="button" className="kit-resume__button" disabled={saving !== null || locked} onClick={() => void save(q)}>Save answer</button>
                </span>
              )}
              {/* The last Save's outcome for this question; role=status so it is announced. */}
              {said[q.key] !== undefined ? <span className="kit-field__hint" role="status">{said[q.key]}</span> : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/* One job's card. Its data arrives as props, so a static render tests exactly what is shown; its only state is
   UI state (the answer drafts and the "I applied" panel, 2026-12-04), which starts empty and closed.
   `resolve` is required, so a card can never be drawn with its resolve buttons silently missing. */
/* `answers` is optional only so a card can be drawn without the bank; then its questions say "Reading your
   answer bank" and offer no Save, never a Save that skips the bank read. */
export function KitCard(props: { readonly row: ManualApplyRow; readonly kit: KitState; readonly resolve: KitResolve; readonly answers?: CardAnswers }): ReactElement {
  // Destructured for readability.
  const { row, kit, resolve, answers } = props;
  // Why the bot cannot apply, from what was recorded only; empty prints "—".
  const reasons = botCantApplyReasons(row, kit);
  // The open questions the card lists (empty unless the kit is readable).
  const questions = openQuestions(kit);
  // Per-key drafts, shared by the question list and the "I applied" panel so a typed answer is never retyped.
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  // One draft setter for every input on the card.
  const draft = (key: string, value: string): void => setDrafts((d) => ({ ...d, [key]: value }));
  // Whether "I applied" opened the capture panel.
  const [capturing, setCapturing] = useState(false);
  // A capture save is out: the panel's buttons are off.
  const [captureBusy, setCaptureBusy] = useState(false);
  // Labels whose capture save failed on the last try, and the store's first error text.
  const [captureFailed, setCaptureFailed] = useState<{ readonly labels: readonly string[]; readonly error: string | null }>({ labels: [], error: null });
  // In-flight guard: state updates are async, so a fast double click could start two runs before `captureBusy` lands
  // (the useRecoveryMoves ref-lock practice, RecoveryQueue.tsx).
  const finishing = useRef(false);
  // Why "I applied" waits, if it does: the bank is still loading and a question would be asked once it lands.
  const wait = captureWaiting(questions, answers?.bank ?? null, answers?.error ?? null) ? 'Reading your answer bank…' : null;
  // What the panel would save: answerable, unbanked; none while the bank is unread (saves would be refused).
  const targets = captureTargets(questions, answers?.bank ?? null);
  // The applied move itself, the one write path (useRecoveryMoves through resolve).
  const markApplied = (): void => resolve.onMove('applied');
  // "I applied": one click with nothing to capture, else the panel opens and nothing is written yet.
  const pressAppliedButton = (): void => {
    // The pure rule decides; it marks on its own when there is nothing to capture.
    if (pressApplied(targets, markApplied) === 'capture') setCapturing(true);
  };
  // The panel's two actions; the save path re-reads the bank when some saves landed and some did not.
  const finish = async (choice: 'save' | 'skip'): Promise<void> => {
    // A run is already out: drop this press.
    if (finishing.current) return;
    // Taken synchronously, before any await.
    finishing.current = true;
    // Locks both buttons and the per-question Saves.
    setCaptureBusy(true);
    // try/finally so the guard and the buttons always release.
    try {
      // The browser save (no agent key, so the trigger stamps it attested), a bank re-read after any landed save,
      // then the mark when all landed. Each save asks for no kit rebuild (rebuild=false); finishApplied makes the one
      // rebuild for the batch. Both use the same `supabase` client, so a local-only tab makes no rebuild call either.
      const result = await finishApplied(choice, targets, drafts, (q, v) => saveBankAnswer(q, v, supabase, false), markApplied, () => answers?.onSaved(), () => requestKitRebuild(supabase));
      // Shown in the panel; empty clears an earlier failure.
      setCaptureFailed({ labels: result.failed, error: result.error });
    } finally {
      // Released either way.
      finishing.current = false;
      // Re-enabled either way.
      setCaptureBusy(false);
    }
  };
  // This card's resolve moves; empty at applying.
  const moves = kitResolveMoves(row.status);
  // The kit's form URL first (it is the page the kit was read from), else the job's apply URL; both via safeHref.
  const formHref = safeHref(kit.kind === 'kit' ? kit.kit.formUrl : row.applyUrl);
  return (
    /* One panel per job, named for screen-reader landmarks. */
    <section className="panel kit-card" aria-label={`Manual apply: ${row.label}`}>
      {/* The job, and the lane it is waiting in. */}
      <h2 className="panel__title">
        {/* Same label as the recovery queues. */}
        {row.label} <span className="identifier">{row.status}</span>
      </h2>
      {/* Why this job is here and not with the bot (2026-11-07). "—" when nothing recorded a reason: never a guess. */}
      <p className="kit-card__why"><strong>Bot can't apply:</strong> {reasons.length > 0 ? reasons.join('; ') : '—'}</p>
      {/* The two actions that start an application by hand. */}
      <div className="kit-card__actions">
        {/* New tab so this page stays open beside the form; noopener noreferrer gives the employer page no handle back. */}
        {formHref !== undefined ? (
          /* The vetted link. */
          <a className="kit-card__open" href={formHref} target="_blank" rel="noopener noreferrer">Open the form</a>
        ) : (
          /* Said, not hidden. */
          <span className="recovery__held">Form link unavailable (missing, or not a safe http(s) URL).</span>
        )}
        {/* The resume, when the kit names one. */}
        {kit.kind === 'kit' && kit.kit.resume !== null ? <ResumeDownload resume={kit.kit.resume} /> : null}
        {/* The tailored resume, opened inline: from the row's own snapshot, so it needs no kit. */}
        {row.resume !== null ? <ResumePreviewButton rowId={row.id} /> : null}
        {/* Copy every answer at once, for pasting into notes or a long form. */}
        {kit.kind === 'kit' ? <CopyButton text={copyAllText(kit.kit)} what="all answers" /> : null}
      </div>
      {/* The tailored resume, whatever the kit's state. */}
      <TailoredResume row={row} />
      {/* After applying by hand: record it here. At applying the worker owns the row, which is said. */}
      {row.status === 'applying' ? (
        /* No button: a human move out of applying would race a live submit. */
        <p className="panel__note">In flight: the worker owns it. If it stalls, it moves to System health for you to check.</p>
      ) : moves.length > 0 ? (
        /* The System health buttons themselves, with a kit-card confirm slot of its own. */
        <div className="kit-card__resolve">
          {/* A lane row's worker cause and any matched receipt email are shown on System health, not here: say
              where, so "applied" is checked before it is clicked. */}
          {MANUAL_ACTION_STATUSES.includes(row.status) ? <p className="panel__note">Not sure it went through? Its cause and any receipt email are on <Link to="/health">System health</Link>.</p> : null}
          {/* "I applied" is ONE click, no confirm (Teja 2026-11-21 14:45: "dont build this sick stuff"). */}
          {/* With unsaved open questions the press opens the capture panel in its place (2026-12-04); with none it
              still writes on the click. */}
          {moves.includes('applied') ? (
            capturing && targets.length > 0 ? (
              /* Inline, never a native dialog; locked while any move on this row is out. */
              <AppliedCapturePanel rowId={row.id} targets={targets} drafts={drafts} onDraft={draft} busy={captureBusy || resolve.locked} failed={captureFailed.labels} error={captureFailed.error} onSave={() => void finish('save')} onSkip={() => void finish('skip')} />
            ) : (
              /* The one-click button; the press rule lives in pressApplied. */
              <MarkAppliedButton row={row} resolve={resolve} onPress={pressAppliedButton} wait={wait} />
            )
          ) : null}
          {/* The other resolve (Failed / skip) keeps the shared confirm: it gives the job up. No lease: only applying
              has one, and applying gets no buttons. */}
          <RecoveryMoves confirmId={`kit:${row.status}:${row.id}`} status={row.status} row={row} moves={moves.filter((to) => to !== 'applied')} verb={manualActionVerb} meaning={manualActionMeaning} locked={resolve.locked} frozen={resolve.frozen} lease={null} onMove={resolve.onMove} />
        </div>
      ) : null}
      {/* The kit body: skipped, none, unreadable, or the full form. Never a partial form. */}
      {kit.kind === 'skipped' ? (
        /* The worker refused the kit; without this the row read "Kit pending" forever. role=status so it is announced. */
        <p className="panel__note" role="status">
          {/* The code's sentence, then the worker's own detail when it gave one. */}
          <strong>Kit skipped.</strong> {SKIP_WORDS[kit.code]}{kit.reason !== '' ? <span className="kit-card__skip-reason"> ({kit.reason})</span> : null}
        </p>
      ) : kit.kind === 'none' && row.status === 'approved' ? (
        /* Approved, kit on its way: dispatch-apply starts the kit workflow on approve (5c3ce87), so this is
           a wait, not a fault. role=status so the state is announced; the kit-only actions above are absent. */
        <p className="panel__note" role="status">
          {/* The state, then when the wait began, then why the resume and answers are missing. */}
          <strong>Kit pending</strong>, approved <ApproveTime at={row.approvedAt} />. The resume and pre-answered fields appear here when the kit lands (usually within minutes); Refresh kits to check. You can still open the form and apply by hand.
        </p>
      ) : kit.kind === 'none' ? (
        /* No kit event for this application yet, and none is on its way at this status. */
        <p className="panel__note">Kit not generated yet: ask the orchestrator to generate it.</p>
      ) : kit.kind === 'unreadable' ? (
        /* role=alert: a kit that cannot be trusted must not be used, and the reason says what broke. */
        <p className="panel__note kit-card__unreadable" role="alert">Kit unreadable ({kit.reason}). Do not apply from it; ask the orchestrator to regenerate it.</p>
      ) : (
        /* A fragment: warnings above the fields. */
        <>
          {/* Warnings first, so they are read before anything is pasted. */}
          {kit.kit.warnings.length > 0 ? (
            /* A plain list; each warning one item. */
            <ul className="kit-card__warnings" role="note">
              {/* Keyed by position: warnings are a fixed list for this kit. */}
              {kit.kit.warnings.map((w, i) => <li key={i}>{w}</li>)}
            </ul>
          ) : null}
          {/* The open questions with their inputs, before the full field list. */}
          {questions.length > 0 ? <OpenQuestions rowId={row.id} questions={questions} answers={answers} drafts={drafts} onDraft={draft} locked={captureBusy} /> : null}
          {/* The fields, in the order the form asks them. */}
          <ol className="kit-card__fields">
            {/* Keyed by position, which IS the form order. */}
            {kit.kit.fields.map((f, i) => <KitFieldRow key={i} field={f} index={i} />)}
          </ol>
        </>
      )}
    </section>
  );
}

/* The page's read: loading, failed, or the rows with their kits. */
type PageRead =
  // Before the first answer.
  | { readonly kind: 'loading' }
  // A failed read, shown instead of an empty page.
  | { readonly kind: 'error'; readonly message: string }
  // The rows and each one's kit state.
  | { readonly kind: 'ready'; readonly rows: readonly ManualApplyRow[]; readonly kits: ReadonlyMap<string, KitState> };

// The kit state for an application with no kit event.
const NO_KIT: KitState = { kind: 'none' };

export function ManualApplyPage(): ReactElement {
  // The current read.
  const [read, setRead] = useState<PageRead>({ kind: 'loading' });
  // One read of everything; failures land as the error state.
  const load = useCallback(async () => {
    try {
      // Rows and kits together.
      const result = await loadManualApply('page');
      // Shown either way.
      setRead('error' in result ? { kind: 'error', message: result.error } : { kind: 'ready', rows: result.rows, kits: result.kits });
    } catch {
      // A broken client is a failed read, not an empty one.
      setRead({ kind: 'error', message: 'The manual-apply list could not be read.' });
    }
  }, []);
  // The answer bank, read once for every card's questions; null bank = loading (no error) or failed (error).
  const [bankRead, setBankRead] = useState<{ readonly bank: readonly BankQuestion[] | null; readonly error: string | null }>({ bank: null, error: null });
  // One read; loadAnswerBank THROWS on a failed remote read (and then blocks every save), so the catch says why.
  const loadBank = useCallback(async () => {
    try {
      // Seeds plus remote rows, with attestedByHuman from the table.
      setBankRead({ bank: await loadAnswerBank(), error: null });
    } catch (err) {
      // No Save is offered after this; the message says what broke.
      setBankRead({ bank: null, error: err instanceof Error ? err.message : String(err) });
    }
  }, []);
  // The "Left your queue" read, separate from the cards' so one failing read never blanks the other.
  const [leftRead, setLeftRead] = useState<LeftQueueRead>({ kind: 'loading' });
  // One read of the section; loadLeftQueue reports failures as { error }, the catch covers a throwing client.
  const loadLeft = useCallback(async () => {
    // The two reads plus the parse, or the error they hit.
    const result = await loadLeftQueue().catch(() => ({ error: 'The left-queue jobs could not be read.' }));
    // Shown either way: an unreadable audit trail says so instead of reading as empty.
    setLeftRead('error' in result ? { kind: 'error', message: result.error } : { kind: 'ready', rows: result.rows });
  }, []);
  // Both reads together: a card's "Failed / skip" lands the row in the section, and a Re-open brings it back
  // as a card, so after any move both lists must show what is stored.
  const loadAll = useCallback(async () => {
    // Independent reads, run in parallel; neither throws.
    await Promise.all([load(), loadLeft(), loadBank()]);
  }, [load, loadLeft, loadBank]);
  // The card resolves: the System health locks, strip and write; each move re-reads the page so a resolved card leaves.
  const { busy, frozen, notes, move } = useRecoveryMoves(loadAll, 'manual_apply');
  // The section's Re-open: the same write path, logged under its own source so the event log tells it apart.
  const reopen = useRecoveryMoves(loadAll, 'manual_apply_reopen');
  // Read on mount.
  useEffect(() => {
    // loadAll never throws.
    void loadAll();
  }, [loadAll]);

  return (
    /* The page body. */
    <div className="page">
      {/* Heading and lede from routes.ts. */}
      <PageHeader path="manual-apply" />
      {/* What each card resolve did, kept after the card leaves (a landed move removes it). */}
      <RecoveryNotes notes={notes} />
      {/* Three honest states. */}
      {read.kind === 'loading' ? (
        /* Before the first answer. */
        <p className="panel__note">Reading the jobs to apply by hand…</p>
      ) : read.kind === 'error' ? (
        /* role=alert: an unreadable list is exactly when a job would be missed. */
        <p className="panel__note" role="alert">Could not read the manual-apply list: {read.message}</p>
      ) : read.rows.length === 0 ? (
        /* Only after a successful read. */
        <p className="panel__clear">Nothing to apply by hand right now.</p>
      ) : (
        /* One card per job, urgent lanes first. */
        read.rows.map((row) => (
          /* Keyed by application id: the card, its locks and its confirm slot all follow the same row. */
          <KitCard
            key={row.id}
            /* The validated row, with the stamp the move sends back. */
            row={row}
            /* Its newest kit, or "not generated yet". */
            kit={read.kits.get(row.id) ?? NO_KIT}
            /* In flight or frozen locks the buttons; frozen alone adds the reload sentence; the write runs through the shared move path. */
            resolve={{ locked: busy.has(row.id) || frozen.has(row.id), frozen: frozen.has(row.id), onMove: (to) => void move(row, row.status, to) }}
            /* The one bank read; a landed save re-reads it so the question shows as banked. */
            answers={{ bank: bankRead.bank, error: bankRead.error, onSaved: () => void loadBank() }}
          />
        ))
      )}
      {/* The lane queues that used to sit here were removed 2026-11-07: every lane row is a card above with its
          own resolve buttons, and a second set here meant two lock owners per row. System health keeps them. */}
      <p className="panel__note">
        {/* Kits land a few minutes after approve; this re-reads rows and kits without a page reload. */}
        Waiting on a kit? <button type="button" className="kit-resume__button" onClick={() => void load()}>Refresh kits</button>
      </p>
      {/* What each Re-open did, beside the section it was clicked in; always mounted so the first line is announced. */}
      <RecoveryNotes notes={reopen.notes} />
      {/* Approved jobs that left the queue, collapsed; its Re-open moves failed -> needs_verification only. */}
      <LeftQueueSection
        /* Loading, error or the rows. */
        read={leftRead}
        /* In flight or frozen locks the button, as on the cards. */
        locked={(id) => reopen.busy.has(id) || reopen.frozen.has(id)}
        /* Frozen alone adds the reload sentence. */
        frozen={(id) => reopen.frozen.has(id)}
        /* The data module's rule, checked against the graph; the view owns none. */
        reopenTarget={reopenTarget}
        /* Called only from the inline confirm's Confirm; from is the row's own status, never assumed. */
        onReopen={(row, to) => void reopen.move(row, row.status, to)}
      />
    </div>
  );
}
