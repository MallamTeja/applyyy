// Stage 0 — the tech-role gate, run ahead of the cascade.
//
// TEJA'S DECISION, 2026-09-17 (docs/design/2026-09-17-tech-only-discovery.md): drop
// non-tech postings BEFORE the Matcher rather than at discovery, with the definition
// living in the `search_preferences` columns that already exist. That choice avoids all
// three costs of a new `FilterRuleType` — a migration against a real Postgres enum, an
// enum-parity update in shared-types, and an edit to `cascade.ts` — and Teja explicitly
// asked that the cascade not change. So this sits OUTSIDE the cascade, ahead of it.
//
// WHY AHEAD RATHER THAN INSIDE: the cascade is cost-ordered, cheapest test first, and a
// title comparison is the cheapest test that exists — a string match with no I/O, no
// date parsing and no database lookup. Cheapest-first puts it before the nine rules.
//
// THE DEFAULT IS INVERTED FROM THE BROWSER'S, AND THAT IS THE WHOLE DESIGN.
// `filtersStore.ts`'s `isTechRole()` classifies a title as non-tech when no positive
// pattern matches. That is safe in a browser, where the cost of being wrong is a row
// hidden from a list the user can still re-filter. It is unsafe here, where the cost is
// a posting deleted from a pipeline PROJECT_PLAN:149-152 already describes as yielding
// single digits per day — and a starved pipeline is indistinguishable from a broken one,
// because neither produces an error. So:
//     matches an excluded keyword  -> DROP
//     matches a target or keyword  -> PASS
//     matches neither              -> PASS, and warn
// The third branch is the change. An unrecognised title is a case the classifier has no
// opinion about, and a non-answer must never be recorded as a rejection.
//
// AMENDED BY TEJA, 2026-10-09 (option (d), recorded in the design doc's amendment note):
// the third branch now depends on whether the user configured anything.
//     titles AND keywords both empty -> PASS, and warn   (unchanged: nothing to judge by)
//     either one configured          -> DROP, code `tech_gate_unclassified`
// WHY: the 2026-09-17 rule priced the pass branch at "a few Gemini calls", assuming an
// unrecognised title is the exception. Measured live on 2026-10-09 it was the rule:
// 6636 of 6662 passed_filters rows (99.6%) matched nothing, about 3155 of them sales,
// partnerships, GTM or support roles. Once a user has said what they hunt for, a title
// matching none of it IS an answer. The empty-config case keeps the old branch because
// that is the one the starvation argument was really about: a new user with no lists.

// The adapters' HTML-to-text, so the 300-character head is read over text, as its siblings read (N1).
import { stripHtml } from "../ats/types.ts";

// The config, read from `search_preferences` (supporting_tables.sql:178-183). Named
// rather than passed as three loose arrays so a caller cannot transpose two of them —
// swapping `titles` and `excludedKeywords` would invert the gate and still compile.
export interface TechGatePreferences {
  // Role titles being hunted; matched against the job TITLE only (2026-10-09).
  readonly titles: readonly string[];
  // Terms that make a posting more interesting; the ONLY list also matched against the
  // description head.
  readonly keywords: readonly string[];
  // The cheapest test in the cascade: terms that reject a posting outright; matched against
  // the job TITLE only (2026-10-09).
  readonly excludedKeywords: readonly string[];
}

// The verdict, deliberately the same three-outcome shape as `RuleVerdict` in
// `cascade.ts`. Matching the existing vocabulary means a reader who has understood one
// has understood the other, and it makes the "pass but warn" branch look like what it
// is — a known, designed state rather than an oversight.
export type TechGateVerdict =
  // Recognised as relevant. Nothing to report.
  | { readonly drop: false }
  // Not recognised, and the user configured no titles or keywords to recognise it BY.
  // Passes, because with an empty config there is no answer to give, and warns, because
  // the empty config is the gap worth seeing.
  | { readonly drop: false; readonly warning: string }
  // Rejected. `code` is what lands in applications.drop_reason, closed to the two stage-0
  // outcomes so a caller cannot invent a third spelling; `reason` is the prose for logs.
  | { readonly drop: true; readonly code: TechGateDropCode; readonly reason: string };

// The ways stage 0 rejects. Distinct codes, so a drop for an excluded term, a drop for
// matching nothing configured, and a campus-only programme can be counted apart, and each
// set recovered wholesale if the rule behind it turns out wrong.
export type TechGateDropCode =
  | "tech_gate"
  | "tech_gate_unclassified"
  | "campus_restricted"
  // The three title rules of Teja's 2026-11-06 23:33 IST ruling, one code each so each set is countable
  // and recoverable on its own if a rule turns out too wide.
  // AVP / VP / Vice President / Intermediate in the title.
  | "title_seniority"
  // A PhD-only role (the title says PhD and does not say it is merely preferred).
  | "title_phd"
  // A technician, technical writer, chip-design, manufacturing, quality or field-service job.
  | "title_non_software";

// Map a `search_preferences` row (or its absence) to the gate's config. Exported so every
// caller maps it the same way; `?? []` treats a missing row and a null column alike, as
// "nothing configured" — a missing row is a normal state, not a read failure. A FAILED
// read must never reach this function: the caller has to stop instead, or an error would
// be read as an empty config and silently pass everything.
export function toTechGatePreferences(
  // The row as PostgREST returns it, or undefined/null when the user has none.
  row: {
    readonly titles: readonly string[] | null;
    readonly keywords: readonly string[] | null;
    readonly excluded_keywords: readonly string[] | null;
  } | null | undefined,
): TechGatePreferences {
  return {
    // Role titles; null column or no row means none.
    titles: row?.titles ?? [],
    // Keywords; same rule.
    keywords: row?.keywords ?? [],
    // Column name differs from the field name; mapped here once.
    excludedKeywords: row?.excluded_keywords ?? [],
  };
}

