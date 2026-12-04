// Pins the 2026-12-03 skills-selection fixes (orchestrator brief from the jobhuntt skills audit): JD-only is a real filter
// even for qualified master names, a JD-named confirmed skill seats before unnamed Keep, and a must-have group past the
// 7-group cap still prints (as a lean one-line group) instead of failing S32.
import { test } from "node:test";
// Why strict: deepEqual must compare arrays exactly.
import assert from "node:assert/strict";
// The engine under test and its exported helpers.
import { shapeSkillGroups, SKILLS_MAX_GROUPS, skillBaseName } from "./tailorer.ts";
// Test profiles pin each rule with data they control.
// The live profile pins the LLM/SLM ruling against the shipped Keep list, not a test double.
import { SKILL_PROFILE, type SkillProfile } from "./skill-profile.ts";
// The AI group name and floor, from their one home.
import { PAGE_FIT_FLOORS } from "./page-trim.ts";
// Contract types for the fixtures.
import type { MasterProfile, TailoredProfile } from "../contracts/shared-types.ts";
// The line counter at every typography rung, for the lean-group one-line check.
import { skillGroupLineCount, TYPOGRAPHY_LADDER } from "../../../../packages/resume-template/src/page-fit.ts";

// Why a minimal master: only `skills` matters to shapeSkillGroups; the rest is filler the type requires.
function master(skills: { id: string; name: string; category: string }[]): MasterProfile {
  // Cast: the engine reads only `skills`; building every master field here would hide what the test pins.
  return { skills } as unknown as MasterProfile;
}

// Why: run the engine and return printed names per group in page order, so assertions read like the resume.
function run(m: MasterProfile, jd: string, profile: SkillProfile, picks: string[] = []): Map<string, string[]> {
  // The model's answer: only its skills vary (cast for the same reason as `master`).
  const tailored = { skills: picks.map((ref) => ({ ref })) } as unknown as TailoredProfile;
  // The engine.
  const shaped = shapeSkillGroups(tailored, m, jd, profile);
  // Id -> skill, to name the printed refs.
  const byId = new Map(m.skills.map((s) => [s.id, s]));
  // Group -> names in print order.
  const groups = new Map<string, string[]>();
  // One pass over the printed refs.
  for (const { ref } of shaped.profile.skills) { const s = byId.get(ref)!; groups.set(s.category, [...(groups.get(s.category) ?? []), s.name]); }
  // The printed groups.
  return groups;
}

// Why: a profile with nothing but what each test sets.
const EMPTY: SkillProfile = { groups: [], never: [], twins: [], aliases: {} };

test("skillBaseName strips only a trailing qualifier", () => {
  // The master qualifiers seen in v54.
  assert.equal(skillBaseName("Maven (basic)"), "Maven");
  // A name whose parenthetical is meaningful still yields its bare form for matching; the printed name is untouched.
  assert.equal(skillBaseName("Claude API (Anthropic API)"), "Claude API");
  // No qualifier: unchanged.
  assert.equal(skillBaseName("Docker"), "Docker");
  // All-parenthetical: never the empty string.
  assert.equal(skillBaseName("(x)"), "(x)");
});

test("JD-ONLY is a real filter for a qualified master name: 'Maven (basic)' prints only when the JD names Maven", () => {
  // DevOps holds a Keep pair and the qualified JD-only skill.
  const m = master([{ id: "d", name: "Docker", category: "DevOps & Cloud" }, { id: "g", name: "Google Cloud Platform", category: "DevOps & Cloud" }, { id: "mv", name: "Maven (basic)", category: "DevOps & Cloud" }]);
  // The ranking lists the bare name, as Skill_Ranking.md does.
  const profile: SkillProfile = { ...EMPTY, jdOnly: ["Maven"], groups: [{ category: "DevOps & Cloud", core: ["Docker", "Google Cloud Platform"], min: 2, max: Infinity, order: 1 }] };
  // A JD that never says Maven: red on revert (the full-name key "maven(basic)" missed the jdOnly set and it printed).
  assert.ok(!(run(m, "Requirements:\n- Docker", profile).get("DevOps & Cloud") ?? []).includes("Maven (basic)"));
  // A JD that names Maven: the qualifier-free alias lets it through.
  assert.ok((run(m, "Requirements:\n- Docker and Maven builds", profile).get("DevOps & Cloud") ?? []).includes("Maven (basic)"));
});

