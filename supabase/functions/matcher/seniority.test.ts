// S33 (docs/audit/2026-11-23-rejection-postmortem.md finding 2): the matcher had no seniority
// penalty, so ElevenLabs scored 86 while its JD asked for a "veteran founding engineer". These
// tests pin the closed signal table, the entry-level exemption, and the index.ts wiring.

// node:test, the runner every edge suite uses.
import { test } from "node:test";
// Strict asserts, so a near-miss is never treated as equal.
import assert from "node:assert/strict";
// The source of index.ts, to prove the penalty is applied BEFORE the threshold, not just defined.
import { readFileSync } from "node:fs";
// The module under test.
import { SENIORITY_PENALTY_CAP, SENIORITY_WEIGHTS, penalizedScore, seniorityPenalty } from "./seniority.ts";
// The real floor, so the boundary tests move with it instead of pinning a copied 30.
import { MATCH_ADVANCE_FLOOR, decideScoreThreshold } from "../_shared/match/score-threshold.ts";

// The signal names a test expects, read off a verdict, so assertions stay short.
function signalsOf(title: string, description: string | null = null): readonly string[] {
  // Only the names; weights are pinned in their own test.
  return seniorityPenalty(title, description).signals;
}

test("senior_title: a Senior title the screener lets through costs its fixed weight", () => {
  // "Senior" is not in the screener's grade list (tech-gate SENIORITY_TITLE), and the cascade title_blocklist is off live.
  const verdict = seniorityPenalty("Senior Software Engineer", null);
  // One signal, one weight.
  assert.deepEqual(verdict.signals, ["senior_title"]);
  // The fixed weight, read from the table so the test pins the table and the sum together.
  assert.equal(verdict.penalty, SENIORITY_WEIGHTS.senior_title);
});

test("Sr. spelling counts as senior_title", () => {
  // Recruiters abbreviate; the dot must not defeat the word boundary.
  assert.deepEqual(signalsOf("Sr. Backend Developer"), ["senior_title"]);
});

test("staff / principal / lead / architect / manager titles each raise their own signal", () => {
  // Staff and Principal are out of the screener's scope by its own comment (tech-gate.ts:293).
  assert.deepEqual(signalsOf("Staff Engineer"), ["staff_principal_title"]);
  // Same family.
  assert.deepEqual(signalsOf("Principal ML Engineer"), ["staff_principal_title"]);
  // A lead owns a team; a fresher does not.
  assert.deepEqual(signalsOf("Tech Lead, Payments"), ["lead_title"]);
  // Architect is a design-ownership grade.
  assert.deepEqual(signalsOf("Solutions Architect"), ["architect_title"]);
  // A manager manages people.
  assert.deepEqual(signalsOf("Engineering Manager"), ["manager_title"]);
});

test("title signals do not stack: Senior Staff costs the larger weight, not the sum", () => {
  // Two words for one grade must not double the penalty.
  const verdict = seniorityPenalty("Senior Staff Engineer", null);
  // Both are recorded, so the event says what matched.
  assert.deepEqual([...verdict.signals].sort(), ["senior_title", "staff_principal_title"]);
  // Only the maximum is charged.
  assert.equal(verdict.penalty, Math.max(SENIORITY_WEIGHTS.senior_title, SENIORITY_WEIGHTS.staff_principal_title));
});

test("grade numbers: II is a light signal, III and up a heavy one, I is entry", () => {
  // SDE II is typically 2-4 years.
  assert.deepEqual(signalsOf("Software Engineer II"), ["grade_ii_title"]);
  // SDE 3 / III is senior.
  assert.deepEqual(signalsOf("SDE 3"), ["grade_iii_plus_title"]);
  // Roman numeral form.
  assert.deepEqual(signalsOf("Data Scientist III"), ["grade_iii_plus_title"]);
  // Grade I is the entry grade: no signal.
  assert.deepEqual(signalsOf("Data & AI Platform Engineer I, Commercialization"), []);
});

test("lead generation and leadership programmes are not lead_title", () => {
  // The cascade's own documented false positive (cascade.ts:200).
  assert.deepEqual(signalsOf("Lead Generation Specialist"), []);
  // "Leadership" is a different word; the boundary keeps it out.
  assert.deepEqual(signalsOf("Leadership Development Program"), []);
});

