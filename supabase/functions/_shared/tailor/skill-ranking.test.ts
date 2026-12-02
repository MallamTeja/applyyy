// SKILL RANKING (Teja, 2026-11-24 23:55, jobhuntt Skill_Ranking.md): "start with every Keep skill, add Only-if-the-JD-asks
// skills that the JD names, then fill remaining room with P1, then P2". These pin the engine half of that rule
// (shapeSkillGroups): the jdOnly gate, the P1-before-P2 fill, the Testing / Unit Testing pair, and the AI trim that never
// cuts a JD-named Keep. Each is red on revert of its line in tailorer.ts.

// The test runner the whole functions suite uses.
import { test } from "node:test";
// Strict asserts, so a deepEqual cannot pass on loose equality.
import assert from "node:assert/strict";
// The engine under test.
import { shapeSkillGroups } from "./tailorer.ts";
// The live profile (Keep lists, tiers) and the type for the controlled ones.
import { SKILL_PROFILE, type SkillProfile } from "./skill-profile.ts";
// The engine's input types.
import type { MasterProfile, TailoredProfile } from "../contracts/shared-types.ts";

// One category's master skills; the id is derived from the name so a test can name a skill by its name.
const group = (category: string, names: readonly string[]) => names.map((name) => ({ id: `s:${name}`, name, category }));
// A master holding only the given skills: the engine reads nothing else.
const masterOf = (skills: readonly { id: string; name: string; category: string }[]): MasterProfile => ({ skills, experience: [], projects: [], education: [], achievements: [], certifications: [] } as unknown as MasterProfile);
// A model answer that picked nothing, so only the engine's rules seat skills.
const NO_PICKS = { skills: [] } as unknown as TailoredProfile;
// No rows, never-list, twins or aliases: only the field a test sets can decide anything.
const EMPTY: SkillProfile = { groups: [], never: [], twins: [], aliases: {} };
// The printed names of one category, in page order.
const printedIn = (refs: readonly { readonly ref: string }[], master: MasterProfile, category: string): string[] =>
  // Each ref resolved to its master skill, kept when it is in the category.
  refs.flatMap(({ ref }) => master.skills.filter((s) => s.id === ref && s.category === category).map((s) => s.name));
// Shapes `master` against `jd` with `profile` and returns one category's printed names.
const shaped = (master: MasterProfile, jd: string, profile: SkillProfile, category: string): string[] => printedIn(shapeSkillGroups(NO_PICKS, master, jd, profile).profile.skills, master, category);

test("ranking: a jdOnly skill is out when the JD is silent and in when the JD names it (aliases count)", () => {
  // A small Frameworks / DevOps master: Spring Boot and Kubernetes are "only if the JD asks".
  const master = masterOf([...group("Frameworks", ["FastAPI", "Spring Boot"]), ...group("DevOps & Cloud", ["Docker", "Kubernetes"])]);
  // Only the jdOnly list and the K8s alias are set, so nothing else can gate either skill.
  const profile: SkillProfile = { ...EMPTY, aliases: { Kubernetes: ["K8s"] }, jdOnly: ["Spring Boot", "Kubernetes"] };
  // A silent JD: neither ships, though both groups have room.
  assert.deepEqual([shaped(master, "Backend engineer: FastAPI and Docker.", profile, "Frameworks"), shaped(master, "Backend engineer: FastAPI and Docker.", profile, "DevOps & Cloud")], [["FastAPI"], ["Docker"]]);
  // The JD names Spring Boot and writes K8s: both ship.
  assert.ok(shaped(master, "Java with Spring Boot, deployed on K8s.", profile, "Frameworks").includes("Spring Boot"), "a JD-named jdOnly skill was blocked");
  // The alias counts as naming it.
  assert.ok(shaped(master, "Java with Spring Boot, deployed on K8s.", profile, "DevOps & Cloud").includes("Kubernetes"), "a jdOnly skill named by its alias was blocked");
});

test("ranking: the fill takes priority 1 before priority 2 before unranked, whatever the master order", () => {
  // Master order puts the unranked name first and P1 last, so only the tier can pick P1.
  const master = masterOf(group("Databases", ["Neo4j", "Redis", "MongoDB"]));
  // One seat (max 1), P1 MongoDB, P2 Redis.
  const profile: SkillProfile = { ...EMPTY, groups: [{ category: "Databases", core: [], min: 1, max: 1, order: 1 }], priority1: ["MongoDB"], priority2: ["Redis"] };
  // The one seat goes to P1.
  assert.deepEqual(shaped(master, "Backend engineer.", profile, "Databases"), ["MongoDB"]);
  // Without P1 in the master, P2 beats the unranked name ahead of it.
  assert.deepEqual(shaped(masterOf(group("Databases", ["Neo4j", "Redis"])), "Backend engineer.", profile, "Databases"), ["Redis"]);
  // Display follows the same tier when all three seat: P1, P2, then unranked.
  assert.deepEqual(shaped(master, "Backend engineer.", { ...profile, groups: [{ ...profile.groups[0]!, min: 3, max: 3 }] }, "Databases"), ["MongoDB", "Redis", "Neo4j"]);
});

test("ranking: the live profile prints BOTH Testing and Unit Testing (no longer twins: both are Keep)", () => {
  // A Testing group holding both names.
  const master = masterOf(group("Testing & Quality", ["Code review", "Testing", "Unit Testing"]));
  // Both on the page, on a JD that names neither.
  const printed = shaped(master, "Backend engineer.", SKILL_PROFILE, "Testing & Quality");
  // Both present.
  assert.ok(printed.includes("Testing") && printed.includes("Unit Testing"), `printed: ${printed.join(", ")}`);
});

test("ranking: the AI Keep that two lines cannot hold is trimmed from the end, never a JD-named one", () => {
  // The live AI Keep, all 11, in ranking order.
  const keep = SKILL_PROFILE.groups.find((g) => g.category === "AI")!.core;
  // A master holding exactly those.
  const master = masterOf(group("AI", keep));
  // A silent JD: the line limit trims some Keep (non-vacuity), and the last Keep is among them.
  const silent = shaped(master, "Backend engineer.", SKILL_PROFILE, "AI");
  // Some Keep did not fit.
  assert.ok(silent.length < keep.length, `all ${keep.length} AI Keep fit; the trim is not under test`);
  // The last Keep is one of the trimmed.
  assert.ok(!silent.includes(keep[keep.length - 1]!), `the last Keep printed on a silent JD: ${silent.join(", ")}`);
  // A JD naming that last Keep: it now prints, and first (JD weight leads the display).
  const named = shaped(master, `Build the ${keep[keep.length - 1]} for our agents.`, SKILL_PROFILE, "AI");
  // In, and leading.
  assert.equal(named[0], keep[keep.length - 1], `the JD-named Keep was trimmed or not first: ${named.join(", ")}`);
});
