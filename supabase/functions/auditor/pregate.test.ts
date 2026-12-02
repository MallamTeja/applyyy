// Leak 1 (2026-11-05): no agent re-judged a row once it passed the matcher, so a row that
// passed under an older gate reached Teja's approval queue after the gate learned to drop it.
// Cohere 4d0680ee ("Middle East") passed before the work-auth gate had a region table and was
// APPROVED on 11-05. The auditor is the last agent before a human, so it re-runs the matcher's
// pre-gate (firstPreGateDrop) over every `tailored` row it audits. These tests pin that seam
// with the real rows' shapes and Teja's live config (SELECTed 2026-11-05 13:2x IST).
import { describe, test } from "node:test";
// Strict deep equality, so a changed verdict shape fails here.
import assert from "node:assert/strict";
// The verdict the auditor calls (its config loader is tested in _shared/pregate-config-loader.test.ts).
import { auditorAlreadyAppliedDrop, auditorAppliedKeys, auditorContentRulesDrop, auditorPreGateDrop, type AuditorJobEmbed } from "./pregate.ts";
// The screener's key builder, so the history set below is built exactly as the auditor's caller builds it.
import { atsJobKeyOf } from "../_shared/filter/cascade.ts";
// The two shapes the content-rules fixtures are cast to.
import type { MasterProfile, ResolvedResume } from "../_shared/contracts/shared-types.ts";
// The preference shape, so the fixture is checked against the real type.
import type { PreGatePreferences } from "../matcher/tech-pregate.ts";

// Teja's live search_preferences (a subset of the 55 titles; the gates read the lists as given)
// and the enabled experience_ceiling (max_years 1).
const TEJA_LIVE: PreGatePreferences = {
  // Titles from the live row, including the two these jobs hit.
  titles: ["Software Engineer", "Forward Deployed", "Intern", "Developer"],
  // Live keywords.
  keywords: ["Node.js", "React", "TypeScript", "Python", "REST APIs"],
  // Live exclusions, the ones relevant to these titles.
  excludedKeywords: ["Senior", "Lead", "Staff", "Manager"],
  // Live work-auth list.
  workAuthorizedCountries: ["India", "Nepal", "Bhutan"],
  // Live remote policy.
  remoteLocationPolicy: "unlocked_or_authorized",
  // Live ceiling.
  experienceMaxYears: 1,
};

// Cohere 4d0680ee as stored: the JD names the region the role is open to.
const COHERE: AuditorJobEmbed = {
  // Live title.
  title: "Forward Deployed Engineer, Agentic Platform",
  // The sentence the trace quoted, inside JD-like text.
  description_raw: "Own customer deployments.\n\nWe are open to candidates currently based in the Middle East or who are open to travelling or relocating.",
  // Live location.
  location_raw: "Middle East",
  // Null on every live row.
  min_experience_years: null,
  // Found by the Ashby scout, not pasted.
  discovered_via: ["ashby"],
};

describe("auditorPreGateDrop", () => {
  test("Cohere (Middle East) is dropped for work authorisation", () => {
    // The live row's shape.
    const drop = auditorPreGateDrop(COHERE, TEJA_LIVE);
    // A drop, with the work-auth gate's code.
    assert.equal(drop?.code.startsWith("work_auth"), true, JSON.stringify(drop));
  });

  test("Scale AI's San Francisco internship is dropped for work authorisation", () => {
    // Scale 461f9f6b as stored.
    const drop = auditorPreGateDrop({ title: "Software Engineering Intern (Summer 2027)", description_raw: "Build data infrastructure.", location_raw: "San Francisco, CA", min_experience_years: null, discovered_via: ["greenhouse"] }, TEJA_LIVE);
    // Same gate, same family of code.
    assert.equal(drop?.code.startsWith("work_auth"), true, JSON.stringify(drop));
  });

  test("Chime's 'Remote, USA' is dropped: the remote is locked to a country Teja is not authorised in", () => {
    // Chime 0ebae14d as stored.
    const drop = auditorPreGateDrop({ title: "Software Engineer, AI Enablement", description_raw: "Internal AI platforms.", location_raw: "Remote, USA", min_experience_years: null, discovered_via: ["greenhouse"] }, TEJA_LIVE);
    // Dropped by the work-auth gate.
    assert.equal(drop?.code.startsWith("work_auth"), true, JSON.stringify(drop));
  });

  test("a role in India passes the gate", () => {
    // The kind of row the queue should keep.
    const drop = auditorPreGateDrop({ title: "Software Engineer", description_raw: "Join our Bengaluru team.", location_raw: "Bengaluru, India", min_experience_years: null, discovered_via: ["greenhouse"] }, TEJA_LIVE);
    // No objection.
    assert.equal(drop, null);
  });

  test("a human-picked (pasted) job is never re-gated, even the Cohere shape", () => {
    // Teja chose it by hand; the gates are for agent-found rows (isHumanPicked).
    const drop = auditorPreGateDrop({ ...COHERE, discovered_via: ["ashby", "manual"] }, TEJA_LIVE);
    // Kept.
    assert.equal(drop, null);
  });

  test("a missing job embed is refused, never read as 'no objection'", () => {
    // Fail closed (CLAUDE.md §6): no job means the gate cannot judge, not that it passed.
    assert.throws(() => auditorPreGateDrop(null, TEJA_LIVE), /no job embed/);
  });
});


