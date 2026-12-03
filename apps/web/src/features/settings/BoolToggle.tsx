/* The answer bank's Yes/No pair, shared by AnswerBankPage and AddQuestionModal (S23 A7, 2026-11-24).
 * WHY IT EXISTS: the two copies showed the choice by colour alone, which a colour-blind reader and a
 * screen reader both miss. One component means the fix cannot drift between the two places.
 * The class names are the ones settings.css already colours, so no stylesheet change is needed. */

// Only the element type is needed; no hooks, so it renders statically in tests.
import type { ReactElement } from 'react';

// The props: the stored value as held (boolean or its string spelling) and the setter.
interface BoolToggleProps {
  // `unknown` because the answer bank stores 'true'/'false' strings as well as booleans.
  readonly value: unknown;
  // Called with the boolean the operator picked.
  readonly onChange: (value: boolean) => void;
}

export function BoolToggle({ value, onChange }: BoolToggleProps): ReactElement {
  // Both spellings count, as the page's old inline check did.
  const isYes = value === true || value === 'true';
  // Same for No; neither is true while the answer is still unset.
  const isNo = value === false || value === 'false';
  return (
    <div className="answer-bank__bool-group">
      {/* aria-pressed tells assistive tech the state; the check mark tells sighted users without colour. */}
      <button
        /* Not a submit: the modal form around it must not post on a toggle. */
        type="button"
        /* The active class keeps the existing colour cue; the check mark below is the non-colour cue. */
        className={`answer-bank__bool-btn ${isYes ? 'answer-bank__bool-btn--active-yes' : ''}`}
        /* Pressed state for screen readers (S23 A7). */
        aria-pressed={isYes}
        /* Picks Yes. */
        onClick={() => onChange(true)}
      >
        {/* Plain typographic mark, allowed by noEmoji.test.ts; only the chosen side carries it. */}
        {isYes ? '✓ ' : ''}Yes (True)
      </button>
      {/* The No side mirrors Yes. */}
      <button
        /* Not a submit, as for Yes. */
        type="button"
        /* Colour cue for No, paired with the check mark. */
        className={`answer-bank__bool-btn ${isNo ? 'answer-bank__bool-btn--active-no' : ''}`}
        /* Pressed state for screen readers. */
        aria-pressed={isNo}
        /* Picks No. */
        onClick={() => onChange(false)}
      >
        {/* Same marker rule as Yes. */}
        {isNo ? '✓ ' : ''}No (False)
      </button>
    </div>
  );
}
