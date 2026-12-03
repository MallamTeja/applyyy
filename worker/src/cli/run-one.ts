// Entry point for `pnpm --filter @applyy/worker run run-one -- --id <application uuid>`.
//
// Pushes ONE application through matcher -> tailor -> auditor by calling the deployed edge
// functions with ?application_id=, stopping at the first step that fails or does not move
// the row. Like assist.ts this is a composition root: env, sign-in and fetch live in main();
// the decisions are in runPipeline(), which takes every effect as a parameter so tests need
// no network.
import { pathToFileURL } from 'node:url';

// Fixed order = the status graph's order; each agent's only legal source is the previous output.
export const STEPS = ['matcher', 'tailor', 'auditor'] as const;

// The status each step's queue selects (matcher/index.ts, tailor/index.ts, auditor/index.ts).
// A closed map keyed by the STEPS union, so adding a step without its input status fails to
// compile instead of silently being skipped or always run.
export const STEP_INPUT_STATUS: Readonly<Record<(typeof STEPS)[number], readonly string[]>> = {
  // passed_filters -> scored | dropped_filter (matcher/index.ts:268)
  matcher: ['passed_filters'],
  // scored -> tailored (tailor/index.ts:194)
  tailor: ['scored'],
  // tailored -> audit_clean | audit_flagged -> awaiting_approval; it also picks up rows a
  // previous auditor run left at audit_clean/audit_flagged (auditor/index.ts:224)
  auditor: ['tailored', 'audit_clean', 'audit_flagged'],
};

// One pipeline step, as the closed union the step list is built from.
export type Step = (typeof STEPS)[number];

// THE RESUME STEPS (round 4, 2026-11-23). Resume mode may only finish a row Teja already started, so the matcher (the
// step that STARTS a scouted row) is not in this list at all: Teja 2026-11-18 21:45, "scouted jobs stop at Ready to
// tailor", no auto drain. A closed constant passed explicitly to runPipeline, so the matcher cannot be reached by a
// status that happens to match.
export const RESUME_STEPS: readonly Step[] = ['tailor', 'auditor'];

/* STALLED-ROW RESUME (orch round 4, 2026-11-23). WHY: the matcher -> tailor -> auditor chain runs only while a browser
   (apps/web pipelineRunner.ts) or a one-row call drives it, and the scheduled drain only re-gates (11-18). Three rows
   Teja started were stranded on 11-20/21: 957991ec (tailor failed on a 25 s Gemini timeout), 8a6bc0d6 (tailored, no
   auditor run ever followed), e2588ebc (tailor run never closed, reaped 6 h later). Nothing retried any of them.
   WHO "STARTED" A ROW. application_events carries no actor field that tells a click from a drain (every -> scored event
   is agent 'matcher' with the same detail keys). The discriminator is the CUTOVER: since the 11-18 drain change
   (postscreen-drain schedule = re-gate only, re-enabled 2026-11-18 23:10 IST = 17:40 UTC) every matcher run has been a
   one-row targeted call (agent_runs: 13 of 13 runs rows_in = 1, 11-20..11-23): a click, run-one, a pasted link
   (job-link-intake) or jd-refetch (Teja's S8 ruling sends those to approval). A batch drain scored rows only BEFORE it
   (6df33d5b, 06c55b79 at 2026-11-18 00:04 UTC). So: a row whose FIRST -> scored event is at or after the cutover was
   started by a human-chosen path; a row scored before it, or never scored (passed_filters), is not resumed. */
export const RESUME_CUTOVER_ISO = '2026-11-18T17:40:00Z';
// The cutover as epoch ms, parsed once from the literal above.
const RESUME_CUTOVER_MS = Date.parse(RESUME_CUTOVER_ISO);
// "Stuck": no status change for this long. Longer than any live chain (a click finishes in minutes; the tailor's
// worst case with retries is well under an hour), so an in-flight row is never resumed twice.
export const RESUME_STALE_MS = 6 * 60 * 60 * 1000;
// Rows per run: each resume can cost several Gemini calls, so a backlog drains over runs instead of one burst.
export const RESUME_MAX_ROWS = 5;
// The resume WINDOW: a row stalled longer than this is no longer retried. run-one writes nothing when a resume fails,
// so a row that fails every time (a tailor that always refuses, a JD that never fits) would otherwise be picked on
// every tick forever, and since the pick is oldest-first, five such rows would hold every slot and starve newer
// stalls. 72 h at 3 ticks a day is ~9 attempts. An expired row is logged by id so a human sees it.
export const RESUME_MAX_STALL_MS = 72 * 60 * 60 * 1000;
// The statuses a started row can stall at: after the matcher, before awaiting_approval.
export const RESUME_STATUSES: readonly string[] = ['scored', 'tailored', 'audit_clean', 'audit_flagged'];