// Content rules (Teja, 2026-11-08): live rows reached the approval queue with 3 projects. The auditor now
// runs the tailor's checkContentRules against the PINNED master before any human sees the row.
// Only the five sections the gate counts are built; the cast is the narrowest way to a typed fixture.
type Entry = { ref: string; bullets: { ref: string; text: string }[] };
// A master node with n bullets, in the master's id/text shape.
const masterNode = (id: string, n: number) => ({ id, bullets: Array.from({ length: n }, (_, i) => ({ id: `${id}_b${i}`, text: `${id} bullet ${i}` })) });
// A resolved entry printing n bullets of that node.
const resumeEntry = (ref: string, n: number): Entry => ({ ref, bullets: Array.from({ length: n }, (_, i) => ({ ref: `${ref}_b${i}`, text: `${ref} bullet ${i}` })) });

// A master with 3 projects of 4 bullets, the Aczen entry, 3 certifications, 2 achievements, 2 educations.
const MASTER = {
  // Three projects: the case where the cap of 2 binds.
  projects: [masterNode("proj_a", 4), masterNode("proj_b", 4), masterNode("proj_c", 4)],
  // The floor-named experience.
  experience: [masterNode("exp_aczen", 4)],
  // 3 certifications: below the floor of 5 (2026-11-09), so min(5, 3) = 3 binds; a short master still passes.
  certifications: [masterNode("cert_a", 0), masterNode("cert_b", 0), masterNode("cert_c", 0)],
  // 2 achievements: ALL of them are required since 2026-11-09, which here is both.
  achievements: [masterNode("ach_a", 1), masterNode("ach_b", 1)],
  // Both educations.
  education: [masterNode("edu_a", 0), masterNode("edu_b", 0)],
  // A summary to print, so "every tailored resume prints a summary" (2026-11-08 16:06 IST) binds here too.
  summary: { id: "summary_master", text: "Engineer." },
  // No skills: the AI skills floor (2026-11-10, T13) is min(5, 0) = 0 here, so it cannot break this fixture's verdicts.
  skills: [],
} as unknown as MasterProfile;

// A resume meeting every rule against MASTER.
const COMPLIANT = {
  // Exactly 2 projects, 4 bullets each.
  projects: [resumeEntry("proj_a", 4), resumeEntry("proj_b", 4)],
  // Aczen at its floor.
  experience: [resumeEntry("exp_aczen", 4)],
  // 3 certifications.
  certifications: [resumeEntry("cert_a", 0), resumeEntry("cert_b", 0), resumeEntry("cert_c", 0)],
  // 2 achievements.
  achievements: [resumeEntry("ach_a", 1), resumeEntry("ach_b", 1)],
  // 2 educations.
  education: [resumeEntry("edu_a", 0), resumeEntry("edu_b", 0)],
  // The summary prints: text, and its section in the order.
  summary: "Engineer.",
  // Every section the resume prints, summary first.
  section_order: ["summary", "experience", "projects", "education", "achievements", "certifications"],
  // A real resolved resume always carries a skills array; the AI floor (2026-11-10) reads it.
  skills: [],
} as unknown as ResolvedResume;

