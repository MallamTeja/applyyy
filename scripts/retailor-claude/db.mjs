// db.mjs — the harness's one DB route: supabase-js signed in as the app user, through RLS ("own applications").
// WHY NOT THE CLI: `supabase db query --linked` now answers 403 (login role / privileges) for every call (2026-12-02),
// and the owner's own session is the same path the web app uses, so RLS — not this script — decides what it may touch.

// createRequire so this ESM file can load supabase-js's CJS build, whose relative imports resolve (the ESM build's do not here).
import { createRequire } from "node:module";
// Resolves the repo root from this file's location, so the script works from any cwd.
import { fileURLToPath } from "node:url";

// The worker package depends on supabase-js; resolving from it reuses the repo's pnpm-store copy, nothing to install.
const { createClient } = createRequire(fileURLToPath(new URL("../../worker/package.json", import.meta.url)))("@supabase/supabase-js");

// Signs in once and returns the client plus the owner's user id; every caller needs both.
// `headers` (default none) lets write.mjs attach the tailor's agent key for its one status move; reads never pass it.
export async function signedInClient(headers = {}) {
  // The four values come from the repo .env via `node --env-file=.env`; named here so a missing one fails clearly.
  const need = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "APPLYY_APP_USER_EMAIL", "APPLYY_APP_USER_PASSWORD"];
  // Names only in the message, never values: secrets must not reach a terminal log.
  const missing = need.filter((k) => !process.env[k]);
  // Fail before any network call, with the fix in the message.
  if (missing.length) throw new Error(`missing env ${missing.join(", ")}: run node --env-file=.env from the repo root`);
  // No persisted session: a CLI run must not leave tokens on disk.
  // global.headers rides on every request, so the agent key reaches the RPC as PostgREST's request.headers GUC.
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, { auth: { persistSession: false }, global: { headers } });
  // The owner's session makes auth.uid() = user_id, which is what the RLS policy checks.
  const { data, error } = await sb.auth.signInWithPassword({ email: process.env.APPLYY_APP_USER_EMAIL, password: process.env.APPLYY_APP_USER_PASSWORD });
  // No session = every later read would return 0 rows under RLS and look like "not found"; stop here instead.
  if (error) throw new Error(`sign-in failed: ${error.message}`);
  // The caller needs the client for queries and the id to pin the master to the same owner.
  return { sb, userId: data.user.id };
}

// The statuses the harness may re-tailor; one list so fetch, write and the generated SQL can never disagree.
// approved added by Teja 2026-12-02 (re-tailor the approved rows too).
export const RETAILOR_STATUSES = ["awaiting_approval", "approved"];
// FIRST tailor of a never-tailored row (2026-12-02): the tailor's own source status. Kept OUT of RETAILOR_STATUSES so
// update.sql (no status move) can never match it; only write.mjs's scored branch (write + tailor's edge) handles it.
export const FIRST_TAILOR_STATUS = "scored";
