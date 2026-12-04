// apply.ts <application_id> [response.json] [rewrite.json] — OFFLINE, no DB access. Replays the tailor's REAL post-LLM
// pipeline on Claude's answer, then the auditor's deterministic gates, then two post-mortem checks (S32, S34).
// PASS writes work/<id>/update.sql (one guarded UPDATE, no status change) + precheck.sql + postcheck.sql.
//
// THE SEAM: createTailorer (tailorer.ts:599) takes `callLlm` as an injected dependency (TailorDeps, tailorer.ts:62).
// Production injects Gemini (tailor/index.ts:249); this script injects a function that returns Claude's file. Every
// step after the call — parse, dedupe, invented-skill drop, skills shape, content rules, JD ordering, headline,
// validator, one-shot bullet rewrite, one-page fit, content-floor check — is the tailor's own code, untouched.

// File reads and the generated SQL writes; stdlib only.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
// Re-derives the prompt fingerprint fetch.ts stored.
import { createHash } from "node:crypto";
// Work-dir paths, independent of the caller's cwd.
import { dirname, join } from "node:path";
// ESM has no __dirname.
import { fileURLToPath } from "node:url";
// THE TAILOR RUNNER: prompt -> callLlm -> every deterministic guard -> verdict. The only thing replaced is callLlm.
import { createTailorer, skillTwinKey } from "../../supabase/functions/_shared/tailor/tailorer.ts";
// The tailor's prompt type, to type the injected caller.
import type { TailorPrompt } from "../../supabase/functions/_shared/tailor/prompt.ts";
// S32: the repo's own JD tiering (required/preferred/mentioned), the same one shapeSkillGroups ranks by.
import { classifyJd, jdTierOf, keywordAppearsIn } from "../../supabase/functions/_shared/tailor/jd-keywords.ts";
// S32: the never-list, twin spellings and JD aliases shapeSkillGroups uses (tailorer.ts:224-243).
import { SKILL_PROFILE } from "../../supabase/functions/_shared/tailor/skill-profile.ts";
// The posting as text, as the tailorer and detector read it.
import { postingText } from "../../supabase/functions/_shared/tailor/posting-text.ts";
// S34: the Aczen title allow-list, a legitimate source of role titles.
import { EXPERIENCE_TITLE_ALLOW_LIST } from "../../supabase/functions/_shared/tailor/validator.ts";
// The auditor's anti-fabrication detector, plus its master index and grounding helper for S34.
import { bulletGroundingGaps, buildMasterIndex, detectAuditFindings } from "../../supabase/functions/_shared/audit/detector.ts";
// The auditor's own entry point with the time-dependent checks (brief 5 B.2), so this replay flags what the auditor would.
import { auditApplicationAt } from "../../supabase/functions/_shared/audit/audit.ts";
// The auditor's content-rules gate (auditor/index.ts:536), which drops a row before a human sees it.
import { auditorContentRulesDrop } from "../../supabase/functions/auditor/pregate.ts";
// The auditor's master-facts gate (auditor/index.ts:563): employers, roles, dates, headline.
import { auditorMasterFactsDrop } from "../../supabase/functions/auditor/master-facts.ts";
// The shared re-tailorable status list, so the SQL guard cannot drift from fetch.ts / write.mjs (constant only, no DB call).
import { RETAILOR_STATUSES } from "./db.mjs";
// Contract types, so the snapshot is cast once at the boundary.
import type { MasterProfile, ResolvedResume, TailoredProfile } from "../../supabase/functions/_shared/contracts/shared-types.ts";

// The script's folder; work files live under it.
const HERE = dirname(fileURLToPath(import.meta.url));
// The id is interpolated into SQL: refused unless it is a UUID.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// COPIED from content-rules.ts:269 (ROLE_NOUN is not exported, and _shared/tailor is not ours to edit): the role
// nouns that make a phrase a job title. Non-global here, used only through matchAll on a fresh global copy.
const ROLE_NOUN_SOURCE = "(engineer|developer|intern|internship|analyst|scientist|architect|designer|programmer|consultant|researcher|tester|administrator|sde|swe|sre)s?";

