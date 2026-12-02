// The content rules for every tailored resume (Teja, 2026-11-08 15:36 + 15:46 IST):
//   - projects: EXACTLY 2 (at most 2 always; fewer only when the master holds fewer), each with 3-4 bullets:
//     the tailor SELECTS 4 (PAGE_FIT_FLOORS.projectSoftCap) and the gate accepts 3 (minBullets.projects),
//     because the trimmer's last step may cut a project to 3 to fit one page (Teja's 3-4 rule; 2026-11-10, T7);
//   - the Aczen experience >= 4 bullets (PAGE_FIT_FLOORS.minBulletsByRef);
//   - certifications >= 5 and EVERY achievement (Teja, 2026-11-09 20:41 IST; were 3 and 2), education >= 2;
//     each floor is min(rule, what the master holds), so a short master is never padded.
//
// WHY TWO FUNCTIONS. The page trimmer's floors only stop it REMOVING content; they never stopped the
// model SELECTING too little (live 8794f52f: 1 Aczen bullet, 0 certifications) or too much (10 rows with 3
// projects). So:
//   - enforceContentRules runs in the tailor on the REF profile, after the model answers and BEFORE the
//     validator: it caps and tops up deterministically from the master, so the stored tailor_refs still
//     re-validate to exactly the stored resume (rebuildOriginal depends on it);
//   - checkContentRules is the gate on the RESOLVED resume: the tailor runs it after the page fit, the web
//     runs it on every edit (pageFitEdit.ts), and the auditor pre-gate runs it before any human sees a row.
// A prompt line asks the model for the same thing, but a prompt is not a control (CLAUDE.md section 6).
//
// NEVER INVENTED. Every floor is min(rule, what the master holds): a top-up copies master text verbatim
// (the validator's own trace test accepts it unchanged), and a master that holds too little is reported
// (the floor binds lower) rather than padded. The live master gap is named in the 2026-11-08 report.
//
// NOT IN THE VALIDATOR, ON PURPOSE. validateTailoredProfile also rebuilds every stored row for the web
// editor (rebuildOriginal); a floor there would refuse every row tailored before these rules existed.
//
// PURE: no Deno or DOM API, so the tailor (Deno), the auditor (Deno), the web (by relative path) and
// node --test all run the same code.

import type { MasterProfile, NodeId, ResolvedResume, TailoredBullet, TailoredProfile, TailoredSectionKind } from "../contracts/shared-types.ts";
// The same keyword test the trimmer and the skills shape use, so "relevant" means one thing.
import { keywordAppearsIn } from "./jd-keywords.ts";
// The floors' one home: change a number there, nowhere else.
import { PAGE_FIT_FLOORS } from "./page-trim.ts";
// The header title shape the validator prints, and the titles Teja approved per experience: together they say which
// held titles a headline may name (S46), from the same list the validator prints an experience role from.
import { EXPERIENCE_TITLE_ALLOW_LIST, ROLE_TITLE_SHAPE } from "./validator.ts";

/** One thing enforceContentRules changed, for the tailor's event (never silent). */
export interface ContentRuleChange {
  // Removed (a project over the cap) or added (an entry or bullet below a floor).
  readonly change: "dropped" | "added";
  // The section it happened in.
  readonly section: "projects" | "experience" | "certifications" | "achievements" | "education" | "summary";
  // The master node id dropped or added (an entry or a bullet).
  readonly ref: NodeId;
}

// The master shape every section shares, as far as these rules read it.
type MasterEntry = { readonly id: NodeId; readonly bullets: readonly { readonly id: NodeId; readonly text: string }[] };
// The ref shape every section shares, as far as these rules write it.
type RefEntry = { readonly ref: NodeId; readonly bullets: readonly TailoredBullet[] };

/** How many of the posting's keywords a text contains (each at most once). */
function keywordScore(text: string, jdKeywords: readonly string[]): number {
  // The same count page-trim ranks bullets by.
  return jdKeywords.filter((keyword) => keywordAppearsIn(keyword, text)).length;
}

/** A master entry's text for ranking: its name/label plus every bullet. */
function entryText(entry: MasterEntry & { readonly name?: string; readonly label?: string; readonly degree?: string }): string {
  // Whatever names the entry, then its bullets; missing parts are just absent.
  return [entry.name ?? entry.label ?? entry.degree ?? "", ...entry.bullets.map((b) => b.text)].join(" ");
}

