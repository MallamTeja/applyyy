// ============================================================================
// SUMMARY FALSE POSITIVES (r7), 2026-11-24
// ============================================================================
//
// Two honest summary words flagged on live awaiting_approval rows (master v52):
//   - 389233df, S34 prose grounding: "development" against master "Developed". stemToken had no
//     -ment step, so the noun never met its verb. Fix: drop "ment" when >= 5 letters remain.
//   - cc6e2229, P1 #7a skill-term check: "Debugging" against a master bullet that says "debugged".
//     That check matched exact tokens only. Fix: a one-word term also grounds by stemToken.
// Bullet tags are NOT part of the P1 #7a corpus: a tag would vouch for tech its bullet never states.
// The inventions these checks exist for must still flag (must_stay_flagged, re-measured 19:52 IST).
// Run: node --test "_shared/audit/*.test.ts" from supabase/functions.
// ============================================================================

// node:test, the runner the rest of this folder uses.
import { test } from "node:test";
// Strict assertions, so a wrong word list fails on deep equality.
import assert from "node:assert/strict";
// The auditor entry point and the shared stemmer under test.
import { detectAuditFindings, stemToken } from "./detector.ts";
// Contract types for the minimal fixtures below.
import type { AuditFinding, MasterProfile, ResolvedResume, TailoredProfile } from "../contracts/shared-types.ts";

// Live row 389233df's grounding bullet (paraphrased): holds "Developed", the master form of "development".
const BACKEND = "Developed REST APIs and backend services with FastAPI and PostgreSQL.";
// Live row cc6e2229's bullet (paraphrased): holds "debugged", the master form of "Debugging".
const DOCS = "Documented REST endpoints and debugged API and database issues.";

// A trimmed master with the two bullets; `tags` lets a test prove a tag alone never vouches; `extra` adds tagless bullets.
function master(docsTags: string[] = ["api-docs", "debugging"], extra: string[] = []): MasterProfile {
  // Cast through unknown: only the fields the detector reads are filled.
  return {
    // Contract version.
    schema_version: 1,
    // Identity is not read by the detector.
    identity: { full_name: "T", headline: "", email: "t@example.com", phone: null, location: "", links: [] },
    // A default summary with none of the words under test, so only the bullets can ground them.
    summary: { id: "summary_main", text: "Computer Science undergraduate with industry experience as an AI Engineer Intern." },
    // No variants: an unpicked variant must never vouch anyway.
    summary_variants: [],
    // One internship holding both bullets.
    experience: [{ id: "exp_aczen", company: "Aczen Technologies", role: "AI Engineer Intern", start_display: "Mar 2026", end_display: "Present", bullets: [{ id: "b_backend", text: BACKEND, tags: ["backend"] }, { id: "b_docs", text: DOCS, tags: docsTags }, ...extra.map((text, i) => ({ id: `b_extra_${i}`, text, tags: [] }))] }],
    // The rest empty.
    projects: [], education: [], achievements: [], certifications: [],
    // Skill names ground words too; deliberately no Debugging, no Kubernetes, no "software".
    skills: ["Python", "FastAPI", "PostgreSQL", "REST APIs"].map((name, i) => ({ id: `skill_${i}`, name, category: "x" })),
  } as unknown as MasterProfile;
}

// A resume that is only a summary: every finding then comes from the summary checks.
function resume(summary: string): ResolvedResume {
  // Cast through unknown: only the fields the detector reads are filled.
  return { summary, skills: [], experience: [], projects: [], education: [], achievements: [], certifications: [] } as unknown as ResolvedResume;
}

// The raw tailor refs for that summary, citing both bullets so the ref checks stay quiet.
function refs(text: string): TailoredProfile {
  // Cast through unknown: the minimal shape the detector reads.
  return {
    // Contract version.
    schema_version: 1,
    // The summary cites both bullets.
    summary: { text, refs: ["b_backend", "b_docs"] },
    // Default headline.
    summary_variant: null,
    // The rest empty.
    experience: [], projects: [], education: [], achievements: [], certifications: [], skills: [],
  } as unknown as TailoredProfile;
}

// Every finding for a summary-only resume.
function audit(text: string, docsTags?: string[], extra?: string[]): readonly AuditFinding[] {
  // The real entry point, so both summary checks run as they do live.
  return detectAuditFindings(master(docsTags, extra), resume(text), refs(text));
}

// The words the S34 prose grounding names for `text`; [] when it raises no finding.
function summaryWords(text: string): string[] {
  // Matched by the reason prefix the S34 check writes.
  const f = audit(text).find((x) => x.reason.startsWith("Summary contains ungrounded term")) as (AuditFinding & { words?: string[] }) | undefined;
  // No finding means nothing ungrounded.
  return f?.words ?? [];
}