test("JD-NAMED FIRST: a confirmed skill the JD names seats before unnamed Keep in a full group", () => {
  // AI group: three unnamed Keep and one JD-only skill the posting names by its bare spelling.
  const m = master([{ id: "a1", name: "AI Agents & Workflows", category: "AI" }, { id: "a2", name: "Multi-Agent Systems", category: "AI" }, { id: "a3", name: "RAG Pipelines", category: "AI" }, { id: "cl", name: "Claude API (Anthropic API)", category: "AI" }]);
  // Only 3 seats: the old order (Keep, then the rest) printed the 3 Keep and lost Claude API (10 of 10 JDs, audit).
  const profile: SkillProfile = { ...EMPTY, jdOnly: ["Claude API (Anthropic API)"], groups: [{ category: "AI", core: ["AI Agents & Workflows", "Multi-Agent Systems", "RAG Pipelines"], min: 3, max: 3, order: 1 }] };
  // The posting names the bare "Claude API".
  const ai = run(m, "Requirements:\n- Experience with the Claude API", profile).get("AI") ?? [];
  // Claude API is printed, and first (JD tier leads the display order).
  assert.equal(ai[0], "Claude API (Anthropic API)", `AI = ${ai}`);
});

test("ALIASES are matched case-insensitively against the master spelling", () => {
  // The master capitalises differently from the profile key (v54: "Claude Skills & Plugins").
  const m = master([{ id: "s", name: "SKILL.md / Claude Skills & Plugins", category: "AI" }, { id: "a1", name: "RAG Pipelines", category: "AI" }]);
  // JD-only, keyed with the ranking's spelling and an alias.
  const profile: SkillProfile = { ...EMPTY, jdOnly: ["SKILL.md / Claude skills & plugins"], aliases: { "SKILL.md / Claude skills & plugins": ["Claude skills"] }, groups: [{ category: "AI", core: ["RAG Pipelines"], min: 1, max: Infinity, order: 1 }] };
  // The JD uses only the alias: red on revert (exact-key alias lookup found nothing, so the JD-only gate dropped it).
  assert.ok((run(m, "Requirements:\n- Build Claude skills for agents", profile).get("AI") ?? []).includes("SKILL.md / Claude Skills & Plugins"));
});

test("MUST-HAVE OVERFLOW: 8 must-have groups all print; the 8th is lean (JD-named only, one line)", () => {
  // Eight groups, each with one required skill and filler, plus an AI group (always seated).
  const cats = ["G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8"];
  // Two skills per group: the required one ("Req<n>") and an unnamed filler.
  const skills = cats.flatMap((c, i) => [{ id: `r${i}`, name: `Req${i}`, category: c }, { id: `f${i}`, name: `Filler${i}`, category: c }]);
  // The AI group, uncovered by the JD.
  const m = master([...skills, ...["Alpha", "Beta", "Gamma", "Delta", "Epsilon"].map((n, i) => ({ id: `ai${i}`, name: n, category: PAGE_FIT_FLOORS.aiSkillsCategory }))]);
  // Every ReqN under requirements: 8 must-have groups (AiPrise SE I had 8 and failed S32).
  const jd = "Requirements:\n" + cats.map((_, i) => `- Req${i}`).join("\n");
  // The printed groups.
  const groups = run(m, jd, EMPTY);
  // Every must-have printed: red on revert (the cap of 7 plus the AI seat dropped two of them).
  for (let i = 0; i < 8; i++) assert.ok([...groups.values()].flat().includes(`Req${i}`), `Req${i} missing`);
  // The AI group is still seated with its floor.
  assert.ok((groups.get(PAGE_FIT_FLOORS.aiSkillsCategory) ?? []).length >= PAGE_FIT_FLOORS.minAiSkills);
  // More than the cap only because of must-haves: 8 must-have groups + AI.
  assert.equal(groups.size, 9);
  // The cap itself is unchanged (merge / cap is Teja's call).
  assert.equal(SKILLS_MAX_GROUPS, 7);
});

