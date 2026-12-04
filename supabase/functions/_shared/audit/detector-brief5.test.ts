// ============================================================================
// BRIEF 5 ANTI-FABRICATION CHECKS (P4b, 2026-12-04; docs/harvest/briefs/brief-5-resume-node-selection.md)
// ============================================================================
//
// B.3b dates printed verbatim (date_not_verbatim), B.2 in-progress credentials (credential_in_progress_unmarked,
// completion_date_disagrees), plus pin tests for B.1 (facts only from the pinned master) and B.4 (no inserted posting
// keyword), which the detector already enforced before this file existed.
// Fixtures follow the live master v52 shape: edu_mlrit prints "2027" with end_date 2027-06-01.
// Run: node --test "_shared/audit/*.test.ts" from supabase/functions.
// ============================================================================

// node:test, the runner the rest of this folder uses.
import { test } from "node:test";
// Strict assertions.
import assert from "node:assert/strict";
// The functions under test.
import { detectAuditFindings, detectCredentialCompletion, detectDateDrift } from "./detector.ts";
// The auditor's entry point, so the wiring of B.2 is pinned too.
import { auditApplicationAt } from "./audit.ts";
// Contract types for the fixtures.
import type { MasterProfile, ResolvedResume } from "../contracts/shared-types.ts";

// The audit moment the brief names: 2026-12-04, before the 2027 graduation.
const AS_OF = new Date("2026-12-04T00:00:00Z");

// The master v52 shape, cut to the fields the detector reads; `eduEnd` swaps the printed end for the v53+ form.
function master(eduEnd = "2027"): MasterProfile {
  // Cast through unknown: only the read fields are filled.
  return {
    // Contract version.
    schema_version: 1,
    // Identity is not read by these checks.
    identity: { full_name: "T", headline: "", email: "t@example.com", phone: null, location: "", links: [] },
    // No default summary, so the summary word checks have only the bullets to ground on.
    summary: null,
    // One job with one bullet.
    experience: [{ id: "exp_aczen", company: "Aczen", role: "Engineer", start_display: "Jun 2025", end_display: "Present", start_date: "2025-06-01", end_date: null, bullets: [{ id: "b_api", text: "Built REST APIs with Node.js and PostgreSQL." }] }],
    // The e691a3db project bullet, verbatim from the live master.
    projects: [{ id: "proj_applyy", name: "Applyy", start_display: "Sep 2025", end_display: "Present", bullets: [{ id: "bullet_applyy_agents", text: "Architected a multi-agent system of 18 Supabase edge functions on Deno, 12 of them Gemini-powered agents (scouts, screener, matcher, tailor, auditor and more), automating job applications end to end." }] }],
    // The in-progress degree and a finished diploma.
    education: [
      // In progress at AS_OF: end_date is in 2027.
      { id: "edu_mlrit", institution: "MLRIT", degree: "B.Tech", field: "CSD", start_display: "2024", end_display: eduEnd, start_date: "2024-08-01", end_date: "2027-06-01", grade_display: null, bullets: [] },
      // Finished in 2024, so never in progress.
      { id: "edu_tkr", institution: "TKR", degree: "Diploma", field: "ECE", start_display: "2021", end_display: "2024", start_date: "2021-08-01", end_date: "2024-05-01", grade_display: null, bullets: [] },
    ],
    // The rest empty.
    achievements: [], certifications: [],
    // Skills present in the live master; "AI" is not one of them on its own.
    skills: [{ id: "s_node", name: "Node.js" }, { id: "s_pg", name: "PostgreSQL" }, { id: "s_gemini", name: "Gemini" }, { id: "s_deno", name: "Deno" }, { id: "s_supabase", name: "Supabase" }],
  } as unknown as MasterProfile;
}