// True when a list has at least one usable entry. Blank strings do not count, matching
// `firstMatch`, which skips them: a list of only "  " configures nothing.
function hasTerms(terms: readonly string[]): boolean {
  return terms.some((term) => term.trim() !== "");
}

// Build the matcher for one configured term.
//
// THIS IS THE SAME ALGORITHM AS `blockedTitlePattern` IN cascade.ts:188-198, and it is
// duplicated here only because that function is private to its module and cascade.ts is
// explicitly out of scope for this change. The two must stay in step; the right fix is
// for cascade.ts to import this one, which is a follow-up rather than a change Teja
// asked for. Flagged rather than done, and flagged here rather than only in a report.
//
// TWO FAILURES PULL IN OPPOSITE DIRECTIONS, which is why this is not an inline regex.
// A BARE SUBSTRING MATCH OVER-DROPS, and this is not hypothetical: the prototype at
// `scout-remote.ts:243` tests exclusions with `includes()`, so an excluded keyword of
// "ops" — an entirely reasonable entry for an operations role — deletes "DevOps
// Engineer" and "MLOps Engineer", the most in-demand roles on the list.
// AN UNCONDITIONAL \b UNDER-DROPS, and more subtly: \b marks a word/non-word transition,
// so `\bc\+\+\b` can never match "C++ Developer" — after "++" comes a space, and two
// non-word characters in a row are not a boundary. A term like "c++", ".net" or "c#"
// would look configured and match nothing, which is the worse failure because it is
// invisible from the settings page.
// So each boundary is applied CONDITIONALLY, per end, according to that end's own
// character.
function termPattern(term: string): RegExp {
  // Escape every metacharacter, so a term typed into a settings field is matched as
  // literal text and cannot compile into a pattern — or throw.
  const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A leading boundary is only meaningful when the term STARTS with a word character.
  const leading = /^\w/.test(term) ? "\\b" : "";
  // Likewise a trailing boundary, tested against the term's LAST character.
  const trailing = /\w$/.test(term) ? "\\b" : "";
  // Case-insensitive, because recruiters do not agree on casing.
  return new RegExp(`${leading}${literal}${trailing}`, "i");
}

// Collapse every whitespace run to ONE space. JS `\s` covers spaces, tabs, newlines and the
// Unicode spaces HTML-scraped boards carry (NBSP U+00A0 among them).
// WHY (2026-10-09, a §6 fail-open found live): the title "Staff  Software Engineer" (two
// spaces) slipped past the exclusion "Staff Software", because termPattern escapes a term's
// space literally, so it matched exactly one space. Whitespace carries no meaning in a job
// title, so both sides are normalised here, the one place every match routes through.
function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ");
}

// Does any configured term appear in the text? Returns the term that matched, so a
// surprising verdict names its cause rather than merely asserting one.
function firstMatch(terms: readonly string[], text: string): string | undefined {
  // The text once, normalised; every term below is tested against this same string.
  // UNDERSCORES ARE SEPARATORS (T4 follow-up, 2026-11-10): "_" is a regex word character, so `\bManager\b` never
  // matched the live title "Software Engineering Manager__Electronic Trading" and the "Manager" exclusion missed it.
  // In a scraped title "_" joins words exactly as a space does, so it becomes one before whitespace is collapsed.
  const normalisedText = collapseWhitespace(text.replace(/_/g, " "));
  // Blank entries are skipped: an empty string compiles to a pattern matching
  // everything, which would drop or pass every posting depending on which list it sat in.
  // Each term is normalised (and trimmed) before it is compiled, so "Software  Engineer"
  // typed in the settings field matches a single-spaced title. The ORIGINAL term is
  // returned, so a drop reason names the term as the user configured it.
  return terms
    .filter((term) => term.trim() !== "")
    .find((term) => termPattern(collapseWhitespace(term).trim()).test(normalisedText));
}

// LEVEL WORDS say how senior a role is, never WHAT it is (2026-11-05, P3 #6). Configured as
// title terms they matched any discipline: the term "Intern" passed "Intern, Company
// Secretary" (PhonePe, scored 8/100) because a title term matches the title alone. So a
// level word recognises a posting only when its title also carries a TECH_TITLE_SIGNAL.
// Compared normalised and lower-cased, so "New  Grad" and "new grad" are the same entry.
//
// WHY A BUILT-IN TECH VOCABULARY AND NOT "ALSO NEED A CONFIGURED TERM": measured live on
// 2026-11-05 that stricter rule newly dropped 32 of 393 open rows, most of them real tech
// roles ("Software Engineering Intern", "Machine Learning Intern", 3 already approved),
// because "Software Engineer" does not match "Software Engineering". The configured list is
// what the user hunts; this vocabulary only answers "is this intern role technical at all".
const LEVEL_ONLY_TERMS: ReadonlySet<string> = new Set([
  // The two spellings Teja configured on 2026-11-05.
  "intern",
  "internship",
  // Seniority, not discipline.
  "junior",
  // Graduate schemes span finance, legal and ops as often as engineering.
  "graduate",
  // The US spelling of the same thing.
  "new grad",
  // Common Indian-board spellings of an entry-level role.
  "trainee",
  // Same.
  "fresher",
  // Same.
  "apprentice",
  // Same.
  "entry level",
]);

