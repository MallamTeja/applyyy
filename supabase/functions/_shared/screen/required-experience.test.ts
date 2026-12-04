// Tests for the required-experience parser and its ceiling check (Teja, 2026-11-04).
//
// EVERY CASE IS LIVE WORDING. The hard cases are the postings that reached Teja although
// they asked for years he does not have (Axiad "6-8 years", the 11-04 incident). The keep
// cases are the boilerplate traps the 2026-11-01 bulk cleanup hit, plus sentences sampled
// from 617 live pre-approval JDs on 2026-11-04. A parser that over-drops costs real
// fresher jobs, so the keep cases matter as much as the drops.

// node:test, the runner the rest of _shared/screen uses.
import { describe, it } from "node:test";
// Strict assertions, so 0 and null are never confused.
import assert from "node:assert/strict";
// The module under test.
import { experienceCeilingMaxYears, requiredExperienceYears, screenRequiredExperience } from "./required-experience.ts";

// A neutral title, so title-based exemptions never mask a description test.
const SWE = "Software Engineer";

// Point72 06c55b79 "Access and Identity Management - Junior Business Analyst" (India), excerpted verbatim from the
// live jobs.description_raw (2026-11-21): the requirements block, and the company line whose "30 years" is history.
const POINT72_JD = [
  "What’s required",
  "",
  "• 4+ years of experience as a Business Analyst supporting Access & Identity Management (AIM) and Identity Governance & Administration (IGA) initiatives",
  "",
  "• Hands‑on experience with SailPoint, JIRA (case management and workflows), Splunk, Confluence/Wiki tools, and SQL",
  "",
  "About Point72",
  "",
  "Point72 is a leading global alternative investment firm led by Steven A. Cohen. Building on more than 30 years of investing experience, Point72 seeks to deliver superior returns for its investors through fundamental and systematic investing strategies across asset classes and geographies.",
].join("\n");

