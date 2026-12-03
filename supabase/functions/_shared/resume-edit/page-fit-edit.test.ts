// COPY of apps/web/test/pageFitEdit.test.ts (S9i P1, 2026-11-21), import paths rewritten so Deno can load it: the resume-edit end-state
// checks must run inside resume-assist (server-side apply, Teja 15:34: edits land even with the tab closed).
// TEMPORARY TWIN: after bundle 2 ships, the web file becomes a re-export of this one, so only one copy remains.
// Until then, change BOTH or re-run the copy script; this file's own tests are the web tests on these paths.
// The one-page rule, live in the approval editor (Teja, 2026-11-07 23:18 IST): an edit that would
// overflow is trimmed in the same save and the cut is announced; floors that overflow refuse the
// edit; an AI batch whose END STATE would hit the floors saves nothing (planBatch; the per-op
// preflightBatch it replaced was deleted in T16, 2026-11-10).
// The page measurement is the template's real fitsOnePage (calibrated against Chromium in
// worker/test/page-fit-calibration.test.ts); the fixture is the template's committed synthetic one.
// The .tsx loader; must be the first import so it runs before any component loads.
import '../../../../apps/web/test/support/registerTsxHooks.ts';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { MasterProfile, ResolvedResume } from '../contracts/shared-types.ts';

// Loaded after the hooks so the resolve hook applies to the module's own imports.
let fit: typeof import('./page-fit-edit.ts');
// The renderer's own one-page question, to check the outcome independently.
let template: typeof import('../../../../packages/resume-template/src/index.ts');
// The synthetic fixture (no real person).
let fixture: typeof import('../../../../packages/resume-template/test/fixtures/zomato-backend-intern.ts');

before(async () => {
  // The module under test.
  fit = await import('./page-fit-edit.ts');
  // The renderer.
  template = await import('../../../../packages/resume-template/src/index.ts');
  // The fixture.
  fixture = await import('../../../../packages/resume-template/test/fixtures/zomato-backend-intern.ts');
});

/** The fixture with `extra` long bullets spread over its experience and project entries. */
function grown(extra: number): ResolvedResume {
  // A deep copy per call.
  const resume = structuredClone(fixture.zomatoBackendIntern) as unknown as ResolvedResume;
  // The entries that take bullets.
  const targets = [...resume.experience, ...resume.projects];
  // Round-robin.
  for (let i = 0; i < extra; i += 1) {
    // Long and unique per i.
    const text = `Built and operated service number ${i} handling queues, caching, retries and dashboards for several internal teams.`;
    // Appended like any tailored bullet.
    (targets[i % targets.length]!.bullets as { ref: string; text: string; master_text: string }[]).push({ ref: `syn_${i}`, text, master_text: text });
  }
  // The grown resume.
  return resume;
}

/** The fullest grown resume that still fits one page: an edit on top of it overflows. */
function nearFull(): ResolvedResume {
  // Grow until the next size would not fit.
  let n = 0;
  // Bounded: the fixture overflows long before 80 extra bullets.
  while (n < 80 && template.fitsOnePage(grown(n + 1))) n += 1;
  // The last size that fits.
  return grown(n);
}

/** An add_skill stand-in: a new skill appended (what tailoredEdits.addSkill produces, minus the master lookup). */
function withSkills(resume: ResolvedResume, count: number): ResolvedResume {
  // New skill objects, each its own group so every one adds a printed line.
  const added = Array.from({ length: count }, (_, i) => ({ ref: `skill_new_${i}`, name: `Tool number ${i} with a long name`, category: `Group ${i}` }));
  // Appended after the existing skills.
  return { ...resume, skills: [...resume.skills, ...added] };
}

// A master with nothing in it: every content floor is min(rule, 0) = 0, so only the 2-project cap can bind.
// Cast: checkContentRules reads only these six lists (skills since T13, the AI-group floor), and the page-fit tests are not about the rules.
const EMPTY_MASTER = { projects: [], experience: [], certifications: [], achievements: [], education: [], skills: [] } as unknown as MasterProfile;

