// S42b (master v53, Teja 2026-11-24 13:38) renames "Operating Systems" / "Computer Networks" to "Operating Systems (OS)" /
// "Computer Networks (CN)" and S42a adds Kubernetes. skill-profile.ts keys the CS Fundamentals core and the JD aliases
// by EXACT name, so without both spellings the renamed skills fall out of the CS core and stop matching JD phrases.
// This change ships BEFORE the v53 SQL, so both spellings must hold at once (v52 rows and v53 rows).
import { test } from "node:test";
// Strict comparisons.
import assert from "node:assert/strict";
// The profile under test.
import { SKILL_PROFILE } from "./skill-profile.ts";

// The CS Fundamentals row (found by category, so a reorder of rows does not break the pin).
const cs = SKILL_PROFILE.groups.find((group) => group.category === "CS Fundamentals");

test("S42b: priority 1 lists BOTH the v52 and v53 spellings of OS and CN (Skill_Ranking moved them out of the CS core)", () => {
  // The row exists (its Keep is DSA, OOP, System Design since Skill_Ranking 2026-11-24 23:55).
  assert.ok(cs !== undefined, "no CS Fundamentals row");
  // Each spelling, v52 and v53, now in priority 1.
  for (const name of ["Operating Systems", "Operating Systems (OS)", "Computer Networks", "Computer Networks (CN)"]) assert.ok((SKILL_PROFILE.priority1 ?? []).includes(name), `priority1 lacks "${name}"`);
});

test("S42b: the v53 spellings carry the same JD aliases as the v52 names", () => {
  // OS: the same phrases under both names.
  assert.deepEqual(SKILL_PROFILE.aliases["Operating Systems (OS)"], SKILL_PROFILE.aliases["Operating Systems"]);
  // CN: the same phrases under both names.
  assert.deepEqual(SKILL_PROFILE.aliases["Computer Networks (CN)"], SKILL_PROFILE.aliases["Computer Networks"]);
  // And they are not empty (a missing key would compare undefined to undefined and pass).
  assert.ok((SKILL_PROFILE.aliases["Operating Systems (OS)"] ?? []).length > 0 && (SKILL_PROFILE.aliases["Computer Networks (CN)"] ?? []).length > 0);
});

test("S42a: Kubernetes matches a JD that writes K8s", () => {
  // Live 5c4d63bd "Software Engineer - Python and K8s".
  assert.ok((SKILL_PROFILE.aliases["Kubernetes"] ?? []).includes("K8s"));
});