describe("requiredExperienceYears: hard minimums are read", () => {
  // The 11-04 incident: a range reads as its lower bound.
  it("Axiad '6-8 years of hands-on software development experience' is 6", () => {
    assert.equal(requiredExperienceYears("AI-First Golang Developer", "6-8 years of hands-on software development experience, specializing in Go."), 6);
  });
  // The plain plus form.
  it("'5+ years backend engineering experience' is 5", () => {
    assert.equal(requiredExperienceYears(SWE, "5+ years backend engineering experience of running Node services."), 5);
  });
  // A labelled field, no "of".
  it("'Experience Level: 3+ years' is 3", () => {
    assert.equal(requiredExperienceYears(SWE, "Experience Level: 3+ years"), 3);
  });
  // "At least".
  it("'At least 2 years of demonstrable experience is required' is 2", () => {
    assert.equal(requiredExperienceYears(SWE, "At least 2 years of demonstrable experience is required for each of the following."), 2);
  });
  // "A minimum of".
  it("'A minimum of 3+ years of relevant experience' is 3", () => {
    assert.equal(requiredExperienceYears(SWE, "A minimum of 3+ years of relevant experience"), 3);
  });
  // A number written as a word (missed by the 11-01 regex).
  it("'two or more years of professional experience' is 2", () => {
    assert.equal(requiredExperienceYears(SWE, "You have two or more years of professional experience."), 2);
  });
  // The YOE abbreviation (missed on 11-01).
  it("'3+ YOE in backend systems' is 3", () => {
    assert.equal(requiredExperienceYears(SWE, "3+ YOE in backend systems"), 3);
  });
  // A zero-width space between the digit and the plus (missed on 11-01).
  it("a zero-width space inside '2​+ years of experience' is 2", () => {
    assert.equal(requiredExperienceYears(SWE, "2​+ years of experience with Python"), 2);
  });
  // No word "experience", only a verb (missed on 11-01).
  it("'8+ years building and operating software systems' is 8", () => {
    assert.equal(requiredExperienceYears(SWE, "Typically 8+ years building and operating sophisticated software systems."), 8);
  });
  // Stripe: the "preferred" sentence must not soften the minimum that follows it.
  it("Stripe 'Preferred ... a bonus, not a requirement. Minimum requirements 4+ years' is 4", () => {
    const stripe = "Preferred qualifications are a bonus, not a requirement. Minimum requirements\n4+ years of professional software development experience";
    assert.equal(requiredExperienceYears(SWE, stripe), 4);
  });
  // "preferably" AFTER the years qualifies the focus, not the years.
  it("'5+ years of experience ..., preferably with a focus on X' stays hard at 5", () => {
    assert.equal(requiredExperienceYears(SWE, "5+ years of experience building internet-scale software, preferably with a focus on distributed systems."), 5);
  });
  // A range in the TITLE is read too.
  it("a title '(3-5 years)' is 3", () => {
    assert.equal(requiredExperienceYears("Backend Engineer (3-5 years)", "Build APIs."), 3);
  });
  // A bare range in the title, the 11-01 "(3-5)" titles; a year in brackets is not a range.
  it("a title 'Software Engineer (3-5)' is 3, '(2027)' is not read", () => {
    assert.equal(requiredExperienceYears("Software Engineer (3-5)", "Build APIs."), 3);
    assert.equal(requiredExperienceYears("Software Engineer (2027)", "Build APIs."), null);
  });
  // An en dash range in a labelled field.
  it("'Experience: 2–4 years development' is 2", () => {
    assert.equal(requiredExperienceYears(SWE, "Experience: 2–4 years development"), 2);
  });
  // HTML from an ATS is stripped before reading.
  it("'<li>5+ years of experience</li>' inside HTML is 5", () => {
    assert.equal(requiredExperienceYears(SWE, "<ul><li>5+ years of experience in Go</li></ul>"), 5);
  });
  // Entity-escaped HTML (Greenhouse) is decoded first.
  it("entity-escaped '&lt;li&gt;4+ years of experience&lt;/li&gt;' is 4", () => {
    assert.equal(requiredExperienceYears(SWE, "&lt;li&gt;4+ years of experience&lt;/li&gt;"), 4);
  });
  // Code review 2026-11-04: an ordinary "... preferred" bullet must NOT silence the bullets after it.
  it("'Kubernetes experience preferred' then '6+ years of ... experience' is 6", () => {
    assert.equal(requiredExperienceYears(SWE, "• Kubernetes experience preferred\n• 6+ years of professional software development experience"), 6);
  });
  // The highest hard minimum wins when a JD lists several.
  it("the highest of several hard minimums wins", () => {
    assert.equal(requiredExperienceYears(SWE, "2+ years of experience with SQL.\n5+ years of software engineering experience."), 5);
  });
});

