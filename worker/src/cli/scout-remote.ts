// Scout-Remote CLI Runner — `pnpm --filter '@applyy/worker' run scout:remote [-- --dry-run]`
//
// Discovers remote jobs from open web feeds (RemoteOK, Jobicy, Arbeitnow) and queues
// them through the same safety and screening path as the ATS scout. Runs daily on
// .github/workflows/scout-remote.yml.
//
// This file is only the shell: env, sign-in, wiring the real HTTP fetch and the exit code. The
// run itself is worker/src/scout/remote-run.ts and the feed parsing is
// worker/src/scout/remote-feeds.ts, and the robots-gated feed GET is worker/src/scout/remote-fetch.ts,
// all tested; this file runs main() on import and
// therefore cannot be.

// The client the run writes through, signed in as the app user so RLS applies.
import { createClient } from '@supabase/supabase-js';
// The testable run.
import { runRemoteScout } from '../scout/remote-run.ts';
// The REQUIRED agent-key header (T1, 2026-12-03): the duplicate sweep (T12, 2026-11-10) advances rows as
// scout_aggregator, so a keyless run must stop before sign-in, not insert and then fail every sweep move (42501).
import { requireAgentKeyHeaders } from '../agent-key-required.ts';
// The feed GET behind the ATS scout's robots.txt gate (T2, 2026-12-03); it replaced a plain fetch here.
import { fetchFeedJson } from '../scout/remote-fetch.ts';

// A required env var, or a clear error naming it.
function required(name: string): string {
  // Read once.
  const value = process.env[name];
  // An empty secret is an unset secret in Actions.
  if (!value) throw new Error(`${name} is not set. Required for Scout-Remote runner.`);
  // Present.
  return value;
}

// The run: env, sign-in, then the shared run function.
async function main(): Promise<void> {
  // The rehearsal flag: --dry-run on the command line or SCOUT_DRY_RUN=true from the workflow.
  const dryRun = process.argv.includes('--dry-run') || process.env.SCOUT_DRY_RUN === 'true';
  // The kill-switch override, read the same two ways as scout.ts.
  const force = process.argv.includes('--force') || process.env.SCOUT_FORCE === 'true';
  // Checked first, before any network call: a missing, empty or whitespace key exits 1 here, named, instead of
  // signing in, inserting, and then failing every sweep move late (fail-closed since 20261102210000).
  const agentHeaders = requireAgentKeyHeaders();
  // The project and the app user's credentials.
  const client = createClient(required('SUPABASE_URL'), required('SUPABASE_ANON_KEY'), {
    // The duplicate sweep (T12, 2026-11-10) advances aggregator copies as scout_aggregator, which the database refuses
    // without the agent key. The SAME headers the guard checked, from the APPLYY_AGENT_KEY Actions secret, as in
    // cli/apply.ts and cli/scout.ts; never a second, unchecked env read.
    global: { headers: agentHeaders },
    // A runner has no browser storage and is thrown away after the run: never persist or refresh a session.
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // Sign in, so every read and write is the app user's under RLS.
  const auth = await client.auth.signInWithPassword({ email: required('APPLYY_APP_USER_EMAIL'), password: required('APPLYY_APP_USER_PASSWORD') });
  // No session: nothing can be read or written honestly.
  if (auth.error || !auth.data.user) throw new Error(`sign-in failed: ${auth.error?.message ?? 'no user'}`);
  // Said up front, so a log reader knows which kind of run this was.
  console.log(`[applyy-scout-remote] ${dryRun ? 'DRY RUN (no writes)' : 'live run'}${force ? ', kill switch overridden' : ''}`);
  // The run itself. Every feed GET asks robots.txt first; a refusal fails that feed, by name.
  const result = await runRemoteScout({ client, fetchJson: (url) => fetchFeedJson(url), now: new Date(), dryRun, force, log: (line) => console.log(`[applyy-scout-remote] ${line}`) });
  // A failed run turns the Actions tick red; the run row alone is only seen by someone already looking.
  if (result.status === 'failed') process.exitCode = 1;
}

// A crash leaves the agent_runs row 'running', the documented signature of a death
// (20260909234800_supporting_tables.sql), and exits non-zero.
main().catch((err) => {
  // The reason, for the Actions log.
  console.error('[applyy-scout-remote] fatal error:', err);
  // Red tick.
  process.exitCode = 1;
});