/** The SELECTION target for a project's bullets (4): what the tailor tops up to, or every bullet the master holds when it holds fewer. */
function projectBulletTarget(master: MasterEntry): number {
  // The top of Teja's 3-4 rule, so a fresh tailoring prints 4 and the trimmer has one bullet to give back; never more than the master can supply.
  return Math.min(PAGE_FIT_FLOORS.projectSoftCap, master.bullets.length);
}

/** The GATE floor for a project's bullets (3): what checkContentRules accepts after the page fit, capped at what the master holds. */
function projectBulletFloor(master: MasterEntry): number {
  // The bottom of Teja's 3-4 rule: the trimmer may cut to 3 to fit one page (2026-11-10, T7), so the gate must not refuse it.
  return Math.min(PAGE_FIT_FLOORS.minBullets.projects, master.bullets.length);
}

/** Up to `floor` bullets for an entry: the model's own (reworded) ones first, then master text by JD relevance. */
function toppedUp(entry: RefEntry, master: MasterEntry, floor: number, jdKeywords: readonly string[], changes: ContentRuleChange[], section: ContentRuleChange["section"]): RefEntry {
  // Already enough: the model's answer stands untouched (same object, so nothing else changes).
  if (entry.bullets.length >= floor) return entry;
  // The bullets already printed, so a top-up never repeats one.
  const have = new Set(entry.bullets.map((b) => b.ref));
  // The master's other bullets, most JD-relevant first, master order on a tie (Array sort is stable).
  const extra = master.bullets
    // Not already printed.
    .filter((b) => !have.has(b.id))
    // Scored once each.
    .map((b) => ({ b, score: keywordScore(b.text, jdKeywords) }))
    // Highest score first.
    .sort((x, y) => y.score - x.score)
    // Only as many as the floor needs.
    .slice(0, floor - entry.bullets.length)
    // Master text verbatim: the validator traces it to itself, so nothing is invented.
    .map(({ b }) => ({ ref: b.id, text: b.text }));
  // Each added bullet recorded for the event.
  for (const bullet of extra) changes.push({ change: "added", section, ref: bullet.ref });
  // The entry with its top-up appended after the model's own bullets.
  return { ...entry, bullets: [...entry.bullets, ...extra] };
}

/** The section kind made printable: an added entry under a kind missing from section_order would never print. */
function withSection(order: readonly TailoredSectionKind[], kind: TailoredSectionKind): TailoredSectionKind[] {
  // Present: unchanged. Absent: appended last, the least disruptive place.
  return order.includes(kind) ? [...order] : [...order, kind];
}

/**
 * Cap and top up a REF profile to the content rules, deterministically, from the master only.
 * Run after the model answers and before validateTailoredProfile. Returns the same profile object
 * when nothing needed changing, so a compliant answer is stored byte for byte as the model gave it.
 */
