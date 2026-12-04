// S32 (rejection post-mortem 2026-11-23, item 1): the tailor DROPPED JD must-have skills that ARE in the master.
// Cisco 5707448c (tailored 11-13, master v49): skills_dropped held React, PostgreSQL, Node.js, FastAPI, and React was
// absent from the submitted resume although "Minimum Qualifications" requires ReactJS. ElevenLabs 10e737c4 (tailored
// 11-09, master v29): dropped Python, JS, TS, React, Node, FastAPI, Postgres, Supabase, REST while the floor added
// JUnit / Testing / Code review. Teja's rule: a JD must-have the master holds is NEVER dropped; fill ranks by JD
// relevance. These pin it on fixtures cut from those two live rows (JD text trimmed, master v29's real skill names).

// The test runner the whole functions suite uses.
import { test } from "node:test";
// Strict asserts, so a deepEqual cannot pass on loose equality.
import assert from "node:assert/strict";
// The engine under test, its group-count cap (real seat competition) and its per-group floor (the line-bound case).
import { shapeSkillGroups, skillBaseName, SKILLS_MAX_GROUPS, SKILLS_PER_GROUP_MIN, SKILLS_TOTAL_MAX } from "./tailorer.ts";
// The renderer's line model, so the line-bound case measures what the engine fills against.
import { skillGroupLineCount, TYPOGRAPHY_LADDER } from "../../../../packages/resume-template/src/page-fit.ts";
// The extractor, for the vocabulary half of the bug (a must-have the extractor cannot see has weight 0).
import { classifyJd, extractJdKeywords, jdTierOf } from "./jd-keywords.ts";
// The live profile (its aliases, for the engine-equivalent JD match) and the type for controlled ones.
import { SKILL_PROFILE, type SkillProfile } from "./skill-profile.ts";
// The engine's input types.
import type { MasterProfile, TailoredProfile } from "../contracts/shared-types.ts";

// Builds one category's master skills from real v29 names; the id is derived so a test can name a skill by its name.
const group = (category: string, names: readonly string[]) => names.map((name) => ({ id: `s:${name}`, name, category }));

// MASTER v29 SKILLS (live master_profiles row, version 29, 2026-11-09): every category and name, in master order,
// because the bug is seat competition between groups and a trimmed master would hide it.
const V29_SKILLS = [
  // The AI group (17 in v29).
  ...group("AI", ["LLM Applications", "RAG Pipelines", "Prompt Engineering", "Context Engineering", "AI Agents & Workflows", "Tool Calling & Guardrails", "LLM/SLM API Integration", "Vector Search", "Multi-Agent Systems", "Prompt Injection Protection", "Context Validation", "Prompt Builders", "Context Builders", "Prompt Caching", "Token Cost Optimization", "Quantization", "MCP Integrations"]),
  // Languages.
  ...group("Languages", ["Python", "SQL", "JavaScript", "TypeScript", "C", "Python Scripting", "HTML", "CSS", "Java"]),
  // Frameworks: React.js is the Cisco must-have.
  ...group("Frameworks", ["FastAPI", "Node.js", "React.js", "LangChain", "Flask"]),
  // Databases.
  ...group("Databases", ["PostgreSQL", "pgvector", "Redis", "MySQL", "DBMS", "Supabase", "MongoDB"]),
  // DevOps & Cloud.
  ...group("DevOps & Cloud", ["Docker", "Google Cloud Platform", "AWS", "Microsoft Azure", "CI/CD & GitHub Actions", "Monitoring"]),
  // Testing & Quality: the group the ElevenLabs floor filled with JUnit / Testing / Code review.
  ...group("Testing & Quality", ["Code review", "JUnit", "pytest", "Testing", "Debugging & Troubleshooting", "Integration Testing", "Unit Testing", "Playwright Testing"]),
  // Machine Learning.
  ...group("Machine Learning", ["Ensemble Learning", "XGBoost", "Gradient Boosting", "LightGBM", "Feature Engineering", "SHAP", "Scikit-learn", "Machine learning"]),
  // Data Science.
  ...group("Data Science", ["Pandas", "NumPy", "Matplotlib", "Seaborn", "Power BI", "R", "Tableau", "Excel", "Jupyter", "EDA", "Data Visualization", "SQL Analytics", "TensorFlow", "Data Cleaning", "Kaggle", "Google Colab"]),
  // Backend Engineering.
  ...group("Backend Engineering", ["REST APIs", "Rate Limiting", "Idempotency", "Caching", "Technical Documentation", "Agile", "Observability"]),
  // CS Fundamentals.
  ...group("CS Fundamentals", ["System Design (LLD/HLD)", "OOP", "DSA", "Operating Systems", "Computer Networks"]),
  // Tools.
  ...group("Tools", ["Postman", "Swagger/OpenAPI", "Git", "GitHub", "Cursor", "Claude Code", "VS Code", "Jira", "Slack", "Process Automation"]),
];

