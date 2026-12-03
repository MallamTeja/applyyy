// fetch.ts <application_id> — READ-ONLY. Renders the exact tailor prompt for one approval-queue row so Claude
// (not Gemini) can answer it, and snapshots everything apply.ts needs to replay the tailor's own pipeline offline.
//
// WHY A SNAPSHOT: apply.ts runs later, after Claude has written response.json. Re-reading the DB then could see a
// newer master or an edited row; pinning master + JD + updated_at here makes the final UPDATE an optimistic-
// concurrency write against exactly what Claude was shown (the same guard the web's own save uses).

// The owner-session supabase-js client (the CLI now 403s) and the shared re-tailorable status list.
import { FIRST_TAILOR_STATUS, RETAILOR_STATUSES, signedInClient } from "./db.mjs";
// Writes the work files; stdlib only, nothing to install.
import { mkdirSync, writeFileSync } from "node:fs";
// Hashes the prompt so apply.ts can prove it replays the same prompt Claude answered.
import { createHash } from "node:crypto";
// Resolves the work dir next to this script, independent of the caller's cwd.
import { dirname, join } from "node:path";
// ESM has no __dirname; derived from the module URL.
import { fileURLToPath } from "node:url";
// THE TAILOR'S OWN prompt builder: imported, never re-typed, so the prompt cannot drift from production.
import { buildTailorPrompt } from "../../supabase/functions/_shared/tailor/prompt.ts";
// The tailor's own row planner: same field mapping (title/company_name/description_raw) and same skip reasons.
import { planTailorBatch } from "../../supabase/functions/_shared/tailor/tailor-batch.ts";
// The tailor converts HTML postings to text before building the prompt (tailorer.ts:605); the same call here.
import { postingText } from "../../supabase/functions/_shared/tailor/posting-text.ts";

// The script's own folder; work files live under it (the only write location this harness owns).
const HERE = dirname(fileURLToPath(import.meta.url));
// A UUID shape check: the id becomes a folder name and is interpolated into apply.ts's SQL, so anything else is refused.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The one argument.
const id = process.argv[2] ?? "";
// Refuse a non-UUID before any query (SQL interpolation guard).
if (!UUID.test(id)) throw new Error(`usage: node scripts/retailor-claude/fetch.ts <application_id uuid>; got "${id}"`);

// Signed in before any read: under RLS an anonymous read returns 0 rows, which would look like a wrong id.
const { sb, userId } = await signedInClient();
// The row and its posting via the job_id FK embed. updated_at cast to TEXT by PostgREST so the microseconds survive
// exactly as Postgres prints them (the guard compares them verbatim; a JSON timestamp could differ in format/precision).
const { data: rows, error: rowErr } = await sb.from("applications").select("id, user_id, status, updated_at:updated_at::text, master_version, tailor_refs, tailored_profile, jobs(title, company_name, description_raw, disappeared_at)").eq("id", id);
// A failed read must never pass as "no row".
if (rowErr) throw new Error(`application read failed: ${rowErr.message}`);
// Exactly one row or stop: zero means a wrong id (or not the owner's row), two cannot happen on a primary key.
if (rows.length !== 1) throw new Error(`expected 1 application row for ${id}, got ${rows.length}`);
// Flatten the embed into the same row shape the CLI query produced, so everything below is unchanged.
const row = { ...rows[0]!, ...(rows[0]!.jobs as Record<string, unknown>) } as Record<string, unknown>;
// The row must be the signed-in owner's; anything else means the master below would be the wrong person's.
if (row.user_id !== userId) throw new Error(`row ${id} is not owned by the signed-in user`);
// Re-tailorable statuses only (awaiting_approval since 2026-11-23, approved added by Teja 2026-12-02).
// scored added 2026-12-02: a first tailor, which write.mjs finishes with the tailor's own scored -> tailored edge.
if (![...RETAILOR_STATUSES, FIRST_TAILOR_STATUS].includes(String(row.status))) throw new Error(`row ${id} is at ${String(row.status)}, not one of ${[...RETAILOR_STATUSES, FIRST_TAILOR_STATUS].join("/")}`);

