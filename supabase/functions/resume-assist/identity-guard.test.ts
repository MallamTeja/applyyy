// T3 (2026-12-03): personal details are refused in CODE by resume-assist, not only by its prompt. Teja 2026-11-21 18:54
// gave the chat full autonomy "except those personal details", and the server applies every kept op with no Apply click.
import { test } from "node:test";
import assert from "node:assert/strict";
// The parser that decides what the server may apply, the handler around it, and the refusal sentence the guard uses.
import { handleResumeAssist, identityRefusal, parseAssistOps, parseAssistRequest, PERSONAL_DETAILS_WHY, type AssistDeps, type AssistRequest } from "./assist.ts";
// Types only, for the fake Gemini answer.
import type { GeminiCallOutcome, GeminiResponseBody } from "../_shared/gemini/client.ts";

// A structured resume (one job, one project, two bullets) with the owner's instruction, through the real validator.
function body(instruction: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  // The same shape the browser sends; sections and entries let set_role and move_section be exercised.
  return {
    instruction,
    job: { title: "Backend Engineer", company: "Acme", missing: [] },
    summary: "Engineer who ships APIs. Reach me at old@example.com.",
    sections: ["summary", "experience", "projects", "skills"],
    entries: [
      { id: "e0", section: "experience", label: "Aczen Technologies · Full Stack AI Engineer" },
      { id: "e1", section: "projects", label: "F1 Race Pace Predictor" },
    ],
    bullets: [
      { id: "b0", text: "Built a billing API serving 500 users.", entry: "e0" },
      { id: "b1", text: "Cut p95 latency by 30%.", entry: "e0" },
    ],
    skills: "TypeScript, Postgres",
    categories: ["Languages", "Tools"],
    ...extra,
  };
}

// The parsed request; a fixture failure is a broken test, not a finding.
function request(instruction: string): AssistRequest {
  // Through parseAssistRequest so the fixture cannot drift from the validator.
  const parsed = parseAssistRequest(body(instruction));
  // Must be valid.
  if (!parsed.ok) throw new Error(parsed.message);
  // The request.
  return parsed.request;
}

// One model answer parsed against a request.
function parsed(ops: unknown[], instruction = "please make these changes") {
  // The wire form of the model's answer.
  const out = parseAssistOps(JSON.stringify({ ops, note: "" }), request(instruction));
  // Always well-formed JSON here.
  if (!out.ok) throw new Error(out.message);
  // Kept ops and refusals.
  return out;
}

test("identity target: every identity path an op can name is refused with the Master-profile sentence", () => {
  // One op per target field, each naming an identity field.
  const ops = [
    { op: "edit", id: "email", text: "new@example.com" },
    { op: "edit", id: "phone", text: "Call me" },
    { op: "edit", id: "name", text: "Someone Else" },
    { op: "edit", id: "links", text: "x" },
    { op: "edit", id: "location", text: "Mumbai" },
    { op: "move_section", section: "contact", direction: "up" },
    { op: "new_bullet", entry: "identity", text: "x" },
    { op: "remove", id: "linkedin" },
  ];
  // Parsed.
  const out = parsed(ops);
  // Nothing kept: nothing reaches the server's apply.
  assert.deepEqual(out.ops, []);
  // Every one refused with the personal-details sentence, not a generic "unknown bullet".
  assert.deepEqual(out.rejected.map((r) => r.why), ops.map(() => PERSONAL_DETAILS_WHY));
});

test("identity target: odd case, whitespace and path forms (prompt-injected) are still refused", () => {
  // Shapes a steered model could emit to slip past an exact-match list.
  const ids = ["Identity.Email", " email ", "EMAIL", "contact/phone", "full_name", "Full Name", "personal:location", "header.links"];
  // One edit each.
  const out = parsed(ids.map((id) => ({ op: "edit", id, text: "x" })));
  // None kept.
  assert.equal(out.ops.length, 0);
  // All refused as personal details.
  assert.ok(out.rejected.every((r) => r.why === PERSONAL_DETAILS_WHY), JSON.stringify(out.rejected));
});

