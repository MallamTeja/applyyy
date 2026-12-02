// SKILL LINE-FILL (Teja, 2026-11-24 14:55): "Skills per group = min 6, then fill the line: add the most JD-relevant
// master skills until the group's rendered line is full (6-8+ depending on width)." It replaced the 11-11 "4-6 per group"
// rule and the 11-21 cap of 10 (SKILLS_PER_GROUP_CAP). These pin it on shapeSkillGroups with profiles the tests control,
// measured by the ONE width model the PDF page fit uses (skillGroupLineCount, packages/resume-template/src/page-fit.ts).

// The test runner the whole functions suite uses.
import { test } from "node:test";
// Strict asserts, so a deepEqual cannot pass on loose equality.
import assert from "node:assert/strict";
// The engine under test and its floor constant.
import { shapeSkillGroups, SKILLS_PER_GROUP_MIN } from "./tailorer.ts";
// The live profile, for the AI-group case (its core and floor are the real ones).
import { SKILL_PROFILE, type SkillProfile } from "./skill-profile.ts";
// The renderer's line model: the same one the tailor fills with and the page fit measures with.
import { skillGroupLineCount, TYPOGRAPHY_LADDER } from "../../../../packages/resume-template/src/page-fit.ts";
// The engine's input types.
import type { MasterProfile, TailoredProfile } from "../contracts/shared-types.ts";

// One category's master skills; the id is derived from the name so a test can name a skill by its name.
const group = (category: string, names: readonly string[]) => names.map((name) => ({ id: `s:${name}`, name, category }));
// A master holding only the given skills: the engine reads nothing else.
const masterOf = (skills: readonly { id: string; name: string; category: string }[]): MasterProfile => ({ skills, experience: [], projects: [], education: [], achievements: [], certifications: [] } as unknown as MasterProfile);
// A model answer that picked nothing, so only the engine's rules seat skills.
const NO_PICKS = { skills: [] } as unknown as TailoredProfile;
// No rows, never-list, twins or aliases: core and order cannot decide anything, only the JD and the line.
const EMPTY: SkillProfile = { groups: [], never: [], twins: [], aliases: {} };
// The printed names of one category, in page order.
const printedIn = (refs: readonly { readonly ref: string }[], master: MasterProfile, category: string): string[] =>
  // Each ref resolved to its master skill, kept when it is in the category.
  refs.flatMap(({ ref }) => master.skills.filter((s) => s.id === ref && s.category === category).map((s) => s.name));
// The most lines a group prints on at any typography rung (rung 0, the widest font, decides in practice).
const linesOf = (category: string, names: readonly string[]): number => Math.max(...TYPOGRAPHY_LADDER.map((_, i) => skillGroupLineCount(category, names, i)));

// Short real language names: the first six sit on one line, all of them need two.
const SHORT = ["Python", "Java", "Go", "SQL", "Rust", "Ruby", "Kotlin", "Swift", "Scala", "Haskell", "Elixir", "Clojure", "TypeScript", "JavaScript", "Erlang", "Fortran", "Pascal", "Assembly"];

test("line-fill (2026-11-24): LF1 a group whose first six fit one line keeps adding names until that line is full", () => {
  // Non-vacuity: the six fit one line and the whole list does not, so the line is what must stop the fill.
  assert.equal(linesOf("Languages", SHORT.slice(0, 6)), 1);
  // Same.
  assert.ok(linesOf("Languages", SHORT) > 1, "every name fits one line; the line is not under test");
  // The group as shaped.
  const master = masterOf(group("Languages", SHORT));
  // Printed names.
  const printed = printedIn(shapeSkillGroups(NO_PICKS, master, "Backend engineer.", EMPTY).profile.skills, master, "Languages");
  // More than six: the line is filled, not stopped at the floor.
  assert.ok(printed.length > 6, `stopped at ${printed.length}: ${printed.join(", ")}`);
  // Full: no unseated name would still fit on the line.
  assert.ok(SHORT.filter((n) => !printed.includes(n)).every((n) => linesOf("Languages", [...printed, n]) > 1), `room left: ${printed.join(", ")}`);
});

// Medium names: eight share one line, ten (the old cap) wrap to two, so the old two-line block printed two lines here.
const MEDIUM = ["TypeScript", "JavaScript", "PostgreSQL", "Kubernetes", "Terraform", "Prometheus", "Ansible", "Grafana", "RabbitMQ", "Cassandra"];

test("line-fill (2026-11-24): LF2 the fill never wraps a one-line group onto a second line", () => {
  // Non-vacuity: six fit one line and the whole ten do not, so only the line rule keeps this group on one line.
  assert.ok(linesOf("Platform", MEDIUM.slice(0, 6)) === 1 && linesOf("Platform", MEDIUM) > 1, "fixture does not straddle the line");
  // The medium group.
  const master = masterOf(group("Platform", MEDIUM));
  // Printed names.
  const printed = printedIn(shapeSkillGroups(NO_PICKS, master, "Platform engineer.", EMPTY).profile.skills, master, "Platform");
  // One rendered line at every rung (the 11-18 two-line block let this group wrap to all ten on two lines).
  assert.equal(linesOf("Platform", printed), 1, `wrapped: ${printed.join(", ")}`);
  // And that line is filled past the floor.
  assert.ok(printed.length > 6, `stopped at ${printed.length}`);
});

