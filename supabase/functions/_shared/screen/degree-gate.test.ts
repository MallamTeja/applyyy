// Tests for stage 0e — the degree gate (degree-gate.ts).
//
// THE CASES THIS ENCODES (pending-tasks S25 + S35): "Master's/PhD required" drops as degree_mismatch, "preferred" keeps,
// and the S35 fixture below is the LIVE jobs.description_raw of HackerRank "AI Researcher Intern" (job 593724bc,
// application cac40516), read 2026-11-24 with a SELECT: "M.Tech./M.S./Ph.D." under "Who you are" with no word
// "required". Teja applied to it and was rejected; it must drop.

// node:test and strict assert, the runner the functions suite already uses.
import { test } from "node:test";
// Strict, so a verdict object is compared by shape.
import assert from "node:assert/strict";
// The unit under test.
import { screenDegree } from "./degree-gate.ts";

// S35 excerpt, verbatim from the live row (paragraph breaks as stored), from "About the role" to the soft heading.
const S35 = [
  "About the role",
  "HackerRank is advancing AI-driven Technical Interviewing, assessment of Integrity, and the measurement of Engineering skill to use AI assistance effectively in the agentic era. We are looking for research-oriented M.S./Ph.D. scholars to explore and develop novel Deep Learning architectures and build efficient, trustworthy AI systems.",
  "What you will do",
  "Research, Design, and Develop advanced Deep Learning models and novel Neural architectures.",
  "Who you are",
  "M.Tech./M.S./Ph.D. in AI/ML or related disciplines.",
  "2-3 years of experience in Deep Learning, Machine Learning, or Applied AI Research.",
  "Strong foundations in Linear Algebra, Probability, Statistics, Optimization, and Deep Learning algorithms.",
  "Even better if you have",
  "Familiarity with distributed computing, GPU acceleration, and scalable ML infrastructure.",
].join("\n\n");

// Shorthand: did the gate drop?
const drops = (jd: string | null): boolean => screenDegree(jd).drop;

test("S35 live HackerRank: 'M.Tech./M.S./Ph.D.' under 'Who you are' drops as degree_mismatch, quoting the line", () => {
  // The verdict on the real text.
  const verdict = screenDegree(S35);
  // Dropped.
  assert.equal(verdict.drop, true);
  // The closed code and a reason that quotes the requirement line, not the intro's "scholars" sentence.
  if (verdict.drop) {
    // The one code the DB guard allows.
    assert.equal(verdict.code, "degree_mismatch");
    // The quoted statement is the "Who you are" bullet.
    assert.match(verdict.reason, /M\.Tech\.\/M\.S\.\/Ph\.D\. in AI\/ML/);
  }
});

test("S35 intro alone ('looking for research-oriented M.S./Ph.D. scholars', no requirements heading) keeps", () => {
  // Only the About-the-role paragraph: no hard heading, no requirement word.
  assert.equal(drops(S35.split("What you will do")[0]!), false);
});

test("explicit requirement wording drops outside any heading", () => {
  // "required".
  assert.equal(drops("A Master's degree in Computer Science is required."), true);
  // "must hold".
  assert.equal(drops("Candidates must hold a PhD in Statistics."), true);
  // "Minimum qualifications" as an inline heading.
  assert.equal(drops("Minimum qualifications: MS in Computer Science or a related field."), true);
  // MBA level.
  assert.equal(drops("MBA required."), true);
});

test("advanced degree under a hard heading drops (Requirements / Qualifications / Basic Qualifications)", () => {
  // Each heading followed by a bare degree bullet.
  for (const heading of ["Requirements", "Qualifications:", "Basic Qualifications", "What we're looking for", "About you"]) {
    // A bare bullet with no requirement word.
    assert.equal(drops(`${heading}\nPhD in Machine Learning or a related field`), true, heading);
  }
});

test("preferred / nice to have / a plus / soft heading keeps", () => {
  // Inline soft words.
  assert.equal(drops("Requirements\nMaster's degree preferred."), false);
  // "a plus".
  assert.equal(drops("Requirements\nA PhD is a plus."), false);
  // Under a preferred heading.
  assert.equal(drops("Preferred Qualifications\nPhD in Computer Science"), false);
  // Under "Nice to have".
  assert.equal(drops("Nice to have\nM.Tech in CS"), false);
  // Under S35's own soft heading.
  assert.equal(drops("Who you are\nStrong coder.\nEven better if you have\nPh.D. in AI/ML"), false);
});

test("a bachelor's path or equivalent experience in the same statement keeps", () => {
  // "Bachelor's or Master's".
  assert.equal(drops("Requirements\nBachelor's or Master's degree in Computer Science required."), false);
  // Letter forms.
  assert.equal(drops("Requirements\nBS/MS in Computer Science"), false);
  // B.Tech/M.Tech.
  assert.equal(drops("Qualifications\nB.Tech/M.Tech in CSE"), false);
  // Equivalent experience.
  assert.equal(drops("Requirements\nMaster's degree or equivalent practical experience."), false);
});

test("a neutral heading ends the requirements section: a Master's under Benefits keeps", () => {
  // Requirements first, then a benefits section mentioning a Master's.
  assert.equal(drops("Requirements\nStrong Python.\nBenefits\nTuition support toward a Master's degree."), false);
});

test("no degree, bachelor's only, words that look like degrees, and missing JD all keep", () => {
  // Missing data is never a drop.
  assert.equal(drops(null), false);
  // Empty.
  assert.equal(drops(""), false);
  // Bachelor's only.
  assert.equal(drops("Requirements\nBachelor's degree in CS required."), false);
  // "undergraduate degree" is not "graduate degree".
  assert.equal(drops("Requirements\nAn undergraduate degree in CS"), false);
  // "MS Office", "Scrum Master" are not degrees.
  assert.equal(drops("Requirements\nMust know MS Office. Scrum Master certification required."), false);
});