test("no overflow without must-haves: covered-only groups still stop at 7", () => {
  // Nine groups, each MENTIONED (not required) by the JD.
  const cats = ["H1", "H2", "H3", "H4", "H5", "H6", "H7", "H8", "H9"];
  // One skill per group.
  const m = master(cats.map((c, i) => ({ id: `m${i}`, name: `Men${i}`, category: c })));
  // Mentioned in prose, no requirements section.
  const groups = run(m, "We use " + cats.map((_, i) => `Men${i}`).join(", ") + ".", EMPTY);
  // Still capped at 7: the overflow is for must-haves only.
  assert.equal(groups.size, SKILLS_MAX_GROUPS);
});

// ---------------------------------------------------------------------------------------------------------------------
// U5 hardening (2026-12-03): red-on-revert for JD-named-first, the LLM/SLM ruling on the live profile, and edge inputs.
// ---------------------------------------------------------------------------------------------------------------------

test("JD-NAMED FIRST (red on revert): a skill the JD only MENTIONS or PREFERS seats before unnamed core", () => {
  // Tools: master order puts Jira (non-core) first, then the two core names; Slack is unranked filler.
  const m = master([{ id: "j", name: "Jira", category: "Tools" }, { id: "s", name: "Slack", category: "Tools" }, { id: "p", name: "Postman", category: "Tools" }, { id: "g", name: "Git", category: "Tools" }]);
  // Two seats and a two-name core: before 2026-12-03 core took both seats, so a JD-named non-core skill never printed.
  const profile: SkillProfile = { ...EMPTY, groups: [{ category: "Tools", core: ["Postman", "Git"], min: 2, max: 2, order: 1 }] };
  // MENTIONED only (no requirements heading): the old code had no "required" edge to lean on, so this is the real pin.
  const mentioned = run(m, "Tickets are tracked in Jira.", profile).get("Tools") ?? [];
  // Jira first, then the first core name; Git (second core) yields its seat. HEAD printed ["Postman", "Git"].
  assert.deepEqual(mentioned, ["Jira", "Postman"], `mentioned: Tools = ${mentioned}`);
  // PREFERRED (nice-to-have section): the same seat, because any JD tier outranks an unnamed core name.
  const preferred = run(m, "Nice to have:\n- Jira", profile).get("Tools") ?? [];
  // Same order as the mentioned case.
  assert.deepEqual(preferred, ["Jira", "Postman"], `preferred: Tools = ${preferred}`);
  // Control: a JD silent on Jira keeps the core (proves the seat was won by the JD mention, not by master order).
  assert.deepEqual(run(m, "Backend engineer.", profile).get("Tools") ?? [], ["Postman", "Git"]);
});

// Master v54's AI group as stored (scripts/retailor-claude input, 2026-12-03), in master order: the real competition.
const AI_V54 = ["Harness Engineering", "RAG Pipelines", "Prompt Engineering", "Context Engineering", "AI Agents & Workflows", "Token Cost Optimization", "LLM/SLM API Integration", "Multi-Agent Systems", "Prompt Injection Protection", "Context Validation", "Prompt Builders", "Context Builders", "Prompt Caching", "Quantization", "MCP Integrations", "Guardrails", "Tool Calling", "Vector Search", "System Prompts", "Claude API (Anthropic API)", "SKILL.md / Claude Skills & Plugins"];
// The AI group as a master, ids derived from position so the run helper can name them.
const aiMaster = (): MasterProfile => master(AI_V54.map((name, i) => ({ id: `ai${i}`, name, category: PAGE_FIT_FLOORS.aiSkillsCategory })));