describe("auditorContentRulesDrop", () => {
  test("auditor never passes a resume with 3 projects to a human", () => {
    // The live leak: every project the master holds, one over the cap.
    const resume = { ...COMPLIANT, projects: [resumeEntry("proj_a", 4), resumeEntry("proj_b", 4), resumeEntry("proj_c", 4)] } as unknown as ResolvedResume;
    // The verdict index.ts acts on.
    const drop = auditorContentRulesDrop(resume, MASTER);
    // A drop, with the content-rules code, naming the projects rule.
    assert.equal(drop?.code, "content_rules", JSON.stringify(drop));
    // The detail the human reads names the broken rule.
    assert.match(drop!.reason, /projects: 3, at most 2/);
  });

  test("a compliant resume is not dropped by the content rules", () => {
    // Every floor met, the cap respected.
    assert.equal(auditorContentRulesDrop(COMPLIANT, MASTER), null);
  });

  test("2026-11-09 ruling: a resume missing one master achievement, or under 5 certifications, is dropped by name", () => {
    // A bigger master: 6 certifications and 3 achievements, so both new floors bind (5, and all 3).
    const big = { ...MASTER, certifications: ["a", "b", "c", "d", "e", "f"].map((x) => masterNode(`cert_${x}`, 0)), achievements: [masterNode("ach_a", 1), masterNode("ach_b", 1), masterNode("ach_c", 1)] } as unknown as MasterProfile;
    // The old floors' resume: 4 certifications and 2 of the 3 achievements.
    const old = { ...COMPLIANT, certifications: ["a", "b", "c", "d"].map((x) => resumeEntry(`cert_${x}`, 0)) } as unknown as ResolvedResume;
    // The verdict index.ts acts on.
    const drop = auditorContentRulesDrop(old, big);
    // Dropped under the content-rules code.
    assert.equal(drop?.code, "content_rules", JSON.stringify(drop));
    // Both new floors named, so the human sees which rule held.
    assert.match(drop!.reason, /certifications: 4, needs 5/);
    // Every achievement the master holds.
    assert.match(drop!.reason, /achievements: 2, needs 3/);
  });

  test("a missing resume or master is refused, never read as compliant", () => {
    // Fail closed (CLAUDE.md section 6): no resume to judge.
    assert.throws(() => auditorContentRulesDrop(null, MASTER), /no resolved resume/);
    // No master: every floor would read 0.
    assert.throws(() => auditorContentRulesDrop(COMPLIANT, null), /no pinned master/);
    // A section missing from the stored resume is damaged data, not "zero, fine".
    assert.throws(() => auditorContentRulesDrop({ ...COMPLIANT, certifications: undefined } as unknown as ResolvedResume, MASTER), /resume.certifications is not an array/);
    // A master missing its skills (2026-11-10, T13): named, never a bare TypeError from the AI skills floor.
    assert.throws(() => auditorContentRulesDrop(COMPLIANT, { ...MASTER, skills: undefined } as unknown as MasterProfile), /master.skills is not an array/);
  });
});