/** The content-rule context for a page-fit test: the edit compared with itself, against the empty master. */
function noRules(resume: ResolvedResume) {
  // Nothing newly broken by construction, so these tests measure the page fit alone.
  return { previous: resume, master: EMPTY_MASTER };
}

/** One synthetic project, shaped like the fixture's own, with one short bullet (fits easily). */
function project(ref: string) {
  // A distinct ref and bullet ref, so the rules count it as its own entry.
  return { ref, name: `Project ${ref}`, links: [], start_display: null, end_display: null, bullets: [{ ref: `bul_${ref}`, text: `Shipped ${ref}.`, master_text: `Shipped ${ref}.` }] };
}

/** The fixture holding exactly these project refs (prj_applyy is the fixture's own). */
function withProjects(refs: readonly string[]): ResolvedResume {
  // The committed fixture, unchanged otherwise.
  const base = grown(0);
  // The fixture's own project kept as-is; the rest synthetic.
  const projects = refs.map((ref) => (ref === 'prj_applyy' ? base.projects[0]! : project(ref)));
  // Cast: the synthetic projects use the fixture's shape.
  return { ...base, projects } as unknown as ResolvedResume;
}

/** A master holding three projects (one bullet each) and nothing else, so the 2-project cap is what binds. */
const THREE_PROJECT_MASTER = {
  // Empty, so their floors bind nothing (min(rule, 0) = 0).
  experience: [], certifications: [], achievements: [], education: [], skills: [],
  // Three projects, one bullet each: min(2, 3) = 2 is both the floor and the cap.
  projects: ['prj_applyy', 'prj_two', 'prj_three'].map((id) => ({ id, bullets: [{ id: `bul_${id}`, text: id }] })),
} as unknown as MasterProfile;

describe('content rules in the editor (Teja, 2026-11-08)', () => {
  it('editor save never keeps 3 projects', () => {
    // The stored row: two projects, compliant.
    const previous = withProjects(['prj_applyy', 'prj_two']);
    // The edit: an add_master_entry of a third project.
    const next = withProjects(['prj_applyy', 'prj_two', 'prj_three']);
    // The save's fit.
    const out = fit.fitEditToOnePage(next, [], { previous, master: THREE_PROJECT_MASTER });
    // Refused, naming the projects rule.
    assert.ok(!out.ok && out.reason.includes('content rules') && out.reason.includes('projects: 3, at most 2'), out.ok ? 'saved' : out.reason);
    // An old row already over the cap may not grow either (3 -> 4).
    const fourth = { ...next, projects: [...next.projects, project('prj_four')] } as unknown as ResolvedResume;
    // Refused on the count rising, though "projects" was already broken.
    const grownOut = fit.fitEditToOnePage(fourth, [], { previous: next, master: THREE_PROJECT_MASTER });
    // Named.
    assert.ok(!grownOut.ok && grownOut.reason.includes('projects: 4, at most 2'), grownOut.ok ? 'saved' : grownOut.reason);
  });

  it('editor allows removing a 3rd project from an old row', () => {
    // A row tailored before the rules: three projects.
    const previous = withProjects(['prj_applyy', 'prj_two', 'prj_three']);
    // The fix Teja wants: the third removed.
    const next = withProjects(['prj_applyy', 'prj_two']);
    // The save's fit.
    const out = fit.fitEditToOnePage(next, [], { previous, master: THREE_PROJECT_MASTER });
    // Saved.
    assert.equal(out.ok, true, out.ok ? '' : out.reason);
  });
  // T16: "a batch that would add a 3rd project" now lives in aiEditBatch.test.ts ("an over-limit batch applies nothing").
});