test("soft_years_jd: a 3+ years experience line the screener let through", () => {
  // Preferred years pass the screener by Teja's ruling (required-experience.ts header); here they only cost points.
  const verdict = seniorityPenalty("Software Engineer", "<p>Nice to have: 4+ years of professional experience with Go.</p>");
  // The JD signal fires on the HTML-stripped text.
  assert.deepEqual(verdict.signals, ["soft_years_jd"]);
  // Its fixed weight.
  assert.equal(verdict.penalty, SENIORITY_WEIGHTS.soft_years_jd);
});

test("soft_years_jd ignores 1-2 years and non-experience years", () => {
  // 1-2 years is what Teja's internships cover.
  assert.deepEqual(signalsOf("Software Engineer", "1-2 years of experience preferred."), []);
  // A vesting schedule is not an experience requirement.
  assert.deepEqual(signalsOf("Software Engineer", "Equity vests over 4 years."), []);
});

test("senior_jd_language: the ElevenLabs phrasing is a signal, counted once however often it repeats", () => {
  // The postmortem's own example.
  const verdict = seniorityPenalty("Full-Stack Engineer", "We want a veteran engineer, a founding engineer who will mentor junior engineers.");
  // One signal for the whole phrase family.
  assert.deepEqual(verdict.signals, ["senior_jd_language"]);
  // One weight, not one per phrase.
  assert.equal(verdict.penalty, SENIORITY_WEIGHTS.senior_jd_language);
});

test("EEO boilerplate is not senior prose: 'protected veteran status' raises nothing", () => {
  // Live on 6 of 31 awaiting_approval rows (2026-11-24): bare "veteran" read the equal-opportunity line as seniority.
  assert.deepEqual(signalsOf("Software Engineer", "We do not discriminate on race, age, protected veteran status or disability."), []);
  // A veteran ENGINEER is still the signal.
  assert.deepEqual(signalsOf("Software Engineer", "You are a seasoned engineer."), ["senior_jd_language"]);
});

test("entry-level titles are exempt from every signal, the JD included", () => {
  // Teja's ruling: intern and junior roles are kept whatever their JD says (required-experience.ts header).
  const verdict = seniorityPenalty("Software Engineer Intern", "3+ years of experience preferred. Mentor junior engineers.");
  // Nothing charged.
  assert.equal(verdict.penalty, 0);
  // The exemption is named, so the event shows WHY nothing was charged.
  assert.deepEqual(verdict.signals, ["entry_level_exempt"]);
  // The screener's "Sr Analyst I" entry grade is exempt too (tech-gate.ts:259).
  assert.equal(seniorityPenalty("Senior Analyst I", null).penalty, 0);
  // Associate is the entry rung.
  assert.equal(seniorityPenalty("Associate SDE", null).penalty, 0);
});

test("the total is capped", () => {
  // Every family at once.
  const verdict = seniorityPenalty("Principal Engineer", "5+ years of experience. A seasoned engineer with deep expertise.");
  // Never more than the cap, so one posting can never be zeroed by wording alone.
  assert.equal(verdict.penalty, SENIORITY_PENALTY_CAP);
});

test("penalizedScore subtracts, floors at 0, and passes an invalid score through untouched", () => {
  // The ordinary case.
  assert.equal(penalizedScore(86, 25), 61);
  // Never below the 0-100 scale the CHECK constraint enforces.
  assert.equal(penalizedScore(10, 40), 0);
  // An unreadable score is the threshold's to refuse; the penalty must not turn it into a number (CLAUDE.md §6).
  assert.equal(penalizedScore("86", 25), "86");
  // NaN stays NaN, so decideScoreThreshold still says invalid.
  assert.ok(Number.isNaN(penalizedScore(Number.NaN, 25) as number));
  // A fraction stays a fraction, so the wrong-scale check still fires.
  assert.equal(penalizedScore(0.82, 25), 0.82);
});

test("index.ts applies the seniority penalty BEFORE decideScoreThreshold", () => {
  // Source scan, as pacer.test.ts does: the wiring is what makes the penalty real.
  const src = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  // The penalty is computed from the job title and description.
  const penaltyAt = src.indexOf("seniorityPenalty(job?.title");
  // The threshold reads the PENALIZED score, not the raw one.
  const thresholdAt = src.indexOf("decideScoreThreshold(adjustedScore,");
  // Both present.
  assert.ok(penaltyAt > 0, "index.ts never calls seniorityPenalty on the job title");
  // And the threshold sees the adjusted number.
  assert.ok(thresholdAt > 0, "index.ts gates the raw score, not the seniority-adjusted one");
  // In that order.
  assert.ok(penaltyAt < thresholdAt, "the penalty must be computed before the threshold decides");
  // The written column is the adjusted score, so the card and the drop agree.
  assert.match(src, /match_score: adjustedScore,/);
});

