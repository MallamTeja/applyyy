// The resume headline rule, S46 (Teja, 2026-11-24 14:55: the headline never shows a role title he never held;
// "Site Reliability Engineer"? "nope"). The headline is a HELD title (the master's experience role or a title Teja
// approved for it), picked by closeness to the job title; checkHeadline passes only held titles. These tests pin the
// pick on the live queue's own job titles (master v52) and pin that no job-title-only headline passes any more.
import { test } from "node:test";
// Strict comparisons.
import assert from "node:assert/strict";
// The rule under test. A namespace import, so a build without the S46 exports fails each test by name.
import * as headlineRules from "./content-rules.ts";

// The live master v52 experience (roles verbatim, 2026-11-24 SELECT); bullets are not read by the headline rule.
const MASTER = { experience: [
  { id: "exp_aczen", role: "Full Stack AI Engineer Intern", company: "Aczen Technologies" },
  { id: "exp_student_tribe", role: "Technical Coordinator", company: "Student Tribe" },
] } as unknown as Parameters<typeof headlineRules.pickHeldTitle>[1];

test("S46: the held titles are the Aczen role, then its approved titles; a role-noun-free role is not one", () => {
  // Master role first (the default), allow-list after it, deduplicated; "Technical Coordinator" names no role noun.
  assert.deepEqual(headlineRules.heldTitles(MASTER), ["Full Stack AI Engineer Intern", "Software Engineer Intern", "Backend Engineer Intern", "AI Engineer Intern"]);
});

test("S46 live queue: each job title picks the closest HELD title, never the job's own title", () => {
  // Live awaiting_approval job titles (2026-11-24) -> the held title that must print.
  const cases: [string, string][] = [
    // Teja's own example: an un-held role title falls back to the master's real role.
    ["Site Reliability Engineer", "Full Stack AI Engineer Intern"],
    // S46's first leak: Go is not held, and neither is the plain title.
    ["Go (Golang) Software Engineer, Developer Tooling and Containers", "Software Engineer Intern"],
    // Tech and AI words: "software" and "ai" tie on hits, held order picks Software.
    ["Python and Kubernetes Software Engineer - Data, Workflows, AI/ML & Analytics", "Software Engineer Intern"],
    // AI: the shorter AI title wins over Full Stack AI (fewer unmatched words).
    ["Applied AI Engineer, Enterprise AI", "AI Engineer Intern"],
    // "Gen AI" folds to ai.
    ["Engineering Intern – Gen AI for FP&A Platform", "AI Engineer Intern"],
    // Full stack in the posting's spelling.
    ["Full-Stack Engineer (Backend Leaning) - Creative Agents", "Full Stack AI Engineer Intern"],
    // Backend.
    ["Java Backend Developer", "Backend Engineer Intern"],
    // SDE folds to software.
    ["Associate SDE", "Software Engineer Intern"],
    // Nothing shared: the master's own role.
    ["Data Engineer", "Full Stack AI Engineer Intern"],
  ];
  // Every case.
  for (const [jobTitle, expected] of cases) assert.equal(headlineRules.pickHeldTitle(jobTitle, MASTER), expected, jobTitle);
});

test("S46: every picked title passes checkHeadline (the tailor never writes what the auditor refuses)", () => {
  // A spread of postings, including one with no role at all.
  for (const jobTitle of ["Site Reliability Engineer", "Applied AI Engineer", "Models Infrastructure Platform Enablement", "Senior Backend Engineer II"]) {
    // The pick.
    const picked = headlineRules.pickHeldTitle(jobTitle, MASTER);
    // Always something for this master.
    assert.notEqual(picked, null, jobTitle);
    // And it passes.
    assert.equal(headlineRules.checkHeadline(picked!, MASTER), null, `${jobTitle} -> ${picked}`);
  }
});

test("S46: a headline cut from the job title is refused even when it is the posting's exact title", () => {
  // The live 3e326b98 headline: the posting's own words, a role never held.
  assert.match(headlineRules.checkHeadline("Site Reliability Engineer", MASTER) ?? "", /not a role the master holds/);
  // The old fallbacks without "Intern" were never held either.
  assert.notEqual(headlineRules.checkHeadline("Software Engineer", MASTER), null);
  // Tech leak shape.
  assert.notEqual(headlineRules.checkHeadline("Golang Software Engineer", MASTER), null);
  // Case-insensitive match on a held one passes.
  assert.equal(headlineRules.checkHeadline("ai engineer intern", MASTER), null);
});

test("S46: a master with no printable held title gives null (the owner's own headline stands)", () => {
  // Only a role-noun-free role.
  const bare = { experience: [{ id: "exp_x", role: "Technical Coordinator", company: "X" }] } as unknown as Parameters<typeof headlineRules.pickHeldTitle>[1];
  // No pick.
  assert.equal(headlineRules.pickHeldTitle("Software Engineer", bare), null);
  // And nothing passes the rule.
  assert.notEqual(headlineRules.checkHeadline("Software Engineer", bare), null);
});

test("S46: a held title with a seniority word is never printed", () => {
  // A data-entry slip in the master.
  const senior = { experience: [{ id: "exp_y", role: "Senior Software Engineer", company: "Y" }] } as unknown as Parameters<typeof headlineRules.pickHeldTitle>[1];
  // Not a held title the page may claim.
  assert.deepEqual(headlineRules.heldTitles(senior), []);
});
