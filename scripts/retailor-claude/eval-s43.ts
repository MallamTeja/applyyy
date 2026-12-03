// S43 eval (2026-11-24): does the tailor ADAPT experience/project bullets to the JD, or copy/trim the master?
// Offline only: reads work/<id>/input.json (the previously stored Gemini layers = BEFORE) and work/<id>/update.sql
// (the final pipeline output apply.ts wrote = AFTER). Run from the repo root: node scripts/retailor-claude/eval-s43.ts
// Output: a per-row table + totals on stdout, and work/_eval/s43-<stamp>.json for a later before/after diff.

// fs: read the per-row artifacts and write the JSON report; nothing else touches disk.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
// path + url: resolve work/ relative to this file, so the script runs from any cwd.
import { dirname, join } from "node:path";
// fileURLToPath: ESM has no __dirname.
import { fileURLToPath } from "node:url";
// The tailor's own JD skill-term extractor + matcher, so "JD keyword" means exactly what the pipeline means by it.
import { extractJdKeywords, keywordAppearsIn } from "../../supabase/functions/_shared/tailor/jd-keywords.ts";

// This script's folder; work/ sits beside it.
const HERE = dirname(fileURLToPath(import.meta.url));
// The per-row harness folders (gitignored: personal data).
const WORK = join(HERE, "work");
// Where this eval writes; underscore-prefixed so the row loop skips it.
const OUT_DIR = join(WORK, "_eval");
// The dollar-quote tag apply.ts wraps the profile JSON in (apply.ts:199); parsing keys on it.
const TAG = "$rt$";

// The three verdicts S43 asks for, as a closed union so a typo cannot invent a fourth bucket.
type Verdict = "identical" | "trimmed" | "rewritten" | "no_master";
// One bullet's measurement: verdict + JD skill terms + JD vocabulary words added by the rewrite.
interface BulletRow { ref: string; verdict: Verdict; jdTermsMaster: number; jdTermsBullet: number; jdWordsAdded: string[]; newWords: string[] }
// A tailored bullet as stored: text + the master ref it traces to (+ master_text snapshot on stored rows).
interface StoredBullet { ref?: string; text?: string; master_text?: string }

// Words too common to count as "JD vocabulary" — otherwise "and"/"with" would read as adaptation.
const STOP = new Set("a an and the of to in on for with by from at as or over into across via per using used use is are be was were this that their its our your we you it on under up out more most than all each every new"
  // Split once into the set; the long literal keeps the list reviewable on one line.
  .split(" "));

// Lowercased word tokens (letters/digits, keep + # . inside tech names), so "Node.js" and "C++" stay one token.
function words(text: string): string[] {
  // Unicode-safe lowercase then pull word-ish runs; punctuation between words is dropped.
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9+#.]*[a-z0-9+#]|[a-z0-9]/g) ?? []);
}

// identical = same text; trimmed = every bullet word already in the master (a strict subset); rewritten = any new word.
function classify(bullet: string, master: string): Verdict {
  // Whitespace-normalized equality, so a stray double space is not a "rewrite".
  if (bullet.replace(/\s+/g, " ").trim() === master.replace(/\s+/g, " ").trim()) return "identical";
  // The master's vocabulary as a set, for the subset test.
  const masterWords = new Set(words(master));
  // Any word the master never used means the author chose new wording.
  return words(bullet).every((w) => masterWords.has(w)) ? "trimmed" : "rewritten";
}

// Every master bullet by id (experience + projects), so a ref resolves even when the stored row lacks master_text.
function masterIndex(master: any): Map<string, string> {
  // id -> text.
  const index = new Map<string, string>();
  // Only the two sections S43 is about; achievements/certs are fixed text by Teja's ruling (11-09).
  for (const section of [master?.experience ?? [], master?.projects ?? []]) {
    // Each entry's bullets.
    for (const entry of section) for (const b of entry?.bullets ?? []) if (b?.id && typeof b.text === "string") index.set(b.id, b.text);
  }
  // Built once per row.
  return index;
}