// Arguments: the row, then optional answer files (defaults inside the row's work folder).
const id = process.argv[2] ?? "";
// SQL-interpolation guard, before any file is read.
if (!UUID.test(id)) throw new Error(`usage: node scripts/retailor-claude/apply.ts <application_id> [response.json] [rewrite.json]; got "${id}"`);
// This row's work folder (fetch.ts made it).
const dir = join(HERE, "work", id);
// Claude's answer to the main prompt.
const responsePath = process.argv[3] ?? join(dir, "response.json");
// Claude's answer to the one-shot bullet rewrite, when the first answer needed one.
const rewritePath = process.argv[4] ?? join(dir, "rewrite.json");
// The snapshot fetch.ts took; apply never reads the DB, so it judges exactly what Claude was shown.
const input = JSON.parse(readFileSync(join(dir, "input.json"), "utf8")) as { applicationId: string; updatedAt: string; status?: string; previousMasterVersion: number | null; masterVersion: number; master: MasterProfile; job: { jobTitle: string; company: string; jobDescription: string }; promptSha: string; current: { tailor_refs: TailoredProfile | null; tailored_profile: ResolvedResume | null } };
// A snapshot from another row would write the wrong resume onto this one.
if (input.applicationId !== id) throw new Error(`input.json belongs to ${input.applicationId}, not ${id}`);
// The master the whole replay is pinned to.
const master = input.master;
// The write files this run owns: the three SQL files plus payload.json, which write.mjs sends (index 3).
const sqlFiles = ["update.sql", "precheck.sql", "postcheck.sql", "payload.json"].map((f) => join(dir, f));
// Removed FIRST, before anything can throw or fail: SQL from an earlier PASS must never outlive a run that did not pass.
for (const f of sqlFiles) rmSync(f, { force: true });

// How many times the tailor called the model, to know which file answers which call.
let calls = 0;
// THE ONLY REPLACED PIECE: the model transport. Call 1 is the tailor prompt, call 2 the bullet rewrite (tailorer.ts:680).
const callLlm = async (prompt: TailorPrompt): Promise<string> => {
  // Counted first so the branch below knows which prompt this is.
  calls += 1;
  // Call 1: prove the replayed prompt is byte-identical to the one in task.md, then hand back Claude's answer.
  if (calls === 1) {
    // The same fingerprint fetch.ts computed.
    const sha = createHash("sha256").update(prompt.systemInstruction + "\u0000" + prompt.userContent).digest("hex");
    // A mismatch means the code or snapshot changed after fetch: the answer would be judged against a prompt nobody saw.
    if (sha !== input.promptSha) throw new Error("prompt drift: the tailor now builds a different prompt than task.md; re-run fetch.ts");
    // Claude's answer, as raw text: parsing it is the tailor's job (parseTailoredProfile), not ours.
    return readFileSync(responsePath, "utf8");
  }
  // Call 2 with an answer on disk: Claude's rewrite of only the failed bullets.
  if (existsSync(rewritePath)) return readFileSync(rewritePath, "utf8");
  // No answer yet: save the exact rewrite prompt so Claude can answer it, and return nothing (the tailor then
  // refuses with retry "reply_unusable", which the FAIL output below names).
  writeFileSync(join(dir, "rewrite-task.md"), `# Bullet rewrite for ${id}\nAnswer with JSON matching the schema, save as rewrite.json, re-run apply.ts.\n\n## System instruction\n\n\`\`\`\`text\n${prompt.systemInstruction}\n\`\`\`\`\n\n## User content\n\n\`\`\`\`text\n${prompt.userContent}\n\`\`\`\`\n\n## Response schema\n\n\`\`\`json\n${JSON.stringify(prompt.responseSchema, null, 2)}\n\`\`\`\n`);
  // Empty = unusable reply, exactly what an empty Gemini rewrite would be.
  return "";
};

// The tailor, bound to the pinned master, exactly as index.ts:247 binds it.
const tailor = createTailorer({ master, masterVersion: input.masterVersion, callLlm });
// The verdict from the tailor's own pipeline. A throw (prose, wrong shape) propagates: "did not answer" is not a verdict.
const outcome = await tailor(input.job);