// The P1 #7a finding's reason for `text`, or undefined when it does not fire.
function skillTermReason(text: string, docsTags?: string[], extra?: string[]): string | undefined {
  // Matched by the reason prefix the P1 #7a check writes.
  return audit(text, docsTags, extra).find((x) => x.reason.startsWith("Summary names skill(s)"))?.reason;
}

// --- Fix 1: the -ment step ------------------------------------------------------------------

// Live row 389233df: the live sentence flagged ["robust", "development"]; only "robust" is an invention.
test("-ment: summary 'development' grounds against master 'Developed'", () => {
  // The live summary (paraphrased; "pipelines" swapped for the fixture bullet's "services"), through the real S34 path.
  assert.deepEqual(summaryWords("AI engineering intern who built robust Python backend development services."), ["robust"]);
});

// The step runs after -ed, so a verb that itself ends in -ment still meets its past tense.
test("-ment keeps implement/implemented and experiment/experimented meeting", () => {
  // Each base beside its past form.
  for (const [base, past] of [["implement", "implemented"], ["experiment", "experimented"], ["develop", "development"], ["deploy", "deployment"]]) {
    // Same stem, or one form stops grounding the other.
    assert.equal(stemToken(base), stemToken(past), `${base} vs ${past}`);
  }
});

// The 5-letter floor: a short base is a different word, not a derivation.
test("-ment floor: 'document' stays whole", () => {
  // "docu" is not a word; the floor keeps the token intact.
  assert.equal(stemToken("document"), "document");
  // And its past still meets it through the -ed step.
  assert.equal(stemToken("documented"), "document");
});

// --- Fix 2: P1 #7a accepts a stem match ---------------------------------------------------

// Live row cc6e2229: "Debugging" flagged though the master bullet says "debugged".
test("P1 #7a: summary 'Debugging' is not flagged when a master bullet says 'debugged'", () => {
  // Tags dropped, so the pass comes from the bullet TEXT, never a tag.
  assert.equal(skillTermReason("Intern with debugging experience who built REST endpoints.", []), undefined);
});

// The control: a skill term no master text states is still an invention.
test("P1 #7a stays strict: a summary skill term with no stem in the master is still flagged", () => {
  // A tag saying "kubernetes" must not vouch: the bullet text never states it.
  const reason = skillTermReason("Intern with Kubernetes experience who built REST endpoints.", ["kubernetes"]);
  // Still flagged, by name.
  assert.match(reason ?? "", /Kubernetes/);
});

// --- the inventions still flag ------------------------------------------------------------

// must_stay_flagged from the 2026-11-24 fixture (31 live rows), plus the r5 guard words, inlined.
test("must_stay_flagged: software, robust, leveraging, rigorous, strong, capabilities, solutions, practices, programming, responsive, web, advanced, support, enrichment, pytorch, researcher still flag", () => {
  // Each word alone in an otherwise grounded sentence, so one cannot hide behind another's finding.
  for (const word of ["software", "robust", "leveraging", "rigorous", "strong", "capabilities", "solutions", "practices", "programming", "responsive", "web", "advanced", "support", "enrichment", "pytorch", "researcher"]) {
    // Grounded frame around the word under test.
    assert.deepEqual(summaryWords(`AI Engineer Intern who developed ${word} REST APIs with FastAPI.`), [word], word);
  }
});

// --- r7 edge cases (U2 writer, 2026-12-03) --------------------------------------------------

// The floor counts the letters LEFT after "ment": 2-4 keep the word whole, 5+ strip it.
test("-ment floor table: cement, moment, payment, comment, document stay whole; management, alignment strip", () => {
  // Bases of 2, 2, 3, 3 and 4 letters: none is a derivation, so each token must come back unchanged.
  for (const word of ["cement", "moment", "payment", "comment", "document"]) assert.equal(stemToken(word), word, word);
  // Base of 6 ("manage"): stripped, then the final-e step, landing where "managed" lands.
  assert.equal(stemToken("management"), stemToken("managed"));
  // Base of exactly 5 ("align"): the smallest base the floor strips, so it must meet "aligned".
  assert.equal(stemToken("alignment"), stemToken("aligned"));
});

// The -s, -ed and -ment steps compose; a short word must not be unlocked by a suffix in front of "ment".
test("-ment composes with plurals and -ed without unlocking short words", () => {
  // Plural first, then -ment: "deployments" must still meet "deployed".
  assert.equal(stemToken("deployments"), stemToken("deployed"));
  // A 4-letter base stays whole as a plural too, so "documents" never shrinks to "docu".
  assert.equal(stemToken("documents"), "document");
  // -ed leaves "comment"; the 3-letter base keeps it whole, so it never becomes "com".
  assert.equal(stemToken("commented"), "comment");
});

/* Known ceiling, pinned so a change is a conscious one: the stemmer is morphological, not semantic. "government" (the
   state) meets "governed" (a verb), "statement" meets "stated". Prose-grounding only (S34); no vocabulary tech term ends
   in -ment, so the P1 #7a skill check is not reached by it. Goes red if the floor or step order changes. */
