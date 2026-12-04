// Tests for the agent-key header: the proof a machine agent sends so the database lets it
// claim a machine identity (migration 20261008160000). Two halves:
//   1. the pure builder, agentKeyHeaders;
//   2. the WIRING: every client that advances status as a machine agent must use it.
// The wiring half reads source, because client.ts imports `jsr:` (unresolvable under
// node --test, see gates.ts:4) and the worker CLIs build clients inline with no seam. It
// asserts the code SHAPE of the options line, never a bare word (CLAUDE.md §3).
// Run from the repo root: node --test "supabase/functions/_shared/db/*.test.ts"
// node:test, as every test in this tree (deno.json excludes *.test.ts).
import { test } from "node:test";
// Strict asserts.
import assert from "node:assert/strict";
// Reads the client sources for the wiring checks.
import { readFileSync } from "node:fs";
// The builder under test, written after these tests (red first).
import { AGENT_KEY_ENV_VAR, AGENT_KEY_HEADER, agentKeyHeaders } from "./agent-key.ts";

// Resolves a repo path from this file, so the test works from any cwd.
const source = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("a set key becomes exactly one lowercase x-applyy-agent-key header", () => {
  // Lowercase, because PostgREST lowercases names in request.headers and the SQL reads that.
  assert.deepEqual(agentKeyHeaders("s3cret"), { "x-applyy-agent-key": "s3cret" });
  // The exported name is the one the migration reads; a rename must break this test.
  assert.equal(AGENT_KEY_HEADER, "x-applyy-agent-key");
  // And the env var both runtimes and the runbook use.
  assert.equal(AGENT_KEY_ENV_VAR, "APPLYY_AGENT_KEY");
});

test("an unset or blank key sends NO header rather than an empty one", () => {
  // Unset: before Teja sets the secret, clients must behave exactly as today.
  assert.deepEqual(agentKeyHeaders(undefined), {});
  // Null, for callers that normalise absence that way.
  assert.deepEqual(agentKeyHeaders(null), {});
  // Whitespace is the realistic copy-paste mistake; it is absence, not a key.
  assert.deepEqual(agentKeyHeaders("   "), {});
});

test("surrounding whitespace is trimmed, so a pasted secret still hashes to the seeded value", () => {
  // A trailing newline from `echo` or a dashboard paste would otherwise change the hash.
  assert.deepEqual(agentKeyHeaders("  s3cret\n"), { "x-applyy-agent-key": "s3cret" });
});

test("the edge client (createAppUserClient) attaches the agent key header", () => {
  // Every edge function that advances status builds its client here (recon 2026-10-08).
  const src = source("./client.ts");
  // The options object must carry the builder's output as global headers.
  assert.match(src, /global:\s*\{\s*headers:\s*agentKeyHeaders\(readEnv\(AGENT_KEY_ENV_VAR\)\)\s*\}/);
});

test("the agent-keyed worker CLIs fail closed on a missing key and attach the header", () => {
  // F3 T1 (2026-12-04): these CLIs no longer send agentKeyHeaders(process.env[...]) directly,
  // because that sends NO header for an unset key and the run only fails later at the DB.
  // They now call requireAgentKeyHeaders(), which throws on a missing key before any client exists.
  // Every worker CLI that builds an agent-keyed client; scout-remote.ts joined in the same F3 T1 round.
  const clis = ["apply.ts", "apply-kit.ts", "assist.ts", "scout.ts", "scout-remote.ts"];
  // Each CLI builds its own client inline, so each file is checked on its own.
  for (const name of clis) {
    // Resolve from this test file, so the check works from any cwd.
    const rel = `../../../../worker/src/cli/${name}`;
    // Read the CLI source once for the three shape checks below.
    const src = source(rel);
    // 1. The fail-closed helper is imported from the worker module that owns it.
    assert.match(src, /import\s*\{\s*requireAgentKeyHeaders\s*\}\s*from\s*'\.\.\/agent-key-required\.ts'/, `${rel}: import`);
    // 2. It is called and its result kept, so the throw happens before the client is built.
    assert.match(src, /const\s+agentHeaders\s*=\s*requireAgentKeyHeaders\(\)\s*;/, `${rel}: call`);
    // 3. That result is what the client sends as its global headers; nothing else is.
    assert.match(src, /global:\s*\{\s*headers:\s*agentHeaders\s*\}/, `${rel}: global headers`);
  }
});
