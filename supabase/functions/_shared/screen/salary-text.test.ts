// Tests for the JD salary-text reader (salary-text.ts): which INR figures it reads, on what period, and which it
// refuses to read. Every refusal is a pass upstream, so a reader that "reads too much" drops real jobs (CLAUDE.md §6).

// node:test and strict assert.
import { test } from "node:test";
// Deep equality on the mention shape.
import assert from "node:assert/strict";
// The unit under test.
import { readSalaryMention } from "./salary-text.ts";

test("LPA figures: single, decimal, range and spelled-out lakhs per annum, all per year in rupees", () => {
  // A single figure.
  assert.deepEqual(readSalaryMention("CTC 12 LPA"), { kind: "stated", minPerYear: 1_200_000, maxPerYear: 1_200_000, text: "12 LPA" });
  // A decimal and a range with an en dash.
  assert.deepEqual(readSalaryMention("Package: 6.5–8 LPA"), { kind: "stated", minPerYear: 650_000, maxPerYear: 800_000, text: "6.5–8 LPA" });
  // "to" ranges and spelled-out units.
  assert.equal(readSalaryMention("10 to 14 lakhs per annum")?.kind, "stated");
  // A rupee marker before LPA still reads as LPA (the currency pattern alone would see no period: unknown_unit).
  assert.deepEqual(readSalaryMention("Offer: ₹12 LPA fixed"), { kind: "stated", minPerYear: 1_200_000, maxPerYear: 1_200_000, text: "₹12 LPA" });
  // "L.P.A." with dots.
  assert.deepEqual(readSalaryMention("Up to 9 L.P.A.")?.kind, "stated");
});

test("currency figures with a period: monthly x12, annual x1, Indian commas and a k suffix", () => {
  // Monthly with Indian grouping.
  assert.deepEqual(readSalaryMention("₹40,000 per month"), { kind: "stated", minPerYear: 480_000, maxPerYear: 480_000, text: "₹40,000 per month" });
  // Annual with lakh-style commas.
  assert.deepEqual(readSalaryMention("INR 6,00,000 - 8,00,000 per annum"), { kind: "stated", minPerYear: 600_000, maxPerYear: 800_000, text: "INR 6,00,000 - 8,00,000 per annum" });
  // A k suffix and a slash period.
  assert.deepEqual(readSalaryMention("Rs. 50k/month"), { kind: "stated", minPerYear: 600_000, maxPerYear: 600_000, text: "Rs. 50k/month" });
});

test("a rupee figure without a period is unknown_unit, never guessed", () => {
  // No period at all.
  assert.deepEqual(readSalaryMention("Budget ₹60,00,000."), { kind: "unknown_unit", text: "₹60,00,000" });
});

test("no INR mention reads as none: plain prose, dollars, years of experience", () => {
  // Prose.
  assert.equal(readSalaryMention("We build developer tools."), null);
  // Dollars are not read (no exchange rates).
  assert.equal(readSalaryMention("$120,000 per year"), null);
  // A bare number with no currency and no LPA is not pay.
  assert.equal(readSalaryMention("3+ years of experience, 40 hours per week"), null);
  // Empty text.
  assert.equal(readSalaryMention(""), null);
});

test("default (orch 2026-11-24 19:57, pending Teja): a bare 'N Lakhs' with no period counts as PER YEAR (Indian CTC)", () => {
  // "6-8 Lakhs" with no "per annum": the Indian CTC convention reads it as a yearly figure.
  assert.deepEqual(readSalaryMention("Offer: 6-8 Lakhs depending on interview."), { kind: "stated", minPerYear: 600_000, maxPerYear: 800_000, text: "6-8 Lakhs" });
  // With a rupee marker and the singular, the same.
  assert.deepEqual(readSalaryMention("Package ₹9 lakh fixed."), { kind: "stated", minPerYear: 900_000, maxPerYear: 900_000, text: "₹9 lakh" });
});

test("multiple mentions: an explicit annual/CTC figure wins over an earlier monthly one", () => {
  // The stipend appears first, but the CTC is the annual figure the band is about.
  assert.deepEqual(readSalaryMention("Stipend ₹30,000 per month during internship, then 12 LPA on conversion."), { kind: "stated", minPerYear: 1_200_000, maxPerYear: 1_200_000, text: "12 LPA" });
  // A "CTC" label makes a period-less rupee figure annual, and it beats an earlier monthly one.
  assert.deepEqual(readSalaryMention("Stipend Rs. 20,000/month. Post-conversion CTC: ₹7,00,000."), { kind: "stated", minPerYear: 700_000, maxPerYear: 700_000, text: "₹7,00,000" });
});

test("multiple mentions with no annual one: the first mention wins", () => {
  // Two monthly figures: the first is read.
  assert.deepEqual(readSalaryMention("Stipend ₹30,000 per month, rising to ₹45,000 per month."), { kind: "stated", minPerYear: 360_000, maxPerYear: 360_000, text: "₹30,000 per month" });
});