// Measure one tailored profile's experience + project bullets against the master.
function measure(profile: any, index: Map<string, string>, jdTerms: readonly string[], jdWords: Set<string>): BulletRow[] {
  // Collected rows.
  const rows: BulletRow[] = [];
  // Same two sections as masterIndex.
  for (const section of [profile?.experience ?? [], profile?.projects ?? []]) {
    // Each tailored entry.
    for (const entry of section) {
      // Each tailored bullet; shape-checked because a malformed layer must not count as "identical".
      for (const b of (entry?.bullets ?? []) as StoredBullet[]) {
        // A bullet without text is not a bullet; skip rather than count it.
        if (typeof b?.text !== "string") continue;
        // The master text the tailor actually saw: the stored snapshot first (a BEFORE layer may predate the current master,
        // and a later master edit such as v52's "STOMP" would otherwise read as a rewrite), then the live master by ref.
        const master = b.master_text ?? (b.ref ? index.get(b.ref) : undefined);
        // A ref the master no longer holds (older master on a BEFORE layer) gets its own bucket, never a guess.
        if (typeof master !== "string") { rows.push({ ref: b.ref ?? "?", verdict: "no_master", jdTermsMaster: 0, jdTermsBullet: 0, jdWordsAdded: [], newWords: [] }); continue; }
        // Master words, to find which bullet words are NEW.
        const masterWords = new Set(words(master));
        // New words that the JD itself uses (and are not stopwords) = JD vocabulary the rewrite pulled in.
        const added = [...new Set(words(b.text))].filter((w) => !masterWords.has(w) && jdWords.has(w) && !STOP.has(w));
        // One row: verdict + JD skill-term counts in master vs bullet (the pipeline's own matcher).
        rows.push({
          // Traceability key.
          ref: b.ref ?? "?",
          // identical / trimmed / rewritten.
          verdict: classify(b.text, master),
          // JD skill terms already present in the master bullet.
          jdTermsMaster: jdTerms.filter((k) => keywordAppearsIn(k, master)).length,
          // JD skill terms present in the tailored bullet; the lift is bullet - master.
          jdTermsBullet: jdTerms.filter((k) => keywordAppearsIn(k, b.text!)).length,
          // The new JD words themselves, so a reviewer can see WHAT was adapted.
          jdWordsAdded: added,
          // Every new word, so "rewritten" can be audited as real adaptation vs a one-word connective swap.
          newWords: [...new Set(words(b.text))].filter((w) => !masterWords.has(w)),
        });
      }
    }
  }
  // All bullets of this layer.
  return rows;
}

// The final profile apply.ts wrote: the first $rt$...$rt$ after "tailored_profile =" in update.sql.
function profileFromUpdateSql(sql: string): any {
  // Anchor on the column assignment, not the first tag, so a future column order change cannot swap layers.
  const at = sql.indexOf(`tailored_profile = ${TAG}`);
  // No anchor = the file is not what apply.ts writes: fail loud, never measure nothing as "0 rewritten".
  if (at < 0) throw new Error("update.sql: no tailored_profile assignment");
  // JSON starts right after the opening tag.
  const start = at + `tailored_profile = ${TAG}`.length;
  // And ends at the closing tag.
  const end = sql.indexOf(TAG, start);
  // Parse; a JSON error surfaces with the row id from the caller.
  return JSON.parse(sql.slice(start, end));
}

// Sum verdicts + JD lift over a list of bullet rows.
function totals(rows: BulletRow[]) {
  // Count per verdict.
  const count = (v: Verdict) => rows.filter((r) => r.verdict === v).length;
  // One summary object, same shape for BEFORE and AFTER.
  return {
    // Bullets measured.
    bullets: rows.length,
    // Exact copies of the master.
    identical: count("identical"),
    // Only words deleted.
    trimmed: count("trimmed"),
    // At least one new word.
    rewritten: count("rewritten"),
    // Ref not in the current master.
    no_master: count("no_master"),
    // Net JD skill terms gained over the master bullets (pipeline matcher).
    jdTermLift: rows.reduce((s, r) => s + (r.jdTermsBullet - r.jdTermsMaster), 0),
    // Bullets carrying >=1 JD skill term (S43's proposed goal metric).
    withJdTerm: rows.filter((r) => r.jdTermsBullet > 0).length,
    // Bullets that pulled in >=1 new JD word.
    withJdWordAdded: rows.filter((r) => r.jdWordsAdded.length > 0).length,
    // Rewrites that add >=3 non-stopword words: a rough line between real rewording and a connective swap.
    substantiveRewrites: rows.filter((r) => r.newWords.filter((w) => !STOP.has(w)).length >= 3).length,
  };
}