// Only the skills section is read by the engine; the rest is empty but well-typed.
const MASTER_V29 = { skills: V29_SKILLS, experience: [], projects: [], education: [], achievements: [], certifications: [] } as unknown as MasterProfile;

// A tailoring whose skills are the given master names (the model's picks); every other section empty.
const picks = (names: readonly string[]): TailoredProfile => ({ skills: names.map((n) => ({ ref: `s:${n}` })) } as unknown as TailoredProfile);

// The printed skill names, from the shaped refs.
const namesOf = (refs: readonly { readonly ref: string }[]): string[] => refs.map(({ ref }) => ref.slice(2));

// CISCO (jobs f114fb85, app 5707448c): the posting's own section headings and lines, verbatim, boilerplate cut.
const CISCO_JD = [
  // The responsibilities section (a non-requirements heading: its prose is "mentioned").
  "Your Impact",
  // Verbatim responsibility lines.
  "Build, develop, and maintain high-performance Java backend services and intuitive, adaptable ReactJS front-end interfaces to simplify complex industrial and network management workflows.",
  // Same.
  "Leverage modern AI development and code generation tools (e.g., GitHub Copilot, Cursor, Claude) in daily engineering workflows to accelerate feature delivery, automate unit testing, and elevate code quality.",
  // Same.
  "Champion clean code standards, comprehensive unit testing, and peer code reviews in an agile environment.",
  // The must-have heading.
  "Minimum Qualifications (Must-Have Skills):",
  // Java + Spring Boot.
  "Development experience in Java, with practical expertise in Spring Boot and application servers like JBoss",
  // THE MUST-HAVE THE TAILOR DROPPED: written "ReactJS", no dot.
  "Proficiency in building modern, adaptable user interfaces using ReactJS (or Angular).",
  // PostgreSQL + Docker.
  "Experience with relational databases (Oracle and PostgreSQL), including query optimization, along with developing and deploying on-premises software solutions using Docker container environments.",
  // Networking.
  "Understanding of Network Management Systems (NMS), network protocols, or experience working on enterprise networking/router products.",
  // AI tools.
  "AI Tool Awareness: Active familiarity with AI coding assistants and code generation tools (e.g., GitHub Copilot, Cursor, LLMs) to support and optimize development tasks.",
  // The optional heading.
  "Preferred Qualifications (Optional Skills):",
  // Python.
  "Scripting and automation experience in Python for tooling, test harnesses, or data processing.",
  // Cloud-native.
  "Familiarity with Cloud-Native technologies and architectures (e.g., microservices, Kubernetes, REST APIs).",
].join("\n");

