/* checkBeforeApprove: the auditor's own check, run again when Teja approves an EDITED row
 * (Teja, 2026-11-05: "Check on Approve, hold for a 2nd click"). The auditor runs once, at
 * tailored -> audit_clean|audit_flagged; an edit made later at awaiting_approval was never re-checked
 * before the worker submitted it. These tests pin three things the orchestrator's spec requires:
 * the same verdict as the auditor, the row's CURRENT pinned master (an attested skill must not
 * false-flag), and fail-closed on anything unexpected (never a silent pass). */

// Strict asserts: deepEqual compares shapes exactly.
import assert from 'node:assert/strict';
// The runner the web suite uses.
import { describe, it } from 'node:test';

// The check under test.
import { checkBeforeApprove } from '../src/features/approval/approveCheck.ts';
// The contract types the auditor reads, so a fixture that drifts from them fails typecheck.
import type { MasterProfile, ResolvedResume } from '../src/data/contract';

/* A master with one job and two skills: the smallest profile the auditor can judge every
   section of. Text matches the resume below exactly, so the unedited resume is clean. */
const MASTER: MasterProfile = {
  schema_version: 1,
  identity: { full_name: 'Test Person', headline: 'Backend Engineer', email: 'test@example.com', phone: null, location: 'Hyderabad', links: [] },
  summary: { id: 'sum-1', text: 'Backend engineer experienced with Node.js and Express.' },
  education: [],
  experience: [
    {
      id: 'exp-1',
      company: 'Event Cell',
      role: 'Backend Intern',
      location: 'Hyderabad',
      start_display: 'Jun 2025',
      end_display: 'Aug 2025',
      start_date: null,
      end_date: null,
      bullets: [{ id: 'b-exp-1', text: 'Built a REST API with Express and Node.js, handling 500 users', tags: [] }],
    },
  ],
  projects: [],
  skills: [
    { id: 's-node', name: 'Node.js', category: 'Frameworks' },
    { id: 's-express', name: 'Express', category: 'Frameworks' },
  ],
  achievements: [],
  certifications: [],
  links: [],
} as MasterProfile;

/* The resume built from MASTER; `bullet` swaps the one bullet's text (an operator's edit), and
   `skills` the printed skills (an attested skill). */
function resume({ bullet, skills }: { bullet?: string; skills?: ResolvedResume['skills'] } = {}): ResolvedResume {
  // One object literal, so each test reads as "the clean resume, except ...".
  return {
    schema_version: 1,
    master_version: 1,
    identity: MASTER.identity,
    section_order: ['skills', 'experience'],
    summary: 'Backend engineer experienced with Node.js and Express.',
    skills: skills ?? [
      { ref: 's-node', name: 'Node.js', category: 'Frameworks' },
      { ref: 's-express', name: 'Express', category: 'Frameworks' },
    ],
    experience: [
      {
        ref: 'exp-1',
        company: 'Event Cell',
        role: 'Backend Intern',
        location: 'Hyderabad',
        start_display: 'Jun 2025',
        end_display: 'Aug 2025',
        bullets: [
          {
            ref: 'b-exp-1',
            text: bullet ?? 'Built a REST API with Express and Node.js, handling 500 users',
            master_text: 'Built a REST API with Express and Node.js, handling 500 users',
          },
        ],
      },
    ],
    projects: [],
    education: [],
    achievements: [],
    certifications: [],
  } as ResolvedResume;
}

