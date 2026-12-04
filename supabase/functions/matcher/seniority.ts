// The matcher's seniority penalty (S33, docs/audit/2026-11-23-rejection-postmortem.md finding 2).
//
// WHY THIS EXISTS: the LLM scorer judges skill fit and is blind to grade. ElevenLabs scored 86
// while its JD asked for a "veteran founding engineer"; its own reasoning named the seniority
// and still said "strong". Teja is a fresher (grad 2027, intern experience only), so a senior
// posting is a near-certain rejection however well the skills match.
//
// WHAT THE SCREENER ALREADY DROPS, AND WHY THIS DOES NOT DOUBLE COUNT. tech-gate.ts drops
// AVP/VP/SVP/EVP/Vice President/Intermediate/Director/Head of (SENIORITY_TITLE) and senior grade
// lines; required-experience.ts drops a HARD minimum above filter_rules.max_years (1 live). Both
// run before the scorer (screener, and the matcher's tech-pregate twin), so a row they drop never
// reaches this file. The cascade title_blocklist is DISABLED live with an empty config (checked
// 2026-11-24). What passes them is the band this file covers: Senior/Sr, Staff/Principal, Lead,
// Architect, Manager, grade II/III+, soft "N+ years", and senior prose. A PENALTY, not a drop:
// Teja's floor (score-threshold.ts, 30) still decides, so a strong-skill senior posting can
// survive while a middling one falls below the floor.
//
// A CLOSED SIGNAL SET WITH FIXED WEIGHTS: no model, no config, so the same posting always costs
// the same, and a changed weight is a reviewed edit pinned by seniority.test.ts.

// The posting as text: the scorer reads the same helper, so both judge the same words, not raw HTML.
import { postingText } from "../_shared/tailor/posting-text.ts";
// The screener's senior-grade rule (L2), shared so the matcher and the screener judge one grade the same way:
// a private copy here charged "Engineer - V&V" as grade V and missed the glued "SDE3"/"SWE3" (P2b, 2026-12-04).
// Case-insensitive and NOT global, so `.test` below carries no lastIndex state between calls.
import { SENIOR_GRADE_TITLE } from "../_shared/screen/tech-gate.ts";

// Every signal this file can raise, as a closed union, so the event detail can only name these.
export type SenioritySignal =
  // "Senior" / "Sr" in the title: typically 4+ years.
  | "senior_title"
  // "Staff" / "Principal" / "Distinguished": above senior.
  | "staff_principal_title"
  // "Lead" (tech/team lead): owns people or a codebase.
  | "lead_title"
  // "Architect": design ownership across systems.
  | "architect_title"
  // "Manager": people management.
  | "manager_title"
  // "Engineer II" / "SDE 2": typically 2-4 years.
  | "grade_ii_title"
  // "III", "IV", "SDE 3" and up: senior grades.
  | "grade_iii_plus_title"
  // "3+ years of experience" anywhere in the JD (soft wording the screener deliberately keeps).
  | "soft_years_jd"
  // Senior prose: veteran/seasoned engineer, founding engineer, mentor juniors, deep expertise.
  | "senior_jd_language"
  // Not a cost: the title is entry level, so nothing was charged. Recorded so the event says why.
  | "entry_level_exempt";

// The fixed weights, in score points out of 100. Exported so the test pins them.
export const SENIORITY_WEIGHTS: Readonly<Record<Exclude<SenioritySignal, "entry_level_exempt">, number>> = {
  // 30: drops a "moderate" 59 to the 29 "poor" band, keeps a 90 skill match visible at 60.
  senior_title: 30,
  // 40: one grade above senior, so a stronger push than senior_title.
  staff_principal_title: 40,
  // 30: same band as senior; a lead role expects the same years.
  lead_title: 30,
  // 30: architects are senior hires by definition.
  architect_title: 30,
  // 30: people management is not a fresher role.
  manager_title: 30,
  // 15: II is often reachable with strong internships, so only a light nudge.
  grade_ii_title: 15,
  // 30: III and up are senior grades.
  grade_iii_plus_title: 30,
  // 15: a soft wish, not a gate (Teja's ruling keeps the row), so smaller than any title signal.
  soft_years_jd: 15,
  // 10: prose is the weakest evidence; it backs up a title rather than standing alone.
  senior_jd_language: 10,
};