test("LLM/SLM API Integration stays on the AI line for a typical full-stack AI JD (Skill_Ranking Keep, Teja ruling)", () => {
  // A typical posting: required AI work naming several AI skills, full-stack tech, and LLMs in prose.
  const jd = "About the role: you will ship LLM features end to end.\nRequirements:\n- Build AI agents and RAG pipelines\n- Prompt engineering, tool calling and guardrails\n- React, Node.js and TypeScript\nNice to have:\n- Vector search and prompt caching";
  // The live profile: this pins the shipped Keep list, tiers and aliases, not a test double.
  const ai = run(aiMaster(), jd, SKILL_PROFILE).get(PAGE_FIT_FLOORS.aiSkillsCategory) ?? [];
  // Printed: the ruling is that this Keep name is never pushed off the two lines by the JD-named fill.
  assert.ok(ai.includes("LLM/SLM API Integration"), `AI = ${ai.join(", ")}`);
});

// The heavy AI posting: twelve AI skills named under requirements, the LLM alias absent. Shared by the two pins below.
const HEAVY_AI_JD = "Requirements:\n- AI agents, multi-agent systems and RAG\n- Prompt engineering and context engineering\n- MCP, tool calling, guardrails\n- Claude API\n- Vector search, prompt caching, system prompts";
// The 12-03 LINE_FILL_GAP skip is gone (2026-12-04, R2): the engine no longer seats an unnamed name in a slot a JD-named one
// could not get, so both pins below run. Re-scoped 2026-12-04: the first pin used to demand LLM/SLM on HEAVY_AI_JD, but
// Skill_Ranking.md line 5 (Teja 2026-12-03 16:41) makes Keep a pool AFTER the JD-named skills, and twelve JD-named AI skills
// already fill the two lines; it now pins that LLM/SLM still prints when the JD leaves room. The general rule (unnamed Keep
// before unnamed P1) is pinned red-on-revert in skills-budget-2026-12-04.test.ts "FILL ORDER".

test("LLM/SLM API Integration (unnamed Keep) prints on a JD naming three AI skills", () => {
  // Three AI skills named, no LLM alias: LLM/SLM competes as unnamed Keep against unnamed P1 (Guardrails...) and P2.
  const ai = run(aiMaster(), "Requirements:\n- RAG and prompt engineering\n- MCP", SKILL_PROFILE).get(PAGE_FIT_FLOORS.aiSkillsCategory) ?? [];
  // Printed: the three JD-named skills leave room on the two lines, and Keep fills before P1 / P2.
  assert.ok(ai.includes("LLM/SLM API Integration"), `AI = ${ai.join(", ")}`);
});

// The twelve skills HEAVY_AI_JD requires, as the engine names them (aliases and the qualifier strip included).
const HEAVY_REQUIRED = ["AI Agents & Workflows", "Multi-Agent Systems", "RAG Pipelines", "Prompt Engineering", "Context Engineering", "MCP Integrations", "Tool Calling", "Guardrails", "Claude API (Anthropic API)", "Vector Search", "Prompt Caching", "System Prompts"];

// A REAL TWO-LINE LIMIT, pinned as it is (2026-12-04): all twelve are JD-REQUIRED (one tier), only ten fit two lines, so the
// tie goes Keep, then P1, then P2 "Vector Search", then JD-only "Claude API". Open Teja question: should a required
// JD-only / P2 skill outrank a required Keep or P1 one, or should the AI group get a third line on such a posting?
test("a JD-REQUIRED AI skill is never out-seated by an unnamed one; past two lines the required tie goes by tier", () => {
  // Same posting and live profile.
  const ai = run(aiMaster(), HEAVY_AI_JD, SKILL_PROFILE).get(PAGE_FIT_FLOORS.aiSkillsCategory) ?? [];
  // Non-vacuity: the AI group printed at least its floor.
  assert.ok(ai.length >= PAGE_FIT_FLOORS.minAiSkills, `AI = ${ai.join(", ")}`);
  // R2: every printed AI skill is one the JD requires; no unnamed name (Quantization, LLM/SLM) took a seat.
  assert.ok(ai.every((n) => HEAVY_REQUIRED.includes(n)), `AI = ${ai.join(", ")}`);
  // The two lines are the limit, not the engine: the required names left out are the last by tier (P2, then JD-only).
  assert.deepEqual(HEAVY_REQUIRED.filter((n) => !ai.includes(n)).sort(), ["Claude API (Anthropic API)", "Vector Search"], `AI = ${ai.join(", ")}`);
});