// W2 (2026-11-20): the same-ATS-posting check re-run at the auditor. Canonical 111d1ff4 is a retitled copy of the
// applied 8e9d58ce (greenhouse 5150422, live 2026-11-18); it was inserted before the original was applied, so the
// screener's insert-time check never saw it.
describe("auditorAlreadyAppliedDrop", () => {
  // The history set as the caller builds it from applicationHistory(): the applied Canonical posting.
  const APPLIED = new Set([atsJobKeyOf("greenhouse", "5150422")!]);
  // The retitled copy as the auditor's embed carries it.
  const RETITLED: AuditorJobEmbed = { title: "Web Engineer - JS, TS, Flutter", description_raw: "Build web apps.", location_raw: "Home based - Worldwide", min_experience_years: null, discovered_via: ["greenhouse"], ats_provider: "greenhouse", ats_job_id: "5150422" };

  test("W2: a retitled copy of an applied job is blocked by the auditor (already_applied)", () => {
    // Same provider and id as an applied row, different title and location.
    const drop = auditorAlreadyAppliedDrop(RETITLED, APPLIED);
    // Blocked under the screener's own code.
    assert.equal(drop?.code, "already_applied");
  });

  test("W2: another ATS id, another provider, a missing id and a pasted job all pass", () => {
    // A different posting at the same board.
    assert.equal(auditorAlreadyAppliedDrop({ ...RETITLED, ats_job_id: "9999999" }, APPLIED), null);
    // Same id on another board is another posting.
    assert.equal(auditorAlreadyAppliedDrop({ ...RETITLED, ats_provider: "lever" }, APPLIED), null);
    // No id: no key, never a degenerate match.
    assert.equal(auditorAlreadyAppliedDrop({ ...RETITLED, ats_job_id: null }, APPLIED), null);
    // Teja pasted it: his choice.
    assert.equal(auditorAlreadyAppliedDrop({ ...RETITLED, discovered_via: ["manual"] }, APPLIED), null);
  });

  test("W2: a null job embed throws instead of passing", () => {
    // A per-row failure, never a silent pass (CLAUDE.md section 6).
    assert.throws(() => auditorAlreadyAppliedDrop(null, APPLIED));
  });
});

// PENDING R ON THE AUDITOR PATH (2026-11-21): the auditor embed carries the three Ashby JSON paths BOARD_HINT_SELECT
// picks out, and the re-gate must read them, or a "remote US only" Ashby row reaches Teja through this last gate.
describe("auditorPreGateDrop reads the Ashby hint columns (pending R)", () => {
  // Ramp 644d66ae as the auditor embed carries it: bare "Remote", workplaceType Remote, HQ country United States.
  const RAMP: AuditorJobEmbed = { title: "Software Engineer", description_raw: "Build React and TypeScript products.", location_raw: "Remote", min_experience_years: null, discovered_via: ["ashby"], ats_provider: "ashby", ashby_secondary: null, ashby_workplace: "Remote", ashby_country: "United States" };
  // One Ashby secondaryLocations entry in its stored shape.
  const secondary = (location: string, country: string) => ({ location, address: { postalAddress: { addressCountry: country } } });

  test("R: Ramp's bare-Remote Ashby row with addressCountry United States is dropped as work_auth", () => {
    // The HQ lock applies through the select aliases.
    const drop = auditorPreGateDrop(RAMP, TEJA_LIVE);
    // Dropped under the work-auth code.
    assert.equal(drop?.code, "work_auth");
    // With the marker a veto greps for, so the group can be undone as one.
    assert.match(drop?.reason ?? "", /^ashby_remote_hq_country:/);
  });

  test("R: Quora-shaped secondary locations US and Canada drop; one in India keeps", () => {
    // Quora's free text names no place; its places live only in secondaryLocations.
    const QUORA: AuditorJobEmbed = { ...RAMP, location_raw: "Remote - Multiple Locations", ashby_secondary: [secondary("Remote", "United States"), secondary("Remote", "Canada")] };
    // Dropped: every named place is foreign.
    assert.equal(auditorPreGateDrop(QUORA, TEJA_LIVE)?.code, "work_auth");
    // An India place keeps it.
    assert.equal(auditorPreGateDrop({ ...QUORA, ashby_secondary: [secondary("Bengaluru", "India")] }, TEJA_LIVE), null);
  });

  test("R: an unknown or malformed country keeps the row (Teja 11-05), and a non-Ashby row ignores the aliases", () => {
    // No country: an unknown location passes.
    assert.equal(auditorPreGateDrop({ ...RAMP, ashby_country: null }, TEJA_LIVE), null);
    // A mis-shaped payload value is not an answer (CLAUDE.md section 6).
    assert.equal(auditorPreGateDrop({ ...RAMP, ashby_country: { country: "US" } }, TEJA_LIVE), null);
    // Another board's columns are never read as Ashby's.
    assert.equal(auditorPreGateDrop({ ...RAMP, ats_provider: "greenhouse" }, TEJA_LIVE), null);
  });
});