// The Cisco model picks, from the live row's stored tailor_refs (the master-v29 subset of them).
const CISCO_PICKS = ["Python", "Java", "SQL", "JavaScript", "TypeScript", "C", "Python Scripting", "Docker", "Google Cloud Platform", "AWS", "CI/CD & GitHub Actions", "Code review", "Unit Testing", "JUnit", "pytest", "Testing", "Debugging & Troubleshooting", "REST APIs", "Agile", "Rate Limiting", "Idempotency", "Caching", "Observability", "GitHub", "Cursor", "Postman", "Swagger/OpenAPI", "Git", "Claude Code", "VS Code", "AI Agents & Workflows", "LLM/SLM API Integration", "RAG Pipelines", "Prompt Engineering"];

// ELEVENLABS (jobs 96d8bd5d, app 10e737c4): the product blurb that names testing and the requirements, verbatim.
const ELEVENLABS_JD = [
  // Company prose before any heading ("mentioned").
  "ElevenAgents enables businesses to deliver seamless and intelligent customer experiences, with the integrations, testing, monitoring, and reliability necessary to deploy voice and chat agents at scale.",
  // The requirements heading.
  "Requirements",
  // "end-to-end" here is about shipping a product, not about end-to-end TESTS.
  "Has built and shipped a product end-to-end without anyone handing them a spec, ideally as a founder or one of the first engineers.",
  // Full-stack.
  "Strong full-stack product engineer (frontend- or backend-leaning is fine) who can build a pipeline, an agent tool and the UI",
  // LLMs + agents.
  "Builds with LLMs and agents pragmatically: tools, retrieval and evals, not model research.",
  // Users.
  "Talks to users without being asked, and can say what they'd build first and why.",
].join("\n");

// The ElevenLabs model picks: the live row's stored tailor_refs (master v29) plus what skills_dropped says it picked.
const ELEVENLABS_PICKS = ["Docker", "Google Cloud Platform", "AWS", "CI/CD & GitHub Actions", "Testing", "Code review", "JUnit", "Playwright Testing", "LLM Applications", "RAG Pipelines", "Prompt Engineering", "AI Agents & Workflows", "Python", "JavaScript", "TypeScript", "FastAPI", "Node.js", "React.js", "PostgreSQL", "Supabase", "REST APIs"];

// Fixture guard: the master really has more seatable groups than seats, or no test below proves anything about seats.
test("S32 fixture: master v29 has more skill groups than SKILLS_MAX_GROUPS", () => {
  // 11 categories against 7 seats.
  assert.ok(new Set(V29_SKILLS.map((s) => s.category)).size > SKILLS_MAX_GROUPS);
});

// ROOT CAUSE 1 (vocabulary): "ReactJS" was not React, so the must-have had JD weight 0 and its group no seat.
test("S32 Cisco: the extractor reads \"ReactJS\" as React, at the required tier", () => {
  // The term is extracted at all.
  assert.ok(extractJdKeywords(CISCO_JD).includes("React"), `React missing from ${JSON.stringify(extractJdKeywords(CISCO_JD))}`);
  // And the master's own spelling credits it at the must-have tier (the engine ranks by the master spelling).
  assert.equal(jdTierOf(["React.js"], classifyJd(CISCO_JD)), "required");
});

// THE LIVE SYMPTOM: React.js missing from the Cisco resume.
test("S32 Cisco: React.js (a JD must-have in the master) is kept in the skills", () => {
  // The live engine on the live fixture.
  const shaped = shapeSkillGroups(picks(CISCO_PICKS), MASTER_V29, CISCO_JD);
  // React.js is printed.
  assert.ok(namesOf(shaped.profile.skills).includes("React.js"), `React.js dropped; printed: ${JSON.stringify(namesOf(shaped.profile.skills))}`);
});

// Every must-have the master holds, not only React: Java, PostgreSQL, Docker too.
test("S32 Cisco: every JD-required skill the master holds is kept", () => {
  // The posting, classified the way the engine classifies it.
  const jd = classifyJd(CISCO_JD);
  // The master skills the posting requires, by the master spelling.
  const required = V29_SKILLS.filter((s) => jdTierOf([s.name], jd) === "required").map((s) => s.name);
  // Guard: the fixture really requires several (React.js among them), or the loop below is vacuous.
  assert.ok(required.includes("React.js") && required.length >= 4, `fixture requires too little: ${JSON.stringify(required)}`);
  // The printed names.
  const printed = namesOf(shapeSkillGroups(picks(CISCO_PICKS), MASTER_V29, CISCO_JD).profile.skills);
  // None of them is missing.
  assert.deepEqual(required.filter((n) => !printed.includes(n)), []);
});

