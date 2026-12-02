// The JD salary-text reader for stage 0f (S20, Teja 2026-11-24 19:06 IST: "parse '12 LPA' style text into the per-year
// figure; monthly figures convert x12; an unknown unit passes and is logged, never guessed").
//
// WHY IT EXISTS: jobs.salary_* is written only by the RemoteOK scout (all USD on 2026-11-24), so without reading the JD
// the salary band would almost never fire on an Indian posting. Indian JDs state pay as "12 LPA", "₹40,000 per month"
// or "INR 6,00,000 - 8,00,000 per annum"; this reads exactly those shapes and nothing looser.
//
// WHAT IT REFUSES (each refusal is a PASS upstream, CLAUDE.md §6: a reader that reads too much drops real jobs):
// a rupee figure with no period and no CTC label ("₹60,00,000" is per year or per month: unknown_unit, never guessed);
// any non-INR currency ($, USD: no exchange rates); a bare number with neither a rupee marker nor a lakh unit
// ("40 hours", "3+ years").
//
// INTERIM DEFAULTS (orch 2026-11-24 19:57, asked of Teja, not yet ruled): a bare "N Lakhs" reads PER YEAR (Indian CTC
// convention); with several mentions, the first ANNUAL one (lakhs, per annum, or CTC-labelled) wins, else the first.
// Each default has its own named test in salary-text.test.ts, so a different ruling is a visible test change.
//
// Browser-safe: pure, no Deno API.

// One INR mention as the screen reads it, or null when the text states no INR pay at all.
export type SalaryMention =
  // A figure with a stated period, normalised to rupees per year; min === max for a single figure.
  | { readonly kind: "stated"; readonly minPerYear: number; readonly maxPerYear: number; readonly text: string }
  // A rupee figure with no period: the caller passes and logs it.
  | { readonly kind: "unknown_unit"; readonly text: string }
  // No INR pay stated.
  | null;

// One number: digits with Indian or Western comma grouping and an optional decimal part.
const NUM = String.raw`(\d[\d,]*(?:\.\d+)?)`;
// A range joiner: hyphen, en dash, em dash or "to".
const TO = String.raw`\s*(?:-|–|—|to)\s*`;

// A rupee marker: the symbol, INR, or Rs / Rs. as a whole word (so "Hrs" never reads as rupees).
const CUR = String.raw`(?:₹|\bINR|\bRs\.?)`;

// "12 LPA", "6.5–8 LPA", "9 L.P.A.", "10 to 14 lakhs per annum", and a BARE "6-8 Lakhs" / "₹9 lakh": all per year.
// The bare lakh form is the orch's interim default (2026-11-24 19:57, pending Teja): the Indian CTC convention states
// lakhs per year, so "N Lakhs" with no period reads as annual. An optional rupee marker in front ("₹12 LPA"), so this
// match starts where the currency pattern's does and wins the tie. Global: every mention is collected (see below).
const LPA_FIGURE = new RegExp(
  // The marker, the figure, an optional second figure, then LPA or lakhs with an optional per-annum suffix.
  String.raw`(?:${CUR}\s*)?${NUM}(?:${TO}${NUM})?\s*(?:LPA\b|L\.P\.A\.?|(?:lakhs?|lacs?)\b(?:\s*(?:per\s+annum|per\s+year|a\s+year|p\.\s?a\.|\/\s*annum))?)`,
  // Global (matchAll), case-insensitive, unicode for the dash characters.
  "giu",
);

// An amount after a marker, with an optional thousands "k".
const AMT = String.raw`(\d[\d,]*(?:\.\d+)?)\s*(k\b)?`;
// The monthly period spellings.
const MONTH = String.raw`\/\s*(?:month|mo)\b|per\s+month\b|a\s+month\b|p\.\s?m\.|monthly\b`;
// The annual period spellings.
const YEAR = String.raw`\/\s*(?:year|yr|annum)\b|per\s+(?:annum|year)\b|a\s+year\b|p\.\s?a\.|annually\b`;
// "₹40,000 per month", "INR 6,00,000 - 8,00,000 per annum", "Rs. 50k/month", or "₹60,00,000" (period absent).
// Groups: 1 first amount, 2 its k, 3 second amount, 4 its k, 5 a monthly period, 6 an annual period.
const CURRENCY_FIGURE = new RegExp(
  // Marker and amount, an optional range (the second marker optional), then an optional period.
  String.raw`${CUR}\s*${AMT}(?:${TO}${CUR}?\s*${AMT})?(?:\s*(?:(${MONTH})|(${YEAR})))?`,
  // Global (matchAll), case-insensitive, unicode for ₹ and the dashes.
  "giu",
);

// A "CTC" label just before a rupee figure: cost-to-company is an annual figure by definition, so a period-less
// "CTC: ₹7,00,000" is stated per year, not an unknown unit. The 40-character window keeps "CTC: up to " in reach.
const CTC_BEFORE = /\bCTC\b[^.\n]{0,40}$/i;