describe("requiredExperienceYears: boilerplate and soft wording are NOT requirements", () => {
  // Point72: a number >= 20 is company history.
  it("Point72 'more than 30 years of investing experience' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "Building on more than 30 years of investing experience, Point72 seeks to deliver superior returns."), null);
  });
  // A budget, not a requirement.
  it("'development budget of USD 1,000 per year' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "Personal learning and development budget of USD 1,000 per year"), null);
  });
  // Company growth prose with a word number.
  it("'doubling its ARR over the past three years' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "It recently surpassed $100M in ARR, doubling its ARR over the past three years."), null);
  });
  // Company history with a big number.
  it("'For 25+ years, we've delivered extraordinary impact' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "For 25+ years, we've delivered extraordinary impact together with our clients."), null);
  });
  // A merger story.
  it("'competitors for eight years, joined forces' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "In August 2025, Prefect and Dagster, competitors for eight years, joined forces."), null);
  });
  // An upper bound is fresher-friendly, never a minimum.
  it("'less than one year of professional experience' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "You have less than one year of professional experience working as a developer."), null);
  });
  // "ideally" BEFORE the years softens them.
  it("'ideally with 3+ years building production services' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "Proficient in Go, ideally with 3+ years building production services."), null);
  });
  // "is a plus" AFTER the years softens them.
  it("'3+ years of experience with Kubernetes is a plus' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "3+ years of experience with Kubernetes is a plus."), null);
  });
  // Years listed under a Preferred heading are wishes (Teja's 11-01 ruling).
  it("years under a 'Preferred Qualifications' heading are null", () => {
    assert.equal(requiredExperienceYears(SWE, "Preferred Qualifications\n- 3+ years of experience in ML"), null);
  });
  // Cloudflare's heading puts the soft word third (live audit, 2026-11-04 19:55 IST).
  it("years under 'Examples of desirable skills, knowledge and experience' are null", () => {
    assert.equal(requiredExperienceYears(SWE, "Examples of desirable skills, knowledge and experience\nAt least 4 years of hands-on software development experience"), null);
  });
  // Code review 2026-11-04: a work word BEFORE the years is company history, not a requirement.
  it("'We have been building developer tools for 12 years.' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "We have been building developer tools for 12 years."), null);
  });
  // Code review 2026-11-04: bare "work" after the years is a benefit, not a requirement.
  it("'Sabbatical after 5 years of work.' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "Sabbatical after 5 years of work."), null);
  });
  // Code review 2026-11-04: a degree's length is not experience, even in an engineering sentence.
  it("'4 year degree in Computer Engineering' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "Bachelor's: 4 year degree in Computer Engineering or equivalent"), null);
  });
  // A benefit milestone.
  it("'Paid month off after 5 years & every 5 years thereafter' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "- Paid month off after 5 years & every 5 years thereafter"), null);
  });
  // Travel frequency.
  it("'travel for 2 to 4 weeks per year' is null", () => {
    assert.equal(requiredExperienceYears(SWE, "Work from home with global travel for 2 to 4 weeks per year for internal events."), null);
  });
  // No mention at all.
  it("a JD with no years is null", () => {
    assert.equal(requiredExperienceYears(SWE, "Build developer tools with a small team."), null);
  });
  // Missing description.
  it("a null description is null", () => {
    assert.equal(requiredExperienceYears(SWE, null), null);
  });
});

// Two rulings, newest wins:
//   2026-11-01 (Teja): "Titles Teja keeps whatever the JD asks": interns, juniors, new grads, campus programmes.
//   2026-11-21 14:30 (Teja, on Point72 06c55b79 "Junior Business Analyst" asking 4+ years): "yeah it need to drop".
// So an entry-level title still keeps a JD whose HARD minimum is under 3 years (the generic "1-2 years"
// boilerplate the 11-01 ruling was about), but 3 or more hard years drops like any other title.
describe("requiredExperienceYears: entry-level titles keep under 3 hard years (11-01), drop at 3+ (11-21)", () => {
  // An intern posting that boilerplates years is still a fresher job.
  it("'Software Engineering Intern' with '2+ years of experience' is null", () => {
    assert.equal(requiredExperienceYears("Software Engineering Intern", "2+ years of experience with Python."), null);
  });
  // Junior roles, including junior security, are kept under 3 years.
  it("'Junior Security Engineer' with '2+ years of experience' is null", () => {
    assert.equal(requiredExperienceYears("Junior Security Engineer", "2+ years of experience in security."), null);
  });
  // UPDATED 2026-11-21: was null under the 11-01 ruling; 3 hard years now drops even on a campus title.
  it("Point72 'Campus Graduate Program' with '3+ years of experience' is 3 (drops since 11-21)", () => {
    assert.equal(requiredExperienceYears("2027 Software Engineer - Campus Graduate Program", "3+ years of experience."), 3);
  });
  // THE CASE THAT CHANGED THE RULING: Point72's live JD (06c55b79), its requirement line verbatim.
  it("Point72 06c55b79 'Junior Business Analyst' with '4+ years of experience as a Business Analyst' is 4", () => {
    assert.equal(requiredExperienceYears("Access and Identity Management - Junior Business Analyst", POINT72_JD), 4);
  });
  // ...and it drops through the matcher's twin of the cascade rule, as experience_ceiling.
  it("Point72 06c55b79 drops as experience_ceiling at max_years 1", () => {
    assert.deepEqual(
      screenRequiredExperience({ title: "Access and Identity Management - Junior Business Analyst", description: POINT72_JD, minExperienceYears: null }, 1),
      { drop: true, code: "experience_ceiling", reason: "JD requires 4 years, ceiling is 1" },
    );
  });
  // Every entry-level word in the title gets the same rule (graduate, entry-level, intern).
  it("'Graduate Software Engineer' / 'Entry-Level Analyst' / 'Data Intern' with '5+ years of experience' are 5", () => {
    for (const title of ["Graduate Software Engineer", "Entry-Level Analyst", "Data Intern"]) {
      assert.equal(requiredExperienceYears(title, "5+ years of experience in data."), 5, title);
    }
  });
  // Soft wording still keeps an entry-level title, whatever the number.
  it("an entry-level title keeps soft years: 'preferred', 'nice to have', 'or equivalent'", () => {
    for (const jd of ["4+ years of experience preferred.", "Nice to have: 4+ years of experience.", "4+ years of experience or equivalent."]) {
      assert.equal(requiredExperienceYears("Junior Data Analyst", jd), null, jd);
    }
  });
  // A range starting below 3 keeps an entry-level title ("2-5 years" asks for 2).
  it("an entry-level title keeps a range starting below 3: '2-5 years of experience'", () => {
    assert.equal(requiredExperienceYears("Junior Developer", "2-5 years of experience in Java."), null);
  });
  // "or equivalent" softens ONLY an entry-level title: a senior posting's hard bar must not leak.
  it("'or equivalent' does NOT soften a non-entry title: 'Software Engineer' + '5+ years ... or equivalent' is 5", () => {
    assert.equal(requiredExperienceYears(SWE, "5+ years of experience or equivalent."), 5);
  });
});