test("-ment ceiling (pinned): government/governed and statement/stated share a stem", () => {
  // Same stem: a summary "government" grounds on a master "governed". Accepted, not endorsed: see the block above.
  assert.equal(stemToken("government"), stemToken("governed"));
  // Same stem through the final-e step.
  assert.equal(stemToken("statement"), stemToken("stated"));
});

// The live false positive in capitals: case must not decide grounding.
test("S34: uppercase 'DEVELOPMENT' grounds on master 'Developed' like the lowercase form", () => {
  // Tokenizing lowercases first, so only the invented "robust" may be named.
  assert.deepEqual(summaryWords("AI engineering intern who built ROBUST Python backend DEVELOPMENT services."), ["robust"]);
});

// Degenerate summaries must not crash either check or invent a word.
test("empty and punctuation-only summaries raise no S34 or P1 #7a finding", () => {
  // Nothing to tokenize and no vocabulary hit, for both inputs.
  for (const text of ["", " ,.;:!?-- ... "]) {
    // No ungrounded words.
    assert.deepEqual(summaryWords(text), [], JSON.stringify(text));
    // No skill-term finding.
    assert.equal(skillTermReason(text), undefined, JSON.stringify(text));
  }
});

// Symbol-bearing and multi-word terms stay exact: their tokens alone sit in the master, the term does not.
test("P1 #7a: C++, Node.js, CI/CD and Machine learning are not stem-grounded on their split tokens", () => {
  // Each term beside a master bullet that holds its tokens but never the term itself.
  for (const [term, bullet] of [
    // "C++" tokenizes to "c": a lone "C" must not vouch for it.
    ["C++", "Wrote a small C parser for log files."],
    // "node" and "js" apart are not the runtime.
    ["Node.js", "Drained node pools and minified js bundles."],
    // "ci" and "cd" apart are not the practice.
    ["CI/CD", "Ran ci smoke checks and a cd script."],
    // "machine" in one clause and "learning" in another are not the field.
    ["Machine learning", "Imaged each machine; kept learning notes."],
  ]) {
    // The term in an otherwise grounded summary.
    const reason = skillTermReason(`Intern skilled in ${term} who built REST endpoints.`, [], [bullet]);
    // Still flagged, by name; a substring test, since "C++" and "." are regex syntax.
    assert.ok((reason ?? "").includes(term), term);
  }
});

// The stem path must never read the corpus the check excluded: a tag carries the stem, no bullet text does.
test("P1 #7a: a bullet TAG holding the stem never grounds 'Monitoring'", () => {
  // "monitored" lives only in a tag; the bullet texts never state it.
  assert.match(skillTermReason("Intern with monitoring experience who built REST endpoints.", ["monitored"]) ?? "", /Monitoring/);
});

// The stem path's intended reach beyond the live row: a process word meets its verb in bullet text.
test("P1 #7a: 'Monitoring' grounds on a master bullet that says 'monitored'", () => {
  // The verb in tagless bullet text, so only the text can vouch.
  assert.equal(skillTermReason("Intern with monitoring experience who built REST endpoints.", [], ["Monitored queue latency."]), undefined);
});

/* FAIL-OPEN (r7 regression, §6): a technology name that is also an English word now grounds on that word. Before r7
   the term's own word-bounded/case-sensitive pattern refused "reacted", "sparked", "go-to"; the stem path lowercases
   and stems both sides, so React/Spark/Go/Express/Helm were vouched for by plain English. Fixed 2026-12-03 by the
   closed STEMMABLE_SUMMARY_TERMS list in detector.ts; this test is the gate that keeps it closed. */
test("P1 #7a: tech names never ground on an English word that shares their stem", () => {
  // Terms the stem path wrongly grounded, collected so one run names every leak, not only the first.
  const grounded: string[] = [];
  // Each vocabulary term beside a master bullet using the same letters as ordinary English.
  for (const [term, bullet] of [
    // word() pattern refuses "reacted"; stemToken("reacted") is "react".
    ["React", "Reacted to on-call alerts within minutes."],
    // exact() is case-sensitive; "sparked" stems to "spark".
    ["Spark", "Sparked a team habit of writing docs."],
    // exact("Go|Golang"); a lowercase "go" token is the same stem.
    ["Go", "Became the go-to person for releases."],
    // exact("Express"); "expressed" stems to "express".
    ["Express", "Expressed estimates in story points."],
    // exact("Helm"); "helmed" stems to "helm".
    ["Helm", "Helmed the intern demo day."],
  ]) {
    // Each technology in an otherwise grounded summary.
    const reason = skillTermReason(`Intern skilled in ${term} who built REST endpoints.`, [], [bullet]);
    // Must stay flagged by name: the master never claims the technology.
    if (!(reason ?? "").includes(term)) grounded.push(term);
  }
  // None may be grounded.
  assert.deepEqual(grounded, []);
});
