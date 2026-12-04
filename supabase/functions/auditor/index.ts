// ============================================================================
// AUDITOR AGENT DENO EDGE FUNCTION ENTRYPOINT
// ============================================================================
//
// Reads applications sitting at status `tailored`, runs the anti-fabrication
// check against the pinned master profile, writes `audit_findings` into the row,
// and advances application status through RPC to `audit_clean` or `audit_flagged`,
// followed by `awaiting_approval` for human review per status_transition_guard.sql.
//
// Workflow Pipeline Steps per Application:
//   1. Parse `tailored_profile` (ResolvedResume) and `tailor_refs` (TailoredProfile).
//   2. Run anti-fabrication detector against master profile (`auditApplicationAt`).
//   3. Write `audit_findings` array to `applications` row.
//   4. Advance status `tailored` -> `audit_clean` or `audit_flagged` (agent: 'auditor').
//   5. Advance status `audit_clean`/`audit_flagged` -> `awaiting_approval` (agent: 'auditor').
//
// SELF-HEALING: steps 4 and 5 are two RPCs, so a failure between them strands a row at
// `audit_clean`/`audit_flagged`. The queue therefore also selects those two statuses and
// retries only step 5 for them — the audit itself already ran and its findings are
// written. Without this, a stranded row never reached the human queue at all.
// ============================================================================

// Import database client factory: verifies the caller first, then signs in (W15)
import { createAuthorizedAppUserClient } from "../_shared/db/client.ts";

// Import anti-fabrication auditor orchestrator function
import { auditApplicationAt } from "../_shared/audit/audit.ts";

// Resolves each row's master by its pin; the closed union is what makes "use the latest" unwritable.
import { collectPins, resolvePinnedMaster } from "../_shared/audit/pinned-master.ts";

// Import shared contract interfaces for MasterProfile, ResolvedResume, and TailoredProfile
import type { MasterProfile, ResolvedResume, TailoredProfile } from "../_shared/contracts/shared-types.ts";

// The fail-closed kill switch, shared by every pipeline agent (caller auth is in the client now)
import { readKillSwitch } from "../_shared/db/gates.ts";

// Shared CORS headers, plus the boundary that keeps them on an uncaught 500
import { corsHeaders, withErrorBoundary } from "../_shared/cors.ts";

// The shared `?application_id=` parser, so all five pipeline agents refuse a bad id identically
import { parseApplicationIdParam } from "../_shared/http/application-id.ts";

// The matcher's pre-gate, re-run as the last check before a human sees the row (leak 1, 2026-11-05)
// plus the same-ATS-posting re-check and its history-key builder (W2, 2026-11-21)
import { auditorAlreadyAppliedDrop, auditorAppliedKeys, auditorContentRulesDrop, auditorPreGateDrop, type AuditorJobEmbed } from "./pregate.ts";

// The three Ashby JSON paths the work-auth gate reads, selected beside each job (pending R, 2026-11-21)
import { BOARD_HINT_SELECT } from "../_shared/screen/work-auth-gate.ts";

// The screener's own history read, so the auditor's "already applied" set is the screener's set (W2)
import { supabaseScreenQueries } from "../_shared/screen/supabase-queries.ts";

// The approval-queue re-gate (2026-11-11): today's work-auth gate over rows already waiting for Teja
import { regateQueue, type QueueRow } from "./regate-queue.ts";
// Printed facts vs the pinned master (role, company, dates, labels, headline): tailor #5 parcel 1, 2026-11-21.
import { auditorMasterFactsDrop } from "./master-facts.ts";

// The one config loader the matcher calls too, so both stages read the gate config identically
import { loadPreGatePreferences, type ConfigReader } from "../_shared/pregate-config-loader.ts";

// Default batch processing limit size for Auditor invocation
const DEFAULT_BATCH_SIZE = 10;

// Maximum allowed batch processing limit ceiling
const MAX_BATCH_SIZE = 25;

/**
 * Format and construct a standardized JSON HTTP response object with CORS headers.
 *
 * @param status HTTP response status code.
 * @param data JSON serializable response object payload.
 * @returns Standardized Response instance.
 */
function jsonResponse(status: number, data: Record<string, unknown>): Response {
  // Serialize response data object to indented JSON string
  const jsonBody = JSON.stringify(data, null, 2);

  // Define HTTP headers object
  const responseHeaders = {
    // Set response content type to JSON with UTF-8 character encoding
    "content-type": "application/json; charset=utf-8",
    // Spread standard CORS headers
    ...corsHeaders,
  };

  // Create Response with formatted JSON body and headers
  return new Response(jsonBody, {
    // Set status code
    status,
    // Set response headers
    headers: responseHeaders,
  });
}

