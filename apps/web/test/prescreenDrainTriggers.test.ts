/* prescreen-drain.yml RUNS ITSELF since 2026-12-04 (Teja approved option A, 14:10 IST): after each scout run that can
 * insert rows at `discovered`, plus once a day, plus by hand. This test pins that trigger set, and each part goes red
 * on its own regression:
 * 1. The `on:` triggers are exactly workflow_dispatch, workflow_run and schedule.
 * 2. workflow_run.workflows names exactly the two scouts that own a discovered-insert fallback, each equal to the LIVE
 *    `name:` line of scout.yml / scout-remote.yml. GitHub matches workflow_run by NAME, so renaming a scout without
 *    updating the drain silently stops the drain; here that rename is red.
 * 3. scout-ats-daily.yml (liveness-only, inserts no applications) is not in that list.
 * 4. workflow_run fires on `completed` runs on `main` only.
 * 5. Exactly one daily cron, '47 3 * * *'.
 * 6. One fixed concurrency group, never cancelled mid-drain.
 * It also pins the zero-count SKIP exit, the path that keeps an idle scout-triggered run cheap.
 *
 * WHY A SHAPE TEST: the workflow is YAML, and no YAML parser is a declared dependency of
 * apps/web. Blocks are cut out by their keys, and every key is asserted to EXIST first, so a
 * restructured file fails loudly instead of passing vacuously (CLAUDE.md §6).
 */

// node:test, the runner every apps/web test uses.
import { test } from 'node:test';
// Strict asserts, so a near-miss is never treated as equal.
import assert from 'node:assert/strict';
// The workflows are read from disk, so the test always checks the working-tree files.
import { readFileSync } from 'node:fs';

// Resolved from this file, so the cwd the runner is started from does not matter.
const WORKFLOWS = new URL('../../../.github/workflows/', import.meta.url);

/** One workflow file, CRLF normalised so line checks are EOL-proof. */
function readWorkflow(file: string): string {
  // Read at test time, so the pins always compare against the files as they are now.
  return readFileSync(new URL(file, WORKFLOWS), 'utf8').replace(/\r\n/g, '\n');
}

// The drain under test.
const DRAIN = readWorkflow('prescreen-drain.yml');

/** The file's lines, full-line comments dropped. */
function codeLines(yaml: string): string[] {
  // The header comments name scout-ats-daily and workflow_run; a comment can never be read as config.
  return yaml.split('\n').filter((line) => !/^\s*#/.test(line));
}

/** The lines strictly inside the block that starts at `header` (an exact line), up to the next line indented <= it. */
function block(lines: string[], header: string): string[] {
  // The anchor, asserted present, never assumed.
  const start = lines.findIndex((line) => line === header);
  // No anchor means the file changed shape; fail red rather than read an empty block.
  if (start < 0) throw new Error(`no \`${header.trim()}\` line`);
  // The header's own indent; the block is every following line indented deeper (or blank).
  const indent = /^ */.exec(header)![0].length;
  // The first later non-blank line at the same or a shallower indent ends the block.
  const end = lines.findIndex((line, i) => i > start && line.trim() !== '' && /^ */.exec(line)![0].length <= indent);
  // A block running to end of file is fine for this test's purposes.
  return lines.slice(start + 1, end < 0 ? undefined : end).filter((line) => line.trim() !== '');
}

/** The trigger names directly under the top-level `on:`, in file order. */
function triggerKeys(yaml: string): string[] {
  // Trigger names sit at exactly two spaces of indent; deeper lines are their settings.
  return block(codeLines(yaml), 'on:').flatMap((line) => /^ {2}([a-z_]+):/.exec(line)?.[1] ?? []);
}

/** The single line in `lines` matching `pattern`, as its match; throws on zero or several, so no check reads nothing. */
function onlyLine(lines: string[], pattern: RegExp, what: string): RegExpExecArray {
  // Every line that matches, with its capture groups.
  // map + filter, not flatMap: a match is an array, and flatMap would spread its groups into separate hits.
  const hits = lines.map((line) => pattern.exec(line)).filter((m): m is RegExpExecArray => m !== null);
  // Exactly one: zero means the key moved, two means the value would be ambiguous.
  if (hits.length !== 1) throw new Error(`expected exactly one ${what}, found ${hits.length}`);
  // The one match.
  return hits[0]!;
}

/** A workflow's top-level `name:` value, quotes stripped; that string is what workflow_run matches against. */
function workflowName(file: string): string {
  // Top level only (no indent): a step's `- name:` must never be taken for the workflow's name.
  const m = onlyLine(codeLines(readWorkflow(file)), /^name: *(?:'([^']*)'|"([^"]*)"|(.*?)) *$/, `top-level name: in ${file}`);
  // Whichever spelling matched: single-quoted, double-quoted or bare.
  return m[1] ?? m[2] ?? m[3] ?? '';
}

/** The names listed in workflow_run.workflows, parsed from its one-line flow sequence. */
function listedWorkflows(yaml: string): string[] {
  // The settings under workflow_run, asserted present by block().
  const run = block(codeLines(yaml), '  workflow_run:');
  // The one `workflows: [...]` line; a block-style list would fail here loudly instead of reading as empty.
  const m = onlyLine(run, /^ {4}workflows: \[(.*)\]$/, 'workflow_run workflows: [...] line');
  // Each entry must be a single-quoted string; anything else is a shape this parser does not understand.
  return m[1]!.split(',').map((entry) => {
    // The quoted value, exact.
    const q = /^\s*'([^']*)'\s*$/.exec(entry);
    // Unreadable entry: fail red rather than guess.
    if (!q) throw new Error(`unreadable workflows entry: ${entry}`);
    // The name GitHub will match.
    return q[1]!;
  });
}