// Words that make a TITLE technical. Word-bounded, case-insensitive. Deliberately broad: a
// miss here wrongly drops a tech intern, while an extra word only lets a borderline title on
// to the matcher, which scores it. Bare "IT" is left out because /i would match the pronoun.
const TECH_TITLE_SIGNAL =
  /\b(engineer|engineers|engineering|eng|software|developer|development|sde|data|ai|artificial intelligence|ml|machine learning|deep learning|llm|research|researcher|scientist|cloud|devops|sre|security|cyber|qa|test|testing|automation|backend|back-end|frontend|front-end|full[- ]?stack|web|mobile|platform|infrastructure|system|systems|technology|technical|tech|computer|programming|programmer|analytics|analyst|network|networking|embedded|firmware|hardware|silicon|fpga|robotics|quantitative)\b/i;

// SOFTWARE-ROLE SPELLINGS (T4, 2026-11-10). The configured title list is plain text a human typed, so it
// recognises a role only in the exact words typed. MEASURED: a stratified random sample of 230 of the 11,149
// live tech_gate_unclassified rows held 10 clear software roles (4.3%, Wilson 95% [2.4%, 7.8%]), each a
// different spelling of a role Teja already hunts: "Software Development Engineer" (not "Software Developer"),
// "SW Engineer", "AI Field Engineer" (not "AI Engineer"), "Kernel Engineer". These patterns recognise those
// spellings. They are NOT a new target role: each one is a software-engineering title.
// DELIBERATELY NARROW: every pattern needs an engineering ROLE word next to a software word, because the same
// sample's out-of-scope titles carry the loose words too ("AI Tutor", "Account Executive, AI", "Solutions
// Engineer", "Hardware Engineer"). Bare "Systems Engineer" and "Product Engineer" are left out: live they were
// as often IT, OT or hardware jobs as software (Airbnb Jira admin, xAI OT, Barclays), so they stay dropped.
// ponytail: a fixed vocabulary; it misses spellings not seen in the 2026-11-10 sample. Re-sample to extend it.
const SOFTWARE_ROLE_SPELLINGS: readonly RegExp[] = [
  // "Software"/"SW" anywhere in the title AND an engineering role word anywhere ("Engineer, Software Platforms").
  // A lookahead pair, so the two words may come in either order.
  /^(?=.*\b(?:software|sw)\b)(?=.*\b(?:engineer|engineers|engineering|developer|programmer)\b)/i,
  // An AI/ML word directly qualifying "Engineer", one word allowed between ("AI Field Engineer"). "Engineer\b"
  // rejects "AI Engineering" in a sales leader's title ("Growth Leader, AI Engineering, Strategic Accounts").
  /\b(?:ai|ml|llm|genai|machine learning)\s+(?:[\w-]+\s+)?engineer\b/i,
  // The engineer kinds seen live, each software work: OS kernels, ML models, ML research, forward-deployed.
  /\b(?:kernel|model|research|deployed)\s+engineer\b/i,
];

