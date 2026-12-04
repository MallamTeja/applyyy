// The agent-key header, REQUIRED: the one startup guard every agent-keyed worker CLI calls.
//
// WHY. The database refuses machine-agent calls (advance_application_status, claim_applications,
// release_application_claim, sweep_stale_claims, the robots last-good writes) without the right
// `x-applyy-agent-key` header, fail-closed since 20261102210000. `agentKeyHeaders` turns a missing,
// empty or whitespace-only key into NO header, so a CLI that only checked `!value` still signed in
// with "   " and failed late, after sign-in and sometimes after partial work.
//
// The guard returns the headers it checked, so the CLI cannot validate one value and send another:
// the trim rule lives only in agentKeyHeaders, and this file asks it for the positive shape.
import { AGENT_KEY_ENV_VAR, AGENT_KEY_HEADER, agentKeyHeaders } from '../../supabase/functions/_shared/db/agent-key.ts';

/** The agent-key headers for a Supabase client, or a thrown "APPLYY_AGENT_KEY is not set". */
export function requireAgentKeyHeaders(env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  // Built by the same builder the edge functions use, so a key with a trailing newline is sent
  // trimmed (the seeded hash is of the trimmed secret) and a blank one yields no header at all.
  const headers = agentKeyHeaders(env[AGENT_KEY_ENV_VAR]);
  // Positive shape (CLAUDE.md §6): the header must be present AND non-empty, not "no error seen".
  if (typeof headers[AGENT_KEY_HEADER] !== 'string' || headers[AGENT_KEY_HEADER].length === 0) {
    // Names the variable and the three ways it can be missing; never echoes the value.
    throw new Error(
      `${AGENT_KEY_ENV_VAR} is not set (missing, empty or whitespace). The database refuses every ` +
        'agent call without it (42501). Set it in the shell or the workflow secret; it is never committed.',
    );
  }
  // The checked headers, passed straight to createClient by the caller.
  return headers;
}
