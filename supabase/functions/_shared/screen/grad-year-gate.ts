// Stage 0d — the graduation-year gate: a JD that RESTRICTS eligibility to graduation years that exclude the user's drops.
//
// WHY IT EXISTS (Teja, 2026-11-23 21:45 IST, confirmed in the orch's window: "graduation-year rule OK, he graduates
// 2027; NO CGPA rule at all"). Pending-tasks row S18 and its evidence: Quora's new-grad roles ask for "A 2025 or 2026
// graduate" (live jobs 7bbcc499, 07b20985). A 2027 graduate cannot apply, so the row is noise in his queue. Canonical
// (b93f4ee2, "2026 and 2027") and Cadence (e1f01830, "December 2027 or May/June 2028") name 2027 and must KEEP.
//
// THE RULE, in one line:
//   DROP iff the user's graduation year is known AND at least one non-soft statement ties graduation words to years
//   AND NO such statement includes the user's year.
//
// FAIL-OPEN ON MISSING DATA (CLAUDE.md section 6): no year for the user, no JD, a JD with graduation words but no
// adjacent year, a softened "2025 grads preferred", and any year shape this file does not parse all KEEP. Only a
// positive, parsed restriction that excludes the user drops. A year must sit NEXT TO a graduation word ("2025 or 2026
// graduate", "Batch: 2024, 2025", "graduation date in December 2027"), so "Founded in 2015, we hire graduates" keeps.
//
// NO CGPA RULE: the grade is never read (Teja's ruling). Location is never read either.
//
// Browser-safe like language-gate.ts: no Deno APIs, no npm:/jsr:/node: imports.

// The HTML stripper the ATS adapters use, so statements are read from plain text with line breaks kept.
import { stripHtml } from "../ats/types.ts";

// The single drop_reason this gate writes. A closed literal so no caller invents a spelling; the auditor's queue drop
// needs guard_auditor_queue_drop_reason() to allow it (migration 20261123220000).
export type GradYearDropCode = "grad_year_mismatch";

// The verdict, the same three-outcome shape as the language and work-auth gates, so one reading covers all of them.
export type GradYearVerdict =
  // No objection.
  | { readonly drop: false }
  // No objection, but the user's year is unknown, which should be visible in the run summary.
  | { readonly drop: false; readonly warning: string }
  // Rejected. `code` lands in applications.drop_reason; `reason` quotes the JD so a wrong drop is diagnosable.
  | { readonly drop: true; readonly code: GradYearDropCode; readonly reason: string };

// A four-digit year 1900-2099 that is not part of a longer number (a phone number or "20250" never reads as a year).
const YEAR = "(?<!\\d)(?:19|20)\\d{2}(?!\\d)";
// A month or season name, so "December 2027", "May/June 2028" and "Summer 2028" read as years with a month in front.
// Seasons since 2026-11-24: live "Must graduate before Summer 2028" read as a bare 2028 and dropped a 2027 graduate.
// Letter-bounded on the left so "marketing 2025" never reads as "mar 2025".
const MONTH = "(?<!\\p{L})(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|spring|summer|fall|autumn|winter)[a-z]*\\.?";
// One month or a month pair ("May/June", "May-Jun").
const MONTHS = `${MONTH}(?:\\s*[/\\-–]\\s*${MONTH})?`;
// One item of a year list: an optional month in front of a year, with an optional "of" ("summer of 2028", live).
const ITEM = `(?:${MONTHS}\\s+(?:of\\s+)?)?${YEAR}`;
// What joins items: a list mark or a range mark. Kept to these so a sentence's other numbers never join a list.
const SEP = "\\s*(?:/|,|&|\\band\\b|\\bor\\b|\\bto\\b|\\bthrough\\b|-|–|—)\\s*";
// A year list: items joined by separators.
const GROUP = `${ITEM}(?:${SEP}${ITEM})*`;
// An open end after the list: "or earlier" caps it, "or later" / "onwards" / "+" opens it upward.
const SUFFIX = "(?:\\s*(?:or|and|&)?\\s*(?:earlier|before|prior|older|below|later|after|above|onwards?|beyond|newer)\\b|\\s*\\+)?";
// The graduation words. Letter-bounded on the left so "undergraduate" is not "graduate" (a degree, not a year).
const KEYWORD = "(?<!\\p{L})(?:graduat\\p{L}*|grads?|batch(?:es)?|class of|pass(?:ed)?[- ]?outs?|passing out|year of passing|yop)(?!\\p{L})";