/** One candidate row as main() reads it: the application and its first -> scored event, if any. */
export interface StalledCandidate {
  // applications.id.
  readonly id: string;
  // applications.status.
  readonly status: string;
  // applications.status_changed_at, as PostgREST returns it (ISO text).
  readonly statusChangedAt: string;
  // The earliest application_events.created_at with to_status 'scored'; null = never scored.
  readonly firstScoredAt: string | null;
}

// A timestamp by SHAPE, then parsed; anything else is null (CLAUDE.md section 6: Date.parse("-5") is a year).
function isoMs(value: string | null): number | null {
  // Absent is absent.
  if (value === null) return null;
  /* ISO date-time WITH a zone: "YYYY-MM-DD", "T" or a space, "HH:MM", optional seconds/fraction, then "Z" or an
     offset. The zone is required (2026-12-03): without one Date.parse reads LOCAL time, so the 6 h / 72 h windows
     would shift with the machine's timezone. PostgREST always sends an offset, so a zoneless value is malformed. */
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/.test(value)) return null;
  // Postgres text uses a space and "+00"; normalise both so Date.parse reads it as UTC.
  const ms = Date.parse(value.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'));
  // NaN is no answer.
  return Number.isFinite(ms) ? ms : null;
}

/** The ids to resume, oldest stall first, capped. Pure: `nowMs` is passed in so tests pin the clock. */
export function selectStalled(rows: readonly StalledCandidate[], nowMs: number): string[] {
  // The resume half of the partition; the expired half is only for main()'s log.
  return partitionStalled(rows, nowMs).resume;
}

/** Started, stalled rows split into those still inside the resume window (oldest first, capped) and those past it. */
export function partitionStalled(rows: readonly StalledCandidate[], nowMs: number): { resume: string[]; expired: string[] } {
  // Each row judged on its own; any unreadable timestamp keeps the row OUT (resuming spends Gemini, so fail closed).
  const picked = rows.flatMap((row) => {
    // Only the post-matcher, pre-approval statuses.
    if (!RESUME_STATUSES.includes(row.status)) return [];
    // When it was first scored; never scored means the matcher never ran on it: not started.
    const scoredMs = isoMs(row.firstScoredAt);
    // Scored before the cutover = possibly by the old batch drain: not provably Teja's.
    if (scoredMs === null || scoredMs < RESUME_CUTOVER_MS) return [];
    // When it last moved.
    const changedMs = isoMs(row.statusChangedAt);
    // Unreadable, or moved within the last 6 h (may still be in flight): leave it.
    if (changedMs === null || nowMs - changedMs < RESUME_STALE_MS) return [];
    // Selected, with its stall time for the ordering below.
    return [{ id: row.id, changedMs }];
  });
  // Past the window: retried enough; left for a human so it cannot hold a slot forever.
  const expired = picked.filter((p) => nowMs - p.changedMs > RESUME_MAX_STALL_MS).map((p) => p.id);
  // Inside the window, oldest stall first, then the cap.
  const resume = picked.filter((p) => nowMs - p.changedMs <= RESUME_MAX_STALL_MS).sort((a, b) => a.changedMs - b.changedMs).slice(0, RESUME_MAX_ROWS).map((p) => p.id);
  // Both halves.
  return { resume, expired };
}

// Shape check, not a lenient parse: the same regex the edge functions enforce server-side.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The two modes, as a closed union: one row by id, or the stalled-row resume. Never "the whole queue". */
export type RunMode = { readonly kind: 'one'; readonly id: string } | { readonly kind: 'resume_stalled' };

