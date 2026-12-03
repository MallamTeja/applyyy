// COPY of apps/web/src/features/approval/pageFitEdit.ts (S9i P1, 2026-11-21), import paths rewritten so Deno can load it: the resume-edit end-state
// checks must run inside resume-assist (server-side apply, Teja 15:34: edits land even with the tab closed).
// TEMPORARY TWIN: after bundle 2 ships, the web file becomes a re-export of this one, so only one copy remains.
// Until then, change BOTH or re-run the copy script; this file's own tests are the web tests on these paths.
/* The one-page rule, live in the approval editor (Teja, 2026-11-07 23:18 IST: "they need to be
   handled live while adding new skills and all, but not by AI").

   Every edit's new resume passes through here BEFORE it is saved, and what is saved is what comes
   out: one page, by the same pure trimmer the tailor uses (supabase/functions/_shared/tailor/
   page-trim.ts), so a live edit and a fresh tailoring can never trim by different rules. The
   typography step is not chosen here: renderResumeHtml picks it on every render, so the preview
   already shows the smaller type when one is needed. This module only removes content when even
   the smallest type overflows, and refuses when the floors themselves overflow.

   Then the content rules (2026-11-08, supabase/functions/_shared/tailor/content-rules.ts): an edit
   that newly breaks one (above all, a 3rd project) is refused before the save, like an overflow.

   Pure: no React, no network, no Supabase. The page wires it; the tests drive it directly. */
// The same trimmer as the tailor, by relative path (the rowPipeline.ts precedent): one rule, one file.
import { fitToOnePage, PAGE_FIT_FLOORS, type TrimItem } from '../tailor/page-trim.ts';
// The content rules' gate (Teja, 2026-11-08), the same file the tailor and the auditor run: one rule, one file.
import { checkContentRules } from '../tailor/content-rules.ts';
// The resume and master types, from the web's own contract module.
import type { MasterProfile, ResolvedResume } from '../contracts/shared-types.ts';

/* What the content-rule check needs beyond the edited resume. One named object, not two more
   positional params: `previous` and `next` share a type, so positional order could be swapped silently. */
export interface ContentRuleContext {
  // The resume as stored BEFORE this edit, so a row tailored before the rules can still be fixed.
  readonly previous: ResolvedResume;
  // The master the row is pinned to: every floor is min(rule, what this master holds).
  readonly master: MasterProfile;
}

/* One broken rule's identity: the section/ref before ":" plus its direction (cap or floor). The
   direction matters: an old row breaking "projects: 3, at most 2" must not license an edit down to
   "projects: 1, needs 2", which shares the prefix "projects" but is a different rule. */
function ruleKey(broken: string): string {
  // "projects: 3, at most 2" -> "projects|max"; "exp_aczen: 1 bullets, needs 4" -> "exp_aczen|min".
  return `${broken.split(':')[0]}|${broken.includes('at most') ? 'max' : 'min'}`;
}

/* THE "MAKES WORSE" RULE. Every rule `next` breaks that `previous` did not, plus the project cap when
   the count rises past it. Why not simply refuse whatever `next` breaks: a row tailored before the
   rules (live: 3 projects, 1 Aczen bullet) would then refuse EVERY edit, including the one that fixes
   it (removing the 3rd project). So a rule the stored row already broke stays tolerated, and only a
   newly broken rule refuses. The cap is checked by count too, because "projects|max" is already broken
   on such a row and adding a 4th project must still be refused (the ruling that started this).
   ponytail: a floor already broken may sink further (certifications 2 -> 1 on an old row); compare
   per-rule counts if that ever matters. */
