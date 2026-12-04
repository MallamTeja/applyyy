// Wiring checks for robots policy C (S16, 2026-11-24) in worker/src/cli/scout.ts, the cron scout.
//
// scout.ts runs main() on import, so no test can call it (same reason as scout-robots-defer.test.ts).
// The behaviour lives in tested modules (master-robots last-good.ts, last-good-store.ts,
// board-pages.ts); these checks pin that the CRON file actually turns it on, with a client whose
// writes the database accepts.
import { readFileSync } from 'node:fs';
// vitest, like every worker suite.
import { describe, expect, it } from 'vitest';

// The cron file's source, read once.
const source = readFileSync(new URL('../src/cli/scout.ts', import.meta.url), 'utf8');

describe('scout.ts wiring: robots policy C (S16)', () => {
  it('the scout client sends the agent key header, so last-good store writes are not refused (42501)', () => {
    // The store's put/mark RPCs require the agent key; since T1 (2026-12-03) the scout takes it from the same
    // required-key guard as apply.ts, which refuses a missing or blank key before any network call.
    expect(source).toMatch(/import \{ requireAgentKeyHeaders \} from '\.\.\/agent-key-required\.ts';/);
    // The guard is called inside main() BEFORE the client is built, so a keyless scout never signs in.
    const guardAt = source.indexOf('const agentHeaders = requireAgentKeyHeaders();');
    // Where main() starts: a rename would make indexOf return -1 and let any guardAt pass.
    const mainAt = source.indexOf('async function main(');
    // ...so main() must be found, or the ordering check below is vacuous.
    expect(mainAt).toBeGreaterThan(-1);
    // The guard sits inside main(), after its start.
    expect(guardAt).toBeGreaterThan(mainAt);
    // The createClient call that the scout signs in with...
    const createAt = source.indexOf('const client = createClient(');
    // ...found, or this check is vacuous.
    expect(createAt).toBeGreaterThan(guardAt);
    // Its options, up to the sign-in that follows.
    const options = source.slice(createAt, source.indexOf('signInWithPassword', createAt));
    // ...carry the headers the guard checked, never a literal key and never a second, unchecked env read.
    expect(options).toMatch(/global: \{ headers: agentHeaders \}/);
  });

  it('sets the last-good store after sign-in and before the first robots-gated read', () => {
    // Imported from the shared adapter, not re-implemented.
    expect(source).toMatch(/import \{ makeLastGoodStore, setRobotsLastGoodStore \} from '\.\.\/\.\.\/\.\.\/supabase\/functions\/_shared\/robots\/last-good-store\.ts';/);
    // Where the store is set.
    const setAt = source.indexOf('setRobotsLastGoodStore(makeLastGoodStore(client));');
    // The sign-in check it must follow (an unauthenticated client reads nothing under RLS).
    const signInAt = source.indexOf("throw new Error(`[applyy-scout] sign-in failed");
    // The first robots-gated reads: the detail get and the board read.
    const firstReadAt = Math.min(source.indexOf('robotsGatedGet(url)'), source.indexOf('await readBoardPages('));
    // All found, or the ordering check is vacuous.
    expect([setAt, signInAt, firstReadAt].every((at) => at > -1)).toBe(true);
    // After the sign-in...
    expect(setAt).toBeGreaterThan(signInAt);
    // ...and before any robots read, so the very first board already uses it.
    expect(setAt).toBeLessThan(firstReadAt);
  });
});