export function enforceContentRules(
  tailored: TailoredProfile,
  master: MasterProfile,
  jdKeywords: readonly string[],
): { readonly profile: TailoredProfile; readonly changes: readonly ContentRuleChange[] } {
  // Every change, in the order made.
  const changes: ContentRuleChange[] = [];
  // The section order, grown only when an added entry needs its section printed.
  let sectionOrder = [...tailored.section_order];

  // --- Projects: exactly min(2, master), each topped up to its bullet floor ---------------------
  // The master's projects by id, for lookups.
  const masterProjects = new Map(master.projects.map((p) => [p.id, p] as const));
  // The model's picks that resolve, in the model's order (an unresolved ref is left for the validator).
  const picked = tailored.projects.filter((p) => masterProjects.has(p.ref));
  // The model's picks by ref, so a kept pick keeps its reworded bullets.
  const pickedByRef = new Map(picked.map((p) => [p.ref, p] as const));
  // Every master project ranked: an always-shown project first (proj_applyy, ruling G(a) 2026-11-08), then a project
  // able to meet the 4-bullet SELECTION target (projectSoftCap; the gate's floor is 3), then the model's judgement (its picks), then JD keyword overlap, then master order.
  const ranked = master.projects
    // Each with what ranks it.
    .map((p, index) => ({ p, always: PAGE_FIT_FLOORS.alwaysProjects.includes(p.id), eligible: p.bullets.length >= PAGE_FIT_FLOORS.projectSoftCap, chosen: pickedByRef.has(p.id), score: keywordScore(entryText(p), jdKeywords), index }))
    // Always, eligible, chosen, score: each descending; index ascending (Array sort is stable).
    .sort((a, b) => Number(b.always) - Number(a.always) || Number(b.eligible) - Number(a.eligible) || Number(b.chosen) - Number(a.chosen) || b.score - a.score || a.index - b.index);
  // The kept ids: exactly min(cap, master) of them.
  const keep = new Set(ranked.slice(0, PAGE_FIT_FLOORS.maxProjects).map((r) => r.p.id));
  // The model's picks that lost their place, recorded (never silent).
  for (const p of picked) if (!keep.has(p.ref)) changes.push({ change: "dropped", section: "projects", ref: p.ref });
  // The kept picks in the model's order, then any added project in rank order.
  const projectRefs = [...picked.filter((p) => keep.has(p.ref)).map((p) => p.ref), ...ranked.map((r) => r.p.id).filter((id) => keep.has(id) && !pickedByRef.has(id))];
  // Each kept project: the model's entry, or a new one from the master; then topped up.
  const projects = projectRefs.map((ref) => {
    // The master node (present: every ref here came from the master list).
    const masterProject = masterProjects.get(ref)!;
    // The model's own entry, or an empty one for an added project.
    const entry: RefEntry = pickedByRef.get(ref) ?? { ref, bullets: [] };
    // An added project is recorded.
    if (!pickedByRef.has(ref)) changes.push({ change: "added", section: "projects", ref });
    // Its bullets brought up to the 4-bullet selection target the master can supply (the gate floor of 3 is for after the trim).
    return toppedUp(entry, masterProject, projectBulletTarget(masterProject), jdKeywords, changes, "projects");
  });
  // The section prints when it holds anything.
  if (projects.length > 0) sectionOrder = withSection(sectionOrder, "projects");

  // --- Experience: each per-ref floor (exp_aczen >= 4), the entry added when the model left it out ----
  let experience = [...tailored.experience];
  // Each experience the floors name.
  for (const [ref, rule] of Object.entries(PAGE_FIT_FLOORS.minBulletsByRef)) {
    // Only experience ids the master actually holds (a floor for an absent node binds nothing).
    const masterEntry = master.experience.find((e) => e.id === ref);
    // Not in this master: nothing to enforce.
    if (masterEntry === undefined) continue;
    // The floor the master can supply.
    const floor = Math.min(rule, masterEntry.bullets.length);
    // Where the model put it, if it did.
    const at = experience.findIndex((e) => e.ref === ref);
    // Left out entirely: added (first, as the strongest experience) and recorded.
    if (at === -1) {
      // Recorded before the bullets that follow it.
      changes.push({ change: "added", section: "experience", ref });
      // Put first: a floor-named experience is the one the owner wants seen.
      experience = [toppedUp({ ref, bullets: [] }, masterEntry, floor, jdKeywords, changes, "experience"), ...experience];
      // The section must print.
      sectionOrder = withSection(sectionOrder, "experience");
    } else {
      // Present: topped up in place.
      experience[at] = toppedUp(experience[at]!, masterEntry, floor, jdKeywords, changes, "experience");
    }
  }

  // --- Entry counts: certifications, achievements, education, each topped up to min(rule, master) ----
  // One rule for the three count sections: add the most JD-relevant missing master entries.
  const countUp = <K extends "certifications" | "achievements" | "education">(section: K, rule: number, bulletsEach: number): TailoredProfile[K] => {
    // What the model chose.
    const chosen = tailored[section] as readonly RefEntry[];
    // The master list for that section.
    const pool = master[section] as readonly MasterEntry[];
    // The floor the master can supply.
    const floor = Math.min(rule, pool.length);
    // Enough already: unchanged.
    if (chosen.length >= floor) return tailored[section];
    // Already chosen, so never added twice.
    const have = new Set(chosen.map((e) => e.ref));
    // Missing entries, most JD-relevant first, master order on a tie.
    const added = pool
      // Not chosen yet.
      .filter((e) => !have.has(e.id))
      // Scored on everything the entry prints.
      .map((e) => ({ e, score: keywordScore(entryText(e), jdKeywords) }))
      // Highest first (stable on ties).
      .sort((a, b) => b.score - a.score)
      // Only what the floor needs.
      .slice(0, floor - chosen.length)
      // Each with up to `bulletsEach` of its own most relevant bullets, master text verbatim.
      .map(({ e }) => {
        // Recorded.
        changes.push({ change: "added", section, ref: e.id });
        // Its bullets, by the same top-up rule.
        return toppedUp({ ref: e.id, bullets: [] }, e, Math.min(bulletsEach, e.bullets.length), jdKeywords, changes, section);
      });
    // The section must print.
    sectionOrder = withSection(sectionOrder, section);
    // Chosen first (the model's order), then the additions.
    return [...chosen, ...added] as unknown as TailoredProfile[K];
  };
  // Certifications: each added entry prints its label (the trimmer's certification bullet floor is 0).
  const certifications = countUp("certifications", PAGE_FIT_FLOORS.minCertifications, PAGE_FIT_FLOORS.minBullets.certifications);
  // Achievements: each added entry carries the section's bullet floor (1).
  const achievements = countUp("achievements", PAGE_FIT_FLOORS.minAchievements, PAGE_FIT_FLOORS.minBullets.achievements);
  // Education: an added entry prints its degree line; its bullets are optional detail.
  const education = countUp("education", PAGE_FIT_FLOORS.minEducation, 0);

  // --- Summary (Teja, 2026-11-08 16:06 IST: "every tailored resume prints a summary matched to the role") --------
  // The model's own summary stands; a missing one is the owner's own paragraph, never invented text.
  let summary = tailored.summary;
  // The variant pick, changed only when the summary comes from a variant.
  let summaryVariant = tailored.summary_variant ?? null;
  // When the model wrote none, or wrote one citing nothing (2026-11-09: 9 drain rows refused as summary_without_refs).
  // Uncited prose is untraceable, so it is treated exactly like a missing summary and replaced by the owner's own.
  if (summary === null || summary.refs.length === 0) {
    // Start from none, so the uncited paragraph is never kept when no owner text exists to replace it.
    summary = null;
    // The master's variants (an absent list = none).
    const variants = master.summary_variants ?? [];
    // The picked variant first (its headline framing was the model's choice), else the most JD-matched one,
    // master order on a tie (stable sort), scored on its headline plus its paragraph.
    const source = variants.find((v) => v.id === summaryVariant)
      ?? [...variants].sort((a, b) => keywordScore(`${b.headline} ${b.summary.text}`, jdKeywords) - keywordScore(`${a.headline} ${a.summary.text}`, jdKeywords))[0];
    // A variant: its paragraph verbatim, cited by its own id, and picked so the validator accepts the citation.
    if (source !== undefined) {
      // The owner's text, cited.
      summary = { text: source.summary.text, refs: [source.summary.id] };
      // Picked, so validator.ts accepts the citation (only the picked variant's summary is citable).
      summaryVariant = source.id;
    } else if ((master.summary ?? null) !== null) {
      // No variants: the master's own paragraph, cited by its id (`?? null`: an absent key is no summary).
      summary = { text: master.summary!.text, refs: [master.summary!.id] };
    }
    // Recorded when anything was filled in.
    if (summary !== null) changes.push({ change: "added", section: "summary", ref: summary.refs[0]! });
  }
  // A summary prints only when its kind is in section_order (the model's own summary too): first, where it belongs.
  if (summary !== null && !sectionOrder.includes("summary")) sectionOrder = ["summary", ...sectionOrder];

  // Nothing changed (no repair, and section_order only ever grows): the model's own object, stored exactly as given.
  if (changes.length === 0 && sectionOrder.length === tailored.section_order.length) return { profile: tailored, changes };
  // The enforced profile; summary_variant written only when it is set, so an absent key stays absent (AS HELD).
  return { profile: { ...tailored, ...(summaryVariant !== null ? { summary_variant: summaryVariant } : {}), section_order: sectionOrder, summary, projects, experience, certifications, achievements, education }, changes };
}