/** `--resume-stalled` alone, or `--id <uuid>`; both or neither is a usage error before any network call. */
export function parseMode(argv: readonly string[]): RunMode {
  /* Allow-list, not a lenient scan (2026-12-03): an unknown token used to be ignored, so a mistyped or imagined flag
     like "--dry-run" ran LIVE tailor + auditor calls. Exactly "--resume-stalled", or "--id <value>", nothing else. */
  const known = (argv.length === 1 && argv[0] === '--resume-stalled') || (argv.length === 2 && argv[0] === '--id');
  // Anything else (extra flags, typos, both modes) is a usage error before any network call.
  if (!known) throw new Error('usage: run-one --id <application uuid> | --resume-stalled');
  // The resume flag.
  const resume = argv.includes('--resume-stalled');
  // Resume mode carries no id.
  if (resume) return { kind: 'resume_stalled' };
  // Otherwise the existing id path, with its own shape check.
  return { kind: 'one', id: parseId(argv) };
}

/** One function call's outcome, reduced to what the decision needs. */
export interface StepResponse {
  // HTTP success; a 4xx/5xx body is data to print, never something to retry.
  ok: boolean;
  // Parsed JSON body, or raw text if it was not JSON.
  body: unknown;
}

/** Everything impure, injected. */
export interface PipelineDeps {
  // POSTs one edge function for the targeted id.
  callFunction: (step: string) => Promise<StepResponse>;
  // Reads the row's current status (null = row invisible or missing).
  readStatus: () => Promise<string | null>;
  // Output sink.
  log: (line: string) => void;
}

/** `--id <uuid>`, validated by shape; throws before any network call. */
export function parseId(argv: readonly string[]): string {
  // -1 means the flag is absent.
  const index = argv.indexOf('--id');
  // The token after the flag, if any.
  const value = index === -1 ? undefined : argv[index + 1];
  // A typo must not reach the server, and there is no "run everything" mode.
  if (!value || !UUID_RE.test(value)) throw new Error('usage: run-one --id <application uuid>');
  // Validated above.
  return value;
}

/** True when a 200 body still reports per-row failures or success:false. */
function bodyReportsFailure(body: unknown): boolean {
  // Non-object bodies cannot carry the fields; the status-advance check still guards them.
  if (typeof body !== 'object' || body === null) return false;
  // Loose view of the documented response fields.
  const b = body as { success?: unknown; failures?: unknown };
  // The functions answer 200 with per-row failures listed, so HTTP ok is not enough.
  return b.success === false || (Array.isArray(b.failures) && b.failures.length > 0);
}

/** Runs the given steps in order; returns the final status and whether every step advanced.
 *  `steps` is REQUIRED (STEPS for one row by id, RESUME_STEPS for the resume): a caller must say whether the matcher
 *  may run, so the resume path cannot start a scouted row by forgetting an argument. */
export async function runPipeline(deps: PipelineDeps, steps: readonly Step[]): Promise<{ completed: boolean; finalStatus: string | null }> {
  // Baseline, so "did not advance" is a comparison and not a guess.
  let current = await deps.readStatus();
  // Shown so a wrong starting status is obvious.
  deps.log(`start: status=${current}`);
  // Only the steps this caller allows, still in graph order.
  for (const step of steps) {
    // Resume support: a row that already passed this step (e.g. sits at 'scored' after a
    // tailor failure) must skip the matcher, whose queue is passed_filters only. Without
    // this, a resumed run stops at the matcher with "did not move" and never reaches the
    // step that actually failed.
    if (current === null || !STEP_INPUT_STATUS[step].includes(current)) {
      // Logged so a skip is visible, never silent.
      deps.log(`${step}: skipped (row at ${current}, step reads ${STEP_INPUT_STATUS[step].join('|')})`);
      // Nothing was called, so the baseline is unchanged.
      continue;
    }
    // One attempt only: automatic retries would re-spend Gemini quota on a row that failed.
    const res = await deps.callFunction(step);
    // Re-read rather than trust the response; the database is the source of truth.
    const next = await deps.readStatus();
    deps.log(`${step}: http_ok=${res.ok} status=${next}`);
    // Stop on HTTP error, reported failures, or a row that did not move.
    if (!res.ok || bodyReportsFailure(res.body) || next === current) {
      // The body explains why (e.g. targeted found:0 means wrong input status).
      deps.log(`stopped at ${step}; response body:\n${JSON.stringify(res.body, null, 2)}`);
      return { completed: false, finalStatus: next };
    }
    // Advance the baseline for the next step's comparison.
    current = next;
  }
  // The only place the human-review hint is earned.
  if (current === 'awaiting_approval' || current === 'audit_flagged') deps.log('open /approvals to review');
  // Every step moved the row.
  return { completed: true, finalStatus: current };
}