// BARE GENERIC TITLES (Teja approved 2026-11-12 16:55 IST). A title that is ONLY a generic role word, optionally
// followed by a separator and a company/location/requisition suffix: "Engineer - Target India", GE HealthCare's
// "Intern". It names no discipline, so it matched no configured title and was dropped unclassified, live, while the
// job could be software. Such a title is not evidence either way, so it goes on to the matcher, whose score floor
// (30) drops it if the job is not software. Anchored at both ends: "Sales Intern" or "Mechanical Engineer" name a
// discipline and are judged by the rules as before.
// Group 1 is the suffix after the separator (absent for the bare word itself).
const BARE_GENERIC_TITLE = /^(?:engineer|intern|internship)\b\s*(?:[-–—,|:(/]\s*(.*))?$/i;
// A suffix that names a DISCIPLINE is not a company/location suffix: measured live (2026-11-12), Micron and others
// title hardware jobs "Engineer, HBM LAYOUT", "Engineer, SSD Validation", "Engineer - Electronic HW", which were
// dropped and must stay dropped (Teja: "don't loosen anything else"). Any TECH_TITLE_SIGNAL word disqualifies a
// suffix too ("Engineer - AI Platform" stays judged as before), as does a hardware/process word below or a
// NON_TECH_FUNCTION. ponytail: a closed word list; an acronym-only discipline suffix ("Engineer, PDE CEM") still
// passes to the matcher, which scores it. Extend the list from the next live sample if that leaks.
const DISCIPLINE_SUFFIX = /\b(hw|hardware|layout|electrical|electronics?|design|validation|verification|process|equipment|dram|hbm|ssd|semiconductor|cells?|ops|mechanical|civil|chemical|quality|reliability|methodology|service desk|mba)\b/i;
// What the gate CAN see of a vague posting that is not software: a non-software function named in the title's
// suffix ("Intern - Finance") or the description head. Any one keeps the bare title dropped. Word-bounded and
// closed; "operations" is left out on purpose because software descriptions use it ("DevOps operations").
const NON_TECH_FUNCTION = /\b(sales|marketing|finance|financial|accounting|accountants?|account executives?|human resources|hr|talent acquisition|recruiter|recruiting|recruitment|legal|company secretary|business development|customer (?:service|success|support)|procurement|supply chain)\b/i;

// DXC'S ENTRY GRADE (2026-11-12). DXC titles its graduate software hires "Sr Analyst I Software Engineering":
// "Analyst I" is the entry grade and "Sr" belongs to the grade's name, not a senior role. The configured exclusion
// "Sr" dropped every such row (6 live). Exactly that spelling, "Sr"/"Senior" + "Analyst I": grade I only, because
// `i\b` fails on "II", "III" and "IV". It waives ONLY the "Sr"/"Senior" exclusion terms, and ONLY on a title the
// software-role spellings recognise, so "Sr Finance Analyst I" and "Sr Software Engineer" are still dropped.
const ENTRY_GRADE_ANALYST_I = /\b(?:sr\.?|senior)\s+analyst\s+i\b/i;
// The exclusion terms the entry grade waives, lower-cased.
const GRADE_NAME_EXCLUSIONS: ReadonlySet<string> = new Set(["sr", "sr.", "senior"]);

// Is this configured title term a level word rather than a discipline?
function isLevelOnly(term: string): boolean {
  // Normalised the same way firstMatch normalises before compiling, then lower-cased.
  return LEVEL_ONLY_TERMS.has(collapseWhitespace(term).trim().toLowerCase());
}

// A CAMPUS-ONLY PROGRAMME: "2027 Software Engineer - Campus Graduate Program - IIT BHU"
// (Point72, 2026-11-05). Such a programme recruits only that institute's students. The rule
// needs BOTH signals in the TITLE: the word "campus" and an institute acronym, so "Campus
// Operations Manager" or "Campus Fabric" (no institute) is untouched.
// CANDIDATE-INDEPENDENT BY DESIGN, with a stated assumption: the gate's callers (scouts,
// screener, matcher and auditor pre-gates) carry no education data, and Teja's master
// profile (v15, 2026-11-05) lists MLR Institute of Technology and TKR College of
// Engineering and Technology, neither of which is one of these institutes. If that ever
// changes, this rule must learn the candidate's institutions before it drops anything.
const CAMPUS_WORD = /\bcampus\b/i;
// The institute acronyms that run named-campus hiring. CASE-SENSITIVE on purpose: they are
// always written in capitals, and /i would let ordinary words collide ("nit" in prose).
const NAMED_INSTITUTE = /\b(IIT|IIIT|NIT|BITS|IIM|IISc)\b/;

// TITLE RULES (Teja, 2026-11-06 23:33 IST, "this is a big problem"). Live passed_filters held senior,
// PhD-only and non-software roles because the configured exclusion list is plain text a human types
// ("VP" never matched "AVP", nothing said "Vice President" or "Intermediate") and a title term like
// "Engineer" or "Graduate" recognised them. These are built-in, closed and word-bounded, like the campus
// rule above, and they run BEFORE the positive match so a configured title term cannot rescue them.

// Rule 1, SENIORITY: bank grades and GitLab's mid-level grade. "Intermediate" is GitLab's title for a
// mid-level role ("not a beginner-level job", Teja 23:28). SVP/EVP are the same family as VP. Whole words
// only, so "VPN", "Interview" and "Intermediary" never match.
// WIDENED 2026-11-21 (Teja, 20:12 IST, choosing one of three proposed rules: "Drop AVP/VP/Director"):
// "director" (Senior/Executive/Managing Director too) and "head of" join the title list. Principal and Staff
// are NOT in it (out of scope per the orch's brief; no live leak shows them). "Directory" and "Director's"
// never match: `\b` after "director" needs a non-word character, and the apostrophe case is a keep test.
// 2026-11-23 (peer 2 review): the possessive guard also covers the curly apostrophe U+2019, which ATS pages
// emit as often as the ASCII one ("Director’s Office Tools" dropped before); "Vice-President" is the same grade
// hyphenated, so the space may be a hyphen.
const SENIORITY_TITLE = /\b(avp|svp|evp|vp|vice[ -]president|intermediate|director|head of)\b(?!['’]s)/i;

// Rule 1b, SENIOR GRADE NUMBER (L2, 2026-12-04). A grade 3+ (or III+) straight after a role noun is a senior rung:
// "Software Engineer 3", "SDE3", "SDE-3", "Machine Learning Engineer 4", "Data Analyst V", "(SWE3)" all reached the
// lane, because the configured exclusions "III"/"IV" are plain words and never matched a digit or a glued "SDE3".
// Teja is a fresher (experience ceiling 1 y), so grade 2/II stays: "Software Engineer II" and "SDE 2" are kept.
// The grade must touch the role noun (one optional dash between), so "5G Software Engineer" and a stray number later
// in the title never match. No `\b` between the noun and the grade, so the glued "sde3"/"swe3" match too.
// "\b" after the grade rejects "3D" and "V&V"'s first V is refused by the `[&+]` lookahead, as is "3+".
// The lookahead also rejects a year span ("Engineer 3-5 years", "Engineer 3 to 5", "Engineer- 2- 4years"). Every dash
// ATS pages emit counts (hyphen, en, em, U+2010), in the separator and the span: "Software Engineer – 3–5 years" is a
// year span, not grade 3 (review 2026-12-04).
// L/E-prefixed levels ("Software Engineer L3", "Backend Engineer E3") are new-grad rungs at Google/Meta: the letter
// sits between the noun and the digit, so they never match.
// Exported so matcher/seniority.ts (another owner) can import it later instead of keeping its own copy.
// ponytail: a closed role-noun list; a grade after another noun ("Consultant 3") is not caught. Extend from live rows.
export const SENIOR_GRADE_TITLE = /\b(?:engineer|developer|sde|swe|analyst|scientist|programmer)\s*[-–—‐]?\s*(viii|vii|vi|v|iv|iii|[3-9])\b(?![&+]|\s*(?:months?|to\b|[-–—‐]\s*\d|years?|yrs?))/i;

// The same grades, as a description states them. Only the bank-grade family and Director: "Intermediate"
// and "Head of" are not grade NAMES a JD files a role under.
// "vice[ -]president": the hyphenated spelling is the same grade (2026-11-23), so it must not slip past.
const GRADE_NAME = "(?:assistant vice[ -]president|senior vice[ -]president|executive vice[ -]president|vice[ -]president|avp|svp|evp|vp|senior director|executive director|managing director|director)";
// AN EXPLICIT GRADE LINE in the description (2026-11-21, same ruling). The evidence: Barclays files the grade
// as a section heading, not in the title. Live: "AI Engineer" afe8985b has the line "Assistant Vice President
// Expectations", "Data Analyst" 9ae9a866 has "Vice President Expectations"; Barclays' Analyst-grade rows have no
// such line. Two shapes, each a WHOLE LINE (`^...$`, multiline), so prose never matches:
//   (a) "<grade> Expectations" as its own heading (Barclays);
//   (b) a labelled field, "Corporate Title: VP", "Grade - AVP", "Job Level: Director" (an optional "(AVP)" after).
// "reports to the VP of Engineering", "work with Directors" and "Director's list" are prose or not a whole
// line, and stay (named keep tests in tech-gate.test.ts).
// 2026-11-23 (peer 2 review): the em dash U+2014 joins the separators (stripHtml decodes Greenhouse's
// "&mdash;" to it, so "Corporate Title &mdash; AVP" slipped through), and the non-breaking space U+00A0 counts
// as a space (an "&nbsp;" left as U+00A0 in plain text broke the match). Same shapes, other encodings: NOT
// widened to bullets, bold or trailing text after the grade (no live evidence; each one adds prose risk).
// The horizontal-space class, built once so all six sites agree.
const HS = "[ \\t\\u00a0]";
// The line itself: shape (a) or (b), whole-line anchored.
const GRADE_LINE = new RegExp(
  `^${HS}*(?:${GRADE_NAME}${HS}+expectations${HS}*:?|(?:corporate title|job grade|grade|job level|career level|seniority level|band|level)${HS}*[:\\-\\u2013\\u2014]${HS}*${GRADE_NAME}(?:${HS}*\\([^)\\n]*\\))?)${HS}*\\.?${HS}*$`,
  "im",
);

// The seniority verdict alone: the title rule, then the description's grade line. Exported because the
// auditor's queue re-gate asks it directly (auditor/pregate.ts auditorRegateGates), like work-auth.
// ONE CODE, `title_seniority`, for both: they are one rule family (Teja's grade rules), countable and
// recoverable as one set. The prose `reason` says which one fired.
export function seniorityGradeDrop(title: string, description: string | null): { readonly code: "title_seniority"; readonly reason: string } | null {
  // The title, normalised as every match in this file is.
  const grade = SENIORITY_TITLE.exec(collapseWhitespace(title))?.[1];
  // A grade word in the title.
  if (grade !== undefined) return { code: "title_seniority", reason: `"${title}" carries the seniority word "${grade}"` };
  // A senior grade number on a role noun (L2): the same rule family, so the same code.
  const rung = SENIOR_GRADE_TITLE.exec(collapseWhitespace(title))?.[1];
  // Named with the grade, so a wrong drop is diagnosable.
  if (rung !== undefined) return { code: "title_seniority", reason: `"${title}" carries the senior grade "${rung}"` };
  // An explicit grade line anywhere in the description (text, not markup: callers pass stripped text).
  const line = description === null ? null : GRADE_LINE.exec(description);
  // Named with the line, so a wrong drop is diagnosable.
  if (line !== null) return { code: "title_seniority", reason: `the description files the role at a senior grade: "${line[0].trim()}"` };
  // No grade objection.
  return null;
}

// Rule 2, PHD: a PhD in the title means a doctoral-only programme (Marvell, NVIDIA research internships).
// Spellings seen or likely: PhD, Ph.D., Ph.D, "Ph D".
// "PhD preferred" / "(PhD a plus)" is an invitation, not a requirement, so it is not this rule (review, 2026-11-07).
const PHD_TITLE = /\bph\.?\s?d\b(?!\W*(?:preferred|plus|optional|desirable))/i;

// Rule 3, NON-SOFTWARE, in three tiers. (a) These phrases name a job that is not software even when the
// title also carries a software-looking word: "Backend Physical Design Engineer" is chip design.
const NON_SOFTWARE_ALWAYS = /\b(technician|technical writer)\b/i;
// "Physical design" is chip layout, but "Physical Design Automation Software Engineer" is EDA software: it is
// rescued only by an unmistakable software role word. "Backend" does NOT rescue it, because Broadcom's
// "Backend Physical Design Engineer" is the chip-design backend, not a server backend.
const PHYSICAL_DESIGN = /\bphysical design\b/i;
// The words that prove a physical-design title is software.
const PHYSICAL_DESIGN_SOFTWARE = /\b(software|developer|sde|swe)\b/i;
// (b) These name a non-software FUNCTION, but a software role can sit in that domain ("Software Engineer,
// Manufacturing Systems"), so a title that is clearly software is not judged by them.
const NON_SOFTWARE_FUNCTION = /\b(manufacturing|supplier quality|field services?)\b/i;
// What makes a title clearly software, for tier (b) and (c). Narrower than TECH_TITLE_SIGNAL on purpose:
// "engineer", "analyst" and "technical" are generic and cannot vouch for a title.
const SOFTWARE_TITLE = /\b(software|developer|sde|swe|backend|back-end|frontend|front-end|full[- ]?stack|devops|sre|site reliability|machine learning|ml|ai|data scientist|data engineer|platform engineer|analytics engineer|cloud|api|java|python|golang|react)\b/i;
// (c) A GENERIC engineering title ("Graduate Engineering Trainee") says nothing about the job, so the head
// of the description is read for the same function phrases (GE HealthCare 9e2c0803: field service,
// 23961e8a: manufacturing). Only generic titles, so "Data Analyst" is never judged by a company blurb.
const GENERIC_ENGINEER_TITLE = /\b(graduate|trainee|engineer|engineering|intern)\b/i;
// How much of the description counts as "the head". A character cap, not a section parse: it is long enough
// for GE's role summary (the phrase sits near char 330) and short enough to stop before most company
// boilerplate, but a company blurb inside it can still trip the rule on a generic title (accepted, 2026-11-07).
const FUNCTION_HEAD_LIMIT = 500;
// (d) A LEVEL WORD ON A NON-TECH FUNCTION (L4, 2026-12-04). "Marketing Intern", "Intern - People Partner", "Graduate
// Treasury Analyst" say both what the job is and that it is entry-level, and the job is not software. Before this tier
// they leaked four ways: a blank JD (unclassified waved through), a configured keyword in the JD head (matched before
// the level check), TECH_TITLE_SIGNAL's loose words vouching ("development", "analyst", "research"), and the
// bare-generic rescue ("Intern - People Partner": the suffix named no function NON_TECH_FUNCTION knows).
// The level words are LEVEL_ONLY_TERMS, one vocabulary; a configured space may be a hyphen ("entry-level").
const LEVEL_WORD_TITLE = new RegExp(`\\b(?:${[...LEVEL_ONLY_TERMS].map((term) => term.replace(/ /g, "[ -]")).join("|")})\\b`, "i");
// The functions NON_TECH_FUNCTION lacks, read together with it. "design" is NOT here: whether a design intern is in
// scope is an open question for Teja. "Business analyst" is here and "data analyst" is not: a data analyst works in
// SQL/Python, a business analyst writes requirements. Word-bounded; "copywrit" takes any ending (copywriter/-ing).
const LEVEL_NON_TECH_FUNCTION = /\b(people (?:partner|operations|team)|content|writing|writer|copywrit\w*|social media|brand|branding|communications|public relations|growth|treasury|audit|tax|taxation|editorial|market research|business analyst)\b/i;
// A TECH QUALIFIER keeps a title out of tier (d): "Growth Engineering Intern", "Data Science Intern - Growth",
// "Analytics Intern - Brand", "Quant Research Intern - Tax" are tech work in that domain, and the rest of the gate
// judges them as before (review 2026-12-04: tier (d) runs before configured titles/keywords, so nothing rescued them).
// "analytics" counts and "analyst" does not: "Marketing Analytics Intern" is kept (a data role), while "Marketing
// Analyst Intern", "Financial Analyst Intern" and "Business Analyst Intern" still drop.
// ponytail: so "Sales Engineering Intern" is not caught here; the configured exclusions and the matcher still see it.
const TECH_QUALIFIER_WORD = /\b(engineer|engineers|engineering|developer|programmer|data|analytics|research|researcher|science|scientist|quant|quantitative|machine learning|ml|ai)\b/i;

// AI-data gig titles: tutoring, training, annotating or rating models is not software engineering. Closed list,
// read by blankTitleLooksSoftware below.
const GIG_WORK = /\b(tutors?|trainers?|annotat\w*|raters?)\b/i;
// The tech-role words the blank-JD waiver accepts beyond SOFTWARE_TITLE (impact sim 2026-12-04). "cyber\w*" so
// "Cybersecurity" counts; "trainee", "early career" and "development program" are tech graduate-scheme spellings seen live.
// "sdet" and "quality assurance" (sim v3, 2026-12-04): live SDET rows and a bare "Quality Assurance" title are test
// engineering, the same family as "qa"/"tester", and got no waiver without them.
const BLANK_TECH_ROLE_SIGNAL = /\b(engineer\w*|eng|developer|programmer|tester|testing|qa|sdet|quality assurance|automation|sw|java|llm\w*|data|technology|information technology|cyber\w*|security|firmware|linux|mobile|trainee|early career|development program)\b/i;
// "IT" as a role word, CASE-SENSITIVE: lower-case "it" is the pronoun.
const IT_ACRONYM = /\bIT\b/;
// An engineering role word overrides the non-tech checks: "Customer Support Engineer" names a support domain.
const BLANK_ENGINEER_ROLE = /\b(engineer\w*|developer|programmer|tester)\b/i;
// Non-tech job words NON_TECH_FUNCTION and LEVEL_NON_TECH_FUNCTION do not hold, seen on live blank-JD rows.
const BLANK_NON_TECH_JOB = /\b(recruit\w*|sourcer|correspondent|editor|pricing|sales)\b/i;

// L1 (2026-12-04): may a BLANK/THIN-JD title that matched nothing configured still go to Ready to tailor?
// Teja 2026-11-18 21:46 IST: "no jd jobs also need to be in ready to tailor". Measured 14 d: 76 blank-JD Workday rows
// passed on that waiver and none was rescued by its JD once jd-refetch fetched it; the 13 that reached `scored` all had
// plain software titles. So the waiver was first narrowed to titles that look like software on their own: the SOFTWARE_TITLE
// words plus the SOFTWARE_ROLE_SPELLINGS. Not TECH_TITLE_SIGNAL: it is broad on purpose and let 19 of the 43 measured
// non-tech titles ("Analyst | Bangalore") through. Exported for screen-batch.ts, which owns the blank-JD decision.
// BIASED TO KEEP (impact sim 2026-12-04, 19,902 live rows, 30 d): the software-only version dropped blank-JD fit
// titles, one Teja APPLIED to ("Systems Engineering Associate"). The costs are not symmetric: a blank row dropped at
// birth is never refetched, so a wrong drop is permanent, while a leaked unfit row is dropped later by the matcher
// pre-gate once jd-refetch fills its JD. So the waiver holds for any TECH-ROLE signal (BLANK_TECH_ROLE_SIGNAL below,
// plus SOFTWARE_TITLE and SOFTWARE_ROLE_SPELLINGS) unless the title also names a non-tech function or gig work.
// An engineering role word wins over a non-tech word ("Customer Support Engineer (Technical Support- SQL, Java)").
// ACCEPTED: hardware engineers (ASIC, VLSI, mechanical) now get the waiver too; jd-refetch + the matcher drop them.
// Bare ai|cloud|ml words alone do not save "AI Tutor", "AI Trainer - Hindi" or "Cloud Sales Intern": the gig/sales
// words refuse them (review 2026-12-04).
export function blankTitleLooksSoftware(title: string): boolean {
  // Normalised like every match in this file.
  const text = collapseWhitespace(title);
  // Any tech-role signal at all; without one the title is not evidence of a fit role.
  const signal = SOFTWARE_TITLE.test(text) || SOFTWARE_ROLE_SPELLINGS.some((pattern) => pattern.test(text)) || BLANK_TECH_ROLE_SIGNAL.test(text) || IT_ACRONYM.test(text);
  // No signal: the waiver does not apply.
  if (!signal) return false;
  // An engineering role word is enough, whatever domain the title names.
  if (BLANK_ENGINEER_ROLE.test(text)) return true;
  // Otherwise kept unless a non-tech function, a level-tier function, gig work or another non-tech job word appears.
  return !NON_TECH_FUNCTION.test(text) && !LEVEL_NON_TECH_FUNCTION.test(text) && !GIG_WORK.test(text) && !BLANK_NON_TECH_JOB.test(text);
}

// The first title rule a posting trips, or undefined. Pure, so each rule is testable on its own.
function titleRuleDrop(title: string, descriptionRaw: string | null): TechGateVerdict | undefined {
  // Normalised once, like every other match in this file.
  const text = collapseWhitespace(title);
  // Rule 1: a grade in the title, or an explicit grade line in the description (2026-11-21).
  const senior = seniorityGradeDrop(title, descriptionRaw);
  // Dropped under the rule's one code, naming the word or line so a wrong drop is diagnosable.
  if (senior !== null) return { drop: true, code: senior.code, reason: senior.reason };
  // Rule 2.
  if (PHD_TITLE.test(text)) return { drop: true, code: "title_phd", reason: `"${title}" is a PhD-only role` };
  // Rule 3 (a): never rescued.
  const always = NON_SOFTWARE_ALWAYS.exec(text)?.[1];
  // A non-software job.
  if (always !== undefined) return { drop: true, code: "title_non_software", reason: `"${title}" is not a software role ("${always}")` };
  // Physical design: chip layout unless the title says software or developer.
  if (PHYSICAL_DESIGN.test(text) && !PHYSICAL_DESIGN_SOFTWARE.test(text)) return { drop: true, code: "title_non_software", reason: `"${title}" is not a software role ("physical design")` };
  // A clearly-software title is not judged by tiers (b) and (c).
  if (SOFTWARE_TITLE.test(text)) return undefined;
  // Rule 3 (b): a non-software function in the title.
  const fn = NON_SOFTWARE_FUNCTION.exec(text)?.[1];
  // A manufacturing / quality / field-service title with no software word.
  if (fn !== undefined) return { drop: true, code: "title_non_software", reason: `"${title}" is not a software role ("${fn}")` };
  // Rule 3 (d): an entry-level title naming a non-tech function, unless it also names an engineering role.
  const level = LEVEL_WORD_TITLE.exec(text)?.[0];
  // The function, from the shared list first, then the level-tier extras.
  const levelFn = level === undefined || TECH_QUALIFIER_WORD.test(text) ? undefined : (NON_TECH_FUNCTION.exec(text) ?? LEVEL_NON_TECH_FUNCTION.exec(text))?.[1];
  // Dropped under the existing closed code, naming both words so a wrong drop is diagnosable.
  if (levelFn !== undefined) return { drop: true, code: "title_non_software", reason: `"${title}" is an entry-level role ("${level}") in a non-software function ("${levelFn}")` };
  // Rule 3 (c): a generic engineering title is judged by the head of its description.
  if (GENERIC_ENGINEER_TITLE.test(text)) {
    // The role summary only.
    const head = (descriptionRaw ?? "").slice(0, FUNCTION_HEAD_LIMIT);
    // A non-software function named there.
    const inHead = NON_SOFTWARE_FUNCTION.exec(head)?.[1];
    // Dropped, naming where the phrase was found.
    if (inHead !== undefined) return { drop: true, code: "title_non_software", reason: `"${title}" is a generic engineering title whose description says "${inHead}"` };
  }
  // No title rule objects.
  return undefined;
}

// Decide whether one posting is worth screening further.
//
// The description is truncated rather than matched whole: a keyword buried in the
// twelfth paragraph of a boilerplate benefits section says nothing about the role, and
// scanning full bodies across every posting on every board is the kind of cost this
// gate exists to avoid paying.
const DESCRIPTION_MATCH_LIMIT = 300;

export function screenTechRole(
  title: string,
  descriptionRaw: string | null,
  preferences: TechGatePreferences,
): TechGateVerdict {
  // Title plus the head of the body, read by KEYWORDS only since 2026-10-09 (titles and
  // exclusions read the title alone). Both are UNTRUSTED board text and are only ever
  // matched against, never interpolated anywhere.
  // THE BODY AS TEXT (N1, 2026-11-07), like required-experience.ts and work-auth-gate.ts: a stored HTML row's
  // first 300 characters are mostly tags and inline styles, so the window would hold markup, not the role.
  // stripHtml's null (no body, or all markup) reads as an empty head, as a null body always did.
  const description = stripHtml(descriptionRaw);
  // The window over the text, never over the markup.
  const haystack = `${title} ${(description ?? "").slice(0, DESCRIPTION_MATCH_LIMIT)}`;

  // THE BUILT-IN TITLE RULES FIRST (Teja, 2026-11-06 23:33 IST): a title they reject is dropped whatever the
  // configured lists say, so a human-typed exclusion cannot shadow a rule's own code.
  const ruled = titleRuleDrop(title, description);
  // A rule objected: its verdict, with its own code.
  if (ruled !== undefined) return ruled;

  // EXCLUSIONS NEXT, so a posting carrying both signals is rejected. "Technical
  // Recruiter" contains a technical word and is not a technical job — the design doc's
  // own example of how fine this line is.
  // EXCLUSIONS READ THE TITLE ONLY (Teja, 2026-10-09 15:07, reversing the 09-17 rule that
  // read the description head too). Live: the configured title "Cloud Operations Engineer"
  // was dropped by the exclusion "Head" found in its body — "…MongoDB is at the head of its
  // disruption…". Bare seniority words (Head, Lead, Staff, Manager) are ordinary company
  // prose; in a TITLE they describe the role, which is what an exclusion is for.
  // DXC's entry grade on a software title: the "Sr"/"Senior" terms name the grade there, so they are set aside.
  const entryGrade = ENTRY_GRADE_ANALYST_I.test(title) && SOFTWARE_ROLE_SPELLINGS.some((pattern) => pattern.test(collapseWhitespace(title)));
  // Every other exclusion still applies to such a title (an "II" or "Manager" in it still drops it).
  const exclusions = entryGrade ? preferences.excludedKeywords.filter((term) => !GRADE_NAME_EXCLUSIONS.has(collapseWhitespace(term).trim().toLowerCase())) : preferences.excludedKeywords;
  // The first exclusion the title carries, if any.
  const excluded = firstMatch(exclusions, title);
  // A genuine rejection, naming the term so a wrong drop is diagnosable.
  if (excluded !== undefined) {
    return { drop: true, code: "tech_gate", reason: `title matches excluded term "${excluded}"` };
  }

  // Then the positive match. A posting titled "Product Engineer" that mentions React is as
  // relevant as one titled "Frontend Developer", so a KEYWORD may match the title or the
  // description head. A configured TITLE term matches the job TITLE ONLY (Teja, 2026-10-09,
  // amending the 09-17 rule that treated both alike): measured live, 111 rows passed only
  // because a title term like "Developer" or "Software Engineer" sat in the body — "work
  // with our developers" — 74 of them sales, finance or business roles.
  // A campus-only programme at a named institute is closed to the candidate, however well its
  // role matches. Checked before the positive match, which it would otherwise pass.
  if (CAMPUS_WORD.test(title) && NAMED_INSTITUTE.test(title)) {
    // Names the institute, so a wrong drop says which campus the rule saw.
    const institute = NAMED_INSTITUTE.exec(title)?.[1] ?? "";
    // Its own code, so these drops are countable and revertible as a set.
    return { drop: true, code: "campus_restricted", reason: `"${title}" is a campus programme restricted to ${institute}` };
  }

  // Discipline title terms and level words, split once (see LEVEL_ONLY_TERMS).
  const disciplineTitles = preferences.titles.filter((term) => !isLevelOnly(term));
  // The level words the user configured.
  const levelTitles = preferences.titles.filter(isLevelOnly);
  // Recognised by a discipline title or a keyword: a real match.
  const matched = firstMatch(disciplineTitles, title) ?? firstMatch(preferences.keywords, haystack);
  // Recognised. No warning, so the warning below keeps meaning something.
  if (matched !== undefined) return { drop: false };
  // A software-role spelling the configured list does not literally contain (T4): recognised the same way.
  // After the exclusions and title rules above, so a senior or non-software title is never rescued by it.
  if (SOFTWARE_ROLE_SPELLINGS.some((pattern) => pattern.test(collapseWhitespace(title)))) return { drop: false };
  // A bare generic title goes on to the matcher unless the title or the description head names a non-software
  // function (see BARE_GENERIC_TITLE). After the exclusions and title rules, so "Sr Engineer" is never rescued.
  const bare = BARE_GENERIC_TITLE.exec(collapseWhitespace(title).trim());
  // The suffix, or "" for the bare word alone.
  const suffix = bare?.[1] ?? "";
  // Rescued only when the suffix names no discipline and nothing the gate can see names a non-software function.
  if (bare !== null && !TECH_TITLE_SIGNAL.test(suffix) && !DISCIPLINE_SUFFIX.test(suffix) && !NON_TECH_FUNCTION.test(`${title} ${(description ?? "").slice(0, FUNCTION_HEAD_LIMIT)}`)) return { drop: false };

  // Only a level word matched. It recognises the posting when the title is technical, and
  // the drop below names the level term when it is not ("Intern, Company Secretary").
  const levelOnly = firstMatch(levelTitles, title);
  // A technical title at the configured level: recognised, as before this change.
  if (levelOnly !== undefined && TECH_TITLE_SIGNAL.test(title)) return { drop: false };
  // A level word on a non-technical title: say exactly why it did not count.
  if (levelOnly !== undefined) {
    return {
      drop: true,
      code: "tech_gate_unclassified",
      reason: `"${title}" matched only the level term "${levelOnly}" and no technical word`,
    };
  }

  // Nothing matched. What that MEANS depends on whether anything was configured to match.
  // A user with titles or keywords has stated what they hunt for, so a posting matching
  // none of it is rejected — with its own code, so these drops are countable and, if the
  // config turns out too narrow, recoverable as a set (Teja, 2026-10-09).
  if (hasTerms(preferences.titles) || hasTerms(preferences.keywords)) {
    return {
      drop: true,
      code: "tech_gate_unclassified",
      reason: `"${title}" matched no configured title or keyword`,
    };
  }

  // THE EMPTY-CONFIG BRANCH, kept from 2026-09-17. No titles and no keywords means the
  // classifier has no opinion — not that the answer is no. It passes, and it says so,
  // because the tight default here would be silent starvation that reads as "no jobs today".
  return {
    drop: false,
    warning: `"${title}" passed unclassified: no titles or keywords are configured`,
  };
}
