// The pre-send fact gate (2026-12-02): BANNED_RESUME_PATTERNS and findBannedResumeText.
//
// Pure tests, no browser: the list is the ruling, so each entry gets a hit AND a
// near-miss twin. A banned-string check that only ever proves "it fires" cannot tell
// a correct pattern from one that refuses every resume (CLAUDE.md section 5: prove
// the gate, and prove it is not vacuous).
import { describe, expect, it } from 'vitest';
// The subject: the exported list and the scanner the render gate calls.
import { BANNED_RESUME_PATTERNS, checkAtsReadability, findBannedResumeText } from '../src/ats-parse-check.ts';
// The expectations builder the render gate passes to checkAtsReadability.
import { atsExpectationsFor } from '../src/render-resume-pdf.ts';
// The worker's typed resume fixture, so the expectations are built from a real shape.
import { syntheticResume } from './resolved-resume-fixture.ts';

describe('findBannedResumeText — every ruling fires, case-insensitively', () => {
  // One real-world offender per entry: the strings IQVIA, CRUV and Enveu actually shipped.
  const offenders = [
    'B.Tech CSD, Expected May 2027',
    'Graduating June 2027',
    'Jun 2027',
    'Spring Data JPA',
    'HIBERNATE ORM',
    'Flyway migrations',
    'Spring Security',
    'AI Engineer, Tooclarity',
    'fine-tuned with LoRA adapters',
    'QLoRA on a 7B model',
    'PEFT',
    'CGPA: 7.4/10',
    'GPA 3.2',
    'Aggregate 69 % marks',
  ];

  // One `it` per offender, so a red test names the string that slipped through.
  for (const text of offenders) {
    it(`refuses "${text}"`, () => {
      // At least one hit, and the hit is the text as found, so the error can quote it.
      const hits = findBannedResumeText(text);
      // A miss here is the gate failing open on a real past incident.
      expect(hits.length).toBeGreaterThan(0);
      // Every hit carries the ruling it breaks.
      for (const hit of hits) expect(hit.why.length).toBeGreaterThan(0);
    });
  }

  it('matches across a line break between two pdf.js items', () => {
    // "Spring" ends one line and "Data" starts the next: the joined text has a newline/space run.
    expect(findBannedResumeText('Spring\n  Data JPA').map((h) => h.match.toLowerCase())).toContain('spring data');
  });
});

describe('findBannedResumeText — NON-VACUITY TWINS: true text is not refused', () => {
  // Each near-miss shares letters with a banned entry; refusing any of them would block a true resume.
  const clean = [
    // 'lora' inside a word: the false positive the old substring grep hit on CRUV and IQVIA.
    'Exploratory data analysis on 40k rows',
    // The true graduation date.
    'B.Tech CSD, 2024 – Sep 2027 (expected)',
    // A Spring skill that IS allowed on a skills line when the JD names it.
    'Spring Boot, Maven',
    // A true metric with a percent, which the CGPA-percent pattern must leave alone.
    'cut query latency by 20% and MAE by ~40%',
    // 'fine-tuning' alone is a true Student Tribe bullet (lessons rule 5).
    'Ran fine-tuning workshops for 200 students',
  ];

  // One `it` per clean line, so a red test names the false refusal.
  for (const text of clean) {
    it(`passes "${text}"`, () => {
      // No hit at all.
      expect(findBannedResumeText(text)).toEqual([]);
    });
  }

  it('every list entry carries a non-empty why', () => {
    // The why is what the operator reads in the refusal; an empty one is an unexplained block.
    for (const entry of BANNED_RESUME_PATTERNS) expect(entry.why.trim()).not.toBe('');
  });
});

describe('atsExpectationsFor — what the render gate asks the text layer for', () => {
  it('asks for every tailored skill and the headings upper-cased in tailored order', () => {
    // Built from the worker fixture's real shape.
    const expectations = atsExpectationsFor(syntheticResume);
    // Every skill the tailoring claims must reach the text layer.
    expect(expectations.mustContain).toEqual(syntheticResume.skills.map((s) => s.name));
    // Headings print upper-cased (CSS text-transform), and certifications is left out of the order.
    expect(expectations.inOrder).toEqual((syntheticResume.section_order as readonly string[]).filter((k) => k !== 'certifications').map((k) => k.toUpperCase()));
  });

  it('a skill split mid-name ("Multi- Agent Systems") is reported missing', () => {
    // The exact extraction the hyphen break produced before skills were no-wrap.
    const report = checkAtsReadability(
      { items: ['AI: Multi-', 'Agent Systems'], text: 'AI: Multi- Agent Systems' },
      { mustContain: ['Multi-Agent Systems'], inOrder: [] },
    );
    // Refused, as a missing phrase: the gate would throw on it.
    expect(report.findings.map((f) => f.kind)).toEqual(['missing_phrase']);
  });

  it('NON-VACUITY TWIN: a phrase wrapped at a SPACE with doubled whitespace is still found', () => {
    // pdf.js items can end in a space that the ' ' join doubles; that is not a missing phrase.
    const report = checkAtsReadability(
      { items: ['AI: Prompt ', 'Engineering'], text: 'AI: Prompt  Engineering' },
      { mustContain: ['Prompt Engineering'], inOrder: [] },
    );
    // Readable: collapsing whitespace is what makes this pass.
    expect(report.readable).toBe(true);
  });
});