describe('checkBeforeApprove', () => {
  // The positive shape: without it, "hold every edited row" would pass every test below.
  it('passes an edited row whose words all trace to the master', () => {
    // An edit that only reorders the master's own words.
    const edited = resume({ bullet: 'Built a REST API with Node.js and Express, handling 500 users' });
    // Clean, so Approve goes through on the first click.
    assert.deepEqual(checkBeforeApprove(MASTER, edited, null), { kind: 'clean' });
  });

  it('flags an edit that adds a number or a word the master lacks, quoting the claim', () => {
    // 500 inflated to 5000, and Kafka invented.
    const edited = resume({ bullet: 'Built a REST API with Express and Node.js on Kafka, handling 5000 users' });
    // The auditor's own verdict.
    const check = checkBeforeApprove(MASTER, edited, null);
    // Flagged, never clean.
    assert.equal(check.kind, 'flagged');
    // The finding quotes the edited words so the card can show them.
    assert.ok(check.kind === 'flagged' && check.findings.some((finding) => finding.claim.includes('5000')));
  });

  // Teja's ruling 2026-11-07 ~22:10 IST on the browser path: an AI-chat edit that moves a REAL master skill
  // into a job that never used it ("... using Docker") must hold Approve, saying which skill and which entry.
  it('holds an edit that names a master skill the edited entry never used, naming the skill and the entry', () => {
    // MASTER plus Docker: a real skill, used only by a side project, so the validator lets it into any bullet.
    const master = {
      ...MASTER,
      // The project that does use Docker.
      projects: [{ id: 'proj-1', name: 'Infra Lab', links: [], start_display: '2025', end_display: '2025', start_date: null, end_date: null, bullets: [{ id: 'b-proj-1', text: 'Ran services in Docker containers', tags: [] }] }],
      // Docker is a master skill.
      skills: [...MASTER.skills, { id: 's-docker', name: 'Docker', category: 'Tools' }],
    } as MasterProfile;
    // The AI chat's edit: the Event Cell bullet now claims Docker.
    const edited = resume({ bullet: 'Built a REST API with Express and Node.js using Docker, handling 500 users' });
    // The auditor's own verdict, run in the browser.
    const check = checkBeforeApprove(master, edited, null);
    // Held, never clean.
    assert.equal(check.kind, 'flagged');
    // One finding Teja can act on: the skill and the job, by name.
    assert.ok(
      check.kind === 'flagged' && check.findings.some((finding) => /never ties to Event Cell - Backend Intern: Docker\./.test(finding.reason)),
      JSON.stringify(check),
    );
    // Positive control: the same master with the unedited bullet passes, so the hold is the edit's doing.
    assert.deepEqual(checkBeforeApprove(master, resume(), null), { kind: 'clean' });
  });

  /* The attest re-pin (spec item 2): attesting a skill makes a NEW master version that has the skill,
     and re-pins the row to it. Checked against that master, the skill is grounded. */
  it('audits against the row\'s CURRENT pinned master, so an attested skill does not false-flag', () => {
    // The master version the attest created: the old one plus the vouched-for skill.
    const repinned = { ...MASTER, skills: [...MASTER.skills, { id: 's-dbms', name: 'DBMS', category: 'Core' }] } as MasterProfile;
    // The resume now prints it, by the new node's ref.
    const withSkill = resume({ skills: [...resume().skills, { ref: 's-dbms', name: 'DBMS', category: 'Core' }] });
    // Against the re-pinned master: clean.
    assert.deepEqual(checkBeforeApprove(repinned, withSkill, null), { kind: 'clean' });
    // Non-vacuity: against the OLD master the same skill is ungrounded, so the master argument matters.
    assert.equal(checkBeforeApprove(MASTER, withSkill, null).kind, 'flagged');
  });

  // Fail closed (spec item 1): every way the check cannot run is "could not verify", never clean.
  it('reads a missing master, a missing resume or malformed tailor refs as unverified', () => {
    // The kinds, in input order.
    const kinds = [
      checkBeforeApprove(undefined, resume(), null).kind,
      checkBeforeApprove(MASTER, undefined, null).kind,
      checkBeforeApprove(MASTER, resume(), 'not an object').kind,
      checkBeforeApprove(MASTER, resume(), ['an', 'array']).kind,
    ];
    // None of them passes.
    assert.deepEqual(kinds, ['unverified', 'unverified', 'unverified', 'unverified']);
  });

  it('reads a check that throws as unverified, with the reason', () => {
    // A resume without its sections: the detector walks them and throws.
    const check = checkBeforeApprove(MASTER, {} as ResolvedResume, null);
    // Not a pass.
    assert.equal(check.kind, 'unverified');
    // Says why, so the card is never a bare "could not check".
    assert.ok(check.kind === 'unverified' && check.why.length > 0);
  });

  /* The REAL row shape (the anonymised live GitLab row): unedited, it must re-check clean, or the hold
     would fire on every real approval and Teja would learn to click through it. Then one invented
     word in one real bullet must flag, so the pass is not a check that sees nothing. */
  it('re-checks the live row shape clean as stored, and flags one invented word in it', async () => {
    // The live row's three jsonb values.
    const live = await import('./fixtures/gitlab-row-anonymised.ts');
    // Parsed through the page's own master gate, as the page does on load.
    const master = (await import('../src/features/approval/tailoredEdits.ts')).masterFromRow(live.MASTER_V2);
    // The fixture must parse, or the rest proves nothing.
    assert.notEqual(master, null, 'fixture master_v2 must parse');
    /* As stored, the v2-era summary carries three words master v2 never states ("Software engineer", a title
       never held per Teja's 2026-11-24 ruling, "architectures", "practical"). Since S34 the re-check grounds the
       summary, so exactly those three hold the row: no more (the derived "integration"/"automated"/"scaling" pass),
       no fewer (S34 still bites). */
    const raw = checkBeforeApprove(master!, live.STORED_TAILORED_PROFILE as never, live.TAILOR_REFS);
    // Held on the summary alone, with exactly the three words.
    assert.ok(raw.kind === 'flagged' && raw.findings.length === 1 && /: software, architectures, practical$/.test(raw.findings[0]!.reason), JSON.stringify(raw));
    // The same row with those three phrases in master wording: the real shape re-checks clean.
    const stored = structuredClone(live.STORED_TAILORED_PROFILE) as { summary: string; experience: { bullets: { text: string }[] }[] };
    // Only the three phrases change; every other word is the live row's.
    stored.summary = stored.summary.replace('Software engineer', 'Full Stack AI Engineer').replace('containerized architectures', 'containerized services').replace('practical integration', 'integration');
    // Clean, or the hold would fire on every real approval and Teja would learn to click through it.
    assert.deepEqual(checkBeforeApprove(master!, stored as never, live.TAILOR_REFS), { kind: 'clean' });
    // A copy with one real bullet edited to carry a word no master node has.
    const edited = structuredClone(stored);
    // The first experience bullet, as the operator would type over it.
    edited.experience[0]!.bullets[0]!.text += ' using Zanzibarql';
    // Flagged.
    assert.equal(checkBeforeApprove(master!, edited as never, live.TAILOR_REFS).kind, 'flagged');
  });

  /* Brief 5 B.2 (2026-12-04): the auditor flags an in-progress degree printed without "expected"; Approve must too,
     or an edited row passes here what the auditor would hold. The live row, summary in master wording (clean as
     above), with the clock pinned before graduation so the result does not change with the date the suite runs. */
  async function liveRowClean() {
    // The live row's three jsonb values.
    const live = await import('./fixtures/gitlab-row-anonymised.ts');
    // Parsed through the page's own master gate.
    const master = (await import('../src/features/approval/tailoredEdits.ts')).masterFromRow(live.MASTER_V2)!;
    // The stored resume, with the three v2-era summary phrases in master wording (the clean shape above).
    const stored = structuredClone(live.STORED_TAILORED_PROFILE) as { summary: string; education: { end_display: string }[] };
    // Same three replacements as the live-row test, so the education entry is the only thing judged differently.
    stored.summary = stored.summary.replace('Software engineer', 'Full Stack AI Engineer').replace('containerized architectures', 'containerized services').replace('practical integration', 'integration');
    // All three, for the tests below to vary.
    return { master, stored, refs: live.TAILOR_REFS };
  }
  // Before the fixture's end_date (2027-09-01): the degree is in progress.
  const BEFORE_GRADUATION = new Date('2026-12-04T00:00:00Z');

  it('Approve re-check flags a bare 2027 end on an in-progress degree (B.2)', async () => {
    // The clean live row.
    const { master, stored, refs } = await liveRowClean();
    // The pre-v53 form on BOTH sides, so date_not_verbatim stays quiet and only B.2 can fire.
    stored.education[0]!.end_display = '2027';
    // The master's copy, changed the same way.
    const bare = structuredClone(master);
    // A bare year, no in-progress marker.
    bare.education[0]!.end_display = '2027';
    // Re-checked at the pinned moment.
    const check = checkBeforeApprove(bare, stored as never, refs, undefined, BEFORE_GRADUATION);
    // Held with exactly the B.2 finding on the education end; an audit that skips B.2 (the deleted auditApplication) leaves this row clean.
    assert.ok(check.kind === 'flagged' && check.findings.length === 1 && check.findings[0]!.path === 'education[0].end_display' && /no in-progress marker/.test(check.findings[0]!.reason), JSON.stringify(check));
  });

  it('Approve re-check passes the expected-marked degree', async () => {
    // The clean live row, which prints "Sep 2027 (expected)".
    const { master, stored, refs } = await liveRowClean();
    // Clean at the pinned moment: the marker satisfies B.2.
    assert.deepEqual(checkBeforeApprove(master, stored as never, refs, undefined, BEFORE_GRADUATION), { kind: 'clean' });
    // An invalid date never skips B.2 silently: the detector refuses it, which holds the row.
    assert.equal(checkBeforeApprove(master, stored as never, refs, undefined, new Date(Number.NaN)).kind, 'unverified');
  });

  // The answer's shape is checked, not trusted: a lenient read of a bad answer is the fail-open.
  it('reads an answer of the wrong shape, or a verdict its findings contradict, as unverified', () => {
    // A finding with no claim.
    const noClaim = () => ({ status: 'audit_flagged' as const, findings: [{ kind: 'other', path: 'x' }] as never });
    // "Clean" while listing a finding.
    const contradicts = () => ({ status: 'audit_clean' as const, findings: [{ kind: 'other', path: 'x', claim: 'c', reason: 'r', confidence: null }] as never });
    // No findings array at all.
    const noArray = () => ({ status: 'audit_clean' as const }) as never;
    // Each one, through the same seam the page uses.
    const kinds = [noClaim, contradicts, noArray].map((audit) => checkBeforeApprove(MASTER, resume(), null, audit).kind);
    // None passes.
    assert.deepEqual(kinds, ['unverified', 'unverified', 'unverified']);
  });
});
