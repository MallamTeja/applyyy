// SKILLS BUDGET (Teja 2026-12-03 16:41, jobhuntt Skill_Ranking.md line 5: "28 to 35 skills per resume, depending on the JD.
// JD-named skills first, then the most relevant Keep, then P1, then P2 ... 'Keep' means the first pool to pick from, no
// longer 'print every one'"), plus the 12-03 rulings on Next.js / Angular and on profile group order. Each test names the
// rule it pins (R1 budget, R3 jdOnly, R4 group order) and is red against the 12-03 engine.

// The test runner the whole functions suite uses.
import { test } from "node:test";
// Strict asserts, so deepEqual compares arrays exactly.
import assert from "node:assert/strict";
// The engine under test and its count constants.
import { shapeSkillGroups, SKILLS_PER_GROUP_MIN, SKILLS_TOTAL_MAX, SKILLS_TOTAL_MIN } from "./tailorer.ts";
// The live profile (the shipped Keep lists and tiers) and the type for controlled ones.
import { SKILL_PROFILE, type SkillProfile } from "./skill-profile.ts";
// The AI group's name and floor, from their one home.
import { PAGE_FIT_FLOORS } from "./page-trim.ts";
// The engine's input types.
import type { MasterProfile, TailoredProfile } from "../contracts/shared-types.ts";

// One category's master skills; the id is derived from the name so a printed ref names its skill.
const group = (category: string, names: readonly string[]) => names.map((name) => ({ id: `s:${category}:${name}`, name, category }));
// A master holding only the given skills: the engine reads nothing else.
const masterOf = (skills: readonly { id: string; name: string; category: string }[]): MasterProfile => ({ skills } as unknown as MasterProfile);
// No rows, never-list, twins or aliases: only what a test sets can decide anything.
const EMPTY: SkillProfile = { groups: [], never: [], twins: [], aliases: {} };

// Runs the engine and returns the printed names per group in page order (Map keeps insertion order).
function run(master: MasterProfile, jd: string, profile: SkillProfile, picks: readonly string[] = []): Map<string, string[]> {
  // The model's answer: only its skill refs vary.
  const tailored = { skills: picks.map((ref) => ({ ref })) } as unknown as TailoredProfile;
  // Id -> skill, to name the printed refs.
  const byId = new Map(master.skills.map((s) => [s.id, s]));
  // Group -> printed names.
  const groups = new Map<string, string[]>();
  // One pass over the printed refs, in page order.
  for (const { ref } of shapeSkillGroups(tailored, master, jd, profile).profile.skills) { const s = byId.get(ref)!; groups.set(s.category, [...(groups.get(s.category) ?? []), s.name]); }
  // The printed groups.
  return groups;
}

// Total printed skills across every group.
const total = (groups: Map<string, string[]>): number => [...groups.values()].reduce((sum, names) => sum + names.length, 0);

// A master holding every Keep skill of every live row (77 names, 11 groups): the real competition for the budget.
const KEEP_MASTER = masterOf(SKILL_PROFILE.groups.flatMap((row) => group(row.category, row.core)));

test("R1 constants: 28 to 35 skills per resume (Teja 2026-12-03 16:41)", () => {
  // The hard maximum.
  assert.equal(SKILLS_TOTAL_MAX, 35);
  // The target minimum.
  assert.equal(SKILLS_TOTAL_MIN, 28);
  // Keep is a pool, not a floor: no live row asks for more than the engine's per-group floor of 6.
  assert.ok(SKILL_PROFILE.groups.every((row) => row.min <= SKILLS_PER_GROUP_MIN), "a live row still floors every Keep skill");
});

test("R1 BUDGET (red on revert): a full Keep master prints 28 to 35 skills on a silent JD and on a busy one", () => {
  // A JD naming nothing, and one naming a spread of Keep skills across groups.
  for (const jd of ["Backend engineer.", "Requirements:\n- Python, SQL and React.js\n- Docker and PostgreSQL\n- RAG pipelines and prompt engineering\n- Git and Postman"]) {
    // The printed groups.
    const groups = run(KEEP_MASTER, jd, SKILL_PROFILE);
    // Never more than the hard cap: the 12-03 engine printed every group to its full two lines (well past 35).
    assert.ok(total(groups) <= SKILLS_TOTAL_MAX, `${total(groups)} skills > ${SKILLS_TOTAL_MAX} for ${JSON.stringify(jd)}`);
    // At least the target, since this master holds far more eligible skills than 28.
    assert.ok(total(groups) >= SKILLS_TOTAL_MIN, `${total(groups)} skills < ${SKILLS_TOTAL_MIN} for ${JSON.stringify(jd)}`);
    // The AI group is always seated with its floor (Teja 2026-11-10).
    assert.ok((groups.get(PAGE_FIT_FLOORS.aiSkillsCategory) ?? []).length >= PAGE_FIT_FLOORS.minAiSkills, `AI = ${groups.get(PAGE_FIT_FLOORS.aiSkillsCategory)}`);
    // Every seated group still meets the per-group floor of 6 (this master holds >= 3 per group, so min(6, held)).
    for (const [category, names] of groups) assert.ok(names.length >= Math.min(SKILLS_PER_GROUP_MIN, KEEP_MASTER.skills.filter((s) => s.category === category).length), `${category} = ${names}`);
  }
});

