// Every agent-keyed worker CLI must refuse to start, before ANY network call, when
// APPLYY_AGENT_KEY is missing, empty or whitespace-only (T1, 2026-12-03).
//
// Whitespace is the case the old `if (!value)` guards missed: "   " is truthy, passed the
// check, and agentKeyHeaders then sent NO header, so the CLI signed in and failed late (42501).
//
// SUBPROCESSES, as in assist-cli.test.ts: each CLI runs main() on import. A `--import` preload
// replaces globalThis.fetch with a probe that prints FETCH_CALLED and throws, so "no network"
// is observed directly and nothing ever leaves the machine, even on a regression.
import { spawnSync } from 'node:child_process';
// Resolves the worker directory from this file, so the test runs from any cwd.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// The guard itself, for the unit cases (trim rule, never echoing the value).
import { requireAgentKeyHeaders } from '../src/agent-key-required.ts';

// The worker package root, where `src/cli/*.ts` resolve.
const workerDir = fileURLToPath(new URL('..', import.meta.url));
// The fetch probe: any fetch (supabase-js sign-in included) marks stderr and fails at once.
const fetchProbe =
  'data:text/javascript,globalThis.fetch=async()=>{process.stderr.write("FETCH_CALLED\\n");throw new Error("fetch blocked by test")}';
// The CLIs that send the agent key, with arguments that get each one past its own parsing.
const clis: ReadonlyArray<readonly [string, readonly string[]]> = [
  // The applier: no flags needed.
  ['apply', []],
  // The kit: no --id selects the sweep, which still needs the key.
  ['apply-kit', []],
  // Assist: a well-formed id, so usage parsing is not the gate.
  ['assist', ['--id', '00000000-0000-4000-8000-000000000000']],
  // The scout on cron: no flags needed.
  ['scout', []],
  // The remote-feed scout: its duplicate sweep advances rows as scout_aggregator, so a keyless run
  // would sign in and insert, then fail every sweep move with 42501 (reviewer, 2026-12-04).
  ['scout-remote', []],
];

/** Runs one CLI with the probe preloaded and exactly `extra` added to a minimal environment. */
function runCli(name: string, args: readonly string[], extra: Record<string, string>) {
  // Built from scratch, never spread from process.env, so Teja's real key cannot leak in.
  const env = {
    // Needed to resolve the node binary's own dependencies on every OS.
    PATH: process.env.PATH ?? '',
    // Windows refuses to start some processes without it.
    SystemRoot: process.env.SystemRoot ?? '',
    // Loopback discard port: unreachable even if the probe were bypassed.
    SUPABASE_URL: 'http://127.0.0.1:9',
    // Present so only the agent key can be the missing variable.
    SUPABASE_ANON_KEY: 'anon-test',
    // Same reason.
    APPLYY_APP_USER_EMAIL: 'nobody@example.test',
    // Same reason.
    APPLYY_APP_USER_PASSWORD: 'x',
    // The per-test variation.
    ...extra,
  };
  // Synchronous: nothing to do until the process exits; 60 s caps a hang.
  return spawnSync(process.execPath, ['--import', fetchProbe, `src/cli/${name}.ts`, ...args], {
    // Relative CLI paths resolve from the worker root.
    cwd: workerDir,
    // The hand-built environment above.
    env,
    // Strings, so stderr can be searched.
    encoding: 'utf8',
    // A hung CLI fails the test instead of the runner.
    timeout: 60_000,
  });
}

describe('requireAgentKeyHeaders', () => {
  it('refuses missing, empty and whitespace-only keys', () => {
    // Absent, empty, spaces, and a tab/newline mix: all four are "not set".
    for (const env of [{}, { APPLYY_AGENT_KEY: '' }, { APPLYY_AGENT_KEY: '   ' }, { APPLYY_AGENT_KEY: '\t\r\n' }]) {
      expect(() => requireAgentKeyHeaders(env)).toThrow('APPLYY_AGENT_KEY is not set');
    }
  });

  it('sends a padded key trimmed, matching agentKeyHeaders and the seeded hash', () => {
    // The DB hashes what arrives; agentKeyHeaders trims, so a pasted trailing newline still matches.
    expect(requireAgentKeyHeaders({ APPLYY_AGENT_KEY: '  k-123\n' })).toEqual({ 'x-applyy-agent-key': 'k-123' });
  });
});

describe.each(clis)('%s CLI startup guard', (name, args) => {
  // The three shapes of "missing" a shell or a GitHub secret actually produces.
  it.each([
    ['absent', {}],
    ['empty', { APPLYY_AGENT_KEY: '' }],
    ['whitespace', { APPLYY_AGENT_KEY: '   ' }],
  ])(`${name} exits 1 with no fetch when the key is %s`, (_label, extra) => {
    // One run per shape.
    const result = runCli(name, args, extra);
    // Non-zero exit is what CI and a human notice.
    expect(result.status).toBe(1);
    // Names the variable, so the fix is obvious.
    expect(result.stderr).toContain('APPLYY_AGENT_KEY is not set');
    // Stopped before the network: the probe never fired.
    expect(result.stderr).not.toContain('FETCH_CALLED');
  }, 70_000);

  it(`${name} passes the guard with a set key (probe control)`, () => {
    // A fake key: the probe throws on the first fetch, so nothing real is reached.
    const result = runCli(name, args, { APPLYY_AGENT_KEY: 'fake-agent-key' });
    // Past the guard: no refusal message.
    expect(result.stderr).not.toContain('APPLYY_AGENT_KEY is not set');
    // And the probe DID fire, which proves the "no FETCH_CALLED" assertions above are not vacuous.
    expect(result.stderr).toContain('FETCH_CALLED');
  }, 70_000);
});