test("identity content: a NEW email or phone written into a bullet, summary, new bullet, title or skill is refused", () => {
  // The owner dictated all of it, so only the identity guard can stop it.
  const instruction = "add my email me@example.com and phone +91 98765 43210, set aczen title to 9876543210 engineer";
  // One op per text-carrying kind.
  const out = parsed([
    { op: "edit", id: "b0", text: "Built a billing API; contact me@example.com." },
    { op: "edit", id: "summary", text: "Engineer who ships APIs. Call +91 98765 43210." },
    { op: "new_bullet", entry: "e0", text: "Reachable at (555) 123-4567 anytime." },
    { op: "set_role", entry: "e0", text: "9876543210 Engineer" },
    { op: "add_skill", name: "me@example.com", category: "Tools" },
  ], instruction);
  // Nothing kept.
  assert.deepEqual(out.ops, []);
  // Every refusal is the personal-details one.
  assert.deepEqual(out.rejected.map((r) => r.why), Array(5).fill(PERSONAL_DETAILS_WHY));
});

test("identity content: an edit that keeps contact data the text already held is not refused, and metrics are not phones", () => {
  // The summary already holds old@example.com; rewording around it is not an identity edit.
  const out = parsed([
    { op: "edit", id: "summary", text: "Engineer shipping APIs. Reach me at OLD@example.com." },
    { op: "edit", id: "b1", text: "Cut p95 latency by 30% across 2019-2021 for 12,000 users." },
  ]);
  // Both kept.
  assert.deepEqual(out.ops.map((op) => op.op), ["edit", "edit"]);
  // Nothing refused.
  assert.deepEqual(out.rejected, []);
});

test("identity content: a phone glued to a neighbouring number, or split by an en dash or slash, is still refused (12-04 bypasses)", () => {
  // Each slipped past the 10-15-digit cap (one 18-digit run) or the old separator class (no dash/slash), so it was kept.
  const texts = ["Reach me at 98765 43210 (2019-2024)", "Call 9876543210 12345678", "Call 98765–43210", "Call +91 98765/43210"];
  // One bullet edit per text; b0's text holds no phone, so every one is new.
  for (const text of texts) assert.equal(identityRefusal({ op: "edit", id: "b0", text }, "Built a billing API serving 500 users."), PERSONAL_DETAILS_WHY, text);
});

test("identity content: digit runs of ten or more are refused even when they are not phones (fail-closed, pinned on purpose)", () => {
  /* A date range, an IP address and two counts side by side read as one 12-digit run. Telling them from a phone needs a
     guess; a wrong guess leaks a number onto a resume, while this refusal only costs the owner a re-ask. */
  for (const text of ["Worked 01.2020-12.2023", "Ran on 192.168.100.200", "Grew from 120000 300000 users"]) assert.equal(identityRefusal({ op: "edit", id: "b0", text }, ""), PERSONAL_DETAILS_WHY, text);
});

test("partial batch: the identity op is refused and the non-identity ops in the same answer still land", () => {
  // An identity edit between two ordinary ones.
  const out = parsed([
    { op: "remove", id: "b0" },
    { op: "edit", id: "Identity.Email", text: "new@example.com" },
    { op: "move_section", section: "projects", direction: "up" },
  ]);
  // The two ordinary ops survive, in order.
  assert.deepEqual(out.ops, [{ op: "remove", id: "b0" }, { op: "move_section", section: "projects", direction: "up" }]);
  // Exactly the identity op is refused.
  assert.deepEqual([out.dropped, out.rejected.map((r) => r.why)], [1, [PERSONAL_DETAILS_WHY]]);
});