// Every reason this row may not be written, collected so one run names all of them.
const fails: string[] = [];
// Refused by the tailor itself: its violations are the reasons, and nothing else can be judged.
if (outcome.kind === "refused") {
  // Each validator / page-fit / content-floor violation, one line each.
  for (const v of outcome.violations) fails.push(`tailor refused: ${JSON.stringify(v)}`);
  // The retry, when one ran, so "answer rewrite-task.md" is visible.
  if (outcome.retry !== null) fails.push(`tailor retry: ${outcome.retry.result}${outcome.retry.result === "reply_unusable" ? ` (answer ${join(dir, "rewrite-task.md")} as rewrite.json)` : ""}`);
}

// The tailored pair, when there is one.
const resume = outcome.kind === "tailored" ? outcome.resume : null;
// The audit findings the auditor would write into audit_findings.
let findings: ReturnType<typeof detectAuditFindings> = [];
// Everything below judges the RESOLVED resume, so it runs only when the tailor produced one.
if (outcome.kind === "tailored" && resume !== null) {
  // The posting as text, once.
  const jdText = postingText(input.job.jobDescription) ?? "";

  // AUDITOR GATE 1: content rules (a row breaking them is failed by the auditor before any human sees it).
  const contentDrop = auditorContentRulesDrop(resume, master);
  // Named verbatim.
  if (contentDrop !== null) fails.push(`auditor content_rules: ${contentDrop.reason}`);
  // AUDITOR GATE 2: master facts (employer, role, dates, school, headline vs the master's held roles; no job title since S46).
  const factsDrop = auditorMasterFactsDrop(resume, master);
  // Named verbatim.
  if (factsDrop !== null) fails.push(`auditor master_facts: ${factsDrop.reason}`);
  // THE DETECTOR: findings flag a row for review rather than fail it, so they are printed and written, not refused.
  // auditApplicationAt, as the auditor calls it: detectAuditFindings plus the B.2 credential-completion findings at now.
  // Copied into a mutable array because the outcome's findings are readonly.
  findings = [...auditApplicationAt(master, resume, outcome.refs, input.job.jobDescription, new Date()).findings];

  // S32 (post-mortem 2026-11-23): a JD MUST-HAVE the master holds may never be missing from the printed skills.
  // "Must-have" = jdTierOf says `required`, with the same phrases shapeSkillGroups asks about (name + profile aliases).
  const jd = classifyJd(jdText);
  // Twin spellings collapse to their kept spelling, so "Postgres" printed satisfies a "PostgreSQL" must-have.
  const twinOf = new Map(SKILL_PROFILE.twins.flatMap((row) => row.map((name) => [skillTwinKey(name), skillTwinKey(row[0]!)] as const)));
  // One key per skill identity.
  const keyOf = (name: string): string => twinOf.get(skillTwinKey(name)) ?? skillTwinKey(name);
  // The never-list is Teja's own "never ship" ruling, so it can never be a missing must-have.
  const never = new Set(SKILL_PROFILE.never.map(keyOf));
  // What the resume prints.
  const printed = new Set(resume.skills.map((s) => keyOf(s.name)));
  // Master skills the posting requires, not never-listed, and not printed — one name per identity.
  const missing = new Map<string, string>();
  // Each master skill, judged once.
  for (const skill of master.skills) {
    // Its identity.
    const key = keyOf(skill.name);
    // Skip never-listed and already-printed identities.
    if (never.has(key) || printed.has(key)) continue;
    // Required by the posting, by the repo's own tiering.
    if (jdTierOf([skill.name, ...(SKILL_PROFILE.aliases[skill.name] ?? [])], jd) === "required") missing.set(key, skill.name);
  }
  // Every missing must-have, named.
  if (missing.size > 0) fails.push(`S32 JD must-have skill(s) in master but not printed: ${[...missing.values()].join(", ")}`);

  // S34 (post-mortem 2026-11-23): the summary may not name a tech term or a role title no master node holds.
  const summary = resume.summary ?? "";
  // (a) The detector's own summary findings (unknown refs, unsupported numbers, unknown vocabulary skill terms).
  for (const f of findings) if (f.kind === "summary_unsupported") fails.push(`S34 summary: ${f.reason}`);
  // The master's own words: everything the detector grounds against, plus every display field (roles, names, identity).
  const index = buildMasterIndex(master);
  // The picked variant's paragraph vouches; an unpicked one does not (the detector's rule, detector.ts:786).
  const picked = (master.summary_variants ?? []).find((v) => v.id === outcome.refs.summary_variant)?.summary.text ?? "";
  // One text: default summary, picked variant, every bullet, every display field, the Aczen titles, the printed headline.
  const pool = [master.summary?.text ?? "", picked, ...[...index.bullets.values()].map((b) => b.bullet.text), JSON.stringify(master.identity), ...master.experience.map((e) => e.role), ...master.projects.map((p) => JSON.stringify({ ...p, bullets: [] })), ...Object.values(EXPERIENCE_TITLE_ALLOW_LIST).flat(), outcome.refs.headline_title ?? ""].join("\n");
  // (b) Proper-noun words (tech names, titles) the master never uses. The detector's grounding helper, limited to
  // words the summary capitalises mid-sentence: lowercase prose words are rewording, a capitalised one is a claim.
  const capitalised = new Set([...summary.matchAll(/(?<![.!?]\s)(?<!^)\b([A-Z][A-Za-z0-9+#.]*)/g)].map((m) => m[1]!.toLowerCase().replace(/\.$/, "")));
  // Ungrounded tokens from the shared helper (master words, stems, skill tokens, rhetorical allowlist).
  const ungrounded = bulletGroundingGaps(summary, pool, index.skillTokens).terms.filter((t) => capitalised.has(t));
  // Named, deduplicated.
  if (ungrounded.length > 0) fails.push(`S34 summary names term(s) no master node holds: ${[...new Set(ungrounded)].join(", ")}`);
  // (c) Role titles: up to three capitalised words before a role noun ("Applied AI Researcher"), traced as a whole phrase.
  const titles = [...summary.matchAll(new RegExp(`((?:[A-Z][A-Za-z0-9+#/&.-]*\\s+){0,3})${ROLE_NOUN_SOURCE}\\b`, "gi"))].map((m) => m[0].trim());
  // A title phrase the pool never states, word-bounded and case-insensitive (the repo's matcher).
  const untraced = titles.filter((t) => !keywordAppearsIn(t, pool));
  // Named.
  if (untraced.length > 0) fails.push(`S34 summary role title(s) no master node holds: ${[...new Set(untraced)].join(", ")}`);
}

// The verdict line first, then every reason.
console.log(`${fails.length === 0 ? "PASS" : "FAIL"} ${id}  master v${input.previousMasterVersion} -> v${input.masterVersion}  llm calls: ${calls}`);
// One reason per line.
for (const f of fails) console.log(`  FAIL ${f}`);
// The outcome's repairs, so a silent reshaping is never silent here either.
if (outcome.kind === "tailored") {
  // Shape summary for a human eyeball: groups, skills, projects, certs, achievements.
  const groups = new Set(outcome.resume.skills.map((s) => s.category)).size;
  // One line of counts.
  console.log(`  shape: ${groups} skill groups / ${outcome.resume.skills.length} skills, ${outcome.resume.projects.length} projects, ${outcome.resume.certifications.length} certs, ${outcome.resume.achievements.length} achievements, headline "${outcome.refs.headline_title ?? ""}"`);
  // The tailor's own repair log (what persist.ts would put in the event detail).
  console.log(`  repairs: invented-skill drops [${outcome.skillsInvented.join(", ")}], floor adds ${outcome.skillsAdded.length}, drops ${outcome.skillsDropped.length}, deduped ${outcome.dedupedRefs.length}, page-fit trims ${outcome.pageFitTrimmed.length}, content-rule changes ${outcome.contentRuleChanges.length}${outcome.retry ? `, retry rewrote ${outcome.retry.rewrittenRefs.length}` : ""}`);
  // Detector findings: written to audit_findings, flag for review, not a refusal.
  for (const f of findings) console.log(`  audit finding (${f.kind}): ${f.reason}`);
  // The round-trip check: does this replay reproduce what the DB already holds?
  console.log(`  equals stored tailored_profile: ${JSON.stringify(outcome.resume) === JSON.stringify(input.current.tailored_profile)}; equals stored tailor_refs: ${JSON.stringify(outcome.refs) === JSON.stringify(input.current.tailor_refs)}`);
}

// FAIL: exit non-zero (the SQL files were already removed at start) so a caller's `&&` chain stops here.
if (fails.length > 0 || outcome.kind !== "tailored") process.exit(1);

// Dollar-quote tag for the JSON literals; refused if any payload contains it (a quote break would corrupt the SQL).
const TAG = "$rt$";
// Each payload, serialised once.
const profileJson = JSON.stringify(outcome.resume);
// The refs layer.
const refsJson = JSON.stringify(outcome.refs);
// The keywords, as JSON, expanded to text[] in SQL.
const keywordsJson = JSON.stringify(outcome.jdKeywords);
// The detector's findings for audit_findings.
const findingsJson = JSON.stringify(findings);
// The guard against quote break-out.
if ([profileJson, refsJson, keywordsJson, findingsJson].some((s) => s.includes(TAG))) throw new Error(`payload contains ${TAG}; pick another tag`);
// The guard predicate, shared by all three files so they can never disagree.
// Status list from db.mjs (approved added by Teja 2026-12-02), rendered as a SQL IN list so SQL and write.mjs match.
const where = `id = '${id}' and status in (${RETAILOR_STATUSES.map((st) => `'${st}'`).join(", ")}) and updated_at = '${input.updatedAt}'::timestamptz`;

// THE ONE WRITE. Columns = exactly what persist.ts:112 writes on success (both layers, keywords, the master pin, the
// cover-letter pair cleared because a letter quotes the old profile) + audit_findings (what the auditor writes,
// auditor/index.ts:597), since the row skips the auditor on this path. No status column: the row stays where it is.
writeFileSync(sqlFiles[0]!, `-- retailor-claude: re-tailor ${id} against master v${input.masterVersion} (Teja 2026-11-23 23:11).
-- Guarded: matches ONLY if the row is still awaiting_approval/approved AND unchanged since fetch (updated_at). 0 rows returned = someone
-- edited/approved it meanwhile: re-run fetch.ts + apply.ts, never loosen the guard. No status change.
update public.applications set
  tailored_profile = ${TAG}${profileJson}${TAG}::jsonb,
  tailor_refs = ${TAG}${refsJson}${TAG}::jsonb,
  selected_jd_keywords = array(select jsonb_array_elements_text(${TAG}${keywordsJson}${TAG}::jsonb)),
  master_version = ${input.masterVersion},
  cover_letter = null,
  cover_letter_generated_at = null,
  audit_findings = ${TAG}${findingsJson}${TAG}::jsonb
where ${where}
returning id, updated_at;
`);
// Read-only: will the guard match right now?
writeFileSync(sqlFiles[1]!, `-- retailor-claude precheck ${id}: guard_matches must be true before update.sql runs.
select id, status, updated_at::text, master_version, cover_letter is not null as has_cover_letter, (${where}) as guard_matches
from public.applications where id = '${id}';
`);
// Read-only: did exactly this payload land?
writeFileSync(sqlFiles[2]!, `-- retailor-claude postcheck ${id}: every *_written column must be true.
select id, status, updated_at::text, master_version = ${input.masterVersion} as pin_written,
  tailored_profile = ${TAG}${profileJson}${TAG}::jsonb as profile_written,
  tailor_refs = ${TAG}${refsJson}${TAG}::jsonb as refs_written,
  cover_letter is null as cover_letter_cleared
from public.applications where id = '${id}';
`);
// The same four values as update.sql, as JSON for write.mjs (the supabase-js write path; the CLI 403s since 2026-12-02).
// Written from the SAME serialised strings, so the two write paths cannot carry different payloads.
// fromStatus (2026-12-02): write.mjs branches on it; null for an input.json fetched before the field existed (= re-tailor).
writeFileSync(sqlFiles[3]!, JSON.stringify({ applicationId: id, updatedAt: input.updatedAt, fromStatus: input.status ?? null, masterVersion: input.masterVersion, promptSha: input.promptSha, tailored_profile: JSON.parse(profileJson), tailor_refs: JSON.parse(refsJson), selected_jd_keywords: JSON.parse(keywordsJson), audit_findings: JSON.parse(findingsJson) }, null, 2));
// Where the SQL went.
console.log(`  wrote ${sqlFiles.join("\n        ")}`);