// Years BEFORE the word, adjacent: "A 2025 or 2026 graduate", "the 2027 batch", "2024/2025 pass-outs".
const BEFORE = new RegExp(`(?<group>${GROUP})(?<suffix>${SUFFIX})\\s*(?:-\\s*)?${KEYWORD}`, "giu");
// Years AFTER the word, with a short filler that holds no digit or sentence end: "Batch: 2024, 2025", "graduation
// date in December 2027", "graduated before 2027". The filler cap keeps a far-off year in the sentence out.
// The trailing lookahead refuses a list that runs on into an unread number: "Batch 2026-27" is 2026-2027, and read as
// a bare 2026 it would drop a 2027 graduate, so the whole match fails and the shape keeps (fail-open).
const AFTER = new RegExp(`${KEYWORD}(?<fill>[^\\d.!?;\\n]{0,40}?)(?<group>${GROUP})(?<suffix>${SUFFIX})(?!\\s*[-/–—]\\s*\\d)`, "giu");

// A statement that only states a preference never drops ("2025 grads preferred", "ideally a 2025 graduate").
const SOFT = /(?<!\p{L})(?:prefer\p{L}*|ideally|nice[- ]to[- ]have|a plus|bonus|advantage\p{L}*)(?!\p{L})/iu;

// The set of graduation years one statement allows, as a test, plus a label for the reason.
interface Allowed {
  // Whether the user's year is in the set.
  readonly includes: (year: number) => boolean;
  // How the set reads in a reason ("2025, 2026", "<= 2026").
  readonly label: string;
}

