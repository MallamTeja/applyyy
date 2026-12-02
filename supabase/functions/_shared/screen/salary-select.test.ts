// S20 salary floor, the read side (2026-11-24, peer 1 r6). The gate (salary-screen.ts) keeps a posting whose salary is
// ABSENT, so a caller that never SELECTs jobs.salary_* turns the gate off silently: every row "states no salary" and
// keeps. That is the fail-open CLAUDE.md section 6 names (missing data becoming an answer). Four job reads feed the
// pre-gate: the matcher batch, the auditor's queue re-gate and audit batch, and jd-refetch's scan. Each is a
// Deno.serve entry point that node cannot import, so the select strings are read as source (as auditor/pregate.test.ts
// reads auditor/index.ts) and every `jobs` embed must name all three columns.
import { test } from "node:test";
// Strict, so a missing column names itself in the failure.
import assert from "node:assert/strict";
// Source reads; the entry files cannot be imported under node.
import { readFileSync } from "node:fs";

// The three columns salary-screen.ts reads (SalaryJob), in the order the selects list them.
const SALARY_COLUMNS = ["salary_min", "salary_max", "salary_currency"] as const;

// Every `jobs(...)` / `jobs!inner(...)` embed that feeds the pre-gate: the text between the embed's parentheses.
function jobEmbeds(relativePath: string): string[] {
  // The entry file, resolved from this test's own folder so the cwd does not matter.
  const source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
  // `jobs`, an optional `!inner` and optional spaces, then everything up to the first `${` or `)` (the hint splice ends it).
  const all = [...source.matchAll(/jobs(?:!inner)?\s*\(([^)$]*)/g)].map((match) => match[1] ?? "");
  // Only the gate reads: they all carry location_raw (the work-auth input). The matcher's "why did a targeted run find
  // nothing" read (`jobs (disappeared_at)`) is a status probe that never reaches a gate, so it needs no salary.
  return all.filter((embed) => embed.split(",").map((column) => column.trim()).includes("location_raw"));
}

// Each entry file and how many job embeds it must hold: an exact count, so a renamed select cannot pass vacuously.
const READERS: readonly { readonly file: string; readonly embeds: number }[] = [
  // The matcher's batch query (stage 0 pre-gate before scoring).
  { file: "../../matcher/index.ts", embeds: 1 },
  // The auditor's regate_queue read and its tailored-row batch read.
  { file: "../../auditor/index.ts", embeds: 2 },
  // jd-refetch's passed_filters scan (its re-gate after the full JD is read).
  { file: "../../jd-refetch/index.ts", embeds: 1 },
];

// One test per reader, so a failure names the file.
for (const reader of READERS) {
  test(`S20: every jobs embed in ${reader.file} selects the salary columns`, () => {
    // The embeds found.
    const embeds = jobEmbeds(reader.file);
    // The guard ran over the selects it was written for, not zero of them.
    assert.equal(embeds.length, reader.embeds, `expected ${reader.embeds} jobs embed(s) in ${reader.file}`);
    // Each embed names each column as a whole word (salary_min must not be satisfied by min_salary or salary_minimum).
    for (const embed of embeds) {
      // The embed's column list, trimmed.
      const columns = embed.split(",").map((column) => column.trim());
      // Every salary column is present.
      for (const column of SALARY_COLUMNS) assert.ok(columns.includes(column), `${reader.file}: jobs embed lacks ${column}: ${embed}`);
    }
  });
}