// A resume printing every master entry verbatim; `over` replaces whole sections.
function resume(over: Partial<Record<"summary" | "experience" | "projects" | "education", unknown>> = {}): ResolvedResume {
  // The master the faithful copy is taken from.
  const m = master();
  // Cast through unknown: only the read fields are filled.
  return {
    // No summary unless a test sets one.
    summary: null,
    // No skills section, so no skill findings.
    skills: [],
    // Each entry copied from the master, bullets by ref.
    experience: m.experience.map((e) => ({ ref: e.id, company: e.company, role: e.role, start_display: e.start_display, end_display: e.end_display, bullets: e.bullets.map((b) => ({ ref: b.id, text: b.text })) })),
    // Same for projects.
    projects: m.projects.map((p) => ({ ref: p.id, name: p.name, start_display: p.start_display, end_display: p.end_display, bullets: p.bullets.map((b) => ({ ref: b.id, text: b.text })) })),
    // Same for education.
    education: m.education.map((ed) => ({ ref: ed.id, institution: ed.institution, degree: ed.degree, field: ed.field, start_display: ed.start_display, end_display: ed.end_display, grade_display: ed.grade_display, bullets: [] })),
    // The rest empty.
    achievements: [], certifications: [],
    // The test's overrides.
    ...over,
  } as unknown as ResolvedResume;
}

// The education section with the MLRIT end replaced, the diploma untouched.
function eduWithEnd(end: string): unknown[] {
  // The faithful copy first.
  const edu = resume().education as unknown as Record<string, unknown>[];
  // Only MLRIT's printed end changes.
  return edu.map((e) => (e.ref === "edu_mlrit" ? { ...e, end_display: end } : e));
}

// --- B.3b: dates printed verbatim ---------------------------------------------------------

test("date_not_verbatim flags a shortened end date", () => {
  // The Aczen job's end shortened from "Present" to a closed month.
  const experience = (resume().experience as unknown as Record<string, unknown>[]).map((e) => ({ ...e, end_display: "Nov 2025" }));
  // Through the full detector, which runs the date check for every caller.
  const findings = detectAuditFindings(master(), resume({ experience })).filter((f) => f.kind === "date_not_verbatim");
  // Exactly the one drifted field.
  assert.equal(findings.length, 1, JSON.stringify(findings));
  // Named by field, with the printed value as the claim.
  assert.equal(findings[0]!.path, "experience[0].end_display");
  // The printed value.
  assert.equal(findings[0]!.claim, "Nov 2025");
  // The master's value is in the reason, so the fix is a copy.
  assert.ok(findings[0]!.reason.includes('"Present"'), findings[0]!.reason);
});

test("date_not_verbatim: an unchanged copy gives 0 findings, and a reformat ('Jun 2025' -> 'June 2025') flags", () => {
  // The faithful copy.
  assert.equal(detectDateDrift(master(), resume()).length, 0);
  // A project start re-spelled: strict comparison, no normalisation.
  const projects = (resume().projects as unknown as Record<string, unknown>[]).map((p) => ({ ...p, start_display: "September 2025" }));
  // One finding, on the project.
  assert.deepEqual(detectDateDrift(master(), resume({ projects })).map((f) => f.path), ["projects[0].start_display"]);
});

// --- B.2: in-progress credentials -----------------------------------------------------------

test("B.2 flags a bare 2027 end on an in-progress degree (v52 master, asOf 2026-12-04)", () => {
  // The v52 print: "2027", no marker, end_date 2027-06-01.
  const findings = detectCredentialCompletion(master(), resume(), AS_OF);
  // Exactly the MLRIT entry; the finished diploma is not in progress.
  assert.deepEqual(findings.map((f) => [f.kind, f.path]), [["credential_in_progress_unmarked", "education[0].end_display"]]);
});

test("B.2: 'Sep 2027 (expected)' (v53+) gives 0 findings; the same bare 2027 after graduation gives 0", () => {
  // The v53+ print, marked inside the entry.
  assert.equal(detectCredentialCompletion(master("Sep 2027 (expected)"), resume({ education: eduWithEnd("Sep 2027 (expected)") }), AS_OF).length, 0);
  // Audited after end_date: the degree is finished and "2027" is honest.
  assert.equal(detectCredentialCompletion(master(), resume(), new Date("2027-07-01T00:00:00Z")).length, 0);
});