// THE LATEST master for this row's owner, exactly as the tailor picks it (index.ts:175: highest version wins).
const { data: masters, error: masterErr } = await sb.from("master_profiles").select("version, profile").eq("user_id", String(row.user_id)).order("version", { ascending: false }).limit(1);
// A failed read must not read as "no master".
if (masterErr) throw new Error(`master read failed: ${masterErr.message}`);
// No master means nothing to be faithful to: the tailor refuses this too (index.ts:185).
if (masters.length !== 1) throw new Error("no master profile");
// The pinned master row.
const masterRow = masters[0]!;

// The posting through the tailor's own planner. disappeared_at forced null: a closed posting is still worth a
// re-tailor for a row already in the approval queue, so it is WARNED below instead of skipped.
const plan = planTailorBatch([{ id, jobs: { title: row.title, company_name: row.company_name, description_raw: row.description_raw, disappeared_at: null } }]);
// Any skip (missing title/company/description) is the tailor's own refusal; reported verbatim.
if (plan.tailorable.length !== 1) throw new Error(`tailor planner skipped the row: ${JSON.stringify(plan.skipped)}`);
// The job input exactly as index.ts hands it to the tailorer.
const job = plan.tailorable[0]!.input;
// The prompt the tailorer builds (tailorer.ts:609), from the same text conversion it applies first.
const prompt = buildTailorPrompt({ master: masterRow.profile as never, masterVersion: Number(masterRow.version), jobTitle: job.jobTitle, company: job.company, jobDescription: postingText(job.jobDescription)! });
// The fingerprint apply.ts re-derives; a mismatch means the replay would not be what Claude answered.
const promptSha = createHash("sha256").update(prompt.systemInstruction + "\u0000" + prompt.userContent).digest("hex");

// This row's work folder.
const dir = join(HERE, "work", id);
// Created on demand; recursive so a first run needs no setup.
mkdirSync(dir, { recursive: true });
// Everything apply.ts needs, so apply runs offline and against the snapshot Claude saw.
writeFileSync(join(dir, "input.json"), JSON.stringify({
  // The row this snapshot belongs to.
  applicationId: id,
  // The concurrency guard for write.mjs / update.sql (Postgres text form, microseconds intact).
  updatedAt: row.updated_at,
  // The status at fetch: write.mjs picks its branch from it (scored = first tailor + status move) and guards on it.
  status: row.status,
  // The previous pin, for the report.
  previousMasterVersion: row.master_version,
  // The latest master version, the new pin.
  masterVersion: Number(masterRow.version),
  // The master itself.
  master: masterRow.profile,
  // The posting exactly as stored (the tailorer converts it again itself).
  job,
  // Warned, not refused (see the planner call above).
  disappearedAt: row.disappeared_at,
  // Proof-of-replay fingerprint.
  promptSha,
  // The current stored layers, for diffing and for the round-trip demo.
  current: { tailor_refs: row.tailor_refs, tailored_profile: row.tailored_profile },
}, null, 2));
// The task Claude answers: the verbatim prompt halves and the schema. The master sits inside the system
// instruction and the JD inside the user content, exactly as Gemini receives them, so they are not repeated.
writeFileSync(join(dir, "task.md"), [
  // Header naming the row, so a wrong folder is obvious.
  `# Re-tailor ${id}: ${job.jobTitle} @ ${job.company} (master v${masterRow.version})`,
  // How to answer, the path apply.ts reads by default, and where master and JD sit inside the prompt.
  `Answer with ONE JSON object matching the schema below (the same object Gemini returns). Save it as \`scripts/retailor-claude/work/${id}/response.json\`, then run apply.ts. The master profile is inside the system instruction (trusted region); the job posting is inside the user content (untrusted region).`,
  // Disappeared notice, when relevant.
  row.disappeared_at ? `\n> WARNING: scout marked this posting disappeared at ${String(row.disappeared_at)}.\n` : "",
  // Section 1.
  "## System instruction (verbatim)\n\n````text\n" + prompt.systemInstruction + "\n````",
  // Section 2.
  "## User content (verbatim)\n\n````text\n" + prompt.userContent + "\n````",
  // Section 3.
  "## Response schema\n\n```json\n" + JSON.stringify(prompt.responseSchema, null, 2) + "\n```",
].join("\n\n"));
// One status line: what was written and the two numbers worth checking.
console.log(`fetched ${id}: master v${row.master_version} -> v${masterRow.version}, updated_at ${String(row.updated_at)}${row.disappeared_at ? " [posting disappeared]" : ""}\n  ${join(dir, "task.md")}\n  ${join(dir, "input.json")}`);