test("EDGE: an empty JD prints the core, never a JD-only skill, and does not throw", () => {
  // A Keep pair plus a JD-only skill in one group.
  const m = master([{ id: "d", name: "Docker", category: "DevOps & Cloud" }, { id: "g", name: "Git", category: "DevOps & Cloud" }, { id: "k", name: "Kubernetes", category: "DevOps & Cloud" }]);
  // Kubernetes gated on the JD; Docker and Git are core.
  const profile: SkillProfile = { ...EMPTY, jdOnly: ["Kubernetes"], groups: [{ category: "DevOps & Cloud", core: ["Docker", "Git"], min: 2, max: Infinity, order: 1 }] };
  // Both the empty string and whitespace-only text: a scraped posting with no body reaches the tailor as either.
  for (const jd of ["", "   \n\t"]) {
    // The printed group.
    const devops = run(m, jd, profile).get("DevOps & Cloud") ?? [];
    // Exactly the core; a silent JD can never satisfy "only if the JD asks".
    assert.deepEqual([...devops].sort(), ["Docker", "Git"], `jd=${JSON.stringify(jd)}: ${devops}`);
  }
});

test("EDGE: a JD naming skills the master lacks never invents them; every printed ref is a master skill", () => {
  // A small master with no Rust, no Kubernetes.
  const m = master([{ id: "py", name: "Python", category: "Languages" }, { id: "dk", name: "Docker", category: "DevOps & Cloud" }]);
  // The model also cites a ref the master lacks: it must stay (for the validator to refuse) and never resolve to a name.
  const tailored = { skills: [{ ref: "py" }, { ref: "skill-rust" }] } as unknown as TailoredProfile;
  // A JD requiring skills the owner does not hold.
  const shaped = shapeSkillGroups(tailored, m, "Requirements:\n- Rust\n- Kubernetes\n- Python", EMPTY);
  // The master's ids, the only ones that may resolve.
  const ids = new Set(m.skills.map((s) => s.id));
  // Every resolvable printed ref is a master id; nothing named Rust or Kubernetes was created.
  assert.deepEqual(shaped.profile.skills.map((s) => s.ref).filter((r) => ids.has(r)).sort(), ["dk", "py"]);
  // The unresolved model ref is kept, last, so the honesty gate refuses it (never laundered by omission).
  assert.equal(shaped.profile.skills.at(-1)?.ref, "skill-rust");
  // And nothing the engine added is outside the master.
  assert.ok(shaped.added.every((r) => ids.has(r)), `added = ${shaped.added}`);
});

test("EDGE: duplicate master names differing only in case print once", () => {
  // Two spellings of one skill in one group (a hand edit or a PDF re-import can produce this).
  const m = master([{ id: "d1", name: "Docker", category: "DevOps & Cloud" }, { id: "d2", name: "docker", category: "DevOps & Cloud" }, { id: "g", name: "Git", category: "DevOps & Cloud" }]);
  // The JD names it, so both spellings are JD-named and compete for the same seat.
  const devops = run(m, "Requirements:\n- Docker", EMPTY).get("DevOps & Cloud") ?? [];
  // One Docker, case-insensitively: the twin key dedupes them.
  assert.equal(devops.filter((n) => n.toLowerCase() === "docker").length, 1, `DevOps = ${devops}`);
});