// ROOT CAUSE 2 (vocabulary): "shipped a product end-to-end" credited Testing as a MUST-HAVE, which seated the
// Testing & Quality group (JUnit, Code review) ahead of the stack a full-stack role needs.
test("S32 ElevenLabs: \"shipped a product end-to-end\" is not a Testing requirement", () => {
  // Testing is not a must-have of this posting.
  assert.notEqual(jdTierOf(["Testing"], classifyJd(ELEVENLABS_JD)), "required");
});

// End-to-end TESTS still count (the pattern was right to want them).
test("S32: \"end-to-end tests\" still credits Testing", () => {
  // The concrete test kind.
  assert.ok(extractJdKeywords("You will write end-to-end tests with Playwright.").includes("Testing"));
});

// THE LIVE SYMPTOM: a full-stack resume with no language or frontend framework.
// A GUARD, not a red-on-revert test: since the 11-21 skill profile (per-group core) these four ship even on the pre-S32
// engine (measured 2026-11-24 on HEAD 810d80a6). It stays so a later profile or seat change cannot drop them again.
test("S32 ElevenLabs: Python, TypeScript, React.js and Node.js are kept on a full-stack resume", () => {
  // The live engine on the live fixture.
  const printed = namesOf(shapeSkillGroups(picks(ELEVENLABS_PICKS), MASTER_V29, ELEVENLABS_JD).profile.skills);
  // The core of a full-stack resume the post-mortem names: still printed.
  for (const name of ["Python", "React.js", "Node.js"]) assert.ok(printed.includes(name), `${name} dropped; printed: ${JSON.stringify(printed)}`);
  // TypeScript is unnamed by this JD and priority 1, so it may lose to Keep (Teja 2026-12-03 16:41 / Skill_Ranking.md line 5:
  // JD-named, then Keep, then P1); it may be missing ONLY because the 35-skill budget is spent.
  assert.ok(printed.includes("TypeScript") || printed.length === SKILLS_TOTAL_MAX, `TypeScript dropped below the cap: ${printed.length}`);
});

// WHAT THE "end-to-end" MISREAD STILL DOES TODAY: Testing as a must-have puts Testing & Quality (JUnit, Code review) at the
// TOP of the skills section, the first thing a reader of a full-stack resume sees (pre-S32 engine, measured 2026-11-24).
test("S32 ElevenLabs: Testing & Quality does not lead the skills section of a full-stack resume", () => {
  // The live engine on the live fixture.
  const shaped = shapeSkillGroups(picks(ELEVENLABS_PICKS), MASTER_V29, ELEVENLABS_JD);
  // Groups in page order, from the printed refs.
  const groups = [...new Set(shaped.profile.skills.map(({ ref }) => V29_SKILLS.find((s) => s.id === ref)!.category))];
  // Guard re-pinned 2026-12-04 (Teja 2026-12-03 16:41 / Skill_Ranking.md line 5): the 35-skill budget drops the lowest-
  // ranked groups that hold no JD-named skill, so Testing & Quality may go; when it does, the JD names none of its skills.
  const jd = classifyJd(ELEVENLABS_JD);
  // Named the way the engine's tierOf names it (non-AI group): the master name, its qualifier-free form, its profile aliases.
  const namedByJd = (name: string): boolean => jdTierOf([name, skillBaseName(name), ...Object.entries(SKILL_PROFILE.aliases).filter(([k]) => k.toLowerCase() === name.toLowerCase()).flatMap(([, v]) => v)], jd) !== null;
  // Whether any Testing & Quality master skill is JD-named; a JD-named group may never be the one dropped.
  const testingNamed = V29_SKILLS.filter((s) => s.category === "Testing & Quality").some((s) => namedByJd(s.name));
  // Seated, or dropped with no JD-named skill.
  assert.ok(groups.includes("Testing & Quality") || !testingNamed, `a JD-named Testing group was dropped: ${JSON.stringify(groups)}`);
  // Not the first group: nothing in the requirements asks for tests.
  assert.notEqual(groups[0], "Testing & Quality", `Testing & Quality leads: ${JSON.stringify(groups)}`);
});