describe("experienceCeilingMaxYears: reads filter_rules.config.max_years by shape", () => {
  // The live config on 2026-11-04 before the migration: no threshold.
  it("{} is null", () => {
    assert.equal(experienceCeilingMaxYears({}), null);
  });
  // The migrated config.
  it("{ max_years: 1 } is 1", () => {
    assert.equal(experienceCeilingMaxYears({ max_years: 1 }), 1);
  });
  // PostgREST numeric-as-string is accepted only when it is a real number.
  it("{ max_years: '1' } is 1, '' and 'abc' are null", () => {
    assert.equal(experienceCeilingMaxYears({ max_years: "1" }), 1);
    assert.equal(experienceCeilingMaxYears({ max_years: "" }), null);
    assert.equal(experienceCeilingMaxYears({ max_years: "abc" }), null);
  });
  // Not an object at all.
  it("null and an array are null", () => {
    assert.equal(experienceCeilingMaxYears(null), null);
    assert.equal(experienceCeilingMaxYears([1]), null);
  });
});

describe("screenRequiredExperience: the matcher's twin of cascade experienceCeiling", () => {
  // The incident row, with the migrated ceiling.
  it("drops Axiad '6-8 years' at max_years 1 with code experience_ceiling", () => {
    const verdict = screenRequiredExperience({ title: "AI-First Golang Developer", description: "6-8 years of hands-on software development experience", minExperienceYears: null }, 1);
    assert.equal(verdict.drop, true);
    assert.equal(verdict.drop && verdict.code, "experience_ceiling");
  });
  // One year is within Teja's ceiling (">1 year" drops).
  it("keeps '1+ years of experience' at max_years 1", () => {
    assert.equal(screenRequiredExperience({ title: SWE, description: "1+ years of experience", minExperienceYears: null }, 1).drop, false);
  });
  // A stored column beats the parser.
  it("a stored min_experience_years of '0' keeps even when the JD says 5+", () => {
    assert.equal(screenRequiredExperience({ title: SWE, description: "5+ years of experience", minExperienceYears: "0" }, 1).drop, false);
  });
  // No ceiling configured: keep and say so.
  it("no max_years keeps and warns", () => {
    const verdict = screenRequiredExperience({ title: SWE, description: "5+ years of experience", minExperienceYears: null }, null);
    assert.equal(verdict.drop, false);
    assert.ok("warning" in verdict);
  });
});