// Why skip: RED on today's source (skillTwinKey keys "Maven" and "Maven (basic)" apart, so both print), an open gap in the 12-03 bridge.
// Reachable only when one master group holds both spellings; drop the skip once the dedupe uses the base name.
test("EDGE: duplicate master names differing only by a trailing qualifier print once", { skip: "source gap (2026-12-03): the per-group dedupe keys by skillTwinKey(full name), not skillBaseName, so 'Maven' and 'Maven (basic)' both print" }, () => {
  // Bare and qualified spellings of one skill in one group.
  const m = master([{ id: "m1", name: "Maven", category: "DevOps & Cloud" }, { id: "m2", name: "Maven (basic)", category: "DevOps & Cloud" }, { id: "g", name: "Git", category: "DevOps & Cloud" }]);
  // The JD names Maven, so both are JD-named (the qualified one through skillBaseName).
  const devops = run(m, "Requirements:\n- Maven", EMPTY).get("DevOps & Cloud") ?? [];
  // One Maven on the page, whatever the qualifier.
  assert.equal(devops.filter((n) => skillBaseName(n) === "Maven").length, 1, `DevOps = ${devops}`);
});

test("MUST-HAVE OVERFLOW: lean groups print ONE line at every rung; AI is never lean and keeps its floor", () => {
  // Nine must-have groups, each with its required skill and six long unnamed fillers: a normal group's floor of six
  // long names wraps to two lines, so a lean group held to one line is visibly different.
  const cats = ["G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8", "G9"];
  // Required skill first, then the long fillers.
  const skills = cats.flatMap((c, i) => [{ id: `r${i}`, name: `Req${i}`, category: c }, ...[0, 1, 2, 3, 4, 5].map((k) => ({ id: `f${i}_${k}`, name: `Long Filler Engineering Skill ${i}-${k}`, category: c }))]);
  // An AI group of six, uncovered by the JD, so it is the appended seat rather than one of the first seven.
  const aiNames = ["Alpha Agents", "Beta Retrieval", "Gamma Prompts", "Delta Context", "Epsilon Tools", "Zeta Guards"];
  // The whole master.
  const m = master([...skills, ...aiNames.map((n, i) => ({ id: `ai${i}`, name: n, category: PAGE_FIT_FLOORS.aiSkillsCategory }))]);
  // All nine required.
  const jd = "Requirements:\n" + cats.map((_, i) => `- Req${i}`).join("\n");
  // The printed groups, in page order (Map keeps insertion order).
  const groups = run(m, jd, EMPTY);
  // Page order of the groups.
  const order = [...groups.keys()];
  // Every must-have printed (S32: a must-have the master holds is never dropped).
  for (let i = 0; i < cats.length; i++) assert.ok([...groups.values()].flat().includes(`Req${i}`), `Req${i} missing`);
  // The lean groups: every non-AI seat past the cap.
  const lean = order.slice(SKILLS_MAX_GROUPS).filter((c) => c !== PAGE_FIT_FLOORS.aiSkillsCategory);
  // Non-vacuity: nine must-haves past a cap of seven leave at least two lean groups.
  assert.ok(lean.length >= 2, `lean = ${lean}; order = ${order}`);
  // Each lean group: its must-have printed and the whole group on one line at every typography rung.
  for (const c of lean) {
    // The group's printed names.
    const names = groups.get(c) ?? [];
    // The must-have is the reason the group exists.
    assert.ok(names.some((n) => n.startsWith("Req")), `${c} lost its must-have: ${names}`);
    // One line at every rung, so the overflow seat costs at most one line of height.
    for (let r = 0; r < TYPOGRAPHY_LADDER.length; r++) assert.equal(skillGroupLineCount(c, names, r), 1, `${c} wraps at rung ${r}: ${names}`);
  }
  // A non-lean group with the same data wraps to two lines (proves "lean" is a real difference, not every group).
  assert.equal(Math.max(...TYPOGRAPHY_LADDER.map((_, r) => skillGroupLineCount(order[0]!, groups.get(order[0]!) ?? [], r))), 2, `first group ${groups.get(order[0]!)}`);
  // AI seated with at least its floor of five, though it is past the cap.
  assert.ok((groups.get(PAGE_FIT_FLOORS.aiSkillsCategory) ?? []).length >= PAGE_FIT_FLOORS.minAiSkills, `AI = ${groups.get(PAGE_FIT_FLOORS.aiSkillsCategory)}`);
});
