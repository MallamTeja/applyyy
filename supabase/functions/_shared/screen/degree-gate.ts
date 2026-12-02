// Stage 0e — the degree gate: a JD that REQUIRES an advanced degree (Master's, PhD, M.Tech, M.S., MBA level) drops.
//
// WHY IT EXISTS (Teja, 2026-11-23 22:51 IST, pending-tasks row S25: "degreee yes"): "Master's/PhD required" drops as
// degree_mismatch, "preferred" keeps. Row S35 (docs/audit/2026-11-23-rejection-postmortem.md) is the fixture: HackerRank
// "AI Researcher Intern" (job 593724bc, application cac40516) listed "M.Tech./M.S./Ph.D. in AI/ML" under "Who you are"
// with no word "required", Teja applied, and it was rejected. Teja holds a B.Tech (graduating 2027), no advanced degree.
//
// THE RULE, per statement:
//   DROP iff the statement names an advanced degree AND names no bachelor's-level alternative AND no "equivalent
//   experience" alternative AND is not softened AND (it says required/must/minimum OR it sits under a HARD heading).
//
// FAIL-OPEN (CLAUDE.md section 6): no JD, an advanced degree outside any requirements section with no explicit
// requirement word, "preferred", "Bachelor's or Master's", and any heading this file does not know all KEEP. The
// candidate's own degrees are not read: he holds none of the advanced ones, so the gate takes no user input.
// ponytail: a user who later earns a Master's needs a degree input here; add it when that is true.
//
// Browser-safe like grad-year-gate.ts: no Deno APIs, no npm:/jsr:/node: imports.

// The HTML stripper the ATS adapters use, so statements are read from plain text with line breaks kept.
import { stripHtml } from "../ats/types.ts";
// The requirements / preferred section headings the experience parser already trusts, reused so both gates agree on
// what "a requirements section" is (one list, one place to fix a missed heading).
import { HARD_HEADING, SOFT_HEADING } from "./required-experience.ts";

// The single drop_reason this gate writes. A closed literal so no caller invents a spelling; the auditor's queue drop
// needs guard_auditor_queue_drop_reason() to allow it (migration 20261123220000).
export type DegreeDropCode = "degree_mismatch";

// The verdict, the same shape as the grad-year gate's, so one reading covers both.
export type DegreeVerdict =
  // No objection.
  | { readonly drop: false }
  // Rejected. `code` lands in applications.drop_reason; `reason` quotes the JD so a wrong drop is diagnosable.
  | { readonly drop: true; readonly code: DegreeDropCode; readonly reason: string };