// FLOOR FILL BY RELEVANCE: when a seat must go, the JD-required group keeps it and the floor-only group loses it.
test("S32 Cisco: a JUnit-style filler group loses its seat before a group holding a JD must-have", () => {
  // The seated groups, in page order.
  const shaped = shapeSkillGroups(picks(CISCO_PICKS), MASTER_V29, CISCO_JD);
  // Group per printed skill.
  const groups = [...new Set(shaped.profile.skills.map(({ ref }) => V29_SKILLS.find((s) => s.id === ref)!.category))];
  // Frameworks (React.js, required) is seated.
  assert.ok(groups.includes("Frameworks"), `Frameworks not seated: ${JSON.stringify(groups)}`);
  // And it sits ahead of Testing & Quality, which the posting only mentions (or which lost its seat entirely).
  const testing = groups.indexOf("Testing & Quality");
  // Absent (-1) passes; present must be after Frameworks.
  assert.ok(testing === -1 || testing > groups.indexOf("Frameworks"), `Testing & Quality outranks Frameworks: ${JSON.stringify(groups)}`);
});

// IN-GROUP: a required skill outside the core keeps its seat when the group is full (the least relevant core goes).
test("S32: a JD-required non-core skill beats a non-required core skill for the last seat in its group", () => {
  // One group of four, three of them core; the group shows at most 3.
  const master = { skills: group("Tools", ["Git", "GitHub", "Postman", "Jira"]), experience: [], projects: [], education: [], achievements: [], certifications: [] } as unknown as MasterProfile;
  // A profile that pins the rule with data the test controls: core Git, GitHub, Postman; max 3.
  const profile: SkillProfile = { groups: [{ category: "Tools", core: ["Git", "GitHub", "Postman"], min: 1, max: 3, order: 1 }], never: [], twins: [], aliases: {} };
  // Jira is a must-have; Postman (core) is never named.
  const printed = namesOf(shapeSkillGroups(picks([]), master, "Requirements\nExperience with Jira and Git is required.", profile).profile.skills);
  // Jira is kept.
  assert.ok(printed.includes("Jira"), `required Jira dropped; printed: ${JSON.stringify(printed)}`);
  // And the group still respects its size.
  assert.equal(printed.length, 3);
});

// GROUP SEATS: one must-have outranks several mentions. Coverage alone (required 3 < four mentions x 1) put a mentioned-only
// group first, and the AI group's guaranteed seat then took the LAST seat: a group holding a must-have.
test("S32: a group holding a JD must-have keeps its seat over a group the posting only mentions, AI seat included", () => {
  // Six groups with one must-have skill each (coverage 3), one group with four mentioned skills (coverage 4), and an AI
  // group the posting never names: 8 seatable groups, 7 seats, and the AI group's seat is guaranteed.
  const skills = [
    // The six must-have groups; made-up names match only as literal words, so the posting controls every tier.
    ...[1, 2, 3, 4, 5, 6].flatMap((i) => group(`Req group ${i}`, [`Reqskill${i}`])),
    // The mentioned-only group.
    ...group("Mentioned group", ["Menskill1", "Menskill2", "Menskill3", "Menskill4"]),
    // The AI group (PAGE_FIT_FLOORS.aiSkillsCategory), five skills the posting never names.
    ...group("AI", ["Aiskill1", "Aiskill2", "Aiskill3", "Aiskill4", "Aiskill5"]),
  ];
  // Only the skills section matters.
  const master = { skills, experience: [], projects: [], education: [], achievements: [], certifications: [] } as unknown as MasterProfile;
  // Prose before any heading (mentioned), then the requirements.
  const jd = "We use Menskill1, Menskill2, Menskill3 and Menskill4.\nRequirements\nReqskill1, Reqskill2, Reqskill3, Reqskill4, Reqskill5 and Reqskill6.";
  // No profile rows, so core / order / never cannot decide anything: only JD tiers and the AI seat do.
  const profile: SkillProfile = { groups: [], never: [], twins: [], aliases: {} };
  // The printed names.
  const printed = namesOf(shapeSkillGroups(picks([]), master, jd, profile).profile.skills);
  // Every must-have is printed.
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((i) => `Reqskill${i}`).filter((n) => !printed.includes(n)), [], `printed: ${JSON.stringify(printed)}`);
  // And the AI group still has its seat (its ruling is untouched).
  assert.ok(printed.includes("Aiskill1"), `AI group lost its seat: ${JSON.stringify(printed)}`);
});