// Parse one matched year list (with its open end and any word before it) into the set it allows, or null when the
// shape is not one this file reads (fail-open: an unread shape keeps).
function allowedFrom(group: string, suffix: string, fill: string, userYear: number): Allowed | null {
  // Every year in the list, with where it sits, so the text between two years says list or range.
  const hits = [...group.matchAll(new RegExp(YEAR, "g"))].map((m) => ({ year: Number(m[0]), at: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
  // No year means nothing to judge (cannot happen through the patterns above, but never trust a lenient reader).
  if (hits.length === 0) return null;
  // A "year" more than 10 from the user's is not a graduation year this gate reads ("batch size of 2048", "batches of
  // 2000"): an unread shape, so keep rather than drop on a number that only looks like a year.
  if (hits.some((hit) => Math.abs(hit.year - userYear) > 10)) return null;
  // Closed ranges [from, to], one per range mark between consecutive years.
  const ranges: Array<readonly [number, number]> = [];
  // Single years.
  const singles = new Set<number>();
  // Walk consecutive pairs: a range mark between them joins them as a range, anything else lists them.
  hits.forEach((hit, i) => {
    // The first year has no left neighbour; it is a single unless a range claims it below.
    if (i === 0) return void singles.add(hit.year);
    // The text between this year and the previous one.
    const between = group.slice(hits[i - 1]!.end, hit.at);
    // A range mark: the two years and everything between them.
    if (/-|–|—|\bto\b|\bthrough\b/i.test(between)) ranges.push([Math.min(hits[i - 1]!.year, hit.year), Math.max(hits[i - 1]!.year, hit.year)]);
    // A list mark: one more single year.
    else singles.add(hit.year);
  });
  // The last year, where an open end attaches.
  const last = hits[hits.length - 1]!.year;
  // The first year, where a word before the list ("before", "after") attaches.
  const first = hits[0]!.year;
  // "between 2025 and 2028": the whole span, whatever joined the years.
  if (/\bbetween\s*$/i.test(fill) && hits.length >= 2) {
    // From the smallest to the largest year named.
    const lo = Math.min(...hits.map((h) => h.year));
    // The top of the span.
    const hi = Math.max(...hits.map((h) => h.year));
    // The span as the set.
    return { includes: (y) => y >= lo && y <= hi, label: `${lo}-${hi}` };
  }
  // An open end after the list: "or earlier" caps at the last year, "or later" opens from it.
  const capped = /earlier|before|prior|older|below/i.test(suffix);
  // Upward: "or later", "onwards", "+".
  const opened = /later|after|above|onward|beyond|newer|\+/i.test(suffix);
  // A word before a single year: "before 2027" is < 2027, "by 2027" <= 2027, "after 2025" > 2025, "since 2025" >= 2025.
  const before = /\b(?:before|prior to)\s*$/i.test(fill);
  // The boundary year itself counts when the JD says "on or before", or puts a month or season on it: the user's year
  // is all this gate knows, so "before Summer 2028" / "on or before June/July 2027" must not exclude 2028 / 2027 (live
  // 0048cf8f "Expected graduation on or before June/July 2027" dropped a 2027 graduate before this, 2026-11-24).
  const boundaryIncluded = /\bon or\s+(?:before|prior to|after)\s*$/i.test(fill) || /^\s*\p{L}/u.test(group);
  // "by 2027": up to and including it.
  const by = /\bby\s*$/i.test(fill);
  // "after 2025": strictly later.
  const after = /\bafter\s*$/i.test(fill);
  // "since 2025" / "from 2025" with no range: that year onward.
  const since = /\b(?:since|from)\s*$/i.test(fill) && ranges.length === 0;
  // The listed years and ranges, as a test.
  const listed = (y: number): boolean => singles.has(y) || ranges.some(([lo, hi]) => y >= lo && y <= hi);
  // The plain list's label.
  // A year that also ends a range is shown once ("2025-2026", not "2025, 2025-2026").
  const listLabel = [...[...singles].filter((y) => !ranges.some(([lo, hi]) => y >= lo && y <= hi)).map(String), ...ranges.map(([lo, hi]) => `${lo}-${hi}`)].join(", ");
  // Before the first year: strictly earlier.
  if (before) return boundaryIncluded ? { includes: (y) => y <= first, label: `by ${first}` } : { includes: (y) => y < first, label: `before ${first}` };
  // By the first year: up to it.
  if (by) return { includes: (y) => y <= first, label: `by ${first}` };
  // After the first year: strictly later.
  if (after) return boundaryIncluded ? { includes: (y) => y >= first, label: `${first} onwards` } : { includes: (y) => y > first, label: `after ${first}` };
  // Since the first year: from it on.
  if (since) return { includes: (y) => y >= first, label: `${first} onwards` };
  // Capped at the last year, plus anything listed.
  if (capped) return { includes: (y) => y <= last || listed(y), label: `${listLabel} or earlier` };
  // Open from the last year, plus anything listed.
  if (opened) return { includes: (y) => y >= last || listed(y), label: `${listLabel} or later` };
  // A plain list or range.
  return { includes: listed, label: listLabel };
}

// Split plain text into statements: lines, and sentences within a line, so one statement's years never mix with the next.
function statementsOf(text: string): string[] {
  // Lines first (bullets are lines), then sentence ends followed by a space.
  return text.split(/\n+/).flatMap((line) => line.split(/(?<=[.!?])\s+/)).map((s) => s.trim()).filter((s) => s.length > 0);
}

// search_preferences.graduation_year (migration 20261123220000, seeded from the master's education) as the gate's
// input. ONLY a whole number 1950-2100 is an answer: null, a string, 0 (Number("") is 0) or 2027.5 is null = unknown,
// which opens the gate (CLAUDE.md section 6). The loaders call this, so both read the column alike.
export function graduationYear(value: unknown): number | null {
  // The positive shape: an integer in a plausible range. supabase-js returns smallint as a JS number.
  return typeof value === "number" && Number.isInteger(value) && value >= 1950 && value <= 2100 ? value : null;
}

// Run the gate over one JD against the user's graduation year. `graduationYear` is REQUIRED: null is the explicit
// "unknown", which opens the gate and warns, so no caller can forget it and silently switch the gate off.
export function screenGradYear(description: string | null, graduationYear: number | null): GradYearVerdict {
  // Unknown (or a non-number from an old fixture): open, and say so.
  if (typeof graduationYear !== "number" || !Number.isInteger(graduationYear)) return { drop: false, warning: "grad-year gate open: search_preferences.graduation_year is not set" };
  // Plain text; no JD means nothing to judge.
  const text = stripHtml(description);
  // Missing data is never a drop.
  if (text === null || text.trim() === "") return { drop: false };
  // The first excluding statement, kept for the reason.
  let excluding: { readonly label: string; readonly statement: string } | null = null;
  // Every statement, read in order.
  for (const statement of statementsOf(text)) {
    // A softened statement never counts either way.
    if (SOFT.test(statement)) continue;
    // Both directions; each match is one restriction.
    for (const pattern of [BEFORE, AFTER]) {
      // matchAll needs a fresh lastIndex; the g flag shares it across calls.
      pattern.lastIndex = 0;
      // Each restriction in the statement.
      for (const m of statement.matchAll(pattern)) {
        // The named parts (fill is empty for BEFORE).
        // BEFORE has no fill, so a "between" just ahead of its list ("between 2025 and 2028 graduates") is handed over
        // as one; without it the pair reads as two single years and drops 2027.
        const fill = m.groups?.fill ?? (/\bbetween\s*$/i.test(statement.slice(0, m.index)) ? "between " : "");
        // The named parts plus the user's year, which the plausibility window needs.
        const allowed = allowedFrom(m.groups?.group ?? "", m.groups?.suffix ?? "", fill, graduationYear);
        // An unread shape keeps.
        if (allowed === null) continue;
        // Any statement that includes the user's year decides: keep.
        if (allowed.includes(graduationYear)) return { drop: false };
        // Else remember the first excluding one.
        excluding ??= { label: allowed.label, statement };
      }
    }
  }
  // At least one restriction, none including the user: drop, quoting it.
  if (excluding !== null) {
    // Capped so one run-on JD cannot flood the run summary.
    return { drop: true, code: "grad_year_mismatch", reason: `JD restricts graduation to ${excluding.label}, not ${graduationYear}: "${excluding.statement.slice(0, 200)}"` };
  }
  // No restriction: keep.
  return { drop: false };
}