// Seniority words the candidate does not hold (Senior/Sr/Lead/Staff/Principal/II/III, the list approved 2026-11-08). A
// held title carrying one is not printed: the master could only hold it by a data-entry slip, and the page never claims it.
const SENIORITY_WORDS = /\b(senior|sr|lead|staff|principal|ii|iii)\b\.?/gi;

// The nouns that make a phrase a ROLE (2026-11-09). A closed list on purpose: a held "role" without one ("Technical
// Coordinator") is not a job title an engineering headline can print, and these words never count as a title's
// distinctive words when matching a held title to a posting (every candidate title shares "Engineer" / "Intern").
const ROLE_NOUN = /\b(engineer|developer|intern|internship|analyst|scientist|architect|designer|programmer|consultant|researcher|tester|administrator|sde|swe|sre)(s)?\b/gi;

// Lowercase word tokens: "Full-Stack" -> full, stack (punctuation is formatting, not content).
function titleWords(text: string): string[] {
  // Split on anything that is not a letter or digit; drop the empty edges.
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== "");
}

// A posting's spellings of the words the held titles use, folded to the held title's word, so "Back-end", "SDE",
// "GenAI" or "Machine Learning" can still pick the held title that names that work. Applied to the job title only.
const POSTING_SPELLINGS: readonly (readonly [RegExp, string])[] = [
  // "Full-Stack", "Fullstack", "full stack" -> the held "Full Stack".
  [/\bfull[\s-]?stack\b/gi, " full stack "],
  // "Back-end", "back end" -> the held "Backend".
  [/\bback[\s-]?end\b/gi, " backend "],
  // An SDE / SWE is a software engineer.
  [/\b(sde|swe)\b/gi, " software "],
  // The AI family a posting names without the letters "AI".
  [/\b(machine learning|ml|llms?|gen\s?ai|genai|generative)\b/gi, " ai "],
];