test("R1 GROUP DROP: when the floors pass 35, the lowest-ranked optional groups go; a must-have group and AI stay", () => {
  // Seven groups of eight short names: 7 x 6 floors = 42 > 35, so groups must go. Short names keep lines out of it.
  const cats = ["G1", "G2", "G3", "G4", "G5", "G6"];
  // Each group's names are unique two-letter tokens, so no JD word matches by accident.
  const skills = cats.flatMap((c, i) => group(c, Array.from({ length: 8 }, (_, k) => `Q${i}${k}`)));
  // The AI group, never named by the JD.
  const ai = group(PAGE_FIT_FLOORS.aiSkillsCategory, Array.from({ length: 8 }, (_, k) => `A${k}`));
  // G6 is last in master order and holds the one must-have; G2 is merely mentioned.
  const groups = run(masterOf([...skills, ...ai]), "We use Q10.\nRequirements:\n- Q50", EMPTY);
  // Floors fit the budget: 5 groups x 6 = 30 <= 35.
  assert.ok(groups.size * SKILLS_PER_GROUP_MIN <= SKILLS_TOTAL_MAX, `${groups.size} groups: ${[...groups.keys()]}`);
  // The must-have group stays (S32).
  assert.ok(groups.has("G6"), `must-have group dropped: ${[...groups.keys()]}`);
  // The covered group stays (it outranks the uncovered fillers).
  assert.ok(groups.has("G2"), `covered group dropped: ${[...groups.keys()]}`);
  // AI is never dropped.
  assert.ok(groups.has(PAGE_FIT_FLOORS.aiSkillsCategory), `AI dropped: ${[...groups.keys()]}`);
  // And the total respects the cap.
  assert.ok(total(groups) <= SKILLS_TOTAL_MAX, `total ${total(groups)}`);
});

test("R1 FILL ORDER: at the 35 cap a JD-named skill in a later group beats an unnamed Keep in an earlier one", () => {
  // Five groups. K1-K4: 12 short Keep names each (core). N5: 10 short names the JD mentions. Floors: 5 x 6 = 30.
  const keepCats = ["K1", "K2", "K3", "K4"];
  // Keep groups hold 12 names each, all in the row's core.
  const keepSkills = keepCats.flatMap((c, i) => group(c, Array.from({ length: 12 }, (_, k) => `K${i}${k}`)));
  // The named group: ten names, every one in the JD.
  const named = Array.from({ length: 10 }, (_, k) => `N${k}`);
  // Rows: the Keep groups first in profile order, the named group last, so only the fill order can favour it.
  const profile: SkillProfile = { ...EMPTY, groups: [...keepCats.map((c, i) => ({ category: c, core: keepSkills.filter((s) => s.category === c).map((s) => s.name), min: 0, max: Infinity, order: i + 1 })), { category: "N5", core: [], min: 0, max: Infinity, order: 9 }] };
  // The JD mentions all ten N names (no requirements heading, so no must-have).
  const groups = run(masterOf([...keepSkills, ...group("N5", named)]), `We use ${named.join(", ")}.`, profile);
  // Every JD-named skill printed: 6 from the floor and the next 4 before any unnamed Keep fill.
  assert.deepEqual([...(groups.get("N5") ?? [])].sort(), [...named].sort(), `N5 = ${groups.get("N5")}`);
  // And the whole resume stops at the cap.
  assert.equal(total(groups), SKILLS_TOTAL_MAX, `total ${total(groups)}: ${JSON.stringify([...groups])}`);
});