// ORCH DECISION (2026-11-23), re-pinned for the 2026-11-24 line-fill (Teja 14:55: "min 6, then fill the line"; the cap
// of 10 is gone): more must-haves in ONE group than its line holds. The line holds (never a wrap the floor did not need);
// must-haves fill the group first; the core name the posting never names only takes room no must-have fits into.
test("S32: when one group's must-haves exceed its line, the line holds and no must-have loses room to a non-must-have", () => {
  // Twelve must-have names, long enough that the twelve cannot share the floor's line (checked below), plus one core name.
  const required = Array.from({ length: 12 }, (_, i) => `Requiredtool${i + 1}`);
  // One group: the core name first in master order, then the must-haves.
  const master = { skills: group("Tools", ["Corex", ...required]), experience: [], projects: [], education: [], achievements: [], certifications: [] } as unknown as MasterProfile;
  // The core comes from a profile the test controls; no row max, so only the line can stop the fill.
  const profile: SkillProfile = { groups: [{ category: "Tools", core: ["Corex"], min: 1, max: Number.POSITIVE_INFINITY, order: 1 }], never: [], twins: [], aliases: {} };
  // All twelve under the requirements heading; Corex never named.
  const printed = namesOf(shapeSkillGroups(picks([]), master, `Requirements
${required.join(", ")}.`, profile).profile.skills);
  // The most lines the group prints on at any rung (the renderer's own model).
  const lines = (names: readonly string[]): number => Math.max(...TYPOGRAPHY_LADDER.map((_, i) => skillGroupLineCount("Tools", names, i)));
  // Non-vacuity: the twelve do not fit the line the floor's six sit on, so the line is what binds.
  assert.ok(lines(required) > lines(required.slice(0, SKILLS_PER_GROUP_MIN)), "the twelve fit one line; the line is not under test");
  // Some must-haves are left out: the line held.
  assert.ok(printed.length < required.length && printed.length >= SKILLS_PER_GROUP_MIN, `printed: ${JSON.stringify(printed)}`);
  // Never a line the floor did not need.
  assert.equal(lines(printed), lines(required.slice(0, SKILLS_PER_GROUP_MIN)), `printed: ${JSON.stringify(printed)}`);
  // The must-haves seated come first, in posting order.
  assert.deepEqual(printed.filter((n) => required.includes(n)), required.slice(0, printed.filter((n) => required.includes(n)).length));
  // No unseated must-have would fit: a non-must-have (Corex) may only fill room too short for any of them.
  const seatedRequired = printed.filter((n) => required.includes(n));
  // Each unseated must-have, added to the seated must-haves, would take a new line.
  assert.ok(required.filter((n) => !printed.includes(n)).every((n) => lines([...seatedRequired, n]) > lines(required.slice(0, SKILLS_PER_GROUP_MIN))), `a must-have lost room: ${JSON.stringify(printed)}`);
});