function newlyBroken(previous: ResolvedResume, next: ResolvedResume, master: MasterProfile): string[] {
  // The rules the stored row already broke, by identity.
  const before = new Set(checkContentRules(previous, master).map(ruleKey));
  // Rules `next` breaks that were not broken before.
  const broken = checkContentRules(next, master).filter((rule) => !before.has(ruleKey(rule)));
  // Over the cap and growing: refused even when the cap was already broken (an old 3-project row adding a 4th).
  const capRise = next.projects.length > PAGE_FIT_FLOORS.maxProjects && next.projects.length > previous.projects.length;
  // Named once: when the cap is newly broken, the filter above already holds it.
  if (capRise && !broken.some((rule) => ruleKey(rule) === 'projects|max')) broken.push(`projects: ${next.projects.length}, at most ${PAGE_FIT_FLOORS.maxProjects}`);
  // Empty = the edit makes no rule worse.
  return broken;
}

/* What an edit becomes after the fit: a resume to save (with what was cut), or a refusal. */
export type PageFitEdit =
  // Save `resume` exactly; `trimmed` goes into the history note and `notice` onto the screen.
  | { readonly ok: true; readonly resume: ResolvedResume; readonly trimmed: readonly TrimItem[]; readonly notice: string | null }
  // Nothing may be saved; `reason` is shown where the edit was made.
  | { readonly ok: false; readonly reason: string };

// A trimmed line is quoted in the notice up to this many characters, so a long bullet stays readable.
const QUOTE_LIMIT = 70;

/* One trimmed item as the operator reads it: its printed text, shortened for the notice only. */
function quote(item: TrimItem): string {
  // Collapsed whitespace, so a wrapped bullet reads as one line.
  const text = item.text.replace(/\s+/g, ' ').trim();
  // Shortened with an ellipsis past the limit; the full text is in the history note.
  return `"${text.length > QUOTE_LIMIT ? `${text.slice(0, QUOTE_LIMIT - 1)}…` : text}"`;
}

/* The visible sentence for a trim, or null when nothing was cut. Never silent (the rule's own ask). */
export function trimNotice(trimmed: readonly TrimItem[]): string | null {
  // Nothing cut, nothing to say.
  if (trimmed.length === 0) return null;
  // Every cut item, quoted, in the order it went.
  return `Trimmed to fit one page: ${trimmed.map(quote).join(', ')}.`;
}

/* Fit one edited resume on one page. Fails CLOSED: a resume the check cannot measure is refused,
   never saved (CLAUDE.md section 6: unmeasurable is not "fits"). Then the content rules (Teja,
   2026-11-08: at most 2 projects, Aczen/project/cert/achievement/education floors) on the FITTED
   resume, the one that would be saved. `rules` is required, not optional: a default would let a
   caller skip the gate by omission (CLAUDE.md section 6). */
export function fitEditToOnePage(next: ResolvedResume, jdKeywords: readonly string[], rules: ContentRuleContext): PageFitEdit {
  // The trimmer's answer, or nothing when it threw.
  let fit: ReturnType<typeof fitToOnePage>;
  // A throw here is a measuring failure, and a measuring failure must not become a save.
  try {
    // The same call the tailor makes, on the resume the edit produced.
    fit = fitToOnePage(next, jdKeywords);
  } catch {
    // Said plainly; nothing was sent.
    return { ok: false, reason: 'the one-page check could not measure this resume, so nothing was saved.' };
  }
  // The floors themselves overflow: refuse, naming what held, so the operator knows what to remove.
  if (!fit.fits) {
    // The floors in plain words, joined.
    return { ok: false, reason: `this would make the resume longer than one page, and nothing more can be cut automatically (${fit.blockedBy.join('; ')}). Remove something first.` };
  }
  // The content rules this save would newly break, judged on what would actually be stored.
  const broken = newlyBroken(rules.previous, fit.resume, rules.master);
  // Any: refuse before the save, naming each rule in the gate's own words.
  /* THE SWAP OFFER (2026-11-20, tailor pending #3): a bullet floor broken by a removal is not a dead end. The
     chat applies a removal and a new line under the same entry as ONE save judged on the end state
     (aiEdit.swapPartners + attestBullet.alsoRemove), so the refusal names that way out. Matched on the gate's
     own "N bullets, needs M" wording, the same message contract ruleKey reads. */
  const swapHint = broken.some((rule) => / bullets, needs /.test(rule)) ? ' To replace a line, ask for the removal and the new line in the same message; they are applied together.' : '';
  // Any: refuse before the save, naming each rule in the gate's own words (and the swap, when it applies).
  if (broken.length > 0) return { ok: false, reason: `this breaks the resume content rules (${broken.join('; ')}).${swapHint}` };
  // One page: save this resume, and say what was cut.
  return { ok: true, resume: fit.resume, trimmed: fit.trimmed, notice: trimNotice(fit.trimmed) };
}

