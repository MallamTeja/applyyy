/* S23 CSS audit items A1, A2, K14 and K2 (2026-11-24), each pinned by its own named test.
 *
 * A1/A2: a per-field `:focus` rule with a faint 2px box-shadow replaced the global double focus
 * ring in base.css, so keyboard users lost the visible focus the rest of the app gives them.
 * K14: --traced-ink was a byte-identical duplicate of --traced; two names for one colour drift apart.
 * K2: status colours copied as literals outside tokens.css stop following the token when it is tuned.
 * CSS is read as text (the noEmoji.test.ts pattern): apps/web has no DOM renderer, and the bug is
 * in the stylesheet source itself. Every scan asserts it found something, so it cannot pass
 * vacuously (CLAUDE.md section 5). */

// Strict asserts, so a loose == never passes a wrong shape.
import assert from 'node:assert/strict';
// Stylesheets and sources are read straight off disk.
import { readdirSync, readFileSync } from 'node:fs';
// Walks the tree by joined paths and filters by extension.
import { extname, join } from 'node:path';
// The node test runner the web suite uses.
import { it } from 'node:test';
// URL -> OS path, drive letters included.
import { fileURLToPath } from 'node:url';

// The source root, resolved from this file so the test does not depend on the cwd.
const SRC = fileURLToPath(new URL('../src/', import.meta.url));

// Every file under a folder, so files added later are scanned without editing this test.
function walk(dir: string): string[] {
  // Recurse into folders, keep files.
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

// Reads a stylesheet with comments removed, so a comment documenting a bug never trips its check.
function css(rel: string): string {
  // Non-greedy across lines: one comment at a time, never two merged.
  return readFileSync(join(SRC, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
}

// Splits CSS into innermost `selector { declarations }` pairs; @media wrappers fall away
// because an inner rule's selector is the text between the wrapper's `{` and its own `{`.
function rules(text: string): { selector: string; body: string }[] {
  // Innermost blocks only: neither part may contain a brace.
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    // Trimmed so a selector compares without the newline before it; both groups are required by the regex, so `!` is safe.
    selector: m[1]!.trim(),
    // The declarations, untouched, for the property checks.
    body: m[2]!,
  }));
}

// Asserts the global ring in base.css is the positive shape A1/A2 rely on: a :focus-visible rule
// that covers input and textarea and paints a box-shadow ring. Without it, deleting a local
// :focus rule would remove the only focus cue instead of exposing the global one.
function assertGlobalRing(): void {
  // The one global focus rule, found by its selector shape.
  const ring = rules(css('styles/base.css')).find((r) => /:focus-visible$/.test(r.selector) && r.selector.startsWith(':where('));
  // The ring must exist, or there is nothing for the fields to fall back on.
  assert.ok(ring, 'base.css has no global :where(...):focus-visible rule');
  // Both field kinds must be in its :where() list.
  assert.match(ring.selector, /\binput\b/);
  // Textarea too, since the answer bank uses one.
  assert.match(ring.selector, /\btextarea\b/);
  // And it must actually paint something.
  assert.match(ring.body, /box-shadow\s*:/);
}

// Asserts a field class has its base rule (so the scan is not vacuous) and no :focus override.
function assertNoFocusOverride(file: string, cls: string): void {
  // Every rule in that file.
  const all = rules(css(file));
  // The base rule must still exist, so a renamed class cannot pass by matching nothing.
  assert.ok(all.some((r) => r.selector === `.${cls}`), `${file}: .${cls} base rule not found`);
  // Any :focus / :focus-visible / :focus-within rule on the field would sit above the :where() ring.
  const overrides = all.filter((r) => r.selector.split(',').some((s) => s.trim().startsWith(`.${cls}:focus`)));
  // None allowed: the global ring is the single focus treatment.
  assert.deepEqual(overrides.map((r) => r.selector), [], `${file}: .${cls} overrides the global focus ring`);
}

it('A1: answer-bank input/textarea have no :focus override that replaces the global ring', () => {
  // The ring the fields fall back on must be real.
  assertGlobalRing();
  // The single-line answer field.
  assertNoFocusOverride('features/settings/settings.css', 'answer-bank__input');
  // The multi-line answer field.
  assertNoFocusOverride('features/settings/settings.css', 'answer-bank__textarea');
});

it('A2: discovered-jobs search has no :focus override that replaces the global ring', () => {
  // The ring the field falls back on must be real.
  assertGlobalRing();
  // The discovery search box.
  assertNoFocusOverride('features/discovery/DiscoveredJobsPage.css', 'discovery__search-input');
});

it('K14: --traced-ink is gone from every src file', () => {
  // Every code and style file the app ships.
  const files = walk(SRC).filter((f) => ['.ts', '.tsx', '.css'].includes(extname(f)));
  // An empty walk would make the check below pass on nothing.
  assert.ok(files.length > 0, 'no src files scanned');
  // Files still naming the duplicate token, comments included: a stale mention invites a reader to reuse it.
  const hits = files.filter((f) => readFileSync(f, 'utf8').includes('--traced-ink'));
  // None may remain; --traced is the one name for this colour.
  assert.deepEqual(hits, []);
});

it('K2: no token value (traced, traced-wash, fabricated, fabricated-wash, signal, signal-wash) appears as a literal outside tokens.css', () => {
  // Whitespace-free form, so `a, b` and `a,b` compare equal.
  const squash = (s: string) => s.replace(/\s+/g, '');
  // The token file is the one legitimate home of these values.
  const tokens = css('styles/tokens.css');
  // The six status tokens the audit named.
  const names = ['traced', 'traced-wash', 'fabricated', 'fabricated-wash', 'signal', 'signal-wash'];
  // Each name's value as tokens.css declares it today, read at test time so a retune stays covered.
  const values = names.map((n) => {
    // Exact name: `--traced:` must not match `--traced-wash:`.
    const m = tokens.match(new RegExp(`--${n}\\s*:\\s*([^;]+);`));
    // A missing token means the test would scan for nothing.
    assert.ok(m, `tokens.css does not declare --${n}`);
    // The value, squashed for comparison.
    return { name: n, value: squash(m[1]!) };
  });
  // All six were read; a parse slip cannot shrink the set silently.
  assert.equal(values.length, names.length);
  // Every stylesheet except the token file.
  const files = walk(SRC).filter((f) => extname(f) === '.css' && !f.endsWith(join('styles', 'tokens.css')));
  // An empty walk would make the check below pass on nothing.
  assert.ok(files.length > 0, 'no css files scanned');
  // Each file x token pair where the literal value is spelled out instead of var(--token).
  const hits = files.flatMap((f) => {
    // Comments stripped (they may quote a value), then squashed.
    const text = squash(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''));
    // The tokens whose value this file copies.
    return values.filter((v) => text.includes(v.value)).map((v) => `${f}: --${v.name}`);
  });
  // None allowed: the literal stops following the token when it is retuned.
  assert.deepEqual(hits, []);
});