/**
 * S46 (Teja, 2026-11-24 14:55: the headline never shows a role title he never held; "Site Reliability Engineer"?
 * "nope"). The titles the master says the candidate HELD: each experience's own role, then the titles Teja approved
 * for that experience (EXPERIENCE_TITLE_ALLOW_LIST, the same list the validator prints the role from), in that order,
 * kept only when printable (ROLE_TITLE_SHAPE), naming a role noun and carrying no seniority word. Deduplicated
 * case-insensitively, first spelling kept. Live master v52: "Full Stack AI Engineer Intern", "Software Engineer
 * Intern", "Backend Engineer Intern", "AI Engineer Intern" ("Technical Coordinator" names no role noun).
 */
export function heldTitles(master: Pick<MasterProfile, "experience">): string[] {
  // Every candidate, master role first so it wins a tie and is the default.
  const all = master.experience.flatMap((node) => [node.role, ...(EXPERIENCE_TITLE_ALLOW_LIST[node.id] ?? [])]);
  // Lowercased titles already kept, for the dedupe.
  const seen = new Set<string>();
  // The printable, role-naming, seniority-free titles, once each. `.search` ignores a global regex's lastIndex.
  return all.filter((title) => {
    // An absent role (old masters) or one the validator would refuse to print.
    if (typeof title !== "string" || !ROLE_TITLE_SHAPE.test(title)) return false;
    // Not a job title ("Technical Coordinator"), or a seniority the page never claims.
    if (title.search(ROLE_NOUN) === -1 || title.search(SENIORITY_WORDS) !== -1) return false;
    // Already kept under another spelling.
    if (seen.has(title.toLowerCase())) return false;
    // Kept, and remembered.
    seen.add(title.toLowerCase());
    // Printable.
    return true;
  });
}

/**
 * S46: the header's role title is the HELD title closest to the posting (replaces rule 5 of 2026-11-08, which printed
 * the job's own title, cleaned: live rows read "Site Reliability Engineer", "Golang Software Engineer"). Each held
 * title's distinctive words (role nouns aside) are matched against the job title's words, after POSTING_SPELLINGS:
 * most matches wins; a tie goes to the title with fewer unmatched words, then to held order. No match at all: the
 * master's own role (heldTitles()[0]), the truest default. Null only when the master holds no printable title.
 * Examples (live 2026-11-24): "Applied AI Engineer" -> "AI Engineer Intern"; "Java Backend Developer" -> "Backend
 * Engineer Intern"; "Full-Stack Engineer (Backend Leaning)" -> "Full Stack AI Engineer Intern"; "Associate SDE" ->
 * "Software Engineer Intern"; "Site Reliability Engineer" -> "Full Stack AI Engineer Intern".
 */