/* T10 (2026-11-10): THE ATOMIC BATCH. Live bug (Teja, 12:20 IST): an AI swap ("instead of One-on-One
   use F1 Race Pace") is remove_entry + add_master_entry, and checked after EACH op it can never pass:
   the remove alone is "projects: 1, needs 2", the add alone "projects: 3, at most 2". So a batch is
   judged on its END STATE: every action folded over the current resume by the same pure step the page
   saves with, then ONE fitEditToOnePage against the pre-batch resume, then (in the page) ONE save.
   All or none: a step its edit refuses, or an end state that breaks a rule, returns a reason and no
   resume, so nothing can be saved half-way. The intermediate states are never judged, on purpose:
   they are never stored, and only what is stored has to obey the rules. */

/* One folded step's record for the history note: what the pure edit said changed. */
export interface BatchStep {
  // The edit's own before text (an entry's label, a skill's name, a bullet's old text), or null.
  readonly before: string | null;
  // The edit's own after text, or null.
  readonly after: string | null;
}

/* What a whole batch becomes. A closed union, no boolean beside it: a refusal carries no resume to save. */
export type BatchPlan =
  // Save `resume` exactly, in one write; `steps` is aligned with the actions, for the history note.
  | { readonly ok: true; readonly resume: ResolvedResume; readonly trimmed: readonly TrimItem[]; readonly notice: string | null; readonly steps: readonly BatchStep[] }
  // Nothing may be saved; `reason` is shown where the batch was applied.
  | { readonly ok: false; readonly reason: string };

/* One pure edit as the page computes it (pureEdit, tailoredEdits' EditOutcome): a new resume with its
   before/after, or a refusal with the edit's own reason. Structural, so the tests pass the very
   tailoredEdits functions without a page. */
export type BatchEditStep<A> = (resume: ResolvedResume, action: A) => ({ readonly ok: true; readonly resume: ResolvedResume } & BatchStep) | { readonly ok: false; readonly reason: string };

/* Fold `actions` over `current`, then fit and rule-check the end state once. `master` is required for
   the reason fitEditToOnePage's `rules` is: no caller may skip the content rules by omission. */
export function planBatch<A>(current: ResolvedResume, actions: readonly A[], step: BatchEditStep<A>, jdKeywords: readonly string[], master: MasterProfile): BatchPlan {
  // An empty batch would save an unchanged resume under a history note naming nothing.
  if (actions.length === 0) return { ok: false, reason: 'there was nothing to apply.' };
  // The resume as the batch builds it, never stored until the end state passes.
  let resume = current;
  // Each step's record, in order.
  const steps: BatchStep[] = [];
  // Every action, in the order the AI answered them.
  for (const action of actions) {
    // The same pure edit the page's single save runs.
    const edited = step(resume, action);
    // One refused step refuses the whole batch: applying the rest would be the partial save this exists to prevent.
    if (!edited.ok) return { ok: false, reason: edited.reason };
    // Recorded for the note.
    steps.push({ before: edited.before, after: edited.after });
    // The next step builds on this one.
    resume = edited.resume;
  }
  // ONE fit and ONE rule check, judged against the resume as stored before the batch.
  const fitted = fitEditToOnePage(resume, jdKeywords, { previous: current, master });
  // The end state breaks a rule or overflows past the floors: nothing is saved.
  if (!fitted.ok) return fitted;
  // The end state, fitted, with every step's record.
  return { ...fitted, steps };
}
