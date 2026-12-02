// Tests for stage 0f — the salary screen (salary-screen.ts), Teja's ruling 2026-11-24 19:06 IST (peer rules
// 2026-11-24-1855 §Teja rulings item 4): the band is min 5 LPA, max 50 LPA, PER YEAR, INR. No salary stated PASSES
// ("i will apply"). Below 5 LPA drops as salary_below_min; above 50 LPA drops as salary_above_max. A "12 LPA" figure in
// the JD text counts when the salary columns are empty; a monthly figure is x12; an unknown unit passes (never guessed).
// The band below is what migration 20261123220000 writes over the live stipend-shaped 10000/100000 row.

// node:test and strict assert, the runner the functions suite already uses.
import { test } from "node:test";
// Strict, so a verdict object is compared by shape.
import assert from "node:assert/strict";
// The unit under test and its declared periods.
import { BAND_PERIOD, POSTING_PERIOD, screenSalary, type SalaryVerdict } from "./salary-screen.ts";

// The ruled band as PostgREST returns it after the migration (numeric arrives as a string).
const BAND = { min_salary: "500000.00", max_salary: "5000000.00", salary_currency: "INR" };

// No salary columns: the shape of every ATS row today (only the RemoteOK scout writes jobs.salary_*).
const NO_COLUMNS = { salary_min: null, salary_max: null, salary_currency: null };

// Screen a JD's text alone (columns empty) against the ruled band.
const fromText = (description: string | null): SalaryVerdict => screenSalary(NO_COLUMNS, BAND, description);

// The drop code, or null for a pass, so each assertion reads as one line.
const code = (verdict: SalaryVerdict): string | null => (verdict.drop ? verdict.code : null);

test("the periods are the ruled ones: band per year (Teja 19:06), posting columns per year (RemoteOK)", () => {
  // The band's numbers are annual INR; changing this changes every verdict, so it is pinned.
  assert.equal(BAND_PERIOD, "year");
  // RemoteOK's annual figures.
  assert.equal(POSTING_PERIOD, "year");
});

test("ruling: no salary stated passes (no columns, no figure in the JD, or no JD at all)", () => {
  // A JD that never mentions pay.
  assert.equal(code(fromText("Build React apps with our platform team in Bengaluru.")), null);
  // No JD text at all.
  assert.equal(code(fromText(null)), null);
  // Blank strings, zero and junk in the columns are "not stated", never zero pay (Number("") is 0).
  assert.equal(code(screenSalary({ salary_min: "", salary_max: 0, salary_currency: "INR" }, BAND, null)), null);
});

test("ruling: 4.9 LPA in the JD drops as salary_below_min", () => {
  // 490,000 a year is under the 500,000 floor.
  const verdict = fromText("CTC: 4.9 LPA. Freshers welcome.");
  // The floor's code.
  assert.equal(code(verdict), "salary_below_min");
  // The evidence quotes what the JD said, so a wrong drop is diagnosable.
  if (verdict.drop) assert.match(verdict.reason, /4\.9 LPA/);
});

test("ruling: 50 LPA in the JD passes (the band's max is inclusive)", () => {
  // Exactly 5,000,000 a year equals the max, which is inside the band.
  assert.equal(code(fromText("Compensation: 50 LPA plus ESOPs.")), null);
});

test("ruling: 50.1 LPA in the JD drops as salary_above_max", () => {
  // 5,010,000 a year is over the 5,000,000 max.
  const verdict = fromText("Compensation: 50.1 LPA plus ESOPs.");
  // The ceiling's own code, not the floor's.
  assert.equal(code(verdict), "salary_above_max");
  // The evidence quotes the figure.
  if (verdict.drop) assert.match(verdict.reason, /50\.1 LPA/);
});

test("ruling: a monthly figure is x12 before it is compared", () => {
  // INR 40,000 a month = 480,000 a year: under 5 LPA, so it drops. Read as annual it would be 40,000 (also under),
  // so the next case pins the multiplication itself.
  assert.equal(code(fromText("Stipend: ₹40,000 per month.")), "salary_below_min");
  // INR 45,000 a month = 540,000 a year: inside the band. Read as annual (45,000) it would DROP, so a missing x12 is red.
  assert.equal(code(fromText("Salary: ₹45,000/month, paid monthly.")), null);
  // INR 4.5 lakh a month = 54 lakh a year: over 50 LPA, so it drops as above max. Read as annual (4.5 LPA) it would drop
  // as BELOW min instead, so the code pins the direction too.
  assert.equal(code(fromText("Pay: INR 4,50,000 per month.")), "salary_above_max");
});

test("ruling: an unknown unit passes (a figure with no period is never guessed)", () => {
  // INR 60 lakh with no period: read per year it is above max, read per month it is far above max; any guess drops.
  assert.equal(code(fromText("Budget: ₹60,00,000 for this role.")), null);
  // A rupee range with no period passes too, even when one reading of it would be out of band.
  assert.equal(code(fromText("Offer range Rs. 1,00,000 - 2,00,000 depending on interview.")), null);
});

test("the salary columns win over the JD text when they state a figure", () => {
  // Columns say INR 6 lakh a year (inside); the JD's 4 LPA is ignored because the structured columns are the stronger source.
  assert.equal(code(screenSalary({ salary_min: 600000, salary_max: null, salary_currency: "INR" }, BAND, "CTC 4 LPA")), null);
  // Columns in INR below the floor drop on the columns alone.
  assert.equal(code(screenSalary({ salary_min: "300000", salary_max: "400000", salary_currency: "INR" }, BAND, null)), "salary_below_min");
  // Columns in INR above the max drop as above max.
  assert.equal(code(screenSalary({ salary_min: "6000000", salary_max: null, salary_currency: "INR" }, BAND, null)), "salary_above_max");
});

test("a different currency in the columns passes (no invented exchange rates); live RemoteOK rows are all USD", () => {
  // USD 21 a year is not comparable to an INR band.
  assert.equal(code(screenSalary({ salary_min: "21.00", salary_max: "21.00", salary_currency: "USD" }, BAND, null)), null);
  // USD in the JD text is not read at all (the parser reads INR markers only).
  assert.equal(code(fromText("Salary: $40,000 per year.")), null);
});

test("no band, a band without currency, or an empty band passes", () => {
  // A low INR figure used for all three.
  const low = "CTC: 2 LPA.";
  // No preferences row.
  assert.equal(code(screenSalary(NO_COLUMNS, null, low)), null);
  // Blank band currency.
  assert.equal(code(screenSalary(NO_COLUMNS, { ...BAND, salary_currency: "" }, low)), null);
  // Neither bound set.
  assert.equal(code(screenSalary(NO_COLUMNS, { ...BAND, min_salary: null, max_salary: null }, low)), null);
});
