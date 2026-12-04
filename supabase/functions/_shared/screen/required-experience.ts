// The years-of-experience a job description demands, read from its text (Teja, 2026-11-04).
//
// WHY THIS EXISTS. The cascade has had an experience rule since 2026-09-10
// (filter/cascade.ts experienceCeiling: drop when jobs.min_experience_years > config.max_years),
// and it never fired once: NOTHING writes jobs.min_experience_years, and the live
// filter_rules config was {}. On 2026-11-04 Axiad "AI-First Golang Developer", whose JD says
// "6-8 years of hands-on software development experience", went through Ready to tailor, the
// approval queue and manual apply before Teja caught it. This module is the missing producer.
// It feeds the existing rule rather than adding a second one: the screener passes its answer
// into toScreenableJob, and the matcher's pre-gate re-checks re-run rows with the twin below.
//
// TEJA'S RULING (2026-11-01, confirmed 2026-11-04): drop a HARD minimum above 1 year. Years
// that are preferred / nice to have / a bonus are wishes, not gates. Intern and junior roles,
// junior security included, are kept whatever their JD says. The threshold itself lives in
// filter_rules.config.max_years (migration 20261104193000 sets 1), never in this file.
//
// FAIL-OPEN ON DOUBT (CLAUDE.md section 6). Only a positive, hard, plausible requirement
// counts. A sentence the parser cannot place returns nothing, and nothing never drops. The
// traps below are all live wording that a naive "N years" regex turned into a requirement.

// The HTML stripper the ATS adapters already use; it keeps line breaks, which the section
// logic below depends on, and decodes the entities Greenhouse escapes with.
import { stripHtml } from "../ats/types.ts";

// The one drop_reason this check writes. It is the cascade rule's own name on purpose: the
// screener's drop (via the cascade) and the matcher's re-check (via the twin) are the same
// rule, so the dashboard groups them together.
export type ExperienceDropCode = "experience_ceiling";

// The verdict, in the same three-outcome shape as the other stage gates.
export type ExperienceVerdict =
  // No objection.
  | { readonly drop: false }
  // No objection, but the ceiling is unset or the stored value unreadable, which must be visible.
  | { readonly drop: false; readonly warning: string }
  // Rejected: `code` lands in applications.drop_reason, `reason` is prose for the run log.
  | { readonly drop: true; readonly code: ExperienceDropCode; readonly reason: string };

// What the matcher's twin reads about one job. Narrow on purpose.
export interface ExperienceJob {
  // Read for the entry-level exemption and for a "(3-5)" range.
  readonly title: string;
  // The JD body, raw from the board (HTML or text).
  readonly description: string | null;
  // The stored column. PostgREST sends numerics as strings, so both shapes are accepted.
  readonly minExperienceYears: number | string | null;
}