// ---- U3 edge cases (2026-12-03): prod-level inputs the scorer path really sees. ----

test("missing or blank title and description raise nothing and never throw", () => {
  // index.ts passes job?.title ?? "", but a non-string from a widened type must still be safe.
  assert.deepEqual(seniorityPenalty(null as unknown as string, null), { penalty: 0, signals: [] });
  // An empty title is the ?? "" fallback itself.
  assert.deepEqual(seniorityPenalty("", null), { penalty: 0, signals: [] });
  // Whitespace only collapses to empty, so no pattern can match a stray space.
  assert.deepEqual(seniorityPenalty("   \t ", null), { penalty: 0, signals: [] });
  // A blank body cannot invent a JD signal.
  assert.deepEqual(seniorityPenalty("Software Engineer", ""), { penalty: 0, signals: [] });
  // A non-string body (bad row shape) is treated as no body, not as text.
  assert.deepEqual(seniorityPenalty("Software Engineer", 42 as unknown as string), { penalty: 0, signals: [] });
});

test("title matching ignores case and every common senior spelling", () => {
  // Boards shout titles in caps or mangle case; the grade is the same.
  assert.deepEqual(signalsOf("SENIOR software ENGINEER"), ["senior_title"]);
  // Mixed case.
  assert.deepEqual(signalsOf("sEnIoR Engineer"), ["senior_title"]);
  // "Sr" without the dot.
  assert.deepEqual(signalsOf("Sr Data Engineer"), ["senior_title"]);
  // Lead as the first word.
  assert.deepEqual(signalsOf("Lead Frontend Engineer"), ["lead_title"]);
  // Principal and Staff in lower case.
  assert.deepEqual(signalsOf("principal engineer"), ["staff_principal_title"]);
  // Staff with a comma suffix.
  assert.deepEqual(signalsOf("Staff Engineer, Infra"), ["staff_principal_title"]);
  // "Seniority" is a different word: the boundary keeps it out.
  assert.deepEqual(signalsOf("Seniority-blind Software Engineer"), []);
});

test("LEAK FIX: a senior marker beats an ambiguous entry word (Associate / Graduate)", () => {
  // Big-4 "Senior Associate" is a 2-4 year grade; before the fix "associate" exempted it entirely.
  assert.deepEqual(signalsOf("Senior Associate, Software Engineering"), ["senior_title"]);
  // Charged its senior weight, not 0.
  assert.equal(seniorityPenalty("Senior Associate", null).penalty, SENIORITY_WEIGHTS.senior_title);
  // "Associate Principal" is a principal grade.
  assert.deepEqual(signalsOf("Associate Principal Engineer"), ["staff_principal_title"]);
  // "Senior Graduate Engineer" names a senior grade too.
  assert.deepEqual(signalsOf("Senior Graduate Engineer"), ["senior_title"]);
  // "Associate Director": the screener drops Director; if one slips by it is NOT exempt, so its JD still costs.
  const director = seniorityPenalty("Associate Director, Engineering", "5+ years of experience leading teams.");
  // The JD years are charged because the exemption no longer applies.
  assert.deepEqual(director.signals, ["soft_years_jd"]);
});

test("ambiguous entry words still exempt when no senior marker stands beside them", () => {
  // The entry rung most Indian services firms use.
  assert.deepEqual(signalsOf("Associate Software Engineer", "3+ years of experience preferred."), ["entry_level_exempt"]);
  // APM is entry level even though "Manager" is a title signal; Manager is deliberately not a senior marker.
  assert.deepEqual(signalsOf("Associate Product Manager"), ["entry_level_exempt"]);
  // A graduate programme is the target role.
  assert.deepEqual(signalsOf("Graduate Software Engineer"), ["entry_level_exempt"]);
  // Trainee is unambiguous, so "Graduate Engineer Trainee" stays exempt whatever else it says.
  assert.deepEqual(signalsOf("Graduate Engineer Trainee"), ["entry_level_exempt"]);
  // Unambiguous words still win over a senior marker: nobody posts a senior "intern" grade.
  assert.deepEqual(signalsOf("Senior Intern, Lead Generation"), ["entry_level_exempt"]);
});