test("R3 (red on revert): Angular and Next.js print only when the JD names them (Teja 2026-12-03: jdOnly, no longer never)", () => {
  // A Frameworks group holding both plus the Keep four.
  const m = masterOf(group("Frameworks", ["React.js", "Node.js", "Express.js", "FastAPI", "Angular", "Next.js"]));
  // The live lists: both moved from never to jdOnly.
  assert.ok((SKILL_PROFILE.jdOnly ?? []).includes("Angular") && (SKILL_PROFILE.jdOnly ?? []).includes("Next.js"), "not jdOnly");
  // Neither is on the never-list any more.
  assert.ok(!SKILL_PROFILE.never.includes("Angular") && !SKILL_PROFILE.never.includes("Next.js"), "still never-listed");
  // A JD that names Angular (a bare literal, no vocabulary entry): it prints, and Next.js (unnamed) does not.
  const named = run(m, "Requirements:\n- Angular and TypeScript front ends", SKILL_PROFILE).get("Frameworks") ?? [];
  // Angular in.
  assert.ok(named.includes("Angular"), `Frameworks = ${named}`);
  // Next.js out: the JD did not ask.
  assert.ok(!named.includes("Next.js"), `Frameworks = ${named}`);
  // A JD that names neither: both out.
  const silent = run(m, "Backend engineer: Node.js services.", SKILL_PROFILE).get("Frameworks") ?? [];
  // Neither prints.
  assert.ok(!silent.includes("Angular") && !silent.includes("Next.js"), `Frameworks = ${silent}`);
});

test("R4 (red on revert): profile group order beats the model's group order when coverage ties", () => {
  // Three uncovered groups, two short skills each; the master lists them in profile order.
  const m = masterOf([...group("Languages", ["Go", "Rust"]), ...group("Tools", ["Git", "Jira"]), ...group("Databases", ["MySQL", "Redis"])]);
  // Profile order: Languages, Tools, Databases.
  const profile: SkillProfile = { ...EMPTY, groups: [{ category: "Languages", core: [], min: 0, max: Infinity, order: 1 }, { category: "Tools", core: [], min: 0, max: Infinity, order: 2 }, { category: "Databases", core: [], min: 0, max: Infinity, order: 3 }] };
  // The model picks in the reverse group order: Databases, Tools, Languages.
  const picks = ["s:Databases:MySQL", "s:Tools:Git", "s:Languages:Go"];
  // A JD naming none of them, so coverage ties at 0 and must-have is absent.
  const order = [...run(m, "Backend engineer.", profile, picks).keys()];
  // Profile order wins: the 12-03 engine printed Databases, Tools, Languages (the model's order).
  assert.deepEqual(order, ["Languages", "Tools", "Databases"]);
});

// ---------------------------------------------------------------------------------------------------------------------
// Review fixes (peer 1, 2026-12-04): the budget never drops a JD-named group, the floor beats R2's block, twins dedupe
// across groups, and an unnamed Keep fills before an unnamed P1. The FLOOR, AI FLOOR and TWINS tests are red on the
// c0ffcd3d engine (probes B-D); R1 DROP and FILL ORDER pass there, so their titles name the revert they DO guard.
// ---------------------------------------------------------------------------------------------------------------------

// Green at c0ffcd3d (that engine dropped nothing); it guards the 12-04 review fix, red if the first R1 draft returns.
test("R1 DROP keeps JD-named groups (guards the 12-04 review fix: the first R1 draft dropped groups holding JD-MENTIONED skills): a group holding a MENTIONED skill is never dropped for the 35 cap", () => {
  // Seven groups of nine short names plus AI; every group has ONE skill the JD mentions (probe A).
  const cats = ["G1", "G2", "G3", "G4", "G5", "G6", "G7"];
  // Unique short tokens, so only the JD's own words match.
  const skills = cats.flatMap((c, i) => group(c, Array.from({ length: 9 }, (_, k) => `Q${i}${k}`)));
  // The AI group, never named.
  const ai = group(PAGE_FIT_FLOORS.aiSkillsCategory, Array.from({ length: 8 }, (_, k) => `A${k}`));
  // Mentioned only (no requirements heading): no must-have, so only "JD-named" can protect a group.
  const groups = run(masterOf([...skills, ...ai]), "We use " + cats.map((_, i) => `Q${i}0`).join(", ") + ".", EMPTY);
  // Every seated group's mentioned skill prints: the first R1 draft dropped G5 and G6 with theirs while G1 printed nine.
  // G7 is the AI seat's swap (the 7-group cap, older than the budget), so the first six are checked.
  for (let i = 0; i < 6; i++) assert.ok([...groups.values()].flat().includes(`Q${i}0`), `Q${i}0 missing: ${JSON.stringify([...groups])}`);
  // The cap yields to JD-named groups: floors alone are 7 x 6 = 42, so the total passes 35 here by design.
  assert.ok(total(groups) > SKILLS_TOTAL_MAX, `total ${total(groups)}: no overrun, the case under test is absent`);
});

