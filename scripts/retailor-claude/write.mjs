// write.mjs <application_id> — THE LIVE WRITE (orchestrator only, after Teja's approval). Does exactly what update.sql
// does, through supabase-js as the owner (the CLI 403s since 2026-12-02): same columns, same guard, no status change.
// EXCEPT a scored row (first tailor, 2026-12-02): persist.ts's columns, then the tailor's own scored -> tailored move.
// Input is work/<id>/payload.json, which apply.ts writes only on PASS, from the same strings it puts in update.sql.

// Reads the payload; stdlib only.
import { readFileSync } from "node:fs";
// The owner session (RLS "own applications") and the shared status list the guard uses.
import { FIRST_TAILOR_STATUS, RETAILOR_STATUSES, signedInClient } from "./db.mjs";
// The tailor's own key-header helper (index.ts uses it), imported so header name and trimming cannot drift.
import { AGENT_KEY_ENV_VAR, agentKeyHeaders } from "../../supabase/functions/_shared/db/agent-key.ts";

// Same shape check as fetch/apply: the id selects a work folder and a row, so a typo must not reach either.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The one argument.
const id = process.argv[2] ?? "";
// Refuse before touching the network.
if (!UUID.test(id)) throw new Error(`usage: node --env-file=.env scripts/retailor-claude/write.mjs <application_id uuid>; got "${id}"`);
// Only a PASSing apply.ts leaves this file (a FAIL deletes it), so its existence is the gate.
const payload = JSON.parse(readFileSync(new URL(`./work/${id}/payload.json`, import.meta.url), "utf8"));
// A payload from another row would put the wrong resume on this one.
if (payload.applicationId !== id) throw new Error(`payload.json belongs to ${payload.applicationId}, not ${id}`);

// FIRST TAILOR (2026-12-02): a scored row gets persist.ts's success path, the column write then the tailor's own edge.
const firstTailor = payload.fromStatus === FIRST_TAILOR_STATUS;
// The guard enforces the agent key (seeded live): 'tailor' without it is a 42501, so the key is needed only here.
const keyHeaders = firstTailor ? agentKeyHeaders(process.env[AGENT_KEY_ENV_VAR]) : {};
// Fail before the column write: a profile written with no way to move the status is the half-state persist.ts avoids.
if (firstTailor && Object.keys(keyHeaders).length === 0) throw new Error(`scored row needs ${AGENT_KEY_ENV_VAR} (the tailor's agent key) in the env; nothing written`);
// Signed in as the owner; RLS limits the UPDATE to the owner's own rows. The key rides along only on a first tailor.
const { sb } = await signedInClient(keyHeaders);
// THE ONE WRITE. Columns = update.sql's: both layers, keywords, master pin, cover-letter pair cleared (a letter quotes
// the old profile), audit_findings (the detector's output, since this path skips the auditor). No status column.
const { data, error } = await sb.from("applications").update({
  // The resolved resume the renderer reads.
  tailored_profile: payload.tailored_profile,
  // The refs layer persist.ts writes beside it.
  tailor_refs: payload.tailor_refs,
  // text[] column; supabase-js sends the JSON array and PostgREST casts it.
  selected_jd_keywords: payload.selected_jd_keywords,
  // The new master pin, so the row records which master it was tailored from.
  master_version: payload.masterVersion,
  // Cleared: the old letter quotes the old resume.
  cover_letter: null,
  // Cleared with it, so the UI does not show a stale generation time.
  cover_letter_generated_at: null,
  // What the auditor would have written. Skipped on a first tailor: persist.ts does not write it, the live auditor will.
  ...(firstTailor ? {} : { audit_findings: payload.audit_findings }),
})
  // The row.
  .eq("id", id)
  // Still in a re-tailorable status (same list as fetch.ts and update.sql); a first tailor matches ONLY scored.
  .in("status", firstTailor ? [FIRST_TAILOR_STATUS] : RETAILOR_STATUSES)
  // OPTIMISTIC CONCURRENCY: unchanged since fetch, else 0 rows. Postgres text form, compared as timestamptz.
  .eq("updated_at", payload.updatedAt)
  // Returned so 0 vs 1 rows is observable (an UPDATE without select returns nothing either way).
  .select("id, status, updated_at:updated_at::text, master_version");
// A DB refusal (RLS, trigger) is reported verbatim; guard_tailored_profile_freeze refuses approved rows with 42501.
if (error) throw new Error(`update refused: ${error.code ?? ""} ${error.message}${error.hint ? ` (hint: ${error.hint})` : ""}`);
// 0 rows = the row moved or changed since fetch: never loosen the guard, re-run fetch + apply.
if (data.length !== 1) throw new Error(`REFUSED: ${data.length} rows matched for ${id} (status or updated_at changed since fetch ${payload.updatedAt}); re-run fetch.ts + apply.ts`);
// The operator reads the outcome: new updated_at proves the write landed.
console.log(JSON.stringify({ written: data[0] }));
// Re-tailor rows stop here: no status change, as before.
if (firstTailor) {
  // EXACTLY persist.ts:145: same function, same edge (scored -> tailored, status_transition_guard.sql:116), same actor.
  const { error: moveErr } = await sb.rpc("advance_application_status", {
    // The row just written.
    p_application_id: id,
    // The tailor's only legal edge; awaiting_approval is the AUDITOR's move (tailored -> audit_* -> awaiting_approval).
    p_to_status: "tailored",
    // The tailor's agent, proven by the key header; never 'human' (CLAUDE.md forbids hand moves).
    p_agent: "tailor",
    // persist.ts's success reason, plus where it came from so the event log shows this was a Claude tailor.
    p_detail: { reason: "tailored_profile_written", source: "retailor-claude", prompt_sha256: payload.promptSha },
    // Guard: the row is exactly as our own write left it, so nothing slipped in between the two calls.
    p_expected_updated_at: data[0].updated_at,
  });
  // Profile written, status unmoved: persist.ts's recoverable half-state. Re-run fetch + apply + write (row is still scored).
  if (moveErr) throw new Error(`profile written but status move refused: ${moveErr.message}; row still scored, re-run fetch.ts + apply.ts + write.mjs`);
  // The operator sees the move landed; the auditor (run-one.yml / postscreen-drain) carries it on to awaiting_approval.
  console.log(JSON.stringify({ moved: { id, from: FIRST_TAILOR_STATUS, to: "tailored", agent: "tailor" } }));
}
