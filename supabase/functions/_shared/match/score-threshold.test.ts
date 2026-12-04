// Tests for the score threshold — the decision that turns a fit score into a status move.
//
// WHAT THESE PROTECT is the one place a low score stops a job from reaching the Tailor.
// Before this gate every scored row advanced to `scored`, so a 5/100 match would be
// tailored, audited and queued for Teja exactly like a 90. Three ways it can go wrong:
//
//   1. THE BOUNDARY OFF BY ONE. 30 is the floor (the `weak` band's floor, Teja's ruling of
//      2026-11-07 22:45 IST; it was 45 before), so 30 must advance and 29 must drop.
//      A `>` where `>=` belongs drops the first reviewable job.
//   2. GARBAGE BECOMING A VERDICT. NaN compares false against everything, so a naive
//      `score < 30` reads NaN as "not below" and advances it. Missing data must never
//      become an answer — it must stay put and be reported.
//   3. THE WRONG SCALE. The scorer emits integers 0-100. A 0-1 fraction like 0.82 would
//      read as a near-zero score and be dropped silently; it must be refused instead.
import { test } from "node:test";
// Strict, so 45 and "45" never compare equal.
import assert from "node:assert/strict";
// The unit under test, plus the threshold constant, imported so the drop-reason rows below
// compare against it instead of restating it.
import { decideScoreThreshold, MATCH_ADVANCE_FLOOR } from "./score-threshold.ts";

// The threshold is pinned here on purpose: changing it must be a visible, reviewed edit
// to this test, not something that drifts in with an unrelated rubric change.
// History: 45 (moderate floor) from 25b4b5c 2026-10-05; lowered to 30 by Teja 2026-11-07 22:45 IST.
test("the advance floor is 30, the floor of the rubric's weak band (Teja, 2026-11-07)", () => {
  // If this fails, someone moved the floor — re-read the ruling history in score-threshold.ts first.
  assert.equal(MATCH_ADVANCE_FLOOR, 30);
});

// Table-driven so each boundary reads as one row and a missing case is visible.
const ADVANCES: ReadonlyArray<[number, string]> = [
  // The exact floor: the first `weak` score, which Teja asked to see (2026-11-07).
  [30, "weak"],
  // The top of weak: dropped under the old 45 floor, advances now.
  [44, "weak"],
  // The moderate (human-review) band floor, still a band edge in rubric.ts.
  [45, "moderate"],
  // Inside moderate.
  [59, "moderate"],
  // Good band floor.
  [60, "good"],
  // Strong band floor.
  [75, "strong"],
  // The top of the scale.
  [100, "strong"],
];

// Every score at or above the floor advances to `scored` and carries its band.
for (const [score, band] of ADVANCES) {
  test(`score ${score} advances to scored (${band})`, () => {
    // The whole decision is compared, so an extra or missing field also fails.
    assert.deepEqual(decideScoreThreshold(score, false, []), { kind: "advance", score, band });
  });
}

// Scores below the floor drop, with the score in the reason so the dashboard can show why.
const DROPS: ReadonlyArray<[number, string]> = [
  // One below the floor, the top of poor: the off-by-one this file exists to catch.
  [29, "poor"],
  // Mid poor.
  [15, "poor"],
  // The bottom of the scale is a real score, not a missing one.
  [0, "poor"],
];

// Every score below the floor drops to `dropped_filter`.
for (const [score, band] of DROPS) {
  test(`score ${score} drops (${band})`, () => {
    // drop_reason is a BARE code like the screener's `tech_gate`; the score lives in p_detail.
    assert.deepEqual(decideScoreThreshold(score, false, []), { kind: "drop", score, band, reason: "match_below_threshold" });
  });
}