export function pickHeldTitle(jobTitle: string, master: Pick<MasterProfile, "experience">): string | null {
  // The candidates, master role first.
  const held = heldTitles(master);
  // Nothing printable: the headline falls back to the owner's own words, as before.
  if (held.length === 0) return null;
  // The posting's words, with its spellings folded onto the held titles' words.
  const posted = new Set(titleWords(POSTING_SPELLINGS.reduce((text, [pattern, word]) => text.replace(pattern, word), jobTitle)));
  // A title's words that say WHAT work it is: the role nouns are shared by every candidate, so they never decide.
  const distinctive = (title: string): string[] => titleWords(title.replace(ROLE_NOUN, " "));
  // Each candidate's matched and unmatched counts, with its held order for the last tie-break.
  const scored = held.map((title, order) => {
    // The title's distinctive words.
    const words = distinctive(title);
    // How many of them the posting names.
    const hits = words.filter((word) => posted.has(word)).length;
    // The score row.
    return { title, hits, misses: words.length - hits, order };
  });
  // No candidate shares a word with the posting: the master's own role.
  if (scored.every((row) => row.hits === 0)) return held[0]!;
  // Most matches, then fewest unmatched words (so "Applied AI Engineer" takes "AI Engineer Intern", not "Full Stack AI
  // Engineer Intern"), then held order.
  return [...scored].sort((a, b) => b.hits - a.hits || a.misses - b.misses || a.order - b.order)[0]!.title;
}

/**
 * THE HEADLINE RULE (S46, Teja 2026-11-24 14:55): null when the headline is a title the master says the candidate
 * held (heldTitles, case-insensitive), else the reason. Replaces the 2026-11-18 rule that passed any headline made of
 * the job title's own words: that rule passed "Site Reliability Engineer" for an SRE posting, a role never held. The
 * owner's own headlines (master / variant) are accepted by the caller (auditor/master-facts.ts), not here.
 */
export function checkHeadline(headline: string, master: Pick<MasterProfile, "experience">): string | null {
  // The titles that may print.
  const held = heldTitles(master);
  // Held: passes.
  if (held.some((title) => title.toLowerCase() === headline.trim().toLowerCase())) return null;
  // Anything else is a claim about a role nobody held; the reason names what would have passed.
  return `headline "${headline}" is not a role the master holds (held: ${held.join(", ") || "none"})`;
}

/**
 * Exactly one summary variant cited and none picked: pick it (LSEG 2b7db9a2, 2026-11-08: the model cited
 * summary-ai-llm without picking variant-ai-llm, and validator.ts accepts only the PICKED variant's
 * summary). Stored explicitly in the refs, so the rebuild re-validates to the same resume. Several cited,
 * or a cited variant that disagrees with the picked one, is left as it is: the validator refuses it
 * (unresolved_ref on "summary refs"), which is the fail-closed answer for an ambiguous framing.
 */
export function pickCitedVariant(tailored: TailoredProfile, master: MasterProfile): TailoredProfile {
  // Already picked, or nothing cited: nothing to infer.
  if ((tailored.summary_variant ?? null) !== null || tailored.summary === null) return tailored;
  // The cited refs, once.
  const cited = new Set(tailored.summary.refs);
  // The variants whose own summary is cited.
  const matches = (master.summary_variants ?? []).filter((variant) => cited.has(variant.summary.id));
  // Exactly one: that variant is the framing the model chose.
  return matches.length === 1 ? { ...tailored, summary_variant: matches[0]!.id } : tailored;
}

/**
 * The gate: every content rule the RESOLVED resume breaks, named for a refusal (empty = compliant).
 * Floors are min(rule, master), so a short master never fails a resume for content it cannot supply.
 */