test('prescreen-drain.yml triggers on exactly: workflow_dispatch, workflow_run and schedule', () => {
  // Sorted, so the pin is about the SET, not the order the keys happen to be written in.
  assert.deepEqual([...triggerKeys(DRAIN)].sort(), ['schedule', 'workflow_dispatch', 'workflow_run']);
});

test('workflow_run lists exactly the two scouts, each equal to that scout file\'s live name: line', () => {
  // The live names, read now: a rename in either scout file changes these and the comparison below goes red.
  const scoutAts = workflowName('scout.yml');
  // Same for the remote-feeds scout, the other owner of a discovered-insert fallback.
  const scoutRemote = workflowName('scout-remote.yml');
  // An empty name would make the equality below trivially match an empty entry.
  assert.notEqual(scoutAts, '', 'scout.yml name: is empty');
  // Same guard for the second scout.
  assert.notEqual(scoutRemote, '', 'scout-remote.yml name: is empty');
  // Two identical names would let one entry cover both and hide a missing scout.
  assert.notEqual(scoutAts, scoutRemote, 'the two scout names must differ');
  // Exactly these two, in file order: a third entry, a missing one or a stale spelling is red.
  assert.deepEqual(listedWorkflows(DRAIN), [scoutAts, scoutRemote]);
});

test('scout-ats-daily (liveness only, inserts no rows) does not trigger the drain', () => {
  // Its live name, so the check follows a rename of that file too.
  const daily = workflowName('scout-ats-daily.yml');
  // Non-empty, or the membership check below could pass on nothing.
  assert.notEqual(daily, '', 'scout-ats-daily.yml name: is empty');
  // Checked on the parsed list, never as a substring of the file (the header comment names it on purpose).
  assert.ok(!listedWorkflows(DRAIN).includes(daily), `${daily} must not be in workflow_run.workflows`);
});

test('workflow_run fires on completed scout runs on main only', () => {
  // The settings under workflow_run.
  const run = block(codeLines(DRAIN), '  workflow_run:');
  // Any conclusion: a red scout may still have inserted fallback rows before it failed.
  onlyLine(run, /^ {4}types: \[completed\]$/, 'types: [completed]');
  // Main only: a branch test run must not start a drain over live rows.
  onlyLine(run, /^ {4}branches: \[main\]$/, 'branches: [main]');
});

test('exactly one daily cron, at 47 3 * * *', () => {
  // Every cron line under schedule; the anchor itself is asserted by block().
  const crons = block(codeLines(DRAIN), '  schedule:').flatMap((l) => /^ {4}- cron: '([^']+)'$/.exec(l)?.[1] ?? []);
  // One slot a day at an odd minute: one entry, that exact expression.
  assert.deepEqual(crons, ['47 3 * * *']);
});

test('drains queue behind each other instead of racing', () => {
  // The concurrency block, asserted present.
  const conc = block(codeLines(DRAIN), 'concurrency:');
  // One fixed group shared by every trigger, so two scouts ending together never double-run.
  onlyLine(conc, /^ {2}group: prescreen-drain$/, 'group: prescreen-drain');
  // Never cancel a running drain: a killed request mid-write is worse than a queued run.
  onlyLine(conc, /^ {2}cancel-in-progress: false$/, 'cancel-in-progress: false');
});

test('an automatic run with nothing queued exits green through the SKIP line', () => {
  // The inline script: everything under the step's `run: |`.
  const script = block(codeLines(DRAIN), '        run: |');
  // The skip message, a positive shape inside the script, never an absence check.
  onlyLine(script, /^ +console\.log\('SKIP: nothing to drain; no agent called\.'\);$/, 'SKIP: nothing to drain line');
});

test('the shape helpers refuse missing anchors, so the tests above cannot pass vacuously', () => {
  // A sample with a commented-out trigger and a two-entry workflows list.
  const sample = "name: x\n\non:\n  # schedule:\n  workflow_run:\n    workflows: ['a', 'b']\n    types: [completed]\n\njobs:\n";
  // The commented line is ignored; only the real trigger is found.
  assert.deepEqual(triggerKeys(sample), ['workflow_run']);
  // The list parser reads both quoted entries.
  assert.deepEqual(listedWorkflows(sample), ['a', 'b']);
  // A missing anchor throws instead of returning an empty block.
  assert.throws(() => block(codeLines(sample), 'concurrency:'), /no `concurrency:` line/);
  // A block-style list is refused rather than read as an empty list.
  assert.throws(() => listedWorkflows("on:\n  workflow_run:\n    workflows:\n      - 'a'\n"), /found 0/);
});