test("soft years: the lower bound decides, and malformed numbers never charge", () => {
  // "3+ years" is the threshold itself.
  assert.deepEqual(signalsOf("Software Engineer", "3+ years of experience with React."), ["soft_years_jd"]);
  // A range is judged by its lower bound: 3.
  assert.deepEqual(signalsOf("Software Engineer", "3-5 years of experience."), ["soft_years_jd"]);
  // "0-1 years" is a fresher ask.
  assert.deepEqual(signalsOf("Software Engineer", "0-1 years of experience."), []);
  // A decimal below 3 must not be read as its fractional digit (1.5 was read as 5 before the lookbehind).
  assert.deepEqual(signalsOf("Software Engineer", "1.5 years of experience."), []);
  // No number at all: nothing to charge.
  assert.deepEqual(signalsOf("Software Engineer", "Years of experience: see below."), []);
  // A three-digit number is not years (\d{1,2} at a word boundary cannot take part of it).
  assert.deepEqual(signalsOf("Software Engineer", "Join 100 years of experience in our team."), []);
  // Implausible years (> 30) are noise, not a requirement.
  assert.deepEqual(signalsOf("Software Engineer", "35 years of experience combined."), []);
  // Word numbers are NOT read (screener reads them; this file does not): pinned so a change is deliberate.
  assert.deepEqual(signalsOf("Software Engineer", "three years of experience."), []);
});

test("penalty never takes a valid score below 0", () => {
  // The largest penalty on the smallest score.
  assert.equal(penalizedScore(0, SENIORITY_PENALTY_CAP), 0);
  // A capped penalty on a small score floors at 0, never negative.
  assert.equal(penalizedScore(5, SENIORITY_PENALTY_CAP), 0);
  // The top score loses exactly the cap.
  assert.equal(penalizedScore(100, SENIORITY_PENALTY_CAP), 100 - SENIORITY_PENALTY_CAP);
});

test("floor boundary: the penalised score is what the floor judges", () => {
  // Guard the premise: the floor is the 30 Teja set; if it moves, these numbers are re-read deliberately.
  assert.equal(MATCH_ADVANCE_FLOOR, 30);
  // A senior title costs 30, so a raw 31 lands at 1 and drops.
  const p = seniorityPenalty("Senior Software Engineer", null).penalty;
  // 31 - 30 = 1.
  assert.equal(penalizedScore(31, p), 1);
  // Every call below passes an empty hardBlockers list: no blocker is named, so each assert isolates the floor
  // and the seniority penalty (a missing list would now return `invalid`, not test the floor).
  // Below the floor, so the row drops.
  assert.equal(decideScoreThreshold(penalizedScore(31, p), false, []).kind, "drop");
  // Raw 60 lands exactly on the floor, and the floor is inclusive: it advances.
  assert.equal(decideScoreThreshold(penalizedScore(60, p), false, []).kind, "advance");
  // Raw 59 lands one under: it drops.
  assert.equal(decideScoreThreshold(penalizedScore(59, p), false, []).kind, "drop");
  // A human-picked row advances whatever the penalty (Teja's own pick is never floored).
  assert.equal(decideScoreThreshold(penalizedScore(31, p), true, []).kind, "advance");
});

test("grade_iii_plus_title uses SENIOR_GRADE_TITLE: glued SDE3 penalised", () => {
  // The old private pattern needed a word boundary nowhere but read "sde3" as one word, so it missed the glued rung.
  assert.deepEqual(signalsOf("SDE3, Payments"), ["grade_iii_plus_title"]);
  // The screener's rule also knows "swe", which the old noun list lacked.
  assert.deepEqual(signalsOf("Backend SWE3"), ["grade_iii_plus_title"]);
  // Charged at the fixed heavy weight.
  assert.equal(seniorityPenalty("SDE3, Payments", null).penalty, SENIORITY_WEIGHTS.grade_iii_plus_title);
});

test("V&V no longer penalised", () => {
  // Verification & Validation is a discipline, not grade V: the shared rule's lookahead refuses "V&".
  assert.deepEqual(signalsOf("Software Engineer - V&V"), []);
  // A year span after the noun is not a grade either.
  assert.deepEqual(signalsOf("Software Engineer 3-5 years"), []);
});