// W2: the history set the auditor builds from the screener's own applicationHistory() read.
describe("auditorAppliedKeys", () => {
  test("W2: keys are built from every history row with a provider and an id", () => {
    // Two keyed rows (one committed, one queued) and one id-less row.
    const result = auditorAppliedKeys({ error: null, rows: [{ ats_provider: "greenhouse", ats_job_id: "5150422", committed: true }, { ats_provider: "lever", ats_job_id: "abc", committed: false }, { ats_provider: "greenhouse", ats_job_id: null, committed: true }] }, "committed_and_queued");
    // Read.
    assert.equal(result.ok, true);
    // Exactly the two keyed rows, built as the screener builds them.
    assert.deepEqual(result.ok ? [...result.keys].sort() : null, [atsJobKeyOf("greenhouse", "5150422"), atsJobKeyOf("lever", "abc")].sort());
  });

  test("W2 regate: committed_only leaves queued rows out, so a queue row can never match its own history entry", () => {
    // The same three rows: the queued lever row is the queue row itself as the history read returns it.
    const result = auditorAppliedKeys({ error: null, rows: [{ ats_provider: "greenhouse", ats_job_id: "5150422", committed: true }, { ats_provider: "lever", ats_job_id: "abc", committed: false }] }, "committed_only");
    // Only the committed posting is a key.
    assert.deepEqual(result.ok ? [...result.keys] : null, [atsJobKeyOf("greenhouse", "5150422")]);
  });

  test("W2: a failed or rowless history read is a refusal, never an empty set that passes every row", () => {
    // The query errored.
    assert.equal(auditorAppliedKeys({ error: "timeout", rows: null }, "committed_and_queued").ok, false);
    // No error but no rows either: malformed, not "no history".
    assert.equal(auditorAppliedKeys({ error: null, rows: null }, "committed_only").ok, false);
  });
});

// The wiring in index.ts (Deno.serve cannot be imported under node, so it is read as source, as the matcher's test does).
describe("auditor index wiring (pending R + W2)", () => {
  test("R + W2: both queue selects carry ats_job_id and the Ashby hint paths; the main run reads history and calls the check", async () => {
    // node:fs, imported here so the module stays importable elsewhere.
    const { readFileSync } = await import("node:fs");
    // index.ts beside this file, independent of the cwd.
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    // Both embeds (regate_queue and the main run) end with the job id, the S20 salary columns and the hint fragment.
    assert.equal(source.match(/jobs\(title, description_raw, location_raw, min_experience_years, discovered_via, ats_job_id, salary_min, salary_max, salary_currency, \$\{BOARD_HINT_SELECT\}\)/g)?.length, 2);
    // History is read through the screener's own query.
    assert.match(source, /supabaseScreenQueries\(db as unknown as \{ from\(table: string\): unknown \}, new Date\(\)\)\.applicationHistory\(\)/);
    // Each tailored row is checked against it.
    assert.match(source, /auditorAlreadyAppliedDrop\(row\.jobs as unknown as AuditorJobEmbed \| null, appliedKeys\)/);
  });

  test("W2 regate: regate_queue reads committed-only history, refuses an unread one, and stamps the verdict's own code", async () => {
    // node:fs, imported here so the module stays importable elsewhere.
    const { readFileSync } = await import("node:fs");
    // index.ts beside this file, independent of the cwd.
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    // The regate branch alone: from its mode check to its own response.
    const regate = source.slice(source.indexOf(`searchParams.get("mode") === "regate_queue"`), source.indexOf(`mode: "regate_queue"`));
    // The branch was found (a missing marker would slice to an empty or wrong string).
    assert.ok(regate.length > 0, "regate_queue branch not found in index.ts");
    // History is scoped to committed rows, so a queue row cannot match itself.
    assert.match(regate, /auditorAppliedKeys\([^;]*"committed_only"\)/);
    // An unread history stops the sweep.
    assert.match(regate, /failRun\(503, "history_unreadable"/);
    // The stamp writes the code the verdict carries, never a fixed work_auth.
    assert.match(regate, /update\(\{ drop_reason: code \}\)/);
    // The event detail carries the same code.
    assert.match(regate, /p_detail: \{ reason: code, stage: "auditor_queue_regate"/);
  });
});
