/* S23 UI audit items A7, A14, C6 and L3 (2026-11-24), each pinned by its own named test.
 *
 * apps/web has no DOM renderer, so components render through react-dom/server (the
 * diffViewSlim.test.ts pattern) and the rest is a source/CSS text scan (the noEmoji.test.ts pattern).
 * Every scan asserts it found something, so an empty glob can never pass (CLAUDE.md section 5). */

// The .tsx/.css loader; must be the first import so it runs before any component loads.
import './support/registerTsxHooks.ts';
// Strict asserts, so a loose == never passes a wrong shape.
import assert from 'node:assert/strict';
// Source and CSS files are read straight off disk for the scans.
import { readdirSync, readFileSync } from 'node:fs';
// Walks the tree by joined paths.
import { extname, join } from 'node:path';
// The node test runner the web suite uses.
import { before, describe, it } from 'node:test';
// URL -> OS path, drive letters included.
import { fileURLToPath } from 'node:url';

// The source root, resolved from this file so the test does not depend on the cwd.
const SRC = fileURLToPath(new URL('../src/', import.meta.url));

// Every file under a folder, so the scans cover files added later without editing this test.
function walk(dir: string): string[] {
  // Recurse into folders, keep files.
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

// One source file's text, by path relative to src/.
const source = (rel: string): string => readFileSync(join(SRC, rel), 'utf8');

// The component under test for A7.
let toggle: typeof import('../src/features/settings/BoolToggle.tsx');
// The module under test for C6.
let toast: typeof import('../src/app/Toast.tsx');
// Static server renderer, no DOM.
let render: (element: unknown) => string;
// Element factory, so no JSX in this .ts file.
let h: typeof import('react').createElement;

before(async () => {
  // Loaded after the hooks so the .tsx transform applies.
  toggle = await import('../src/features/settings/BoolToggle.tsx');
  // Same: Toast.tsx imports a .css file the hooks blank out.
  toast = await import('../src/app/Toast.tsx');
  // The renderer the other component tests use.
  render = (await import('react-dom/server')).renderToStaticMarkup as (element: unknown) => string;
  // React's createElement.
  h = (await import('react')).createElement;
});

// The two <button> tags of a rendered toggle, Yes first, so each side is asserted on its own.
function buttons(html: string): string[] {
  // Non-greedy per button; the toggle renders exactly two.
  const found = html.match(/<button[^>]*>.*?<\/button>/g) ?? [];
  // Exactly two, or the positional asserts below would read the wrong button.
  assert.equal(found.length, 2, `expected 2 buttons, got: ${html}`);
  // Narrowed for the callers.
  return found;
}

describe('A7: Yes/No toggle shows its state beyond colour', () => {
  it('BoolToggle value=true marks Yes only (aria-pressed + text marker)', () => {
    // Render the chosen-Yes state.
    const [yes, no] = buttons(render(h(toggle.BoolToggle, { value: true, onChange: () => {} })));
    // Assistive tech hears the state.
    assert.match(yes!, /aria-pressed="true"/);
    // Sighted users without colour see it.
    assert.match(yes!, /✓ Yes/);
    // The other side is announced as not pressed.
    assert.match(no!, /aria-pressed="false"/);
    // And carries no marker.
    assert.doesNotMatch(no!, /✓/);
    // The CSS hook settings.css colours stays in place.
    assert.match(yes!, /answer-bank__bool-btn--active-yes/);
  });

  it('BoolToggle value=false marks No only, and the string "false" counts as false', () => {
    // Both spellings the answer bank stores.
    for (const value of [false, 'false'] as const) {
      // Render the chosen-No state.
      const [yes, no] = buttons(render(h(toggle.BoolToggle, { value, onChange: () => {} })));
      // No is pressed and marked.
      assert.match(no!, /aria-pressed="true"/);
      // Visible marker on No.
      assert.match(no!, /✓ No/);
      // Yes is not pressed.
      assert.match(yes!, /aria-pressed="false"/);
      // And unmarked.
      assert.doesNotMatch(yes!, /✓/);
      // The colour hook on No stays.
      assert.match(no!, /answer-bank__bool-btn--active-no/);
    }
  });

  it('both Yes/No call sites import BoolToggle and keep no hand-rolled bool buttons', () => {
    // The two places the audit found.
    for (const rel of ['features/settings/AnswerBankPage.tsx', 'features/settings/AddQuestionModal.tsx']) {
      // Read the call site.
      const text = source(rel);
      // It uses the shared component.
      assert.match(text, /import \{ BoolToggle \} from '\.\/BoolToggle'/, rel);
      // And renders it.
      assert.match(text, /<BoolToggle\b/, rel);
      // The old inline buttons are gone, so the a11y fix cannot be bypassed by a copy.
      assert.doesNotMatch(text, /className=\{`answer-bank__bool-btn/, rel);
    }
  });
});

describe('A14: skip link to the main region', () => {
  // AppShell needs auth, router and data hooks to render, so this is a source + CSS scan.
  it('AppShell: first child of .shell is a[href="#main"], and main has id="main" tabIndex={-1}', () => {
    // The shell source.
    const text = source('app/AppShell.tsx');
    // The skip link sits directly after the .shell opening tag (only a JSX comment may sit between), so it is the first Tab stop.
    assert.match(text, /<div className="shell">\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<a href="#main" className="skip-link">Skip to content<\/a>/);
    // Its target exists and can take focus.
    assert.match(text, /<main id="main" tabIndex=\{-1\} className="shell__main">/);
  });

  it('AppShell.css hides .skip-link until :focus-visible, with no [data-theme] colour rule', () => {
    // The shell stylesheet.
    const css = source('app/AppShell.css');
    // The resting rule exists and takes it out of the grid flow.
    assert.match(css, /\.skip-link\s*\{[^}]*position:\s*absolute/);
    // The focused rule brings it back.
    assert.match(css, /\.skip-link:focus-visible\s*\{[^}]*transform:\s*none/);
    // Theming convention: dark-mode attribute rules are dead.
    assert.doesNotMatch(css, /\[data-theme=['"]?dark/);
  });
});

describe('C6: error toasts stay until closed', () => {
  it("autoDismissMs('error') === null and autoDismissMs('success') === 3200", () => {
    // An error must be read, so it never times out.
    assert.equal(toast.autoDismissMs('error'), null);
    // Success keeps the old timing.
    assert.equal(toast.autoDismissMs('success'), 3200);
    // Info too.
    assert.equal(toast.autoDismissMs('info'), 3200);
  });

  it('Toast.tsx schedules removal through autoDismissMs, never a bare 3200 timer', () => {
    // The provider source.
    const text = source('app/Toast.tsx');
    // The timer reads the per-kind delay.
    assert.match(text, /autoDismissMs\(kind\)/);
    // The old unconditional timer is gone.
    assert.doesNotMatch(text, /\},\s*3200\)/);
  });
});

describe('L3: every button--<x> class used in TSX is defined in CSS', () => {
  it('every button--<x> modifier in apps/web/src/**/*.tsx has a .button--<x> rule in some .css', () => {
    // All source files once.
    const files = walk(SRC);
    // The TSX that uses classes.
    const tsx = files.filter((f) => extname(f) === '.tsx');
    // The stylesheets that may define them.
    const css = files.filter((f) => extname(f) === '.css');
    // Non-vacuous: the scan really saw both sides.
    assert.ok(tsx.length > 0 && css.length > 0, `tsx=${tsx.length} css=${css.length}`);
    // Every defined modifier, from all CSS.
    const defined = new Set(css.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\.(button--[a-z0-9-]+)/g)].map((m) => m[1]!)));
    // Used modifiers with their file, standalone tokens only (not `foo-button--x`).
    const used = tsx.flatMap((f) =>
      [...readFileSync(f, 'utf8').matchAll(/(?<![\w-])(button--[a-z0-9-]+)/g)].map((m) => ({ cls: m[1]!, f })),
    );
    // Non-vacuous: the family is in use.
    assert.ok(used.length > 0, 'found no button--<x> classes in TSX');
    // The undefined ones, named with their file.
    const missing = used.filter((u) => !defined.has(u.cls)).map((u) => `${u.cls} in ${u.f}`);
    // Empty means every class paints something.
    assert.deepEqual(missing, []);
  });
});