// Inputs that are not a 0-100 integer. Each must be refused, never advanced or dropped.
const INVALID: ReadonlyArray<[unknown, string]> = [
  // NaN: the case a bare `<` comparison silently advances.
  [Number.NaN, "NaN"],
  // Null: a score that was never produced.
  [null, "null"],
  // Undefined: a field that was never read.
  [undefined, "undefined"],
  // A numeric string: right value, wrong type, so something upstream is mis-parsing.
  ["70", "string"],
  // Infinity: finite-ness is part of the shape.
  [Number.POSITIVE_INFINITY, "Infinity"],
  // Below the scale.
  [-1, "negative"],
  // Above the scale; the DB CHECK would reject it later anyway.
  [101, "over 100"],
  // The wrong scale: a 0-1 fraction. The scorer only emits integers (weightedTotal rounds).
  [0.82, "0-1 fraction"],
  // A non-integer on the right scale is still not what the scorer emits.
  [44.5, "non-integer"],
];

// Every invalid input fails closed: no status move, and a reason for the failures list.
for (const [input, label] of INVALID) {
  test(`invalid score (${label}) fails closed`, () => {
    // Read the decision once, so the assertions below inspect the same value.
    const decision = decideScoreThreshold(input, false, []);
    // Must be the refusal variant: neither advance nor drop.
    assert.equal(decision.kind, "invalid");
    // The reason names the problem, so the per-row failure entry is actionable.
    assert.match((decision as { reason: string }).reason, /^invalid_match_score:/);
  });
}

// --- humanPicked (2026-10-31): a job the human pasted by link is never dropped for its score ---

// The unit's second export, imported here beside its tests.
import { isHumanPicked } from "./score-threshold.ts";

test("humanPicked: a score below the floor still advances, with its honest band", () => {
  // 10 drops for a scouted row...
  assert.equal(decideScoreThreshold(10, false, []).kind, "drop");
  // ...and advances for a pasted one, keeping the real score.
  const picked = decideScoreThreshold(10, true, []);
  assert.equal(picked.kind, "advance");
  assert.equal(picked.kind === "advance" && picked.score, 10);
});

test("humanPicked: an unreadable score still fails closed", () => {
  // The pick waives the floor, never the shape check.
  assert.equal(decideScoreThreshold(Number.NaN, true, []).kind, "invalid");
  assert.equal(decideScoreThreshold("80", true, []).kind, "invalid");
});

test("isHumanPicked: only an array holding 'manual' counts", () => {
  // The marker job-link-intake writes.
  assert.equal(isHumanPicked(["manual"]), true);
  // Alongside a board source, after a scouted row was pasted.
  assert.equal(isHumanPicked(["greenhouse", "manual"]), true);
  // Every malformed or absent value is "not picked", so it can never wave a row past the floor.
  for (const value of [undefined, null, "manual", [], ["greenhouse"], { 0: "manual" }]) assert.equal(isHumanPicked(value), false, JSON.stringify(value));
});

// --- hard blockers (S39, 2026-12-04): the model named a reason the posting rules Teja out ---

// A high score does not outrank a stated blocker: an 88 that needs on-site work abroad is unfit.
test("a score of 88 with ['foreign_onsite'] drops as match_hard_blocker", () => {
  // The whole decision, so the band and score still travel with the drop.
  assert.deepEqual(decideScoreThreshold(88, false, ["foreign_onsite"]), { kind: "drop", score: 88, band: "strong", reason: "match_hard_blocker" });
});

// Teja's pick outranks the model, exactly as it outranks the floor; index.ts records the blockers.
test("a human-picked row with a blocker advances", () => {
  // Advances with its honest score and band.
  assert.deepEqual(decideScoreThreshold(88, true, ["work_auth"]), { kind: "advance", score: 88, band: "strong" });
});

// A blocker drop is still a scored row: an unreadable score stays invalid, never a blocker drop.
test("an unreadable score with a blocker still fails closed", () => {
  // Shape first, blocker second.
  assert.equal(decideScoreThreshold(Number.NaN, false, ["clearance"]).kind, "invalid");
});

// An untyped caller passing no list must not read as "no blockers" (the fail-open this guards).
test("a missing blocker list is refused, not read as none", () => {
  // undefined and null both fail closed with the shared prefix.
  for (const bad of [undefined, null]) {
    // Cast: the type forbids it, a JS or test caller can still do it.
    const decision = decideScoreThreshold(88, false, bad as unknown as []);
    assert.equal(decision.kind, "invalid");
    assert.match((decision as { reason: string }).reason, /^invalid_match_score:hard_blockers_not_an_array/);
  }
});
