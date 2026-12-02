// Stage 0f — the salary screen: a posting whose stated pay is outside the user's band drops.
//
// WHY IT EXISTS (Teja, 2026-11-24 19:06 IST, peer rules 2026-11-24-1855 §Teja rulings item 4): "band = min 5 LPA, max
// 50 LPA, per YEAR (INR). A job with no salary stated PASSES ('i will apply'). Out of band (below 5 or above 50 LPA) ->
// drop with salary_below_min / an above-max code." This REPLACES the 23:02 reading (above max keeps, band monthly).
// The comparison itself is `evaluateSalaryGate` (match/salary-gate.ts): the posting's ceiling under the band's min
// fails, its floor over the band's max fails, so a range that overlaps the band passes and exactly 50 LPA passes.
//
// WHERE THE FIGURE COMES FROM: the jobs.salary_* columns when they state a number (structured beats text); otherwise
// the first INR mention in the JD ("12 LPA", "₹40,000 per month", salary-text.ts). A rupee figure with no period is
// passed and logged, never guessed (the ruling: "if the unit is unknown, pass and log").
//
// THE BAND is search_preferences min_salary / max_salary / salary_currency (Settings edits it), read as PER YEAR.
// Migration 20261123220000 moves the live stipend-shaped 10,000 / 100,000 row to 500,000 / 5,000,000; it is pushed
// before any function that ships this file, so no deploy reads the old numbers as annual.
//
// FAIL-OPEN (CLAUDE.md section 6): no band, a band without a currency, a posting without numbers, a non-numeric value
// ("" is not 0), a different currency, an unknown unit: all KEEP.
//
// Browser-safe: pure, no Deno APIs (console.warn is the one side effect, the ruling's "log").

// The comparison and its period type; this file only adapts row shapes and the ruling.
import { evaluateSalaryGate, type SalaryPeriod } from "../match/salary-gate.ts";
// The JD text reader, used only when the columns state nothing.
import { readSalaryMention } from "./salary-text.ts";

// The drop_reasons this screen writes, closed literals the DB guard list names (migration 20261123220000).
export type SalaryDropCode = "salary_below_min" | "salary_above_max";

// The verdict, the same shape as the grad-year and degree gates.
export type SalaryVerdict =
  // No objection.
  | { readonly drop: false }
  // Rejected, with the gate's evidence quoted.
  | { readonly drop: true; readonly code: SalaryDropCode; readonly reason: string };

// What the band's numbers mean: per year (Teja 19:06, "per YEAR"). search_preferences has no period column.
export const BAND_PERIOD: SalaryPeriod = "year";

// What jobs.salary_min/max mean. jobs has no period column; the only writer is RemoteOK, whose salary_min/max are
// annual. A writer that stores another period must add a period column, not reuse this constant.
export const POSTING_PERIOD: SalaryPeriod = "year";

// evaluateSalaryGate's fixed reason for the above-band arm, used to tell the two failing arms apart. A literal in the
// same repo; the "50.1 LPA drops as salary_above_max" test goes red if that file's wording ever changes.
const ABOVE_BAND_REASON = "posting salary is above the configured band";

// The posting's salary columns as the row carries them. `unknown` because PostgREST sends numeric as a string while
// tables.ts types it number; the shape is checked here, not trusted.
export interface SalaryJob {
  // jobs.salary_min.
  readonly salary_min?: unknown;
  // jobs.salary_max.
  readonly salary_max?: unknown;
  // jobs.salary_currency.
  readonly salary_currency?: unknown;
}

// The user's band from search_preferences, same reasoning for `unknown`.
export interface SalaryBand {
  // search_preferences.min_salary (per year).
  readonly min_salary?: unknown;
  // search_preferences.max_salary (per year).
  readonly max_salary?: unknown;
  // search_preferences.salary_currency.
  readonly salary_currency?: unknown;
}

// A numeric column as the gate's string input, or null. A finite number becomes its string; a string passes through
// for the gate's own parse (which refuses "", "competitive" and non-positive values); anything else is absent.
function amount(value: unknown): string | null {
  // supabase-js may hand a number.
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  // PostgREST hands numeric as a string.
  if (typeof value === "string") return value;
  // null, undefined, objects: absent.
  return null;
}

// Whether a column holds a positive number (the gate's own rule for "stated"), so the text fallback runs only when the
// columns say nothing. "" and 0 are not stated (Number("") is 0, CLAUDE.md section 6).
function statesAmount(value: unknown): boolean {
  // The column as a string, or null.
  const raw = amount(value);
  // Absent.
  if (raw === null || raw.trim() === "") return false;
  // The parsed value.
  const parsed = Number(raw);
  // Positive and finite only.
  return Number.isFinite(parsed) && parsed > 0;
}

// A currency code, or null when it is not a non-empty string.
function currency(value: unknown): string | null {
  // Only a non-blank string names a currency.
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

// Screen one posting against the user's band. `band` and `description` are REQUIRED (null = none), so no caller can
// forget one and silently switch half of the screen off.
export function screenSalary(job: SalaryJob, band: SalaryBand | null, description: string | null): SalaryVerdict {
  // No preferences row (or an untyped caller's undefined): no band to compare against.
  if (band === null || typeof band !== "object") return { drop: false };
  // The band's currency; without one nothing is comparable.
  const bandCurrency = currency(band.salary_currency);
  // Fail open.
  if (bandCurrency === null) return { drop: false };
  // The band in the gate's shape, both bounds (the ruling drops above max too).
  const preference = { min: amount(band.min_salary), max: amount(band.max_salary), currency: bandCurrency, period: BAND_PERIOD };
  // The columns win when they state a figure.
  const columnsStated = statesAmount(job.salary_min) || statesAmount(job.salary_max);
  // The posting: the columns as stored, or the JD's first INR mention normalised to per year.
  let posting: { min: string | null; max: string | null; currency: string | null; period: SalaryPeriod | null };
  // The JD's own words in front of the evidence when the figure came from the text; "" for the columns.
  let quoted = "";
  // Structured first.
  if (columnsStated) {
    // The columns as the gate's shape.
    posting = { min: amount(job.salary_min), max: amount(job.salary_max), currency: currency(job.salary_currency), period: POSTING_PERIOD };
  } else {
    // The JD's first INR pay mention, or null.
    const mention = readSalaryMention(description);
    // No salary stated anywhere: the ruling passes it.
    if (mention === null) return { drop: false };
    // A rupee figure without a period: pass and log, never guess (the ruling).
    if (mention.kind === "unknown_unit") {
      // The log line the ruling asks for, with the text so the shape can be taught to the reader later.
      console.warn(`salary-screen: unknown salary unit, kept: "${mention.text}"`);
      // Kept.
      return { drop: false };
    }
    // Already rupees per year (salary-text.ts normalised the period).
    posting = { min: String(mention.minPerYear), max: String(mention.maxPerYear), currency: "INR", period: "year" };
    // Quoted, so a wrong drop shows what the reader read.
    quoted = `JD states "${mention.text}": `;
  }
  // One comparison for both sources.
  const verdict = evaluateSalaryGate(posting, preference);
  // Pass in any form (inside, no figure, other currency) keeps.
  if (verdict.verdict === "pass") return { drop: false };
  // Out of band: the arm's code and the gate's evidence.
  return { drop: true, code: verdict.reason === ABOVE_BAND_REASON ? "salary_above_max" : "salary_below_min", reason: quoted + verdict.evidence };
}