// A matched number as a positive finite value, or null (commas stripped; "" and 0 are not amounts).
function toNumber(raw: string | undefined, thousands: string | undefined): number | null {
  // An absent group is no amount.
  if (raw === undefined) return null;
  // Indian grouping ("6,00,000") and Western grouping both drop their commas.
  const value = Number(raw.replace(/,/g, ""));
  // Zero, negative or unparseable is not a salary (Number("") is 0, CLAUDE.md §6).
  if (!Number.isFinite(value) || value <= 0) return null;
  // "50k" is fifty thousand.
  return thousands === undefined ? value : value * 1000;
}

// The two ends of a range as a stated mention, scaled to per year and rounded to whole rupees.
function stated(first: number, second: number | null, perYear: number, text: string): SalaryMention {
  // A single figure is its own min and max.
  const other = second ?? first;
  // Ordered, so "8 - 6" reads like "6 - 8".
  return { kind: "stated", minPerYear: Math.round(Math.min(first, other) * perYear), maxPerYear: Math.round(Math.max(first, other) * perYear), text };
}

// The LPA match as a mention, or null when its figure is not a plausible lakh count (a comma-grouped rupee amount
// written before "LPA" would otherwise read as crores; a shape check, never a guess at what was meant).
function fromLpa(match: RegExpExecArray): SalaryMention {
  // The first figure, in lakhs.
  const first = toNumber(match[1], undefined);
  // The optional second figure.
  const second = toNumber(match[2], undefined);
  // No readable first figure: nothing stated.
  if (first === null) return null;
  // Over 999 lakh (~10 crore) a year is not an LPA figure anyone posts; refuse the reading.
  if (first > 999 || (second !== null && second > 999)) return null;
  // One lakh is 100,000 rupees; the unit is already per annum.
  return stated(first, second, 100_000, match[0].trim());
}

// The currency match as a mention: stated when a period follows (or a CTC label precedes), unknown_unit otherwise.
function fromCurrency(match: RegExpExecArray, ctcLabelled: boolean): SalaryMention {
  // The first amount.
  const first = toNumber(match[1], match[2]);
  // The optional second amount.
  const second = toNumber(match[3], match[4]);
  // No readable amount: nothing stated.
  if (first === null) return null;
  // The matched text, for the evidence line and the log.
  const text = match[0].trim();
  // A monthly period: twelve a year.
  if (match[5] !== undefined) return stated(first, second, 12, text);
  // An annual period: as written.
  if (match[6] !== undefined) return stated(first, second, 1, text);
  // No period, but labelled CTC: annual by the label's own meaning, not a guess.
  if (ctcLabelled) return stated(first, second, 1, text);
  // No period: never guessed.
  return { kind: "unknown_unit", text };
}

// One read mention with where it starts and ends, and whether it is an annual figure.
type Located = { readonly start: number; readonly end: number; readonly annual: boolean; readonly mention: Exclude<SalaryMention, null> };

// The INR pay mention a JD is judged on, or null when it states none. Multiple mentions (orch 2026-11-24 19:57, pending
// Teja): an explicit annual / CTC figure wins (it is what the per-year band is about; a stipend quoted before the CTC
// would otherwise decide); with none, the FIRST mention wins.
export function readSalaryMention(description: string | null): SalaryMention {
  // No text, nothing stated.
  if (description === null || description === "") return null;
  // Every lakh mention; each is annual by its unit (LPA, per annum, or the bare-lakh CTC convention).
  const lakhs: Located[] = [];
  // Collected in text order.
  for (const match of description.matchAll(LPA_FIGURE)) {
    // The reading, or null for an implausible figure.
    const mention = fromLpa(match);
    // Kept only when readable.
    if (mention !== null) lakhs.push({ start: match.index!, end: match.index! + match[0].length, annual: true, mention });
  }
  // Every rupee-marker mention that does not overlap a lakh mention ("₹12 LPA" is the lakh reading, not "₹12" unknown).
  const rupees: Located[] = [];
  // Collected in text order.
  for (const match of description.matchAll(CURRENCY_FIGURE)) {
    // Where it starts and ends.
    const start = match.index!;
    // The end, exclusive.
    const end = start + match[0].length;
    // Inside a lakh mention: already read there.
    if (lakhs.some((lakh) => start < lakh.end && lakh.start < end)) continue;
    // A CTC label in the 40 characters before makes a period-less figure annual.
    const ctc = CTC_BEFORE.test(description.slice(Math.max(0, start - 45), start));
    // The reading.
    const mention = fromCurrency(match, ctc);
    // Annual when the period said so (group 6) or the label did; monthly and unknown are not.
    if (mention !== null) rupees.push({ start, end, annual: match[6] !== undefined || (ctc && match[5] === undefined), mention });
  }
  // All mentions in text order.
  const all = [...lakhs, ...rupees].sort((a, b) => a.start - b.start);
  // The first annual one, else the first of any kind, else none.
  return (all.find((located) => located.annual) ?? all[0])?.mention ?? null;
}