/**
 * Resolve and bound requested batch processing size from URL query parameters.
 *
 * @param raw Raw string value from URL query parameter.
 * @returns Clamped integer batch size bounded between 1 and MAX_BATCH_SIZE.
 */
function resolveBatchSize(raw: string | null): number {
  // Use default batch size if parameter is missing
  if (raw === null) return DEFAULT_BATCH_SIZE;

  // Parse string parameter into number
  const parsed = Number(raw);

  // Fallback to default batch size if not a positive integer
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_BATCH_SIZE;

  // Clamp parsed batch size to maximum ceiling
  return Math.min(parsed, MAX_BATCH_SIZE);
}

// Register Deno HTTP serve request handler
// Wrapped so a throw anywhere below still answers with CORS headers the browser can read
Deno.serve(withErrorBoundary("applyy-auditor", async (req: Request): Promise<Response> => {
  // Check if HTTP request method is OPTIONS
  if (req.method === "OPTIONS") {
    // Handle OPTIONS CORS preflight request with 200 OK
    return new Response("ok", { headers: corsHeaders });
  }

  // Verify the caller FIRST, then sign in under the app user's RLS session (W15): this
  // function is verify_jwt=false, so a tokenless request reaches here and must not cost a
  // password grant
  const connection = await createAuthorizedAppUserClient(req);

  // 401 for no/invalid session, 403 for someone else's: refused before any write, same bodies
  if (!connection.ok && connection.kind === "refused") {
    // The verdict carries which status
    return jsonResponse(connection.status, { success: false, error: connection.error });
  }

  // Return service unavailable response if database connection failed
  if (!connection.ok) {
    // Log connection failure error message
    console.error("[applyy-auditor] database connection failed:", connection.reason);

    // Return 503 response
    return jsonResponse(503, { success: false, error: "database_unavailable" });
  }

  // Unpack connected database client
  const db = connection.db;

  // Optional single-row target. Read from the URL so the CLI can push ONE application through
  // without waiting for it to reach the head of an oldest-first queue.
  const target = parseApplicationIdParam(new URL(req.url).searchParams);
  // A malformed id is REFUSED, never ignored: ignoring it would fall back to the whole
  // queue and process rows the caller did not ask for (the fail-open this repo forbids).
  // Checked BEFORE the agent_runs insert, so a bad request leaves no run row behind:
  // nothing ran, and a `failed` row would tell the health page the agent broke.
  if (target.kind === "invalid") {
    // 400 with a named reason, so the caller sees what was wrong with its input.
    return jsonResponse(400, { success: false, error: "invalid_application_id", detail: "application_id must be a UUID" });
  }
  // Null means "no target": the unchanged whole-queue behaviour.
  const applicationId: string | null = target.kind === "valid" ? target.id : null;

  // Insert initial agent run record into agent_runs telemetry table
  const { data: runRow } = await db
    // Target agent_runs table
    .from("agent_runs")
    // Insert running record for auditor
    .insert({ agent: "auditor", status: "running", started_at: new Date().toISOString() })
    // Select generated primary key ID
    .select("id")
    // Fetch single result row
    .single();

  // Store allocated agent run ID
  const runId: string | undefined = runRow?.id;

  // Helper function to mark agent run as failed and return HTTP response
  async function failRun(status: number, error: string, detail: string): Promise<Response> {
    // Update agent run record status to failed if runId is available
    if (runId) {
      // Update agent run table
      await db
        // Target agent_runs table
        .from("agent_runs")
        // Set status failed and finished_at timestamp
        .update({ status: "failed", finished_at: new Date().toISOString(), error_detail: detail })
        // Filter by runId
        .eq("id", runId);
    }

    // Return formatted failure response
    return jsonResponse(status, { success: false, error });
  }

  // The shared fail-closed kill switch; the auditor never checked it before
  const killSwitch = await readKillSwitch(db);

  // A failed read is an error, not a decision
  if (killSwitch.kind === "unreadable") return await failRun(503, "kill_switch_read_failed", killSwitch.detail);

  // Off, or no settings row: a deliberate skip, recorded so the health page says why
  if (killSwitch.kind === "disabled") {
    // Close the run row as skipped rather than leave it `running`
    if (runId) {
      await db
        .from("agent_runs")
        .update({ status: "skipped_disabled", finished_at: new Date().toISOString(), error_detail: killSwitch.detail })
        .eq("id", runId);
    }

    // 200: the system did what it was told
    return jsonResponse(200, { success: true, status: "skipped_disabled", detail: killSwitch.detail });
  }

  // THE APPROVAL-QUEUE RE-GATE (2026-11-11, regate-queue.ts): `?mode=regate_queue` runs today's work-auth gate
  // over rows already waiting for Teja. Since 2026-11-21 it also drops copies of a committed ATS posting (W2) and
  // reports rows over the experience ceiling without moving them (D9b). It does nothing else.
  // postscreen-drain.yml calls it once per drain.
  if (new URL(req.url).searchParams.get("mode") === "regate_queue") {
    // Today's gate config; a failed read stops the run before any row moves (never "no config, pass all").
    const config = await loadPreGatePreferences(db as unknown as ConfigReader);
    // Refused, named.
    if (config.kind === "error") return await failRun(503, config.code, config.message);
    // Both queue statuses, with the job's gate inputs. A plain (left) embed: a missing job is a per-row failure.
    const { data: queue, error: queueError } = await db
      // The queue lives on applications, read under the app user's RLS.
      .from("applications")
      // updated_at is the stamp the drop write is guarded by; the embed carries the gate's inputs.
      // ats_job_id and BOARD_HINT_SELECT (pending R, 2026-11-21): without the hint paths the Ashby locks read as empty here.
      // created_at (r4, 2026-11-21): the oldest queued copy of a posting owns it; a newer twin drops as already_applied.
      // salary_min/max/currency (S20, 2026-11-24): the re-gate's salary band; unselected, every row reads "no salary" and keeps.
      .select(`id, status, updated_at, created_at, jobs(title, description_raw, location_raw, min_experience_years, discovered_via, ats_job_id, salary_min, salary_max, salary_currency, ${BOARD_HINT_SELECT})`)
      // Approved rows are read only to be reported; regate-queue.ts never moves them.
      .in("status", ["awaiting_approval", "approved"]);
    // An unread queue is a failed run, never "nothing to drop".
    if (queueError) return await failRun(503, "queue_unreadable", queueError.message);
    // W2 (2026-11-21): today's history, through the screener's own query, COMMITTED rows only (the queue rows are the
    // queued history rows, so including them would match each row to itself; see AppliedKeyScope in pregate.ts).
    const committed = auditorAppliedKeys(await supabaseScreenQueries(db as unknown as { from(table: string): unknown }, new Date()).applicationHistory(), "committed_only");
    // An unread history stops the sweep: an empty set would keep every copy (never a silent pass, CLAUDE.md §6).
    if (!committed.ok) return await failRun(503, "history_unreadable", committed.reason);
    // The sweep, with the two writes it may make.
    const report = await regateQueue((queue ?? []) as unknown as QueueRow[], config.preferences, committed.keys, {
      // drop_reason first, only while the row is still awaiting approval at the stamp we read.
      async stampDropReason(id, expectedUpdatedAt, code) {
        // Zero rows back means someone moved or edited it since the read.
        // The verdict's code: the DB trigger lets the auditor take this edge only for the eight RegateDropCode values
        // (work_auth, already_applied, title_seniority, language_required, grad_year_mismatch, degree_mismatch,
        // salary_below_min, salary_above_max): 20261111220000, widened by 20261121110000, 20261121203000,
        // 20261123210000 and 20261123220000.
        const { data, error } = await db.from("applications").update({ drop_reason: code })
          // Still waiting, and untouched since our read: Teja's own action always wins over the sweep.
          .eq("id", id).eq("status", "awaiting_approval").eq("updated_at", expectedUpdatedAt).select("updated_at");
        // The new stamp, or null when nothing matched.
        return { updatedAt: (data?.[0]?.updated_at as string | undefined) ?? null, error: error?.message ?? null };
      },
      // The move; the DB lets the auditor take this edge only with one of the eight RegateDropCode drop_reasons listed above.
      async dropRow(id, updatedAt, code, reason) {
        // The stamp guard refuses (PT409) if anything wrote the row after our reason write.
        const { error } = await db.rpc("advance_application_status", {
          // The row.
          p_application_id: id,
          // Off the queue, as a human reject would do.
          p_to_status: "dropped_filter",
          // The agent the edge and the trigger name.
          p_agent: "auditor",
          // The verdict's code and words, so the event log says which gate fired and why.
          p_detail: { reason: code, stage: "auditor_queue_regate", detail: reason },
          // OUR write's stamp: anything after it makes this refuse (PT409).
          p_expected_updated_at: updatedAt,
        });
        // Null on success.
        return { error: error?.message ?? null };
      },
    });
    // Close the run row honestly: failed only when there were failures and nothing moved.
    if (runId) {
      // The same telemetry row every auditor run closes.
      await db.from("agent_runs").update({
        // Mixed results stay succeeded with error_count set, as in the main run below.
        status: report.failures.length > 0 && report.dropped.length === 0 ? "failed" : "succeeded",
        // Closed now.
        finished_at: new Date().toISOString(),
        // Rows judged.
        rows_in: report.checked,
        // Rows dropped.
        rows_out: report.dropped.length,
        // Per-row errors, so a run that moved nothing reads as a problem.
        error_count: report.failures.length,
        // The first three distinct reasons, bounded, for the health page.
        error_detail: report.failures.length > 0 ? [...new Set(report.failures.map((f) => f.error))].slice(0, 3).join(" | ").slice(0, 500) : null,
      }).eq("id", runId);
    }
    // The tally, for the drain log.
    return jsonResponse(200, { success: true, mode: "regate_queue", ...report });
  }

  // NO "latest master" read here any more. This used to load `version desc limit 1` and audit
  // every row against it, so a master uploaded after tailoring became the ground truth for
  // resumes built from an older one. Masters are now loaded per batch, by each row's pin,
  // after the queue read below (see pinned-master.ts).

  // Extract limit query parameter from request URL
  const limitParam = new URL(req.url).searchParams.get("limit");

  // Determine batch size limit from request URL parameter
  const batchSize = resolveBatchSize(limitParam);

  // `applicationId` was parsed and validated above, before the run row was opened.
  // Query the queue: fresh `tailored` rows, plus rows stranded between the two RPCs
  const { data: rows, error: rowsError } = await db
    // Target applications table
    .from("applications")
    // `status` is selected so the loop can tell a fresh row from a stranded one
    // `applications.master_version` is deliberately NOT selected: it was null on every live row on
    // 2026-10-08, and only since fbd28f9f (that day) does the tailor write it, copied from
    // `tailored_profile.master_version` (_shared/tailor/persist.ts). Rows tailored before that can
    // still hold null, so the pin is read from `tailored_profile.master_version`, the source the
    // column copies.
    // The job's four gate inputs plus discovered_via, for the pre-gate re-check below. A plain
    // (left) embed, not `!inner`: a row whose job is missing must surface as a per-row failure,
    // not vanish from the queue (auditorPreGateDrop throws on a null embed).
    // ats_job_id + BOARD_HINT_SELECT (which carries ats_provider): the already-applied key (W2) and the Ashby hints (R).
    // salary_min/max/currency (S20, 2026-11-24): the pre-gate re-check's salary band reads them (absent = keep).
    .select(`id, status, tailored_profile, tailor_refs, jobs(title, description_raw, location_raw, min_experience_years, discovered_via, ats_job_id, salary_min, salary_max, salary_currency, ${BOARD_HINT_SELECT})`)
    // `audit_clean`/`audit_flagged` are only ever left behind by a failed second hop
    .in("status", ["tailored", "audit_clean", "audit_flagged"])
    // Narrow to the one requested row; the status filter stays, so a wrong-status id yields
    // zero rows. An empty match object is a no-op when untargeted.
    .match(applicationId !== null ? { id: applicationId } : {})
    // Order by created_at ascending
    .order("created_at", { ascending: true })
    // Limit batch size
    .limit(batchSize);

  // Handle applications queue read error
  if (rowsError) return await failRun(503, "queue_unreadable", rowsError.message);

  // The pin lives in the resolved resume: the tailor's validator refuses output whose version
  // differs from the master it loaded and stamps it there (validator.ts:431-433, :776). Only
  // `tailored` rows are audited, so only their pins decide which masters to load.
  const pinOf = (row: { tailored_profile: unknown }): unknown =>
    // Optional chaining: a null profile yields undefined, which resolves to "unpinned".
    (row.tailored_profile as { master_version?: unknown } | null)?.master_version;
  // Distinct, shape-checked pins for this batch; invalid ones are reported per row below.
  const pins = collectPins((rows ?? []).filter((row) => row.status === "tailored").map((row) => ({ master_version: pinOf(row) })));

  // Exactly the pinned versions, one query. RLS scopes master_profiles to the signed-in
  // owner (createAuthorizedAppUserClient, W15), and versions are immutable (forbid_update/forbid_delete).
  const mastersByVersion = new Map<number, MasterProfile>();
  // Skip the round trip when nothing is pinned; `.in()` with an empty list is pointless.
  if (pins.length > 0) {
    // Same table and columns as the old latest-master read, filtered to the pins instead.
    const { data: masterRows, error: masterError } = await db.from("master_profiles").select("profile, version").in("version", pins);
    // A failed read is an error for the whole run, never a reason to audit against something else.
    if (masterError) return await failRun(503, "master_profile_unreadable", masterError.message);
    // Index by version so each row resolves its own pin with an exact lookup.
    for (const m of masterRows ?? []) mastersByVersion.set(m.version as number, m.profile as MasterProfile);
  }

  // Today's gate config, read once per run and only when a fresh `tailored` row needs it
  // (stranded rows are past the audit and have no auditor edge except awaiting_approval).
  const needsGate = (rows ?? []).some((row) => row.status === "tailored");
  // Loaded before the loop so a failed read stops the run before any row moves, as in the matcher.
  // The cast: checking supabase-js's deeply generic builder against ConfigReader's self-chaining
  // `eq` overflows the compiler (TS2589); the reads it makes are exactly the matcher's.
  const gateConfig = needsGate ? await loadPreGatePreferences(db as unknown as ConfigReader) : null;
  // A failed read is a run failure, never "no config" (which would pass every row).
  if (gateConfig?.kind === "error") return await failRun(503, gateConfig.code, gateConfig.message);

  // W2 (2026-11-21): today's application history, read once and only when a `tailored` row will be checked. The
  // screener's own query, so the set the auditor checks is exactly the set the screener checks at insert time.
  // The cast: the port takes any `from`-shaped client; supabase-js's generic builder overflows tsc against it (TS2589).
  const historyKeys = needsGate ? auditorAppliedKeys(await supabaseScreenQueries(db as unknown as { from(table: string): unknown }, new Date()).applicationHistory(), "committed_and_queued") : null;
  // A failed read stops the run before any row moves: an empty set would pass every retitled copy.
  if (historyKeys !== null && !historyKeys.ok) return await failRun(503, "history_unreadable", historyKeys.reason);
  // The set itself; empty only when no row needs it (needsGate false), in which case the loop never reads it.
  const appliedKeys: ReadonlySet<string> = historyKeys?.ok ? historyKeys.keys : new Set<string>();

  // Initialize total audited counter
  let auditedCount = 0;

  // Stranded rows moved on to awaiting_approval this run — reported separately because
  // they were audited by an EARLIER run, and counting them as audited would overstate
  let resumedCount = 0;

  // Rows failed for a permanent reason, so they stop blocking the head of the queue
  let failedCount = 0;

  // Initialize clean applications counter
  let cleanCount = 0;

  // Initialize flagged applications counter
  let flaggedCount = 0;

  // Track per-row failures array
  const failures: Array<{ applicationId: string; error: string }> = [];

  // Extract application rows array or empty array fallback
  const applicationRows = rows ?? [];

  // Iterate over each application row in queue sequentially
  for (const row of applicationRows) {
    // Try auditing row
    try {
      // A stranded row: the audit already ran and wrote its findings, only the hop into
      // the human queue failed. Retry that hop alone — re-auditing would rewrite findings
      // a run already committed and could flip the verdict under a newer master.
      if (row.status === "audit_clean" || row.status === "audit_flagged") {
        // `audit_clean|audit_flagged -> awaiting_approval` is the auditor's edge (:126-127)
        const resumed = await db.rpc("advance_application_status", {
          // Application ID
          p_application_id: row.id,
          // The human queue
          p_to_status: "awaiting_approval",
          // Acting agent identity
          p_agent: "auditor",
          // The verdict is the status it was stranded at; flagged as a resumed hop
          p_detail: { audit_verdict: row.status, resumed_after_stranding: true },
        });

        // Still stranded: reported, and retried again next run
        if (resumed.error) failures.push({ applicationId: row.id, error: resumed.error.message });
        // Moved on
        else resumedCount += 1;

        // Nothing else to do for an already-audited row
        continue;
      }

      // THE LAST GATE (leak 1, 2026-11-05): re-judge the job with today's pre-gate before any
      // audit work, so a row that passed the matcher under an older gate never reaches a human.
      // gateConfig is non-null here: this row is `tailored`, so needsGate was true above.
      const drop = gateConfig?.kind === "ok" ? auditorPreGateDrop(row.jobs as unknown as AuditorJobEmbed | null, gateConfig.preferences) : null;
      // An objection: off the queue with the gate's code, through the auditor's one exit.
      if (drop !== null) {
        // `tailored -> failed` is the auditor's only non-audit edge (live graph, 2026-11-05).
        const gateMove = await db.rpc("advance_application_status", {
          // Application ID
          p_application_id: row.id,
          // Off the queue; a human can send it back (failed -> passed_filters)
          p_to_status: "failed",
          // Acting agent identity
          p_agent: "auditor",
          // The gate's code and words, in the matcher's detail shape, with this stage named
          p_detail: { reason: drop.code, stage: "auditor_pre_gate", detail: drop.reason },
        });
        // A refused move leaves the row in place; report it rather than count it
        if (gateMove.error) failures.push({ applicationId: row.id, error: gateMove.error.message });
        // Counted with the other permanent failures; the drain reads `failed` as advanced
        else failedCount += 1;
        // Never audited, never shown to Teja
        continue;
      }

      // ALREADY APPLIED, RE-CHECKED (W2, 2026-11-21): a retitled copy inserted before its original was applied
      // (Canonical 111d1ff4 vs 8e9d58ce) passed the screener's insert-time check; this is the last chance to stop it.
      const appliedDrop = auditorAlreadyAppliedDrop(row.jobs as unknown as AuditorJobEmbed | null, appliedKeys);
      // A match: off the queue through the same `tailored -> failed` exit as the pre-gate above.
      if (appliedDrop !== null) {
        // No migration needed: tailored -> failed is already the auditor's edge.
        const appliedMove = await db.rpc("advance_application_status", {
          // Application ID
          p_application_id: row.id,
          // Off the queue; a human can still send it back (failed -> passed_filters)
          p_to_status: "failed",
          // Acting agent identity
          p_agent: "auditor",
          // The screener's code, with this stage named so the event log says where it was caught
          p_detail: { reason: appliedDrop.code, stage: "auditor_already_applied", detail: appliedDrop.reason },
        });
        // A refused move leaves the row in place; report it rather than count it
        if (appliedMove.error) failures.push({ applicationId: row.id, error: appliedMove.error.message });
        // Counted with the other permanent failures
        else failedCount += 1;
        // Never audited, never shown to Teja
        continue;
      }

      // Extract resolved tailored resume JSON
      const resume = row.tailored_profile as ResolvedResume | null;

      // Extract raw tailor refs JSON
      const tailorRefs = row.tailor_refs as TailoredProfile | null;

      // A `tailored` row with no profile is permanently unauditable — the tailor writes
      // the profile BEFORE the status (persist.ts), so this is damaged data, not a race.
      // Fail it (`tailored -> failed` is allowed for the auditor, :123) rather than leave
      // it at the head of an oldest-first queue blocking every row behind it forever
      if (!resume) {
        // Through the RPC — a bare status update is refused by the guard with 42501
        const failMove = await db.rpc("advance_application_status", {
          // Application ID
          p_application_id: row.id,
          // Off the queue for good
          p_to_status: "failed",
          // Acting agent identity
          p_agent: "auditor",
          // The reason, for the dashboard
          p_detail: { reason: "missing_tailored_profile" },
        });

        // A refused move leaves the row in place; report it rather than count it
        if (failMove.error) failures.push({ applicationId: row.id, error: failMove.error.message });
        // Counted as failed, separately from transient errors
        else failedCount += 1;

        // Skip to next application row
        continue;
      }

      // The master this row was TAILORED against; anything but `pinned` fails closed below.
      const pinned = resolvePinnedMaster(pinOf(row), mastersByVersion);

      // No trustworthy ground truth. Falling back to the latest master is the bug this replaced
      // (CLAUDE.md §5), so the row is failed with a named reason, like a missing profile above:
      // the pin cannot appear later (the profile is written once by the tailor), and leaving
      // the row would block the oldest-first queue behind it forever.
      if (pinned.kind !== "pinned") {
        // Through the RPC; `tailored -> failed` is the auditor's edge (:123).
        const failMove = await db.rpc("advance_application_status", {
          // Application ID
          p_application_id: row.id,
          // Off the queue for good
          p_to_status: "failed",
          // Acting agent identity
          p_agent: "auditor",
          // The verdict object itself, so the dashboard shows which pin problem it was.
          p_detail: { reason: `master_pin_${pinned.kind}`, pin: pinned },
        });
        // A refused move leaves the row in place; report it rather than count it
        if (failMove.error) failures.push({ applicationId: row.id, error: failMove.error.message });
        // Counted as failed, separately from transient errors
        else failedCount += 1;
        // Never audit this row against anything
        continue;
      }

      // THE CONTENT-RULES GATE (Teja, 2026-11-08): a resume that breaks the content rules (3 projects, a thin
      // Aczen entry, too few certifications...) never reaches a human. It runs HERE, not with the job pre-gate
      // above, because every floor is min(rule, master) and the pinned master only exists from this line on;
      // it still runs before auditApplicationAt and before any `awaiting_approval` hop below. A malformed resume
      // or master throws inside it, which the catch below turns into a reported per-row failure, never a pass.
      const contentDrop = auditorContentRulesDrop(resume, pinned.master);
      // Broken rules: off the queue through the auditor's one non-audit exit, like the pre-gate.
      if (contentDrop !== null) {
        // `tailored -> failed` is the auditor's only non-audit edge (live graph, 2026-11-05); no new transition.
        const contentMove = await db.rpc("advance_application_status", {
          // Application ID
          p_application_id: row.id,
          // Off the queue; a human can send it back (failed -> passed_filters) after a re-tailor
          p_to_status: "failed",
          // Acting agent identity
          p_agent: "auditor",
          // The pre-gate's detail shape; its own stage name, because this judged the resume, not the job
          p_detail: { reason: contentDrop.code, stage: "auditor_content_rules", detail: contentDrop.reason },
        });
        // A refused move leaves the row in place; report it rather than count it
        if (contentMove.error) failures.push({ applicationId: row.id, error: contentMove.error.message });
        // Counted with the other permanent failures; the drain reads `failed` as advanced
        else failedCount += 1;
        // Never audited, never shown to Teja
        continue;
      }

      // THE MASTER-FACTS GATE (tailor #5 parcel 1, 2026-11-21; master-facts.ts): every printed employer, role, date,
      // school, project and award line must be the pinned master's (or an allow-listed Aczen title), and the headline
      // must be a title the master says he HELD (S46, Teja 2026-11-24 14:55; no job-title argument any more). FamPay
      // reached Teja retitled "Data Analyst Intern" with this auditor silent. Same exit and same failure handling as the
      // content rules above; a throw is a per-row failure.
      const factsDrop = auditorMasterFactsDrop(resume, pinned.master);
      // A misstated fact: off the queue through the same `tailored -> failed` edge.
      if (factsDrop !== null) {
        // The auditor's one non-audit edge; no new transition, no migration.
        const factsMove = await db.rpc("advance_application_status", {
          // Application ID
          p_application_id: row.id,
          // Off the queue; a human can send it back after a re-tailor
          p_to_status: "failed",
          // Acting agent identity
          p_agent: "auditor",
          // Its own stage name, so the event says which gate judged it
          p_detail: { reason: factsDrop.code, stage: "auditor_master_facts", detail: factsDrop.reason },
        });
        // A refused move leaves the row in place; report it rather than count it
        if (factsMove.error) failures.push({ applicationId: row.id, error: factsMove.error.message });
        // Counted with the other permanent failures
        else failedCount += 1;
        // Never audited, never shown to Teja
        continue;
      }

      // The posting the row was tailored for, already in the select (:224) for the pre-gate; a missing
      // job or text skips only the jd_keyword_dropped check (P2 #17, 2026-11-07), never the audit.
      const jobDescription = (row.jobs as unknown as AuditorJobEmbed | null)?.description_raw ?? null;

      // Execute anti-fabrication audit against the PINNED master profile, with the posting for the
      // dropped-keyword check, AT this row's audit moment: an education entry still in progress NOW must say so
      // (brief 5 B.2, 2026-12-04). The clock is read here, once per row, never inside the detector.
      const outcome = auditApplicationAt(pinned.master, resume, tailorRefs, jobDescription, new Date());

      // Step 1: Write audit findings array into applications table row
      const findingsWrite = await db
        // Target applications table
        .from("applications")
        // Update audit_findings column
        .update({ audit_findings: outcome.findings })
        // Scoped to current row ID
        .eq("id", row.id);

      // Handle payload write error
      if (findingsWrite.error) {
        // Record failure
        failures.push({ applicationId: row.id, error: findingsWrite.error.message });

        // Skip to next application row
        continue;
      }

      // Step 2: Advance status tailored -> audit_clean or audit_flagged via guarded RPC
      const transitionResult = await db.rpc("advance_application_status", {
        // Application ID
        p_application_id: row.id,
        // Target status (audit_clean or audit_flagged)
        p_to_status: outcome.status,
        // Acting agent identity
        p_agent: "auditor",
        // Detail object
        // The version actually audited against, so the event records this row's ground truth.
        p_detail: { findings_count: outcome.findings.length, master_version: pinned.version },
      });

      // Handle first status transition error
      if (transitionResult.error) {
        // Record failure
        failures.push({ applicationId: row.id, error: transitionResult.error.message });

        // Skip to next application row
        continue;
      }

      // Step 3: Advance status audit_clean/audit_flagged -> awaiting_approval via guarded RPC
      const approvalTransition = await db.rpc("advance_application_status", {
        // Application ID
        p_application_id: row.id,
        // Target status awaiting_approval
        p_to_status: "awaiting_approval",
        // Acting agent identity
        p_agent: "auditor",
        // Detail object
        p_detail: { audit_verdict: outcome.status, findings_count: outcome.findings.length },
      });

      // Handle second status transition error
      if (approvalTransition.error) {
        // Record failure
        failures.push({ applicationId: row.id, error: approvalTransition.error.message });

        // Skip to next application row
        continue;
      }

      // Increment total audited count
      auditedCount += 1;

      // Increment clean vs flagged counters
      if (outcome.isClean) {
        // Increment clean count
        cleanCount += 1;
      } else {
        // Increment flagged count
        flaggedCount += 1;
      }
    } catch (err) {
      // Construct error message string
      const errMsg = err instanceof Error ? err.message : String(err);

      // Record exception error for row
      failures.push({
        // Application ID
        applicationId: row.id,
        // Error message string
        error: errMsg,
      });
    }
  }

  // HONEST FINAL STATUS. `failed` when there was work, none of it moved, and errors
  // explain why: the live matcher run seen 2026-10-04 (rows_in 10, rows_out 0,
  // error_count 10) was stamped `succeeded`, the silent stop agent_runs exists to catch.
  // Mixed results stay `succeeded` with error_count set: `agent_run_status` has no
  // `partial` (enums.sql:190), and an empty queue (rows_in 0) is idle, not broken.
  const runStatus = applicationRows.length > 0 && auditedCount + resumedCount === 0 && failures.length > 0 ? "failed" : "succeeded";
  // The first few DISTINCT reasons, capped: ten rows failing the same way is one fact,
  // and error_detail is a health-page line, not a log. Null on a clean run so a stale
  // reason never sits beside error_count 0.
  const errorDetail = failures.length > 0
    // Set dedupes, slice(0, 3) keeps it short, slice(0, 500) bounds a pathological message.
    ? [...new Set(failures.map((f) => f.error))].slice(0, 3).join(" | ").slice(0, 500)
    : null;

  // Close the agent_runs telemetry record with the honest status
  if (runId) {
    // Update agent run record
    await db
      // Target agent_runs table
      .from("agent_runs")
      // Update fields
      .update({
        // Derived from the counters, never hard-coded: see runStatus above.
        status: runStatus,
        // The failure summary, so the health page says WHY and not just how many.
        error_detail: errorDetail,
        // Finished timestamp
        finished_at: new Date().toISOString(),
        // Rows in count
        rows_in: applicationRows.length,
        // Rows out: freshly audited plus stranded rows moved on
        rows_out: auditedCount + resumedCount,
        // Per-row errors, so a run that moved nothing reads as a problem, not as idle
        error_count: failures.length,
      })
      // Scoped by runId
      .eq("id", runId);
  }

  // Return successful execution JSON response
  return jsonResponse(200, {
    // The function ran to completion; per-row failures are in `failures` below
    success: true,
    // The same status written to agent_runs, so the dashboard and health page agree.
    status: runStatus,
    // The same failure summary, so the operator sees it without a DB query.
    error_detail: errorDetail,
    // Every master version this batch audited against; a batch can span several, so it is a
    // list. No worker/web code read the old single `master_version` field (grep 2026-10-08).
    master_versions: pins,
    // Only present on a targeted run, so the untargeted response shape is unchanged. `found: 0`
    // says "that id is not at this agent's input status", which an empty queue never could.
    ...(applicationId !== null ? { targeted: true, found: applicationRows.length } : {}),
    // Audited count
    audited: auditedCount,
    // Clean count
    clean: cleanCount,
    // Flagged count
    flagged: flaggedCount,
    // Stranded rows moved on to awaiting_approval
    resumed: resumedCount,
    // Rows failed for a permanent reason
    failed: failedCount,
    // Failures array
    failures,
  });
}));