// Reads a required env var, failing loudly at startup.
function required(name: string): string {
  // Read at call time so the error names the variable.
  const value = process.env[name];
  // Blank and absent are the same mistake.
  if (!value) throw new Error(`${name} is not set.`);
  // Non-empty by the check above.
  return value;
}

// Minimal view of the SDK calls used here, typed locally like assist.ts does.
interface ClientLike {
  auth: {
    signInWithPassword: (c: { email: string; password: string }) => Promise<{
      error: { message: string } | null;
      data: { session: { access_token: string } | null };
    }>;
  };
  from: (t: string) => {
    select: (c: string) => {
      eq: (c: string, v: string) => {
        maybeSingle: () => Promise<{ data: { status: string } | null; error: { message: string } | null }>;
        // The resume's event read: eq(to_status) then in(application_id).
        in: (c: string, v: readonly string[]) => Promise<{ data: unknown[] | null; error: { message: string } | null }>;
      };
      // The resume's candidate read: status in the resume statuses.
      in: (c: string, v: readonly string[]) => Promise<{ data: unknown[] | null; error: { message: string } | null }>;
    };
  };
}

// A string field off an untrusted row, or null: the reads below validate shape before trusting a value (section 6).
function str(row: unknown, key: string): string | null {
  // Only a plain object has fields.
  if (typeof row !== 'object' || row === null) return null;
  // The value under that key.
  const value = (row as Record<string, unknown>)[key];
  // Non-blank strings only.
  return typeof value === 'string' && value !== '' ? value : null;
}

/** The resume's two reads, joined into candidates. Any malformed row is dropped (never resumed), any error throws. */
async function readStalledCandidates(client: ClientLike): Promise<StalledCandidate[]> {
  // Rows sitting between the matcher and approval; RLS scopes them to the signed-in user.
  const apps = await client.from('applications').select('id, status, status_changed_at').in('status', RESUME_STATUSES);
  // A failed read must fail the run, never look like "nothing stalled".
  if (apps.error) throw new Error(`candidate read failed: ${apps.error.message}`);
  // Shape-checked: a row missing any field is skipped.
  const rows = (apps.data ?? []).flatMap((row) => {
    // The three fields, each validated.
    const [id, status, changed] = [str(row, 'id'), str(row, 'status'), str(row, 'status_changed_at')];
    // All three, and an id the edge functions would accept.
    return id !== null && status !== null && changed !== null && UUID_RE.test(id) ? [{ id, status, changed }] : [];
  });
  // Nothing to look up.
  if (rows.length === 0) return [];
  // Every -> scored event of those rows (append-only table; the earliest one is when the matcher first ran).
  const events = await client.from('application_events').select('application_id, created_at').eq('to_status', 'scored').in('application_id', rows.map((r) => r.id));
  // Same rule: an error fails the run.
  if (events.error) throw new Error(`event read failed: ${events.error.message}`);
  // Earliest -> scored per row. ISO text from one column sorts chronologically as text.
  const firstScored = new Map<string, string>();
  // One pass over the events.
  for (const event of events.data ?? []) {
    // Both fields, validated.
    const [appId, at] = [str(event, 'application_id'), str(event, 'created_at')];
    // Skip a malformed event; the row then reads as never scored and is not resumed (fail closed).
    if (appId === null || at === null) continue;
    // Keep the earliest.
    const seen = firstScored.get(appId);
    // First sighting, or an earlier one.
    if (seen === undefined || at < seen) firstScored.set(appId, at);
  }
  // Joined; a row with no event keeps null, which selectStalled refuses.
  return rows.map((r) => ({ id: r.id, status: r.status, statusChangedAt: r.changed, firstScoredAt: firstScored.get(r.id) ?? null }));
}