// P1 #7 (2026-11-06): senior roles reached Ready to tailor. Every case is a live title or JD.
describe("requiredExperienceYears: P1 #7 leaks", () => {
  // Cisco's JD: Workday encodes "+" as "&#43;", which the parser could not see.
  it("Cisco JD 'BS ... with 7&#43; years of relevant experience' is 7", () => {
    assert.equal(requiredExperienceYears(SWE, "Qualifications:\nBS in Computer Science, Engineering, or a related field with 7&#43; years of relevant experience"), 7);
  });
  // A title range without brackets: "4 to 8yrs" between dashes.
  it("title 'Cloud Engineer -  4 to 8yrs - Java, Python' is 4", () => {
    assert.equal(requiredExperienceYears("Cloud Engineer -  4 to 8yrs - Java, Python, AI Tools, Distributed Systems", null), 4);
  });
  // A bare plus form at the end of a title.
  it("title '... Distributed Systems, Cloud- 4+ Years' is 4", () => {
    assert.equal(requiredExperienceYears("Software Engineer - Backend, Python/Go, Distributed Systems, Cloud- 4+ Years", null), 4);
  });
  // A range after a pipe.
  it("title '... | L0/L1 Optical Testing 8 - 10 years' is 8", () => {
    assert.equal(requiredExperienceYears("Software Test Engineer – IOS XR | Python Automation | L0/L1 Optical Testing 8 - 10 years", null), 8);
  });
  // Keep: a year number is not a duration.
  it("title 'Software Engineer - 2026 Grad' is null", () => {
    assert.equal(requiredExperienceYears("Software Engineer - 2026 Grad", null), null);
  });
  // Keep: months are not years.
  it("title 'Backend Engineer (3-6 months contract)' is null", () => {
    assert.equal(requiredExperienceYears("Backend Engineer (3-6 months contract)", null), null);
  });
  // Keep: a fresher-friendly upper bound in the title is not a minimum.
  it("title 'Software Engineer (up to 2 years)' is null", () => {
    assert.equal(requiredExperienceYears("Software Engineer (up to 2 years)", null), null);
  });
  // Keep: a degree's length in the title.
  it("title 'Software Engineer - 4 year degree required' is null", () => {
    assert.equal(requiredExperienceYears("Software Engineer - 4 year degree required", null), null);
  });
  // Keep: an entry-level title with a programme length (not a work requirement, and under 3 anyway; 11-21 rule).
  it("title 'Graduate Engineer (2 year programme)' is null", () => {
    assert.equal(requiredExperienceYears("Graduate Engineer (2 year programme)", null), null);
  });
});

// The 2026-11-18 leaks (pending parcel 2): live JD sentences that the parser read as "no requirement".
// Each one reached the approval queue although it asks for more than the ceiling of 1 year.
describe("requiredExperienceYears: 2026-11-18 leaks", () => {
  // DXC "Devops Engineer (RR-0447768)", 575da609: "Exp" is the abbreviation, so CONTEXT_BEFORE never fired.
  it("DXC 'Exp Needed - 8 to 14 years' is 8", () => {
    // The live line, as stripHtml hands it over.
    assert.equal(requiredExperienceYears("Devops Engineer (RR-0447768)", "Exp Needed - 8 to 14 years"), 8);
  });
  // DXC "Sisense Developer", 7ba7ef22: the work words are "in business intelligence ... roles", none listed.
  it("DXC '2-5+ years in business intelligence or data analytics roles.' is 2", () => {
    // The live sentence, verbatim.
    assert.equal(requiredExperienceYears("Sisense Developer", "2-5+ years in business intelligence or data analytics roles."), 2);
  });
  // The same domain, written the shorter way.
  it("'3+ years in analytics' is 3", () => {
    // A sibling of the DXC wording: the domain word alone after "in".
    assert.equal(requiredExperienceYears(SWE, "3+ years in analytics"), 3);
  });
  // Already caught, pinned so a later change cannot reopen them. FamPay "Data Analyst", e4435867.
  it("FamPay '3-5 years of experience in SQL skills ...' is 3", () => {
    // The live sentence, verbatim.
    assert.equal(requiredExperienceYears("Data Analyst", "3-5 years of experience in SQL skills with experience writing complex queries involving joins, CTEs and window functions."), 3);
  });
  // Supabase "Software Engineer - Storage", e625b50f.
  it("Supabase '- Have 5+ years backend engineering experience ...' is 5", () => {
    // The live bullet, verbatim.
    assert.equal(requiredExperienceYears("Software Engineer - Storage", "- Have 5+ years backend engineering experience of running Rust and Tokio in production"), 5);
  });
  // Cursor "Forward Deployed Engineer - India", ce965450.
  it("Cursor '- You have 5+ years of experience in software engineering ...' is 5", () => {
    // The live bullet, verbatim.
    assert.equal(requiredExperienceYears("Forward Deployed Engineer - India", "- You have 5+ years of experience in software engineering, machine learning engineering, or data science"), 5);
  });
});

