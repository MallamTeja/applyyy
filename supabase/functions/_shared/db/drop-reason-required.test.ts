// Shape tests for the N1 migrations (2026-12-03): a move to dropped_filter must name its cause, the RPC writes it to
// applications.drop_reason, a back-fill gives the 588 old NULL rows the cause their own drop call stated, and a CHECK
// then refuses any dropped row without one.
//
// WHY TEXT TESTS: no Postgres runs in CI (see failed-requires-reason.test.ts and jobs-tombstone.test.ts), so the
// migrations are checked as source. The identity test is the important one: 20261203210000's function is the live
// body (20261109233000, md5-verified against prosrc) plus three NEW-DROPREASON parts, and it proves NOTHING ELSE
// changed, so the agent-key check, the stale-read gate and the double-submit gate cannot drift unnoticed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// supabase/functions/_shared/db -> supabase/migrations.
const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "migrations");
// Reads one migration as text. CRLF is normalised so a Windows checkout without the .gitattributes rule still compares.
const read = (name: string): string => readFileSync(join(MIGRATIONS, name), "utf8").replace(/\r\n/g, "\n");
// The RPC change.
const RPC = read("20261203210000_drop_reason_required_on_drop.sql");
// The data fix.
const BACKFILL = read("20261203210100_backfill_drop_reason_from_note.sql");
// The constraint.
const CHECK = read("20261203210200_dropped_has_reason.sql");
// The migration whose function body is live (md5 6593fc8e... equal to prosrc on 2026-12-03 21:05 IST).
const BASE = read("20261109233000_clear_failure_reason_on_leave.sql");

// The `CREATE OR REPLACE FUNCTION public.advance_application_status ... $function$;` block of one migration.
function functionBlock(sql: string): string {
  // Where the definition starts; there is exactly one in each file.
  const start = sql.indexOf("CREATE OR REPLACE FUNCTION public.advance_application_status(");
  // A missing definition must fail loudly, not compare two empty strings (CLAUDE.md §6).
  assert.ok(start >= 0, "advance_application_status definition not found");
  // The body's closing delimiter after the start.
  const end = sql.indexOf("\n$function$;", start);
  // Same: no end, no comparison.
  assert.ok(end > start, "end of the function body not found");
  // Up to and including the delimiter.
  return sql.slice(start, end + "\n$function$;".length);
}

test("a move to dropped_filter with no string reason in drop_reason or reason is refused with 22023", () => {
  // The function body only, so the header's prose cannot satisfy the match.
  const body = functionBlock(RPC);
  // Only the drop target is validated; every other target is untouched by this block.
  assert.match(body, /if p_to_status = 'dropped_filter' then\n/);
  // drop_reason is read first and only as a JSON string, trimmed, blank refused.
  assert.match(body, /case when pg_catalog\.jsonb_typeof\(p_detail->'drop_reason'\) = 'string'\n\s*then nullif\(pg_catalog\.btrim\(p_detail->>'drop_reason'\), ''\) end,/);
  // reason is the fallback, with the same shape rule.
  assert.match(body, /case when pg_catalog\.jsonb_typeof\(p_detail->'reason'\) = 'string'\n\s*then nullif\(pg_catalog\.btrim\(p_detail->>'reason'\), ''\) end\n/);
  // Neither usable: the refusal, with the caller-input code.
  assert.match(body, /if v_drop_reason is null then\n[^\n]*\n\s*raise exception 'p_detail\.drop_reason or p_detail\.reason \(a non-blank string\) is required when moving to dropped_filter[^']*'\n\s*using errcode = '22023';/);
  // The check runs BEFORE the row lock, so bad input holds nothing.
  assert.ok(body.indexOf("if v_drop_reason is null then") < body.indexOf("for update;"), "the refusal must come before the row lock");
});

test("the cause is written to drop_reason in the same UPDATE as the status, and cleared on every other move", () => {
  // Inside the one UPDATE, as its last assignment: dropped takes the validated cause, anything else clears it.
  assert.match(functionBlock(RPC), /drop_reason = case\n\s*when p_to_status = 'dropped_filter' then v_drop_reason\n\s*else null\n\s*end\n\s*where a\.id = p_application_id/);
});