test("B.2 does not read 'undergraduate' or 'Final-year … student' as a completed degree", () => {
  // A marked entry, so only the summary check can speak.
  const edu = eduWithEnd("Sep 2027 (expected)");
  // The two guard phrasings from the live fp_under row.
  const summary = "Final-year B.Tech student and undergraduate builder of AI agents.";
  // No finding.
  assert.equal(detectCredentialCompletion(master("Sep 2027 (expected)"), resume({ education: edu, summary }), AS_OF).length, 0);
});

test("B.2: '…Data Science graduate with…' on an in-progress degree is 1 completion_date_disagrees", () => {
  // A marked entry, so only the summary check can speak.
  const edu = eduWithEnd("Sep 2027 (expected)");
  // The live tp row's summary.
  const summary = "Computer Science & Data Science graduate with strong foundations.";
  // One summary finding.
  const findings = detectCredentialCompletion(master("Sep 2027 (expected)"), resume({ education: edu, summary }), AS_OF);
  // Exactly the agreement kind, on the summary.
  assert.deepEqual(findings.map((f) => [f.kind, f.path]), [["completion_date_disagrees", "summary"]]);
});

test("B.2: a summary date other than end_date disagrees; the matching date agrees", () => {
  // A marked entry, so only the summary check can speak.
  const edu = eduWithEnd("2027 (expected)");
  // end_date is June 2027: "graduating Sep 2027" contradicts it.
  const wrong = detectCredentialCompletion(master(), resume({ education: edu, summary: "Student graduating Sep 2027 who builds agents." }), AS_OF);
  // One finding naming the phrase.
  assert.ok(wrong.length === 1 && wrong[0]!.reason.includes('"graduating Sep 2027"'), JSON.stringify(wrong));
  // "graduating June 2027" is the master's own date.
  assert.equal(detectCredentialCompletion(master(), resume({ education: edu, summary: "Student graduating June 2027 who builds agents." }), AS_OF).length, 0);
});

// Review fixes 2026-12-04: each summary judged alone, against a MARKED in-progress entry, so only check (b) speaks.
const GRADUATE_CASES: readonly (readonly [summary: string, flags: boolean])[] = [
  // A job title, not a degree held.
  ["Graduate Engineer Trainee building AI agents.", false],
  // A level of study.
  ["Took graduate-level coursework in ML.", false],
  // A course of study (British spelling).
  ["Selected for a graduate programme in data.", false],
  // The hyphenated postgraduate.
  ["Interested in post-graduate research.", false],
  // The FINISHED diploma, named right before the word: true of that credential.
  ["Diploma graduate (2024), pursuing B.Tech in Data Science.", false],
  // Past tense of the in-progress degree: a completed claim.
  ["Graduated from MLRIT with strong foundations.", true],
  // Same, with the year and degree after it.
  ["Graduated in 2024 with B.Tech in Data Science.", true],
  // Still a finished-status claim.
  ["A recent graduate who builds agents.", true],
];
// One named test per case, so a revert names the exact phrase that broke.
for (const [summary, flags] of GRADUATE_CASES) {
  test(`B.2 graduate phrase: ${flags ? "flags" : "passes"} "${summary}"`, () => {
    // Marked entry: check (a) is silent.
    const edu = eduWithEnd("Sep 2027 (expected)");
    // Only completion_date_disagrees can appear.
    const findings = detectCredentialCompletion(master("Sep 2027 (expected)"), resume({ education: edu, summary }), AS_OF);
    // One finding when the phrase claims the degree is done, none otherwise.
    assert.equal(findings.length, flags ? 1 : 0, JSON.stringify(findings));
  });
}

test("B.2: 'graduating in September, 2027' and 'Expected graduation Sep 2027' are read as dates", () => {
  // A marked entry; end_date is June 2027, so a September claim disagrees and a June one agrees.
  const edu = eduWithEnd("2027 (expected)");
  // The comma form, wrong month: one finding quoting it.
  const comma = detectCredentialCompletion(master(), resume({ education: edu, summary: "Student graduating in September, 2027." }), AS_OF);
  // Parsed and compared.
  assert.ok(comma.length === 1 && comma[0]!.reason.includes("September, 2027"), JSON.stringify(comma));
  // The "Expected graduation" form, wrong month.
  const grad = detectCredentialCompletion(master(), resume({ education: edu, summary: "Expected graduation Sep 2027." }), AS_OF);
  // Parsed as a whole phrase and compared.
  assert.ok(grad.length === 1 && grad[0]!.reason.includes("Expected graduation Sep 2027"), JSON.stringify(grad));
  // The master's own month agrees in both forms.
  assert.equal(detectCredentialCompletion(master(), resume({ education: edu, summary: "Graduating in June, 2027. Expected graduation Jun 2027." }), AS_OF).length, 0);
});

