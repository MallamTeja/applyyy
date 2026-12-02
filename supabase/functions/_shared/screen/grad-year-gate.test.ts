// Tests for stage 0d — the graduation-year gate (grad-year-gate.ts).
//
// THE CASES THIS ENCODES (Teja, 2026-11-23 21:45 IST, relayed by the orch with his confirmation: "graduation-year rule
// OK, he graduates 2027; NO CGPA rule at all"). The JD lines below are the LIVE jobs.description_raw text, read
// 2026-11-23 ~22:50 IST: Quora restricts to 2025/2026 (drop); Canonical now says "2026 and 2027" (keep, the
// pending-tasks row that said 2025/2026 is stale); Cadence says "December 2027 or May/June 2028" (keep).

// node:test and strict assert, the runner the functions suite already uses.
import { test } from "node:test";
// Strict, so a verdict object is compared by shape.
import assert from "node:assert/strict";
// The units under test.
import { graduationYear, screenGradYear } from "./grad-year-gate.ts";

// Teja's year, as the migration seeds it from the live master v51 (education end_display ["2027","2024"]).
const TEJA = 2027;

// Quora 7bbcc499 / 07b20985, the requirement line as stored.
const QUORA = "What we're looking for:\n- A 2025 or 2026 graduate with or pursuing a Bachelor's degree in Computer Science.\n- Strong coding skills.";
// Canonical b93f4ee2, the hiring line as stored.
const CANONICAL = "We are hiring 2026 and 2027 Graduate Software Engineers into engineering teams around the world.";
// Cadence e1f01830, the requirement line as stored.
const CADENCE = "Currently pursuing a Bachelor's or Master's degree in Computer Science or an equivalent field, with an expected graduation date in December 2027 or May/June 2028.";

// Shorthand: did the gate drop?
const drops = (jd: string, year: number | null = TEJA): boolean => screenGradYear(jd, year).drop;

test("live Quora: 'A 2025 or 2026 graduate' drops as grad_year_mismatch, quoting the line", () => {
  // The verdict on the real text.
  const verdict = screenGradYear(QUORA, TEJA);
  // Dropped with the closed code.
  assert.equal(verdict.drop, true);
  // The code and a reason that names the years and Teja's year, so a wrong drop is diagnosable.
  if (verdict.drop) {
    // The one code the DB guard allows.
    assert.equal(verdict.code, "grad_year_mismatch");
    // The reason quotes the JD.
    assert.match(verdict.reason, /2025 or 2026 graduate/);
    // And says whose year it compared.
    assert.match(verdict.reason, /2027/);
  }
});

test("live Canonical: 'hiring 2026 and 2027 Graduate Software Engineers' keeps (the list includes 2027)", () => {
  // Includes the year: keep.
  assert.equal(drops(CANONICAL), false);
});

test("live Cadence: 'expected graduation date in December 2027 or May/June 2028' keeps (months between years)", () => {
  // 2027 is listed: keep.
  assert.equal(drops(CADENCE), false);
});

test("a JD that states no year keeps; so does a year that is not about graduation", () => {
  // Graduates, no year.
  assert.equal(drops("We hire fresh graduates and interns."), false);
  // A founding year in the same sentence as 'graduates', not adjacent to it.
  assert.equal(drops("Founded in 2015, we love hiring graduates."), false);
  // An empty or missing JD.
  assert.equal(drops(""), false);
  // Null JD.
  assert.equal(screenGradYear(null, TEJA).drop, false);
});

test("lists, batches and class-of forms that exclude 2027 drop", () => {
  // Batch label before the list.
  assert.equal(drops("Eligibility: Batch: 2024, 2025 only."), true);
  // Class of.
  assert.equal(drops("Open to the Class of 2026."), true);
  // Pass-outs after the list.
  assert.equal(drops("2024/2025 pass-outs can apply."), true);
  // Year of passing.
  assert.equal(drops("Year of passing: 2025."), true);
  // A single year, adjacent.
  assert.equal(drops("Only 2026 graduates are eligible."), true);
});