test("apart from the three NEW-DROPREASON parts, the function is byte-identical to the live 20261109233000 body", () => {
  // Part 1: the declared local (its comment line and the declaration).
  const p1 = functionBlock(RPC).replace(/  -- NEW-DROPREASON \(20261203210000\): the validated cause[^\n]*\n  v_drop_reason text;\n/, "");
  // Part 2: the refusal block, from its first comment line through `end if;` and the blank line after.
  const p2 = p1.replace(/  -- NEW-DROPREASON \(20261203210000\) — A DROPPED ROW MUST SAY WHY\.[\s\S]*?\n  end if;\n\n/, "");
  // Part 3: the assignment, restoring failure_reason's closing `end` without the comma.
  const p3 = p2.replace(/         end,\n         -- NEW-DROPREASON \(20261203210000\): the cause lands[\s\S]*?           else null\n         end\n   where/, "         end\n   where");
  // Each removal must have happened, or the equality below could pass on a file that lost a part.
  assert.notEqual(p1, functionBlock(RPC), "declaration part not found");
  // Same for the refusal.
  assert.notEqual(p2, p1, "refusal part not found");
  // Same for the assignment.
  assert.notEqual(p3, p2, "assignment part not found");
  // What remains is the live body, byte for byte.
  assert.equal(p3, functionBlock(BASE));
});

test("the back-fill pairs each row with the note from the same RPC call and writes only drop_reason", () => {
  // The latest move INTO dropped_filter is the drop that holds now.
  assert.match(BACKFILL, /where e\.event_type = 'status_change'\n\s*and e\.to_status = 'dropped_filter'\n\s*order by e\.application_id, e\.created_at desc, e\.id desc/);
  // The note shares the move's transaction time exactly; a time window could pick a neighbouring call's note.
  assert.match(BACKFILL, /and e2\.event_type = 'note'\n\s*and e2\.created_at = m\.created_at/);
  // The source order: drop_reason, then reason, then a prefixed note, then the two labelled fallbacks.
  // Searched in the code only: the header names the same labels in prose, in a different order.
  const code = BACKFILL.replace(/^\s*--.*$/gm, "");
  // Where each source first appears in the CASE.
  const order = ["n.detail->'drop_reason'", "n.detail->'reason'", "'human_note: '", "'human_unspecified'", "'unspecified_no_move_event'"].map((s) => code.indexOf(s));
  // Every source is present.
  assert.ok(order.every((i) => i >= 0), `a source is missing: ${order.join(",")}`);
  // And in that order.
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  // One column only: the SET touches drop_reason and nothing else (no status, so no status trigger fires).
  assert.match(BACKFILL, /update public\.applications a\n[^\n]*\n\s*set drop_reason = c\.reason\n\s*from cause c\n/);
  // The write re-checks the predicate, so a row that changed meanwhile is not overwritten.
  assert.match(BACKFILL, /where a\.id = c\.id\n[^\n]*\n\s*and a\.status = 'dropped_filter'\n\s*and pg_catalog\.btrim\(coalesce\(a\.drop_reason, ''\)\) = '';/);
  // No event row is written or changed: append-only holds.
  assert.doesNotMatch(BACKFILL.replace(/^--.*$/gm, ""), /(insert into|update|delete from)\s+public\.application_events/);
});

test("the back-fill reports matched and written counts and warns, never fails, on nothing matched", () => {
  // Both counts, for the orchestrator's report.
  assert.match(BACKFILL, /raise notice 'backfill drop_reason: matched %, written %', v_matched, v_written;/);
  // Nothing matched is a warning (CLAUDE.md §7), not an exception.
  assert.match(BACKFILL, /if v_matched = 0 then\n\s*raise warning/);
  // A data fix never raises an exception.
  assert.doesNotMatch(BACKFILL, /raise exception/);
});

test("the CHECK refuses null and blank drop_reason on dropped rows, added NOT VALID then validated", () => {
  // coalesce is the point: without it a NULL reason makes the predicate NULL, and a CHECK passes NULL.
  assert.match(CHECK, /add constraint applications_dropped_has_reason\n\s*check \(status <> 'dropped_filter' or pg_catalog\.btrim\(coalesce\(drop_reason, ''\)\) <> ''\)\n\s*not valid;/);
  // The existing rows are proven clean by an explicit, separately failing statement after the add.
  assert.ok(CHECK.indexOf("validate constraint applications_dropped_has_reason") > CHECK.indexOf("add constraint applications_dropped_has_reason"), "validate must follow the add");
});
