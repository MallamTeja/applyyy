// S39 (2026-12-04): the matcher must not pass a row whose own scoring names a hard blocker.
// score-threshold.test.ts proves the decision; this file proves index.ts actually FEEDS it,
// because a decision nobody calls with the blockers guards nothing. Source scan, as
// seniority.test.ts and pacer.test.ts do: index.ts is a Deno entrypoint node cannot import.

// node:test, the runner every edge suite uses.
import { test } from "node:test";
// Strict asserts, so a near-miss is never treated as equal.
import assert from "node:assert/strict";
// The source of index.ts, read as text.
import { readFileSync } from "node:fs";

// Read once; every test below scans the same text.
const src = readFileSync(new URL("./index.ts", import.meta.url), "utf8");

test("index.ts passes the scorer's hard blockers into decideScoreThreshold", () => {
  // The literal seniority.test.ts also pins, followed by the blockers as the third argument.
  assert.match(src, /decideScoreThreshold\(adjustedScore, isHumanPicked\(job\?\.discovered_via\), matchScore\.hardBlockers\)/);
});

test("index.ts gives the scorer the configured experience ceiling, not a literal", () => {
  // The same loader value the pre-gate's experience_ceiling twin reads.
  assert.match(src, /experienceCeilingYears: preGatePreferences\.experienceMaxYears,/);
});

test("index.ts records the blockers in the advance event and the reasoning note", () => {
  // The event detail, so blocker drops are countable from application_events alone.
  assert.match(src, /hard_blockers: matchScore\.hardBlockers,/);
  // The card note, beside the seniority note.
  assert.match(src, /\[hard blockers: \$\{matchScore\.hardBlockers\.join\(", "\)\}\]/);
});