test("ranges and open ends that include 2027 keep; ones that exclude it drop", () => {
  // A range across 2027.
  assert.equal(drops("Graduating between 2025 and 2028."), false);
  // A dash range across 2027.
  assert.equal(drops("Batch 2026-2028 welcome."), false);
  // A dash range that ends before 2027.
  assert.equal(drops("Batch 2023-2026 welcome."), true);
  // "2027 or earlier".
  assert.equal(drops("Graduates of 2027 or earlier."), false);
  // "or later" from 2026.
  assert.equal(drops("2026 or later graduates."), false);
  // "or earlier" ending at 2026.
  assert.equal(drops("2026 or earlier graduates."), true);
  // "before 2027" excludes 2027 itself.
  assert.equal(drops("Must have graduated before 2027."), true);
});

test("a softened statement never drops ('preferred', 'ideally')", () => {
  // Soft preference.
  assert.equal(drops("2025/2026 graduates preferred."), false);
  // Ideally.
  assert.equal(drops("Ideally a 2025 graduate."), false);
});

test("any statement that includes 2027 wins over one that does not (keep)", () => {
  // Two statements, one includes 2027.
  assert.equal(drops("2025 graduates can apply. We also take the 2027 batch."), false);
});

test("an unknown graduation year opens the gate (never set is not an answer)", () => {
  // Null year: no drop even on a restrictive JD.
  assert.equal(drops(QUORA, null), false);
  // And it warns, so the run summary shows the gate is off.
  const verdict = screenGradYear(QUORA, null);
  // The warning is present.
  assert.ok(!verdict.drop && "warning" in verdict && /grad/.test(verdict.warning));
});

test("graduationYear: only a whole number 1950-2100 is an answer; anything else is null (gate open), never 0", () => {
  // The seeded value.
  assert.equal(graduationYear(2027), 2027);
  // Never set.
  assert.equal(graduationYear(null), null);
  // Missing key (a row read before the migration).
  assert.equal(graduationYear(undefined), null);
  // A string is not the column's shape.
  assert.equal(graduationYear("2027"), null);
  // Number("") is 0: never a year.
  assert.equal(graduationYear(0), null);
  // Not whole.
  assert.equal(graduationYear(2027.5), null);
});

// 2026-11-24 live preview (gate run over live jobs.description_raw): these lines were FALSE drops before the fix.
test("live false drops fixed: a month or season on a before/by boundary includes that year; 'on or before' includes it", () => {
  // Live 0048cf8f (in the approval queue): June/July 2027 is a 2027 graduation.
  assert.equal(drops("Expected graduation on or before June/July 2027."), false);
  // Live 247f3162 / 13cb7b09 / b6f2aaf0: a 2027 graduate graduates before Summer 2028.
  assert.equal(drops("Must graduate before Summer 2028."), false);
  // Live 2ca0f110: "by summer of 2028" is up to and including 2028.
  assert.equal(drops("Be a rising Junior graduating by summer of 2028."), false);
  // A bare "before 2027" stays strict: 2027 itself is out.
  assert.equal(drops("Must have graduated before 2027."), true);
  // Live correct drops stay drops: an internship for 2028 graduates, with a season in front.
  assert.equal(drops("Currently enrolled and graduating in spring/summer of 2028."), true);
});

test("unread shapes keep: a two-digit range tail, a number far from any graduation year, 'between' ahead of the list", () => {
  // "2026-27" is 2026-2027; read as a bare 2026 it would drop.
  assert.equal(drops("Batch: 2026-27 only."), false);
  // A batch size is not a year.
  assert.equal(drops("Tune the batch size of 2048 for throughput."), false);
  // "between" before a BEFORE-shaped list is the span, not two singles.
  assert.equal(drops("Open to between 2025 and 2028 graduates."), false);
});