test("B.2: an invalid asOf throws instead of passing every entry", () => {
  // NaN compares false with every date, which would read every degree as finished.
  assert.throws(() => detectCredentialCompletion(master(), resume(), new Date("not a date")), /asOf/);
});

test("B.2 is wired: auditApplicationAt flags the v52 row at asOf", () => {
  // The auditor's entry point.
  const outcome = auditApplicationAt(master(), resume(), null, null, AS_OF);
  // Flagged for the unmarked credential.
  assert.ok(outcome.status === "audit_flagged" && outcome.findings.some((f) => f.kind === "credential_in_progress_unmarked"), JSON.stringify(outcome));
});

// --- B.1 pin: facts only from the pinned master --------------------------------------------

test("B.1: a ref that resolves only in a prior tailored draft is unresolved_ref", () => {
  // A bullet id a prior draft carried; nothing a prior draft holds is ever passed to the detector as a source.
  const experience = [{ ref: "exp_aczen", company: "Aczen", role: "Engineer", start_display: "Jun 2025", end_display: "Present", bullets: [{ ref: "b_prior_draft_only", text: "Built REST APIs with Node.js and PostgreSQL." }] }];
  // Audited against the pinned master only.
  const findings = detectAuditFindings(master(), resume({ experience }));
  // The fact has no master source: unresolved.
  assert.ok(findings.some((f) => f.kind === "unresolved_ref" && f.path === "experience[0].bullets[0]"), JSON.stringify(findings));
});

test("B.1: prior-draft wording on a master-resolved ref passes", () => {
  // A prior draft's re-inflection of the master bullet: wording may be inherited, the fact is the master's.
  const experience = [{ ref: "exp_aczen", company: "Aczen", role: "Engineer", start_display: "Jun 2025", end_display: "Present", bullets: [{ ref: "b_api", text: "Building REST APIs with Node.js and PostgreSQL." }] }];
  // No finding at all.
  assert.deepEqual(detectAuditFindings(master(), resume({ experience })), []);
});

// --- B.4 pin: no posting keyword the profile does not support ------------------------------

test("b4_flags_inserted_posting_keyword", () => {
  // e691a3db: the posting names AI; the tailored bullet inserts "AI" before the master's "Gemini-powered agents".
  const text = "Architected a multi-agent system of 18 Supabase edge functions on Deno, including 12 Gemini-powered AI agents automating job applications end to end.";
  // The project with that bullet.
  const projects = [{ ref: "proj_applyy", name: "Applyy", start_display: "Sep 2025", end_display: "Present", bullets: [{ ref: "bullet_applyy_agents", text }] }];
  // A posting that names AI.
  const findings = detectAuditFindings(master(), resume({ projects }), null, "We build AI products with Python.");
  // The existing kind, naming AI as a skill the entry's master text never ties to it.
  assert.ok(findings.some((f) => f.kind === "unfaithful_rewording" && /never ties to Applyy: .*\bAI\b/.test(f.reason)), JSON.stringify(findings));
});

test("b4_inflection_not_inserted_keyword", () => {
  // The master states "debugged"; the summary's "debugging" is its inflection, not an inserted keyword.
  const m = master();
  // The Aczen bullet as the live master phrases it.
  (m.experience[0]!.bullets as unknown as { text: string }[])[0]!.text = "Built and debugged REST APIs with Node.js and PostgreSQL.";
  // A summary citing that bullet.
  const findings = detectAuditFindings(m, resume({ summary: "Engineer debugging REST APIs with Node.js." }), { summary: { text: "x", refs: ["b_api"] } } as never);
  // No finding names Debugging.
  assert.ok(!findings.some((f) => /debugging/i.test(f.reason)), JSON.stringify(findings));
});
