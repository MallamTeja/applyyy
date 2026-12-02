// Shape tests for migration 20261123220000: search_preferences.graduation_year (the grad-year gate's input, seeded from
// the latest master's education, nullable = gate open) and the auditor's queue drop opened to grad_year_mismatch.
//
// WHY TEXT TESTS: no Postgres runs in CI, so the migration is checked as source, like migration-20261123210000.test.ts.
// Each test asserts the POSITIVE shape of one statement (CLAUDE.md section 6), never the absence of a word.
// WHY THE UNION IS READ FROM SOURCE: node strips types and deno check skips test files, so a typed Record<Union, true>
// literal never fails anywhere. Parsing regate-queue.ts at run time makes "a sweep code the trigger refuses" a red test.
// THIS is the newest guard migration, so the union-vs-SQL comparison lives here (the older tests pin their own lists).
import { test } from "node:test";
// Strict asserts, so a near-miss fails.
import assert from "node:assert/strict";
// The migration and the sweep source are read as text.
import { readFileSync } from "node:fs";
// Path helpers, so the test is independent of the cwd.
import { dirname, join } from "node:path";
// import.meta.url to a path.
import { fileURLToPath } from "node:url";

// This folder (supabase/functions/auditor).
const HERE = dirname(fileURLToPath(import.meta.url));
// The migration under test. A missing file throws here, so the suite cannot pass vacuously.
const SQL = readFileSync(join(HERE, "..", "..", "migrations", "20261123220000_search_preferences_graduation_year.sql"), "utf8");
// The executable part only (CRLF-safe), so a statement quoted in the header cannot satisfy a match.
const CODE = SQL.split(/\r?\n/).filter((line) => !line.trimStart().startsWith("--")).join("\n");
// The sweep's source, for its RegateDropCode union.
const SWEEP = readFileSync(join(HERE, "regate-queue.ts"), "utf8");

test("the column is a nullable, range-checked smallint, added re-runnably", () => {
  // Added if missing, no default, no NOT NULL: null is "unknown".
  assert.match(CODE, /alter table public\.search_preferences\s+add column if not exists graduation_year smallint check \(graduation_year between 1950 and 2100\);/);
});

test("the seed derives the year from the LATEST master's education and touches only null rows", () => {
  // Latest version per user.
  assert.match(CODE, /select distinct on \(mp\.user_id\)/);
  // Ordered so distinct on keeps the highest version.
  assert.match(CODE, /order by mp\.user_id, mp\.version desc/);
  // The max end year across education entries, ISO end_date first.
  assert.match(CODE, /select max\(coalesce\(substring\(e ->> 'end_date'/);
  // A non-array education yields no row rather than an error.
  assert.match(CODE, /case when jsonb_typeof\(mp\.profile -> 'education'\) = 'array'/);
  // Only rows never set, and only when a year was found.
  assert.match(CODE, /and latest\.year is not null\s+and sp\.graduation_year is null;/);
});

test("the guard's allowed list equals the sweep's RegateDropCode union, read from source", () => {
  // The union declaration in regate-queue.ts.
  const union = /export type RegateDropCode = ([^;]+);/.exec(SWEEP);
  // Found, or the parse below would compare nothing.
  assert.ok(union !== null, "RegateDropCode declaration not found");
  // Its string literals.
  const codes = [...union[1]!.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]!).sort();
  // The eight codes this migration is for (guards against a parse that found too few); degree_mismatch and
  // salary_below_min since 2026-11-24 (S25, S20); salary_above_max since Teja's 19:06 band ruling the same day.
  assert.deepEqual(codes, ["already_applied", "degree_mismatch", "grad_year_mismatch", "language_required", "salary_above_max", "salary_below_min", "title_seniority", "work_auth"]);
  // The SQL closed list, in the one condition that raises.
  const list = /and coalesce\(new\.drop_reason, ''\) not in \(([^)]*)\) then/.exec(CODE);
  // Found.
  assert.ok(list !== null, "allowed list not found");
  // Its quoted codes.
  const allowed = [...list[1]!.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]!).sort();
  // Exactly the union: a sweep code the trigger refuses, or a trigger code no sweep writes, is red.
  assert.deepEqual(allowed, codes);
});

test("the guard keeps its name, search_path, auditor narrowing and 42501", () => {
  // Same function, fixed search_path.
  assert.match(CODE, /create or replace function public\.guard_auditor_queue_drop_reason\(\)\s+returns trigger\s+language plpgsql\s+set search_path = ''/);
  // Narrowed to the auditor's move off the queue, as before.
  assert.match(CODE, /if old\.status = 'awaiting_approval'\s+and new\.status = 'dropped_filter'\s+and pg_catalog\.current_setting\('applyy\.acting_agent', true\) = 'auditor'/);
  // Refused with the "not allowed" code callers already handle.
  assert.match(CODE, /using errcode = '42501';/);
});

test("the header records why, the fail-open null, the master trade-off and the deploy order", () => {
  // Why, with the ruling.
  assert.match(SQL, /^-- WHY THIS EXISTS \(Teja, 2026-11-23 21:45 IST/m);
  // Null means open.
  assert.match(SQL, /^-- WHY NULLABLE WITH NO DEFAULT\. null = unknown/m);
  // The drift trade-off is written down.
  assert.match(SQL, /TRADE-OFF: a later\s*\n-- master edit to education does not follow/);
  // The migration before the auditor and the loaders.
  assert.match(SQL, /^-- DEPLOY ORDER: this migration BEFORE the auditor that writes grad_year_mismatch/m);
  // Why the two 2026-11-24 codes ride in this migration.
  assert.match(SQL, /^-- ALSO degree_mismatch AND salary_below_min \(2026-11-24/m);
});

test("the salary band moves to 5-50 LPA per year, only from the exact old values, with both counts reported", () => {
  // The block's executable text, from its DO to the end of the file.
  const block = CODE.slice(CODE.lastIndexOf("do $$"));
  // Found (the guard function's body is a create function, not a DO, so this is the band block).
  assert.match(block, /^do \$\$/);
  // The ruled band, rupees per year.
  assert.match(block, /update public\.search_preferences\s+set min_salary = 500000,\s+max_salary = 5000000\s+where salary_currency = 'INR' and min_salary = 10000 and max_salary = 100000;/);
  // The count runs over the same guard as the update, so "matched" means what the update would touch.
  assert.match(block, /select count\(\*\) into matched\s+from public\.search_preferences\s+where salary_currency = 'INR' and min_salary = 10000 and max_salary = 100000;/);
  // Written count from the update itself.
  assert.match(block, /get diagnostics written = row_count;/);
  // Nothing matched is a WARNING (a re-run), never an exception.
  assert.match(block, /if matched = 0 then\s+raise warning /);
  // Why the band rides in this migration is written down.
  assert.match(SQL, /^-- WHY IN THIS MIGRATION: from this release on, _shared\/screen\/salary-screen\.ts reads/m);
});