test("FLOOR beats R2's block (red on revert): a JD-named miss never leaves a group under 6 while short names fit", () => {
  // Two long and one longer JD-named names, then six short unnamed ones (probe B2).
  const named = [`Alpha ${"x".repeat(40)}`, `Bravo ${"x".repeat(40)}`, `Charlie ${"x".repeat(60)}`];
  // One group; the JD mentions the three long names.
  const tools = run(masterOf(group("Tools", [...named, "Git", "Jira", "Npm", "Vim", "Bash", "Make"])), "We use " + named.join(", ") + ".", EMPTY).get("Tools") ?? [];
  // The floor of 6 printed: the pre-fix block stopped at the two long names.
  assert.equal(tools.length, SKILLS_PER_GROUP_MIN, `Tools = ${tools}`);
  // The two JD-named names that fit are still there.
  assert.ok(tools.includes(named[0]!) && tools.includes(named[1]!), `Tools = ${tools}`);
});

test("AI FLOOR (red on revert): the AI group prints >= 5 when the master holds >= 5 AI skills that fit two lines", () => {
  // Four very long JD-named AI names, then six short unnamed ones (probe C).
  const named = ["Alpha", "Bravo", "Charlie", "Delta"].map((n) => `${n} ${"y".repeat(40)}`);
  // The AI group; the JD mentions the four long names.
  const ai = run(masterOf(group(PAGE_FIT_FLOORS.aiSkillsCategory, [...named, "RAG", "MCP", "LLMs", "Evals", "Agents", "Tools"])), "We use " + named.join(", ") + ".", EMPTY).get(PAGE_FIT_FLOORS.aiSkillsCategory) ?? [];
  // At least the AI floor of 5 (Teja 2026-11-10): the pre-fix engine and HEAD both printed 3 long names and stopped.
  assert.ok(ai.length >= PAGE_FIT_FLOORS.minAiSkills, `AI = ${ai}`);
  // A JD-named name still leads (the floor releases the lowest-ranked ones first).
  assert.equal(ai[0], named[0], `AI = ${ai}`);
});

test("TWINS across groups (red on revert): one skill in two groups prints once and counts once", () => {
  // Python sits in both Languages and Data (probe D).
  const groups = run(masterOf([...group("Languages", ["Python", "Go", "Rust", "C", "Java", "Kotlin"]), ...group("Data", ["Python", "Pandas", "NumPy", "R", "SQL", "Excel"])]), "Python", EMPTY);
  // Printed once across the whole section.
  assert.equal([...groups.values()].flat().filter((n) => n === "Python").length, 1, JSON.stringify([...groups]));
  // In the first group in page order (Languages, which holds it too).
  assert.ok((groups.get("Languages") ?? []).includes("Python"), JSON.stringify([...groups]));
});

// Green at c0ffcd3d too (12-04 revert gate), so it does not guard the 12-04 change; it guards the Keep-over-P1 rank.
test("FILL ORDER (red if Keep and P1 swap rank): an unnamed Keep fills before any unnamed P1 (Skill_Ranking.md line 5)", () => {
  // Equal-length names, so no line skip can reorder them; P1 comes first in master order, so only the tier can win.
  const prio = Array.from({ length: 10 }, (_, k) => `Prio${k}`);
  // Ten Keep names of the same length.
  const keep = Array.from({ length: 10 }, (_, k) => `Keep${k}`);
  // Keep is the core; Prio* are priority 1.
  const profile: SkillProfile = { ...EMPTY, priority1: prio, groups: [{ category: "Tools", core: keep, min: 0, max: Infinity, order: 1 }] };
  // A silent JD.
  const tools = run(masterOf(group("Tools", [...prio, ...keep])), "Backend engineer.", profile).get("Tools") ?? [];
  // Non-vacuity: the line held more than the floor of 6, so the fill (not the floor) decided the rest.
  assert.ok(tools.length > SKILLS_PER_GROUP_MIN, `Tools = ${tools}`);
  // No P1 printed while a Keep name is left out.
  assert.ok(!tools.some((n) => n.startsWith("Prio")) || keep.every((n) => tools.includes(n)), `Tools = ${tools}`);
});