test("line-fill (2026-11-24): LF3 never fewer than min(6, eligible): six long names take a second line, five ship five", () => {
  // Long real Testing names (live v41): fewer than six fit one line.
  const testing = ["Code review", "JUnit", "pytest", "Debugging & Troubleshooting", "Integration Testing", "API Testing", "Unit Testing", "Playwright Testing"];
  // Non-vacuity: the first six do NOT fit one line, so the floor has to win over the line.
  assert.ok(linesOf("Testing & Quality", testing.slice(0, 6)) > 1, "six fit one line; the floor is not under test");
  // The long group, plus a five-skill group.
  const master = masterOf([...group("Testing & Quality", testing), ...group("CS Fundamentals", ["System Design (LLD/HLD)", "DSA", "OOP", "Operating Systems", "Computer Networks"])]);
  // One shaping.
  const refs = shapeSkillGroups(NO_PICKS, master, "Backend engineer.", EMPTY).profile.skills;
  // The long group.
  const printed = printedIn(refs, master, "Testing & Quality");
  // At least the floor.
  assert.ok(printed.length >= SKILLS_PER_GROUP_MIN, `under the floor: ${printed.join(", ")}`);
  // Never a third line: the second line it took is filled, not overrun.
  assert.ok(linesOf("Testing & Quality", printed) <= 2, `third line: ${printed.join(", ")}`);
  // And that second line is full.
  assert.ok(testing.filter((n) => !printed.includes(n)).every((n) => linesOf("Testing & Quality", [...printed, n]) > 2), `room left: ${printed.join(", ")}`);
  // A group with five eligible ships all five.
  assert.equal(printedIn(refs, master, "CS Fundamentals").length, 5);
});

test("line-fill (2026-11-24): LF4 the floor is 6", () => {
  // Teja's number, pinned so a change to it is a visible decision.
  assert.equal(SKILLS_PER_GROUP_MIN, 6);
});

test("line-fill (2026-11-24): LF5 the names that fill the line are the most JD-relevant ones", () => {
  // Fourteen made-up names (literal words, so the posting alone sets each tier); too many for one line.
  const names = Array.from({ length: 14 }, (_, i) => `Fillskill${String(i + 1).padStart(2, "0")}`);
  // Non-vacuity: the line must leave some out, or relevance decides nothing.
  assert.ok(linesOf("Tools", names) > 1, "all fourteen fit one line; relevance is not under test");
  // The group.
  const master = masterOf(group("Tools", names));
  // The posting requires the LAST three in master order and mentions none of the rest.
  const printed = printedIn(shapeSkillGroups(NO_PICKS, master, "Requirements\nFillskill12, Fillskill13 and Fillskill14.", EMPTY).profile.skills, master, "Tools");
  // Every JD-named one is seated.
  assert.deepEqual(["Fillskill12", "Fillskill13", "Fillskill14"].filter((n) => !printed.includes(n)), [], `printed: ${printed.join(", ")}`);
  // Something was left out (the line bound); with every named one seated, only unnamed names were.
  assert.ok(printed.length < names.length, "nothing left out");
});

test("line-fill (2026-11-24): LF6 the cap of 10 is gone: many short names that fit the line all print", () => {
  // Sixteen very short names.
  const tiny = ["C", "R", "Go", "Lua", "Zig", "Nim", "Elm", "Bash", "Perl", "Dart", "Java", "SQL", "HTML", "CSS", "Vue", "Rust"];
  // Non-vacuity: at least eleven fit ONE line at every rung, so only a count cap could stop at 10.
  assert.equal(linesOf("Languages", tiny.slice(0, 11)), 1, "eleven tiny names wrap; the cap is not under test");
  // The group.
  const master = masterOf(group("Languages", tiny));
  // Printed names.
  const printed = printedIn(shapeSkillGroups(NO_PICKS, master, "Backend engineer.", EMPTY).profile.skills, master, "Languages");
  // Past ten.
  assert.ok(printed.length > 10, `stopped at ${printed.length}: ${printed.join(", ")}`);
  // Still one line.
  assert.equal(linesOf("Languages", printed), 1);
});

test("line-fill (2026-11-24): LF7 the AI group (live profile) still seats at least 5, at least the floor, within its lines", () => {
  // Live v29 AI names (17), long ones included.
  const ai = ["LLM Applications", "RAG Pipelines", "Prompt Engineering", "Context Engineering", "AI Agents & Workflows", "Tool Calling & Guardrails", "LLM/SLM API Integration", "Vector Search", "Multi-Agent Systems", "Prompt Injection Protection", "Context Validation", "Prompt Builders", "Context Builders", "Prompt Caching", "Token Cost Optimization", "Quantization", "MCP Integrations"];
  // AI plus one backend group the posting names.
  const master = masterOf([...group("Languages", ["Python", "SQL", "Java"]), ...group("AI", ai)]);
  // A backend posting that names no AI skill.
  const printed = printedIn(shapeSkillGroups(NO_PICKS, master, "Java and SQL backend services.", SKILL_PROFILE).profile.skills, master, "AI");
  // Teja 2026-11-10: AI >= 5; and the 11-24 floor of 6 applies to it too.
  assert.ok(printed.length >= 5 && printed.length >= SKILLS_PER_GROUP_MIN, `AI: ${printed.join(", ")}`);
  // Never past two lines.
  assert.ok(linesOf("AI", printed) <= 2, `AI wraps past two lines: ${printed.join(", ")}`);
});