export function checkContentRules(resume: ResolvedResume, master: MasterProfile): string[] {
  // Every broken rule.
  const broken: string[] = [];
  // A summary paragraph that prints, whenever the master holds one to print (2026-11-08 16:06 IST).
  // `?? null`: an absent key is "no summary", never read as one (an undefined !== null would say "has one").
  const masterHasSummary = (master.summary ?? null) !== null || (master.summary_variants ?? []).length > 0;
  // Printed means non-blank text AND its section in section_order.
  if (masterHasSummary && ((resume.summary ?? "").trim() === "" || !resume.section_order.includes("summary"))) broken.push("summary: missing");
  // Projects over the cap: the ruling that started this file.
  if (resume.projects.length > PAGE_FIT_FLOORS.maxProjects) broken.push(`projects: ${resume.projects.length}, at most ${PAGE_FIT_FLOORS.maxProjects}`);
  // Projects under the count the master can supply.
  const projectFloor = Math.min(PAGE_FIT_FLOORS.maxProjects, master.projects.length);
  // Too few.
  if (resume.projects.length < projectFloor) broken.push(`projects: ${resume.projects.length}, needs ${projectFloor}`);
  // Each project's bullets against what its master node can supply.
  for (const project of resume.projects) {
    // The master node (an unknown ref is the validator's to refuse, so it binds nothing here).
    const masterProject = master.projects.find((p) => p.id === project.ref);
    // Its GATE floor (3, not the 4 selection target): this runs after the page fit, which may trim a project to 3.
    const floor = masterProject === undefined ? 0 : projectBulletFloor(masterProject);
    // Under it.
    if (project.bullets.length < floor) broken.push(`${project.ref}: ${project.bullets.length} bullets, needs ${floor}`);
  }
  // Each per-ref experience floor (exp_aczen).
  for (const [ref, rule] of Object.entries(PAGE_FIT_FLOORS.minBulletsByRef)) {
    // Only for a node this master holds.
    const masterEntry = master.experience.find((e) => e.id === ref);
    // Absent from the master: nothing to require.
    if (masterEntry === undefined) continue;
    // The floor the master can supply.
    const floor = Math.min(rule, masterEntry.bullets.length);
    // Its printed bullets, 0 when it is missing altogether.
    const printed = resume.experience.find((e) => e.ref === ref)?.bullets.length ?? 0;
    // Under it.
    if (printed < floor) broken.push(`${ref}: ${printed} bullets, needs ${floor}`);
  }
  // The three entry counts, each against min(rule, master).
  const counts: readonly [keyof Pick<ResolvedResume, "certifications" | "achievements" | "education">, number][] = [
    // Certifications >= 5 (2026-11-09).
    ["certifications", PAGE_FIT_FLOORS.minCertifications],
    // Achievements: all of them (Infinity, so min(rule, master) is the master's count; 2026-11-09).
    ["achievements", PAGE_FIT_FLOORS.minAchievements],
    // Education >= 2.
    ["education", PAGE_FIT_FLOORS.minEducation],
  ];
  // Each count.
  for (const [section, rule] of counts) {
    // The floor the master can supply.
    const floor = Math.min(rule, master[section].length);
    // Under it.
    if (resume[section].length < floor) broken.push(`${section}: ${resume[section].length}, needs ${floor}`);
  }
  // THE AI SKILLS GROUP (Teja, 2026-11-10 12:14 IST): at least min(5, master) skills in the master's AI category. The
  // prefix "skills[AI]" holds no colon, so the web edit gate's ruleKey (the text before the first ":") names this rule
  // alone, and no "at most", so it reads as a floor. A floor, so an edit that drops an AI skill below it is refused too.
  const aiCategory = PAGE_FIT_FLOORS.aiSkillsCategory;
  // The floor the master can supply: a master with 3 AI skills needs 3, one with no AI group needs none.
  const aiFloor = Math.min(PAGE_FIT_FLOORS.minAiSkills, master.skills.filter((skill) => skill.category === aiCategory).length);
  // What the resume prints in that group (resolved skills carry the master's category).
  const aiPrinted = resume.skills.filter((skill) => skill.category === aiCategory).length;
  // Under it: named with the count and the floor, like every other floor line.
  if (aiPrinted < aiFloor) broken.push(`skills[${aiCategory}]: ${aiPrinted}, needs ${aiFloor}`);
  // Empty when compliant.
  return broken;
}