// Advanced degrees written in words or in letters that case cannot confuse. "graduate degree" is word-bounded, so
// "undergraduate degree" never matches; "master" alone is not here ("Scrum Master", "master data").
const ADVANCED_WORDS = /\b(?:master(?:'|’)?s\b|master of (?:science|engineering|technology|computer|business|arts)|ph\.?\s?d\b|doctorate|doctoral degree|m\.?\s?tech\b|m\.?\s?sc\b|post[- ]?graduate|advanced degree|graduate degree)/i;
// Advanced degrees written as capital letters, case-sensitive so "ms" in prose or "me" never reads as a degree. Bare
// "MS" counts only next to degree context ("MS in", "MS/PhD", "MS or", "MS degree"), so "MS Office" keeps.
const ADVANCED_LETTERS = /\bM\.S\b|\bMS(?=\s*(?:\/|,|\bin\b|\bor\b|\bdegree\b))|\bM\.?B\.?A\b|\bM\.E\.(?=\s)|\bMEng\b/;
// A bachelor's-level path in the same statement: "Bachelor's or Master's", "B.Tech/M.Tech", "BS/MS" all keep.
const BACHELOR_WORDS = /\b(?:bachelor|b\.?\s?tech\b|b\.?\s?sc\b|undergraduate)/i;
// Bachelor's degrees in capital letters, case-sensitive for the same reason as ADVANCED_LETTERS ("be" is a verb).
const BACHELOR_LETTERS = /\bB\.[ES]\b|\b(?:BS|BE|BA)(?=\s*(?:\/|,|\bin\b|\bor\b|\bdegree\b))/;
// "or equivalent practical experience" is a path a B.Tech holder can take, so the degree is not a hard bar.
const EQUIVALENT_EXPERIENCE = /\bequivalent\s+(?:[a-z-]+\s+)?experience\b/i;
// Words that soften a statement into a wish: "Master's preferred", "a PhD is a plus".
const SOFT = /\b(?:preferred|preferably|prefer|nice[- ]to[- ]have|good[- ]to[- ]have|a plus|bonus|desirable|desired|ideally|advantage(?:ous)?|beneficial|helpful)\b/i;
// Words that make a statement a requirement wherever it sits: "PhD required", "must hold a Master's".
const REQUIRED = /\b(?:required|requires?|requirement|must|mandatory|minimum|essential|is needed)\b/i;
// Headings the shared SOFT_HEADING misses that still open a wish list ("Even better if you have", the S35 JD itself).
const EXTRA_SOFT_HEADING = /^\W*(?:even better|bonus points|it(?:'|’)?s a plus|it would be great|great to have)\b/i;
// Headings that END a requirements section without starting one: duties, benefits, company prose. Without these a
// "tuition support for your Master's" under Benefits would read as a requirement.
// ponytail: a closed list; an unknown heading leaves the section state unchanged. Add headings as live JDs show them.
const NEUTRAL_HEADING = /^\W*(?:about (?:the|this|us|our)|what you(?:'|’)?ll do|what you will do|responsibilities|your role|the role|role overview|benefits|perks|what we offer|why (?:join|work)|compensation|you will thrive|life at|our (?:team|culture|mission)|how to apply|equal (?:employment|opportunity)|open problems)\b/i;
// A line short enough to be a heading. Long lines are content even when they open with a heading word.
const MAX_HEADING_WORDS = 8;

// Whether a statement names an advanced degree.
function namesAdvanced(statement: string): boolean {
  // Either spelling family.
  return ADVANCED_WORDS.test(statement) || ADVANCED_LETTERS.test(statement);
}

// Whether a statement offers a path that does not need an advanced degree.
function offersAlternative(statement: string): boolean {
  // A bachelor's in either spelling, or equivalent experience.
  return BACHELOR_WORDS.test(statement) || BACHELOR_LETTERS.test(statement) || EQUIVALENT_EXPERIENCE.test(statement);
}

// Split one line into statements. Splits only before a capital letter so "Ph.D. in AI/ML" stays one statement.
function statementsOf(line: string): string[] {
  // Sentence ends (incl. ";") followed by a capitalised word, then trim and drop empties.
  return line.split(/(?<=[.!?;])\s+(?=[A-Z])/).map((s) => s.trim()).filter((s) => s.length > 0);
}

// Run the gate over one JD. Returns the first hard advanced-degree requirement, quoted, or keep.
export function screenDegree(description: string | null): DegreeVerdict {
  // Plain text; no JD means nothing to judge.
  const text = stripHtml(description);
  // Missing data is never a drop.
  if (text === null) return { drop: false };
  // Which section the reader is in. A JD starts in "none": an intro's "we want M.S./Ph.D. scholars" is not a bar.
  let section: "none" | "hard" | "soft" = "none";
  // Lines first (stripHtml turns <li> and <p> into newlines).
  for (const rawLine of text.split("\n")) {
    // Whitespace around a line carries nothing.
    const line = rawLine.trim();
    // Blank lines separate paragraphs and say nothing.
    if (line === "") continue;
    // A short line that names no degree may be a heading; a degree bullet ("PhD in CS") never is one.
    const headingShaped = line.split(/\s+/).length <= MAX_HEADING_WORDS && !namesAdvanced(line);
    // A known neutral heading closes any requirements section.
    if (headingShaped && NEUTRAL_HEADING.test(line)) section = "none";
    // Every statement in the line, judged on its own words plus the section state.
    for (const statement of statementsOf(line)) {
      // A soft heading opens a wish list BEFORE its own statement is judged ("Preferred: PhD" is a wish).
      if (SOFT_HEADING.test(statement) || EXTRA_SOFT_HEADING.test(statement)) section = "soft";
      // A hard heading opens a requirements section ("Who you are", "Minimum qualifications").
      else if (HARD_HEADING.test(statement)) section = "hard";
      // Nothing to judge without an advanced degree.
      if (!namesAdvanced(statement)) continue;
      // Everything under a preferred heading is a wish.
      if (section === "soft") continue;
      // "Master's preferred" is a wish wherever it sits.
      if (SOFT.test(statement)) continue;
      // "Bachelor's or Master's" / "or equivalent experience": Teja qualifies.
      if (offersAlternative(statement)) continue;
      // Outside a requirements section only an explicit requirement word makes it a bar.
      if (section !== "hard" && !REQUIRED.test(statement)) continue;
      // A hard advanced-degree requirement: drop, quoting it (capped so one run-on JD cannot flood the summary).
      return { drop: true, code: "degree_mismatch", reason: `JD requires an advanced degree: "${statement.slice(0, 200)}"` };
    }
  }
  // No hard advanced-degree requirement: keep.
  return { drop: false };
}