test("set_role is not identity: the owner's dictated job title still lands", () => {
  // Teja's ruling 11-11: job titles change by chat.
  const out = parsed([{ op: "set_role", entry: "e0", text: "Data Analyst Intern" }], "change aczen title to data analyst intern");
  // Kept as dictated.
  assert.deepEqual(out.ops, [{ op: "set_role", entry: "e0", text: "Data Analyst Intern" }]);
  // Nothing refused.
  assert.deepEqual(out.rejected, []);
});

test("malformed ops keep their existing refusal, not the identity one", () => {
  // A non-object and an unknown kind with no identity field.
  const out = parsed([42, { op: "explode", id: "b0" }]);
  // Neither kept.
  assert.equal(out.ops.length, 0);
  // Both carry the unknown-kind sentence.
  assert.deepEqual(out.rejected.map((r) => r.why), ["The AI proposed a kind of change this page cannot make.", "The AI proposed a kind of change this page cannot make."]);
});

test("identityRefusal: a target outside the closed set passes, so real ids are never refused", () => {
  // Every real target shape: bullet, summary, entry, AVAILABLE item, each section kind.
  for (const id of ["b0", "summary", "e3", "m1", "n2"]) assert.equal(identityRefusal({ op: "edit", id, text: "x" }, "y"), null, id);
  // Section names, including "summary" and "skills".
  for (const section of ["summary", "skills", "experience", "projects", "education", "achievements", "certifications"]) assert.equal(identityRefusal({ op: "move_section", section, direction: "up" }, undefined), null, section);
});

test("server apply: an identity op never reaches the apply seam and comes back as a refused outcome the web already reads", async () => {
  // What the apply seam received.
  const received: unknown[] = [];
  // The model keeps b0's removal and tries to rewrite the email.
  const answer: GeminiCallOutcome<GeminiResponseBody> = { ok: true, keyIndex: 1, attempts: 1, data: { candidates: [{ content: { parts: [{ text: JSON.stringify({ ops: [{ op: "remove", id: "b0" }, { op: "edit", id: " Email ", text: "x@y.io" }], note: "" }) }] }, finishReason: "STOP" }] } };
  // Seams: u1 signed in, switch on, the answer above, an apply that records its ops.
  const deps: AssistDeps = {
    connect: async () => ({
      ok: true,
      userId: "u1",
      db: {
        // Token "good" is u1.
        auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
        // The kill switch row, on.
        from: () => ({ select: async () => ({ data: [{ system_enabled: true }], error: null }) }),
      },
      // The fixed answer.
      generate: async () => answer,
      // Records what would be written, answers one applied outcome per op.
      apply: async (args) => { received.push(args.ops); return args.ops.map(() => ({ status: "applied", label: "Remove bullet" }) as const); },
    }),
  };
  // A server-applied ask, as the page sends it.
  const payload = body("remove b0 and change my email", { server_apply: true, application_id: "11111111-2222-4333-8444-555555555555", apply_maps: { bullets: { b0: "ref-b0" }, entries: {}, available_bullets: {}, available_entries: {}, skills: [] } });
  // Through the real handler.
  const res = await handleResumeAssist(new Request("http://local/resume-assist", { method: "POST", headers: { authorization: "Bearer good", "content-type": "application/json" }, body: JSON.stringify(payload) }), deps);
  // The body the web reads.
  const json = await res.json() as { status: string; ops: unknown[]; rejected: { what: string; why: string }[]; applied: { status: string; why?: string }[] };
  // Only the removal was handed to apply: the identity edit was never written.
  assert.deepEqual(received, [[{ op: "remove", id: "b0" }]]);
  // The response keeps its existing shape: ok, ops, rejected {what, why}, applied outcomes.
  assert.deepEqual([json.status, json.ops, json.rejected.map((r) => [typeof r.what, r.why])], ["ok", [{ op: "remove", id: "b0" }], [["string", PERSONAL_DETAILS_WHY]]]);
  // The applied list ends with the refusal, in the status/why shape the web's reader accepts.
  assert.deepEqual(json.applied.map((o) => [o.status, o.why]), [["applied", undefined], ["refused", PERSONAL_DETAILS_WHY]]);
});