// Fresher-friendly wording that must still KEEP after the 11-18 widening (Teja is a final-year student).
describe("screenRequiredExperience: 2026-11-18 keeps", () => {
  // A range that starts at zero is open to freshers.
  it("'0-2 years of experience' keeps at ceiling 1", () => {
    // The lower bound 0 is under the ceiling.
    assert.deepEqual(screenRequiredExperience({ title: SWE, description: "0-2 years of experience", minExperienceYears: null }, 1), { drop: false });
  });
  // No number at all.
  it("'Freshers welcome' keeps", () => {
    // Nothing to read, and nothing never drops.
    assert.deepEqual(screenRequiredExperience({ title: SWE, description: "Freshers welcome to apply.", minExperienceYears: null }, 1), { drop: false });
  });
  // A soft minimum is a wish.
  it("'1+ year preferred' keeps", () => {
    // SOFT_AFTER softens it, and 1 is at the ceiling anyway.
    assert.deepEqual(screenRequiredExperience({ title: SWE, description: "1+ year of experience preferred.", minExperienceYears: null }, 1), { drop: false });
  });
  // The new "Exp" word must not turn a fresher range into a drop.
  it("'Exp Needed - 0 to 1 years' keeps", () => {
    // Same DXC template, fresher numbers.
    assert.deepEqual(screenRequiredExperience({ title: SWE, description: "Exp Needed - 0 to 1 years", minExperienceYears: null }, 1), { drop: false });
  });
  // The new domain words must not turn company history into a requirement.
  it("'We have been a leader in analytics for 10 years' keeps", () => {
    // The years come AFTER "in analytics", so no work word follows them.
    assert.deepEqual(screenRequiredExperience({ title: SWE, description: "We have been a leader in analytics for 10 years.", minExperienceYears: null }, 1), { drop: false });
  });
});

// L3 (2026-12-04): live phrasings the context gate missed (a requirement bullet that opens with the years and a
// preposition, or a bracketed repeat "Five (5) years"), and "18 years of age" that it wrongly read as experience.
describe("requiredExperienceYears: 2026-12-04 L3 leaks", () => {
  it("'- 3+ years with SQL databases' is 3", () => {
    // A dash bullet opening with the years: the bullet path, no work word in CONTEXT_AFTER.
    assert.equal(requiredExperienceYears(SWE, "Requirements\n- 3+ years with SQL databases"), 3);
  });
  it("'5+ years as a backend or full-stack engineer' is 5", () => {
    // "as a <role>" after the unit ties the years to work.
    assert.equal(requiredExperienceYears(SWE, "• 5+ years as a backend or full-stack engineer"), 5);
  });
  it("'6+ years in enterprise technical support, DevOps' is 6", () => {
    // "in enterprise" is not a listed CONTEXT_AFTER field; the bullet path reads it.
    assert.equal(requiredExperienceYears(SWE, "6+ years in enterprise technical support, DevOps, or SRE roles"), 6);
  });
  it("'4+ years running production database infrastructure' is 4", () => {
    // A work verb after the unit.
    assert.equal(requiredExperienceYears(SWE, "4+ years running production database infrastructure at scale"), 4);
  });
  it("'Overall 10+ years of proven mastery' is 10", () => {
    // "Overall" is the one lead word OPENS_SENTENCE allows besides a "Label:".
    assert.equal(requiredExperienceYears(SWE, "Overall 10+ years of proven mastery in distributed systems"), 10);
  });
  it("'Five (5) years of ... engineering experience' is 5", () => {
    // The bracketed repeat sat between number and unit, so YEARS never matched before PAREN_NUM.
    assert.equal(requiredExperienceYears(SWE, "Five (5) years of software engineering experience"), 5);
  });
  it("'Minimum three (3) years of experience' is 3", () => {
    // Word number then digit repeat.
    assert.equal(requiredExperienceYears(SWE, "Minimum three (3) years of experience in a similar role"), 3);
  });
  it("'Minimum 18 years of age' is null", () => {
    // An age bar: "minimum" passed CONTEXT_BEFORE and 18 < MAX_PLAUSIBLE_YEARS, so it read as 18 years.
    assert.equal(requiredExperienceYears(SWE, "Minimum 18 years of age"), null);
  });
  it("a mid-line founder bio '15+ years in product management.' on an Intern posting is null", () => {
    // Not the first statement of its line and not a bullet, so the bullet path refuses it.
    assert.equal(requiredExperienceYears("Product Intern", "We are a seed-stage startup. Our founder brings 15+ years in product management."), null);
  });
  it("'10+ years as a Great Place to Work' is null", () => {
    // Opens the line with "as", but PROSE_AFTER names it as company prose.
    assert.equal(requiredExperienceYears(SWE, "10+ years as a Great Place to Work certified company."), null);
  });
  it("'Three years ago, we pivoted' is null", () => {
    // Company history at the start of a line.
    assert.equal(requiredExperienceYears(SWE, "Three years ago, we pivoted to AI-first products."), null);
  });
});