// Impure wiring, same sign-in pattern as assist.ts.
async function main(): Promise<void> {
  // First, so a usage error costs nothing.
  const mode = parseMode(process.argv.slice(2));
  // Project endpoint.
  const url = required('SUPABASE_URL');
  // Public key; authority comes from the user JWT below.
  const anonKey = required('SUPABASE_ANON_KEY');
  // The ordinary Auth user the functions authorize.
  const email = required('APPLYY_APP_USER_EMAIL');
  // Never logged.
  const password = required('APPLYY_APP_USER_PASSWORD');
  // Dynamic import through a variable, as assist.ts does, to avoid unifying SDK types with ours.
  const specifier = '@supabase/supabase-js';
  // Narrowed to the few calls used here.
  const sdk = (await import(specifier)) as { createClient: (u: string, k: string, o?: unknown) => ClientLike };
  // ANON key + user JWT; RLS applies, no service role.
  const client = sdk.createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  // Yields a normal authenticated JWT.
  const auth = await client.auth.signInWithPassword({ email, password });
  // Never continue unauthenticated.
  if (auth.error || !auth.data.session) throw new Error(`sign-in failed: ${auth.error?.message ?? 'no session returned'}`);
  // Sent as Bearer: the functions check the caller is the app user.
  const token = auth.data.session.access_token;
  // The real effects for one row, shared by both modes.
  const depsFor = (id: string): PipelineDeps => ({
    callFunction: async (step) => {
      // The functions authorize the APP USER's JWT, so it goes in Authorization.
      const res = await fetch(`${url}/functions/v1/${step}?application_id=${id}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, apikey: anonKey },
      });
      // Text first: an error page must not crash the JSON parse and hide the body.
      const text = await res.text();
      // Raw text is the fallback body.
      let body: unknown = text;
      try {
        // Normal case: a JSON object.
        body = JSON.parse(text);
      } catch {
        // Keep the raw text; printing it is the point.
      }
      // Reduced to what the decision needs.
      return { ok: res.ok, body };
    },
    readStatus: async () => {
      // RLS scopes this to the signed-in user.
      const { data, error } = await client.from('applications').select('status').eq('id', id).maybeSingle();
      // A failed read must stop the run rather than look like "unchanged".
      if (error) throw new Error(`status read failed: ${error.message}`);
      // Null when the row is missing or invisible.
      return data?.status ?? null;
    },
    // Prefixed with the row, so a multi-row resume log reads per row.
    log: (line) => console.log(`[run-one ${id.slice(0, 8)}] ${line}`),
  });
  // One row by id: the original behaviour, all three steps.
  if (mode.kind === 'one') {
    // Run the pure flow with real effects.
    const result = await runPipeline(depsFor(mode.id), STEPS);
    // Last line, easy to grep.
    console.log(`[run-one] final status: ${result.finalStatus}`);
    // Non-zero so a wrapper can tell the pipeline stopped early.
    if (!result.completed) process.exitCode = 1;
    // Done.
    return;
  }
  // RESUME: which rows, from the live data, by the pure rule.
  const { resume: ids, expired } = partitionStalled(await readStalledCandidates(client), Date.now());
  // Said even when empty, so a quiet day is visible in the log.
  console.log(`[run-one] resume-stalled: ${ids.length} row(s) selected (cap ${RESUME_MAX_ROWS}): ${ids.join(', ') || 'none'}`);
  // Rows past the window are named, never silently forgotten: they need a human (open the row, or run-one --id).
  if (expired.length > 0) console.warn(`[run-one] resume-stalled: ${expired.length} row(s) stalled > ${RESUME_MAX_STALL_MS / 3_600_000} h, not retried, need a human: ${expired.join(', ')}`);
  // One row at a time: rows share the Gemini key pool, and sequential keeps the per-minute window calm.
  for (const id of ids) {
    // Tailor + auditor only; the matcher is not in RESUME_STEPS.
    const result = await runPipeline(depsFor(id), RESUME_STEPS);
    // Per-row outcome line.
    console.log(`[run-one] ${id} final status: ${result.finalStatus}`);
    // One stopped row makes the run red, but the others still get their turn.
    if (!result.completed) process.exitCode = 1;
  }
}

// Only when run directly, so tests can import the pure parts without side effects.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    // Printed in full: developer-facing tool.
    console.error('[run-one] failed:', error);
    // Non-zero exit; no status was written by this process.
    process.exitCode = 1;
  });
}