// Every row folder, skipping _eval and anything without the two inputs.
const ids = readdirSync(WORK).filter((d) => !d.startsWith("_") && existsSync(join(WORK, d, "input.json")));
// Per-row results for the JSON report.
const perRow: any[] = [];
// Flattened bullets across rows, for the grand totals.
const allBefore: BulletRow[] = [], allAfter: BulletRow[] = [];
// Header of the stdout table.
console.log("row       | BEFORE id/trim/rew  jdLift | AFTER id/trim/rew  jdLift jdWords+");
// One pass per row.
for (const id of ids) {
  // The harness snapshot: master, JD, previous stored layers.
  const input = JSON.parse(readFileSync(join(WORK, id, "input.json"), "utf8"));
  // The master the AFTER layer was built from.
  const index = masterIndex(input.master);
  // The JD text the tailor saw.
  const jd = String(input.job?.jobDescription ?? "");
  // The pipeline's JD skill terms.
  const jdTerms = extractJdKeywords(jd);
  // The JD's plain vocabulary, for "new JD words" (a broader signal than the skill vocabulary).
  const jdWords = new Set(words(jd));
  // BEFORE = the stored Gemini layer at fetch time.
  const before = measure(input.current?.tailored_profile, index, jdTerms, jdWords);
  // AFTER = the final apply.ts output; absent when that row's apply FAILED (files deleted).
  const sqlPath = join(WORK, id, "update.sql");
  // Missing update.sql is reported, not silently treated as an empty layer.
  const after = existsSync(sqlPath) ? measure(profileFromUpdateSql(readFileSync(sqlPath, "utf8")), index, jdTerms, jdWords) : null;
  // Accumulate grand totals.
  allBefore.push(...before); if (after) allAfter.push(...after);
  // Per-row summaries.
  const tb = totals(before), ta = after ? totals(after) : null;
  // Keep the bullets too, so a reviewer can open the JSON and see each verdict.
  perRow.push({ id, jdTerms, before: tb, after: ta, beforeBullets: before, afterBullets: after });
  // One table line; "-" when AFTER is missing.
  console.log(`${id.slice(0, 8)}  | ${String(tb.identical).padStart(3)}/${String(tb.trimmed).padStart(3)}/${String(tb.rewritten).padStart(3)}  ${String(tb.jdTermLift).padStart(5)} | ${ta ? `${String(ta.identical).padStart(3)}/${String(ta.trimmed).padStart(3)}/${String(ta.rewritten).padStart(3)}  ${String(ta.jdTermLift).padStart(5)}  ${String(ta.withJdWordAdded).padStart(4)}` : "  no update.sql"}`);
}
// Grand totals, the numbers the S43 report quotes.
const summary = { rows: ids.length, rowsWithAfter: perRow.filter((r) => r.after).length, before: totals(allBefore), after: totals(allAfter) };
// Print them.
console.log("TOTAL BEFORE", JSON.stringify(summary.before));
// Same for AFTER.
console.log("TOTAL AFTER ", JSON.stringify(summary.after));
// The output dir is gitignored (work/); create it on first run.
mkdirSync(OUT_DIR, { recursive: true });
// Timestamped so a later re-run after a prompt fix does not overwrite the baseline.
const outFile = join(OUT_DIR, `s43-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
// Full report: summary + per-row bullets.
writeFileSync(outFile, JSON.stringify({ summary, perRow }, null, 2));
// Say where it went.
console.log("wrote", outFile);