// Numbers written as words. "two or more years" slipped past the 2026-11-01 cleanup regex.
const WORD_NUMBERS: Readonly<Record<string, number>> = {
  // One through ten covers every live sample; larger word numbers did not appear.
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

// A number: digits (with an optional decimal, so "1.5+ years" reads as 1.5) or a word.
const NUM = String.raw`(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)`;

// "N years", "N+ years", "N-M years", "N to M years", "N or more years", "N+ YOE".
// The number must sit directly before the unit: "USD 1,000 per year" and "2 to 4 weeks per
// year" never match, because "per" or "weeks" stands in between. Group 1 is the lower bound.
const YEARS = new RegExp(
  // Lower bound, optional plus, optional range, optional trailing plus, optional "or more", unit.
  String.raw`\b${NUM}\s*(?:\+|plus\b)?\s*(?:(?:-|–|—|to)\s*${NUM}\s*)?(?:\+\s*)?(?:or more\s+)?(?:years?|yrs?|yoe)\b`,
  // Global for matchAll, case-insensitive because JDs capitalise freely.
  "gi",
);

// A range in the TITLE, "(3-5)", "(3+ years)", "(3-5 years)". It needs a plus or a range
// mark after the number, so "(2027)" is never read as 2027 years.
const TITLE_RANGE = /\(\s*(\d+)\s*(?:\+|-|–|—|to)\s*\d*\s*\+?\s*(?:years?|yrs?)?\s*\)/i;

// The years must be ABOUT the candidate's work, judged on the words right around the number,
// never the whole sentence. "doubling its ARR over the past three years", "competitors for eight
// years", "Paid month off after 5 years" carry a number and a unit and no such word; and "We have
// been building developer tools for 12 years" or "Sabbatical after 5 years of work" (code review,
// 2026-11-04) carry a work word in the WRONG place. So: a work word AFTER the years ("5+ years of
// backend experience", "8+ years building") or a requirement word just BEFORE them ("Experience: 2-4
// years", "at least 3 years"). Bare "work" is deliberately absent from the after-list.
// "business intelligence" and "analytics" joined the "in <field>" list on 2026-11-18: DXC's "2-5+ years in
// business intelligence or data analytics roles." reached Teja's approval queue because no listed field followed.
const CONTEXT_AFTER = /experien|\byoe\b|professional|industry|hands[- ]on|\bbuilding\b|\bdeveloping\b|\bdevelopment\b|\bengineering\b|\bworking (?:with|on|in|as)\b|\bcoding\b|\bprogramming\b|\bshipping\b|\bdesigning\b|\bin (?:a |an )?(?:software|backend|frontend|data|devops|security|ml|machine learning|cloud|platform|infrastructure|engineering|development|business intelligence|analytics)\b/i;
// The requirement words that may sit before the number instead. "\bexp\b" is the abbreviation (2026-11-18):
// DXC's Workday template "Exp Needed - 8 to 14 years" had no other word for the parser to tie the years to.
const CONTEXT_BEFORE = /experien|\bexp\b|\byoe\b|qualif|requirement|minimum|at least|must have|you have|you bring/i;
// How far after and before the number those words may sit, in characters.
const CONTEXT_AFTER_CHARS = 60;
const CONTEXT_BEFORE_CHARS = 50;

// "4 year degree", "4-year bachelor's": the years belong to a degree, not to work experience
// (code review, 2026-11-04). At most one word may sit between the unit and the degree word, so
// "3+ years OR Master's degree" (two words) is still read as a requirement.
const DEGREE_AFTER = /^\W*(?:[\w'’-]+\W+)?(?:degree|bachelor'?s?|programme?|course|college|university|diploma)\b/i;

// Numbers at or above this are company history ("more than 30 years of investing experience",
// "For 25+ years, we've delivered"), never a hiring bar. Measured on 2026-11-01.
const MAX_PLAUSIBLE_YEARS = 20;

// An upper bound right before the number is fresher-FRIENDLY ("less than one year of
// professional experience"), the opposite of a minimum.
const UPPER_BOUND_BEFORE = /\b(?:less than|fewer than|under|up to|no more than|maximum of|max\.?|at most)\s*$/i;

// Soft words just BEFORE the years soften them: "ideally with 3+ years".
const SOFT_BEFORE = /\b(?:ideally|preferably|preferred|bonus|nice[- ]to[- ]have|desirable|desired|a plus|plus if|good[- ]to[- ]have)\b/i;

// Soft words AFTER the years soften them: "3+ years ... is a plus". "preferably" is NOT here:
// "5+ years of experience building X, preferably with a focus on Y" qualifies the focus.
const SOFT_AFTER = /\b(?:is a plus|a plus|nice[- ]to[- ]have|preferred|is a bonus|a bonus|desirable|desired|advantageous|an advantage)\b/i;

// A sentence that OPENS a preferred section: every requirement after it is a wish until a
// hard heading. Stripe's "Preferred qualifications are a bonus, not a requirement." is one.
// Only a few known lead-ins may come before the soft word: Cloudflare's heading is "Examples of
// desirable skills, knowledge and experience" (live audit, 2026-11-04). ANY three words were
// allowed at first, and the code review caught that "Kubernetes experience preferred", an
// ordinary bullet, then switched the whole rest of the JD to soft and hid "6+ years" after it.
export const SOFT_HEADING = /^\W*(?:(?:examples|some|other|additional|bonus|nice)\s+(?:of\s+)?)?(?:preferred|bonus|nice[- ]to[- ]haves?|good[- ]to[- ]haves?|desired|desirable|pluses|extra credit)\b/i;

// A sentence that opens a REQUIRED section, ending any preferred section before it. Stripe's
// "Minimum requirements" right after its "Preferred ..." sentence is the case this exists for.
export const HARD_HEADING = /^\W*(?:minimum|basic|required|requirements|must[- ]haves?|what you(?:'|’)ll need|what we(?:'|’)re looking for|qualifications|you have|about you|who you are)\b/i;

// Entry-level titles: interns, juniors (junior security included), new grads and campus programmes.
// Two rulings, newest wins:
//   2026-11-01 (Teja): kept "whatever the JD asks", because their JDs carry generic years boilerplate.
//   2026-11-21 14:30 (Teja, on Point72 06c55b79 "Junior Business Analyst" asking 4+ years): "yeah it need to drop".
// So the title now only lifts the ceiling for a hard minimum UNDER ENTRY_LEVEL_HARD_FLOOR years.
const ENTRY_LEVEL_TITLE = /\b(?:intern|interns|internship|junior|jr\.?|new grad(?:uate)?|graduate|campus|entry[- ]level|trainee|apprentice(?:ship)?|fresher|early[- ]career)\b/i;

// The hard years at which an entry-level title stops protecting a JD (Teja 2026-11-21). Below it the
// "1-2 years" boilerplate the 11-01 ruling was about still keeps; at or above it the posting is not junior.
const ENTRY_LEVEL_HARD_FLOOR = 3;

// "4+ years of experience or equivalent": a soft bar, honoured ONLY for an entry-level title. Applied to
// every title it would let a senior posting's hard minimum leak through, so it stays scoped (11-21).
const OR_EQUIVALENT_AFTER = /\bor (?:the )?equivalent\b/i;

// Zero-width characters a board pasted into "2​+ years" (live, 2026-11-01). Removed
// before matching, or the plus would detach from the number.
const ZERO_WIDTH = /[​-‍﻿]/g;

// "Five (5) years", "three (3) years", "3 (three) years" (L3 leak, 2026-12-04): the bracketed repeat sits
// between the number and the unit, so YEARS never matched and a hard minimum read as none. Collapsing it
// to the first number ($1) before matching lets every other rule judge the sentence as usual.
const PAREN_NUM = new RegExp(String.raw`\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*\(\s*(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*\)`, "gi");

// "Minimum 18 years of age" is an AGE bar, not experience (L3, 2026-12-04): "minimum" satisfied
// CONTEXT_BEFORE and 18 is under MAX_PLAUSIBLE_YEARS, so 84 rows in 30 days would have dropped at ceiling 1.
const AGE_AFTER = /^\W*(?:of\s+age|old|or\s+older)\b/i;

// The third way past the context gate (L3, 2026-12-04): a bullet that OPENS with the years, like
// "- 3+ years with SQL databases" or "Overall 10+ years of proven mastery". Only punctuation, an
// "overall"/"total"/"minimum", or a REQUIREMENT label ("Experience:", "Qualifications:") may come before the
// number, so a mid-sentence bio ("Our founder brings 15+ years in product management") never qualifies. A free
// "Label:" was allowed at first, and review caught "Duration: 2 years with rotations" (a programme length) as 2.
const OPENS_SENTENCE = /^\W*(?:(?:overall|total|minimum|experience|exp|requirements?|qualifications?|yoe)\s*:?\s*)?$/i;

// The words that make "N years <preposition> ..." about the CANDIDATE's work: a role, a technical field, or a
// qualifier of experience. CONTEXT_AFTER's own words already pass the gate on their own, so this list only holds
// what it lacks ("with SQL databases", "as a backend engineer", "in enterprise technical support"). Company prose
// ("in business and growing", "of growth", "with a leading bank", "as a Great Place to Work") names none of them.
const BULLET_NOUN = String.raw`(?:engineers?|developers?|architects?|analysts?|scientists?|administrators?|consultants?|programmers?|testers?|roles?|positions?|technical|support|devops|sre|sql|databases?|data|software|backend|back[- ]end|frontend|front[- ]end|full[- ]stack|cloud|infrastructure|platforms?|security|systems?|web|mobile|qa|testing|production|operations|proven|professional|industry|relevant|related|progressive)\b`;

// ...and the bullet must tie the years to work right after the unit: a work verb directly ("running production
// databases"), or of/in/as/with/specifically/focused followed within three words by a BULLET_NOUN. Bare "at" and
// "of" are gone since review: "15+ years at the forefront of AI" and "5 years of growth" read as 15 and 5.
const WORK_PREP_AFTER = new RegExp(
  // Verb branch, then the preposition branch with at most three filler words before the noun.
  String.raw`^\s+(?:(?:leading|managing|running|delivering|provisioning)\b|(?:of|in|as|with|specifically|focused)\s+(?:[\w'’.,/&-]+\s+){0,3}?${BULLET_NOUN})`,
  // Case-insensitive because JDs capitalise freely ("SQL", "DevOps").
  "i",
);

// A matched number as a number, words included. YEARS only lets a known word or digits (with one
// decimal point) through, so a word lookup or Number() always yields a finite value here.
const toYears = (token: string): number => WORD_NUMBERS[token.toLowerCase()] ?? Number(token);

// The highest HARD minimum years the posting demands, or null when it states none.
// Null is the common case and always means keep.
export function requiredExperienceYears(title: string, description: string | null): number | null {
  // Entry-level titles are READ like any other since 2026-11-21 (no early return); only the verdict at the
  // end differs. The flag also scopes the "or equivalent" softening below to these titles.
  const entryLevel = ENTRY_LEVEL_TITLE.test(title);
  // The running answer; null until a hard requirement is seen.
  let need: number | null = null;
  // Record a candidate minimum, ignoring company-history numbers and keeping the highest.
  const take = (years: number): void => {
    // Plausibility first: "30 years of investing experience" is not a hiring bar.
    if (years >= MAX_PLAUSIBLE_YEARS) return;
    // The highest hard minimum wins, because the posting needs all of them.
    need = need === null ? years : Math.max(need, years);
  };

  // A range written into the title ("Engineer (3-5)") is a hard statement of level.
  const titleRange = title.match(TITLE_RANGE);
  // The lower bound is the minimum.
  if (titleRange !== null) take(Number(titleRange[1]));
  // A range written into the title WITHOUT brackets (2026-11-06, P1 #7): "Cloud Engineer -  4 to
  // 8yrs - Java", "... Cloud- 4+ Years", "... | 8 - 10 years" all reached Ready to tailor because
  // TITLE_RANGE needs "(". A title has no requirement wording around it, so no context check:
  // years in a role's NAME are its level. The same three refusals as the body still apply.
  // ponytail: a contract length in years ("2 Years Fixed Term") would drop; none seen live.
  const cleanTitle = title.replace(ZERO_WIDTH, "");
  // Every "N years" in the title.
  for (const match of cleanTitle.matchAll(YEARS)) {
    // Where the match starts; matchAll always sets it.
    const at = match.index ?? 0;
    // "(up to 2 years)" is a ceiling on the candidate, not a floor.
    if (UPPER_BOUND_BEFORE.test(cleanTitle.slice(Math.max(0, at - 40), at))) continue;
    // "4 year degree" is a degree's length.
    if (DEGREE_AFTER.test(cleanTitle.slice(at + match[0].length))) continue;
    // A hard minimum, plausibility-checked by take.
    take(toYears(match[1]!));
  }

  // The body as plain text, entities decoded, zero-width characters gone, and "Five (5)" collapsed to "Five".
  const text = (stripHtml(description) ?? "").replace(ZERO_WIDTH, "").replace(PAREN_NUM, "$1");
  // Whether the current section is a preferred one. A JD starts in its requirements.
  let inPreferredSection = false;

  // Lines first (stripHtml turns <li> and <p> into newlines), then sentences within a line.
  for (const line of text.split("\n")) {
    // Sentence ends and bullet glyphs split a line into separately judged statements. The glyph split is a
    // lookahead since 2026-12-04, so a bullet piece keeps its "•" and the bullet path below can see it.
    for (const [pieceIndex, piece] of line.split(/(?<=[.!?;])\s+|(?=•)/).entries()) {
      // A piece that starts its line or a "•" bullet: only these may take the bullet path (L3).
      const opensLine = pieceIndex === 0 || piece.startsWith("•");
      // Whitespace around a piece carries nothing.
      const sentence = piece.trim();
      // Empty pieces come from double separators.
      if (sentence === "") continue;
      // A heading moves the section state BEFORE its own sentence is judged, so
      // "Minimum requirements 4+ years" is read as hard and "Preferred: 3+ years" as soft.
      if (SOFT_HEADING.test(sentence)) inPreferredSection = true;
      // A hard heading ends a preferred section.
      else if (HARD_HEADING.test(sentence)) inPreferredSection = false;
      // Everything under a preferred heading is a wish (Teja, 2026-11-01).
      if (inPreferredSection) continue;
      // Every "N years" in the sentence, judged on its own neighbourhood.
      for (const match of sentence.matchAll(YEARS)) {
        // The lower bound as a number.
        const years = toYears(match[1]!);
        // Where the match starts; matchAll always sets it.
        const at = match.index ?? 0;
        // The 40 characters before the number: the qualifier, if any, sits here.
        const before = sentence.slice(Math.max(0, at - 40), at);
        // The rest of the sentence after the match: "is a plus" sits here.
        const after = sentence.slice(at + match[0].length);
        // "less than one year" is a ceiling on the candidate, not a floor.
        if (UPPER_BOUND_BEFORE.test(before)) continue;
        // "4 year degree": a degree's length, not work experience.
        if (DEGREE_AFTER.test(after)) continue;
        // "18 years of age": an age bar, not work experience (see AGE_AFTER).
        if (AGE_AFTER.test(after)) continue;
        // No work word right after (the match itself included, for "YOE") and no requirement word
        // right before: company prose or a benefit, whatever the rest of the sentence says.
        const near = sentence.slice(at, at + match[0].length + CONTEXT_AFTER_CHARS);
        // The words just before the number.
        const lead = sentence.slice(Math.max(0, at - CONTEXT_BEFORE_CHARS), at);
        // A requirement bullet that opens with the years and ties them to work by a preposition (L3, see OPENS_SENTENCE).
        const bullet = opensLine && OPENS_SENTENCE.test(sentence.slice(0, at)) && WORK_PREP_AFTER.test(after);
        // Neither side ties the years to the candidate's work, and it is not such a bullet.
        if (!CONTEXT_AFTER.test(near) && !CONTEXT_BEFORE.test(lead) && !bullet) continue;
        // "ideally with 3+ years" is a wish.
        if (SOFT_BEFORE.test(before)) continue;
        // "3+ years ... is a plus" is a wish.
        if (SOFT_AFTER.test(after)) continue;
        // "4+ years ... or equivalent" is a wish on an entry-level title only (see OR_EQUIVALENT_AFTER).
        if (entryLevel && OR_EQUIVALENT_AFTER.test(after)) continue;
        // A hard, plausible minimum.
        take(years);
      }
    }
  }
  // An entry-level title keeps a hard minimum under the floor (11-01 ruling, narrowed 11-21). `need` is read
  // through a local typed copy because TS narrows the closure-assigned `let` to `null` here.
  const found: number | null = need;
  // Under the floor: the junior boilerplate case, kept as "no stated requirement".
  if (entryLevel && found !== null && found < ENTRY_LEVEL_HARD_FLOOR) return null;
  // The highest hard minimum, or null when the posting asked for none.
  return found;
}

// filter_rules.config.max_years by SHAPE: a finite, non-negative number (or a numeric string,
// since PostgREST sends numerics as strings). Anything else is "not configured", never 0:
// Number("") is 0, and a 0 ceiling would drop every job that asks for any years at all.
export function experienceCeilingMaxYears(config: unknown): number | null {
  // Only a plain object can hold the key; null and arrays are typeof "object" too.
  if (typeof config !== "object" || config === null || Array.isArray(config)) return null;
  // The raw value, of unknown type.
  const raw = (config as Record<string, unknown>).max_years;
  // A real number is accepted when finite and non-negative.
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? raw : null;
  // A numeric string is accepted only when it is digits with an optional decimal.
  if (typeof raw === "string" && /^\d+(?:\.\d+)?$/.test(raw.trim())) return Number(raw.trim());
  // Missing, boolean, object, "", "abc": not configured.
  return null;
}

// The matcher's twin of cascade.ts experienceCeiling, for rows that reach the matcher without
// passing the screener (the master-change re-run, 87fff82). Same rule, same code, same
// max_years. ponytail: two copies of one comparison; fold into one if cascade rules are exported.
export function screenRequiredExperience(job: ExperienceJob, maxYears: number | null): ExperienceVerdict {
  // No ceiling: report rather than invent one, in the cascade's own words.
  if (maxYears === null) return { drop: false, warning: "experience_ceiling has no max_years configured" };
  // A stored column wins over the parser, exactly as the cascade reads it.
  const stored = job.minExperienceYears === null ? null : Number(job.minExperienceYears);
  // An unreadable stored value must not drop ("abc" is NaN, "" is 0, so both are refused here).
  if (stored !== null && (!Number.isFinite(stored) || String(job.minExperienceYears).trim() === "")) {
    return { drop: false, warning: "experience_ceiling skipped: min_experience_years is unparseable" };
  }
  // The column when set, otherwise what the JD says.
  const required = stored ?? requiredExperienceYears(job.title, job.description);
  // No stated requirement: keep.
  if (required === null) return { drop: false };
  // Drop only when the posting demands more than the ceiling.
  return required > maxYears
    ? { drop: true, code: "experience_ceiling", reason: `JD requires ${required} years, ceiling is ${maxYears}` }
    : { drop: false };
}