// The most this file may take off one score. 50 keeps a 100 skill match at 50 ("moderate"), so
// wording alone can never zero a posting; the human still sees the best senior matches.
export const SENIORITY_PENALTY_CAP = 50;

// Entry-level title words: Teja's ruling keeps intern and junior roles whatever their JD says
// (required-experience.ts header), so these exempt every signal. "Sr/Senior Analyst I" is the
// screener's own entry-grade exception (tech-gate.ts:259), restated because that const is module-local.
// Only UNAMBIGUOUS entry words live here: no senior posting is ever titled "Senior Intern".
const ENTRY_LEVEL_TITLE = /\b(?:intern|internship|trainee|apprentice|new grad|junior|jr|fresher|entry[- ]level)\b|\b(?:sr\.?|senior)\s+analyst\s+i\b/i;

// AMBIGUOUS entry words: an entry rung alone ("Associate SDE", "Graduate Engineer"), a senior
// grade beside a senior word ("Senior Associate", "Associate Director", "Associate Principal",
// "Senior Graduate Engineer"). In one regex with the words above they exempted those senior
// titles from every signal (U3 review, 2026-12-03), so they only exempt when no marker is present.
const AMBIGUOUS_ENTRY_TITLE = /\b(?:graduate|grad|associate)\b/i;

// An explicit senior marker, which beats an ambiguous entry word. Director/Head/VP sit here (not
// in TITLE_PATTERNS) because the screener already DROPS them; here they only cancel the exemption,
// so the JD signals still apply. Manager is deliberately absent: "Associate Product Manager" is entry.
const SENIOR_MARKER = /\b(?:senior|sr|staff|principal|distinguished|director|head|vp|vice president)\b|\blead\b(?!\s+generation)/i;

// Title signals, each a whole-word pattern so "seniority", "leadership" and "staffing" never match.
const TITLE_PATTERNS: readonly { readonly signal: Exclude<SenioritySignal, "entry_level_exempt">; readonly pattern: RegExp }[] = [
  // "Sr." with or without the dot; the trailing \b sits before the dot so both spellings match.
  { signal: "senior_title", pattern: /\b(?:senior|sr)\b/i },
  // Above-senior grades.
  { signal: "staff_principal_title", pattern: /\b(?:staff|principal|distinguished)\b/i },
  // "Lead" but not "Lead Generation" (the cascade's documented false positive, cascade.ts:200).
  { signal: "lead_title", pattern: /\blead\b(?!\s+generation)/i },
  // Architect, any kind.
  { signal: "architect_title", pattern: /\barchitect\b/i },
  // Manager, any kind ("Associate Product Manager" is exempted by AMBIGUOUS_ENTRY_TITLE first).
  { signal: "manager_title", pattern: /\bmanager\b/i },
  // Grade II after a role noun: "Engineer II", "SDE-2". Anchored to the noun so "Web 2" never counts.
  { signal: "grade_ii_title", pattern: /\b(?:engineer|developer|sde|analyst|scientist)\s*[-–]?\s*(?:ii|2)\b/i },
  // Grade III and up after a role noun: "SDE 3", "SDE3", "Scientist III", "Engineer IV". The screener's own rule,
  // so "V&V", "3D" and "3-5 years" never count as a grade, and II/2 and L3/E3 stay out (Teja: II is allowed).
  { signal: "grade_iii_plus_title", pattern: SENIOR_GRADE_TITLE },
];

// "N+ years ... experience" or "N-M years of experience", N read as the lower bound. The word
// "experience" (or "exp"/"yoe") must follow within 40 characters of the same sentence, so a
// vesting schedule ("vests over 4 years") never counts. The lookbehind refuses a number that
// follows a digit or a dot: without it "1.5 years of experience" read as 5 and charged a fresher-level ask.
const YEARS_OF_EXPERIENCE = /(?<![\d.])\b(\d{1,2})\s*\+?\s*(?:(?:-|–|to)\s*\d{1,2}\s*\+?\s*)?(?:years?|yrs?)\b[^.\n]{0,40}?\b(?:experience|exp|yoe)\b/gi;

// The lowest lower-bound that counts: 3. One to two years is what Teja's internships cover.
const SOFT_YEARS_MIN = 3;