// L3 review (2026-12-04): the first bullet path read company prose and programme lengths as hard minimums. Each of
// these returned a number on that version; a wrong drop costs a real fresher job, so they must stay null.
describe("requiredExperienceYears: 2026-12-04 L3 bullet-path keeps", () => {
  it("'10 years in business and growing' is null", () => {
    // "in business" names no role, field or experience qualifier.
    assert.equal(requiredExperienceYears(SWE, "10 years in business and growing"), null);
  });
  it("'15+ years at the forefront of AI' is null", () => {
    // Bare "at" no longer opens the bullet path.
    assert.equal(requiredExperienceYears(SWE, "15+ years at the forefront of AI"), null);
  });
  it("'5 years of growth' is null", () => {
    // Bare "of" needs a work noun after it.
    assert.equal(requiredExperienceYears(SWE, "5 years of growth"), null);
  });
  it("'3 years with a leading bank' is null", () => {
    // "leading" counts as a work verb only directly after the unit, not inside the noun window.
    assert.equal(requiredExperienceYears(SWE, "3 years with a leading bank"), null);
  });
  it("'Duration: 2 years with rotations across teams' is null", () => {
    // "Duration:" is not a requirement label, so the line does not open a requirement.
    assert.equal(requiredExperienceYears(SWE, "Duration: 2 years with rotations across teams"), null);
  });
  it("'Program length: 2 years in our graduate scheme' is null", () => {
    // A programme length behind a free label.
    assert.equal(requiredExperienceYears(SWE, "Program length: 2 years in our graduate scheme"), null);
  });
  it("'Must be 21 years old' is null", () => {
    // An age bar (AGE_AFTER).
    assert.equal(requiredExperienceYears(SWE, "Must be 21 years old"), null);
  });
  it("'18 years or older' is null", () => {
    // An age bar at the start of a line, where the bullet path looks.
    assert.equal(requiredExperienceYears(SWE, "18 years or older"), null);
  });
});

// OPENS_SENTENCE gate (review, 2026-12-04): the founder-bio case above never reached it ("product management" is
// no BULLET_NOUN), so removing the gate turned nothing red. These two carry a BULLET_NOUN and only the
// opens-the-statement check keeps them null.
describe("requiredExperienceYears: 2026-12-04 L3 bullet path needs the years to open the statement", () => {
  it("'Our founder brings 15+ years as a backend engineer.' is null", () => {
    // "as a backend engineer" passes WORK_PREP_AFTER; the words before the number are a bio, not a label.
    assert.equal(requiredExperienceYears(SWE, "Our founder brings 15+ years as a backend engineer."), null);
  });
  it("'- Our founder has 15+ years with SQL databases' is null", () => {
    // A dash bullet, but the years do not open it.
    assert.equal(requiredExperienceYears(SWE, "- Our founder has 15+ years with SQL databases"), null);
  });
});