describe('fitEditToOnePage (live, per save)', () => {
  it('an add_skill that overflows is SAVED on one page: bullets are cut, every skill stays, and the cut is announced', () => {
    // The edit's raw result: near-full plus new skills, over one page.
    const edited = withSkills(nearFull(), 4);
    // Precondition: the raw edit does not fit.
    assert.equal(template.fitsOnePage(edited), false);
    // The fit the save runs.
    const out = fit.fitEditToOnePage(edited, ['caching'], noRules(edited));
    // Saved, not refused.
    assert.equal(out.ok, true);
    // Narrowed.
    if (!out.ok) return;
    // One page by the renderer's own model.
    assert.equal(template.fitsOnePage(out.resume), true);
    // Every skill, including the four just added, is still there: skills are never trimmed.
    assert.deepEqual(out.resume.skills, edited.skills);
    // Something was cut, and it is listed for the history note.
    assert.ok(out.trimmed.length > 0);
    // The visible notice names the cut text.
    assert.match(out.notice ?? '', /^Trimmed to fit one page: "/);
    // Each cut item's text is quoted in it (first 20 chars are enough to identify it).
    for (const item of out.trimmed) assert.ok(out.notice!.includes(item.text.slice(0, 20)), item.ref);
  });

  it('an edit that still fits saves unchanged, with no notice', () => {
    // The fixture as committed fits.
    const resume = grown(0);
    // The fit.
    const out = fit.fitEditToOnePage(resume, [], noRules(resume));
    // Same object, nothing cut, nothing to say.
    assert.ok(out.ok && out.resume === resume && out.trimmed.length === 0 && out.notice === null);
  });

  it('floors that overflow REFUSE the edit, naming what held; nothing is returned to save', () => {
    // A never-trimmed summary long enough that no amount of bullet cutting fits it.
    const base = grown(0);
    // Printed first, so it counts.
    const edited = { ...base, section_order: ['summary', ...base.section_order], summary: 'Long summary sentence about systems. '.repeat(400) } as ResolvedResume;
    // The fit.
    const out = fit.fitEditToOnePage(edited, [], noRules(edited));
    // Refused.
    assert.equal(out.ok, false);
    // In plain words, naming the summary floor.
    assert.ok(!out.ok && out.reason.includes('longer than one page') && out.reason.includes('summary: never removed'), !out.ok ? out.reason : '');
  });

  it('an unmeasurable resume is refused (fail closed), never saved', () => {
    // A schema the renderer refuses: fitsOnePage answers false at every step, so the floors "overflow".
    const stale = { ...grown(0), schema_version: 2 } as unknown as ResolvedResume;
    // The fit.
    const out = fit.fitEditToOnePage(stale, [], noRules(stale));
    // Not saved.
    assert.equal(out.ok, false);
  });
});

/* T16 (2026-11-10): the per-op preflightBatch tests went with it. Two described rules planBatch deliberately
   does NOT have ("trims happen in each save": planBatch fits the end state once; "a refused op does not block":
   planBatch refuses the whole batch, tested in aiEditBatch.test.ts). The one rule both share, an end state
   over the floors, is ported here so it stays covered. */
describe('planBatch (AI batch, end state over the floors)', () => {
  it('a batch whose end state would hit the floors saves nothing, with the reason', () => {
    // A step whose third op makes the never-trimmed summary huge; planBatch's step also reports before/after.
    const summaryStep = (resume: ResolvedResume, op: string) => ({ ok: true as const, before: null, after: null, resume: op === 'huge' ? ({ ...resume, section_order: ['summary', ...resume.section_order], summary: 'Long summary. '.repeat(900) } as ResolvedResume) : withSkills(resume, 1) });
    // Ops 1 and 2 fine, op 3 pushes the end state over the floors.
    const plan = fit.planBatch(grown(0), ['a', 'b', 'huge'], summaryStep, [], EMPTY_MASTER);
    // Refused as a whole, with the one-page reason: nothing to save.
    assert.ok(!plan.ok && /longer than one page/.test(plan.reason), plan.ok ? 'saved' : plan.reason);
  });
});

describe('trimNotice', () => {
  it('quotes each cut item, shortening a long one, and is null when nothing was cut', () => {
    // Nothing cut.
    assert.equal(fit.trimNotice([]), null);
    // A long bullet is shortened with an ellipsis; a short one is quoted whole.
    const notice = fit.trimNotice([{ step: 'weakest_bullet', ref: 'a', text: 'x'.repeat(100) }, { step: 'project_bullet_over_cap', ref: 'c', text: 'SQL' }]);
    // The second item was a 'certification' step until 2026-11-09, when Teja made certs untrimmable and TrimStep lost it.
    // Shape.
    assert.equal(notice, `Trimmed to fit one page: "${'x'.repeat(69)}…", "SQL".`);
  });
});