// Senior prose, a closed phrase list. Counted ONCE per posting, so a wordy JD cannot stack it.
// "Veteran" and "seasoned" ONLY before a role noun: bare "veteran" hit the EEO line "protected
// veteran status" on 6 of 31 live awaiting_approval rows (measured 2026-11-24), a §6 fail-open.
// "Proven track record" was cut on the same measurement: Canonical uses it in every posting, junior ones too.
const SENIOR_PHRASES = /\b(?:(?:veteran|seasoned)\s+(?:engineer|developer|builder|professional|technologist)s?|founding engineer|mentor(?:ing)?\s+(?:junior|other)\s+engineers|technical leadership|deep expertise|extensive experience)\b/i;

// The verdict: the points to take off and every signal that matched (exemption included).
export interface SeniorityVerdict {
  // 0..SENIORITY_PENALTY_CAP, an integer, so the adjusted score stays an integer.
  readonly penalty: number;
  // What matched, in table order, for the event detail and the reasoning note.
  readonly signals: readonly SenioritySignal[];
}

// Compute the seniority penalty for one posting. Pure: same title and description, same answer.
export function seniorityPenalty(title: string, descriptionRaw: string | null): SeniorityVerdict {
  // Whitespace collapsed, as tech-gate does: "Staff  Software Engineer" (two spaces) slipped a rule before.
  const cleanTitle = typeof title === "string" ? title.replace(/\s+/g, " ").trim() : "";
  // Entry-level first: an intern posting is never charged, whatever its JD says.
  // An ambiguous word ("Associate", "Graduate") exempts only when no senior marker stands beside it.
  const entryLevel = ENTRY_LEVEL_TITLE.test(cleanTitle) || (AMBIGUOUS_ENTRY_TITLE.test(cleanTitle) && !SENIOR_MARKER.test(cleanTitle));
  // Recorded as a signal, so the event says WHY nothing was charged.
  if (entryLevel) return { penalty: 0, signals: ["entry_level_exempt"] };
  // Every title signal that matches; recorded all, charged once (below).
  const titleHits = TITLE_PATTERNS.filter(({ pattern }) => pattern.test(cleanTitle)).map(({ signal }) => signal);
  // "Senior Staff" names one grade twice: charge the larger weight, never the sum.
  const titleCost = titleHits.reduce((max, signal) => Math.max(max, SENIORITY_WEIGHTS[signal]), 0);
  // The JD as text; a null or blank body simply raises no JD signal (it cannot invent a penalty).
  const text = typeof descriptionRaw === "string" ? (postingText(descriptionRaw) ?? "") : "";
  // The JD signals, each at most once.
  const jdHits: Exclude<SenioritySignal, "entry_level_exempt">[] = [];
  // Any experience line whose lower bound is 3 or more.
  const softYears = [...text.matchAll(YEARS_OF_EXPERIENCE)].some((m) => Number(m[1]) >= SOFT_YEARS_MIN && Number(m[1]) <= 30);
  // Recorded once.
  if (softYears) jdHits.push("soft_years_jd");
  // Senior prose, once.
  if (SENIOR_PHRASES.test(text)) jdHits.push("senior_jd_language");
  // JD signals add to the title cost: they are different evidence (the body, not the grade).
  const jdCost = jdHits.reduce((sum, signal) => sum + SENIORITY_WEIGHTS[signal], 0);
  // Capped, so wording alone never zeroes a strong skill match.
  return { penalty: Math.min(SENIORITY_PENALTY_CAP, titleCost + jdCost), signals: [...titleHits, ...jdHits] };
}

// Apply a penalty to a scorer result. `unknown` in, because the score crossed an LLM boundary:
// only a valid 0-100 integer is adjusted; anything else passes through UNTOUCHED so
// decideScoreThreshold still refuses it (CLAUDE.md §6: a penalty must never turn junk into a number).
export function penalizedScore(score: unknown, penalty: number): unknown {
  // The same shape check the threshold makes; anything else is not ours to touch.
  if (typeof score !== "number" || !Number.isInteger(score) || score < 0 || score > 100) return score;
  // Floored at 0, the bottom of the scale the CHECK constraint enforces.
  return Math.max(0, score - penalty);
}
