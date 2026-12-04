// ============================================================================
// ANTI-FABRICATION DETECTOR MODULE
// ============================================================================
//
// This module implements the core claim-matching and hallucination-detection
// logic for the Auditor agent. It compares every node and line in a tailored
// profile (ResolvedResume / TailoredProfile) against the pinned master profile
// (MasterProfile).
//
// Grounding checks performed by this detector:
//   1. Master Profile Ambiguity Check: Ensure no duplicate NodeIds exist in master.
//   2. Skill Grounding Check: Ensure every skill ref exists in master and skill name matches.
//   3. Parent Grounding Check: Ensure experience, project, education, achievement,
//      and certification entry refs exist in master.
//   4. Bullet Ref & Misattribution Check: Ensure every bullet ref exists in master
//      AND is rendered beneath its true master parent node (misattributed bullet detection).
//   5. Metric & Content Fidelity Check: Ensure numbers and technology tokens in bullet rewordings
//      are present in the master bullet text, candidate skills, or allowable rhetorical vocabulary.
//   6. Summary Grounding Check: Ensure summary refs resolve to valid master nodes and prose is grounded.
// ============================================================================

// Import contract types from shared-types module
import type {
  // Audit finding type definition
  AuditFinding,
  // Master profile shape type
  MasterProfile,
  // Master bullet shape type
  MasterBullet,
  // Node ID string type alias
  NodeId,
  // Resolved resume shape type
  ResolvedResume,
  // Tailored profile shape type
  TailoredProfile,
} from "../contracts/shared-types.ts";
// The posting's keywords and the one word-bounded matching rule the ATS score uses (jd_keyword_dropped).
import { extractJdKeywords, keywordAppearsIn } from "../tailor/jd-keywords.ts";
// Stored postings may be raw HTML; the check reads their text (N1).
import { postingText } from "../tailor/posting-text.ts";

/**
 * Union of legal audit finding kinds derived from AuditFinding.
 */
export type AuditFindingKind = AuditFinding['kind'];

/**
 * Rule 5's ungrounded-term finding: an ordinary finding plus the unmatched tokens as data (2026-11-23).
 * `claim` stays the whole bullet for the readers that already use it; `words` names what to fix.
 * Local to this module until the shared AuditFinding union gains the field (packages/shared-types).
 */
export type UngroundedTermsFinding = AuditFinding & {
  // The unmatched tokens, in the order the reason prints them; never empty when written.
  readonly words: readonly string[];
};

/**
 * Rhetorical and structural words permitted in bullet rewordings.
 * These carry no factual weight and can be safely introduced by tailoring.
 *
 * ALLOWLIST DESIGN:
 * Any word not in this set and not present in master bullet text or skills
 * is treated as an ungrounded claim or technology token.
 *
 * Exported (2026-10-31) so the review page's AI box can tell the model which words pass,
 * from this one list rather than a copy that drifts from what the auditor enforces.
 */
export const ALLOWED_RHETORICAL_WORDS: ReadonlySet<string> = new Set([
  // Articles and prepositions
  "a", "an", "the", "and", "or", "for", "with", "in", "of", "to", "on", "at",
  // Conjunctions and relational tokens
  "by", "as", "from", "into", "that", "which", "this", "its", "it", "over",
  // Comparatives and scope words
  "across", "per", "via", "than", "then", "while", "within", "through", "plus",
  // Framing verbs describing software engineering activities
  "designed", "developed", "implemented", "shipped", "delivered", "created",
  // Technical execution action verbs
  "wrote", "engineered", "handled", "serving", "supporting", "powering",
  // Deployment and usage action verbs
  "enabling", "using", "used", "including", "built", "deployed",
  // Application scale and scope framing terms
  "production", "end", "full", "stack", "based", "backed", "side", "scale",
  // Architectural entity nouns
  "platform", "application", "app", "service", "system", "portal", "project",
  // Interface and feature nouns
  "site", "api", "apis", "endpoint", "endpoints", "feature", "features",
  // User and traffic domain nouns
  "users", "user", "requests", "students", "services",
  // Neutral verbs the tailor uses in place of the master's own verb (live row 957991ec, 2026-11-23):
  // "implementing" is the -ing form of the allowed "implemented", "utilizing" says what "using" says,
  // "covering" frames scope like "across". Each only carries the object that follows it, and that
  // object is checked on its own, so none can smuggle a fact in. Never add a tech noun here.
  "implementing", "utilizing", "covering",
]);

/**
 * Words a SUMMARY may add on top of ALLOWED_RHETORICAL_WORDS (S34, 2026-11-24). A summary is sentences about a
 * person ("an intern WHO built ..."), so it needs relative pronouns and a few framing words a bullet never uses.
 * Measured on the 32 live v52 summaries: "who" alone flagged 12 of them. Kept OUT of the bullet allowlist on purpose,
 * because that list is also handed to the review page's AI box. Closed and matched exactly. Never add a tech noun, a
 * role noun ("researcher", "software") or a quality adjective ("robust", "scalable"): those are claims, and the
 * tailor prompt already forbids adjectives its sources do not make.
 */
export const SUMMARY_FRAMING_WORDS: ReadonlySet<string> = new Set([
  // Relative and interrogative pronouns that join a clause to the person
  "who", "whose", "where", "when",
  // Copulas and auxiliaries a sentence about a person needs
  "is", "are", "has", "have",
  // Additive connectives
  "also", "both",
  // "hands-on" tokenizes to "hands" + "on": framing, not a fact
  "hands",
  // Neutral verbs the tailor puts in place of the master's own verb (r5, 2026-11-24, live rows 83078b88, 2dd68caa,
  // a323b808): "cutting" says what master "Reduced" says, "troubleshoots" what "debugged" says, "applies" what "used"
  // says. Same reasoning as the bullet list's "implementing"/"utilizing": each only carries the object after it, and
  // that object (and any number, via D4) is checked on its own. Present and -ing forms only, the tenses a summary uses.
  "cuts", "cutting", "troubleshoots", "troubleshooting", "applies", "applying",
  // "product-facing"/"user-facing" tokenize to "product" + "facing" (live row f241448f). "facing" is framing like
  // "hands"; "product" is the same generic entity noun as the bullet list's "platform"/"application"/"feature".
  "facing", "product",
]);

/**
 * Irregular past forms a resume uses, mapped to their base (r5, 2026-11-24). The suffix rules below cannot join
 * "wrote" to "writes", so live row a06fd6b8 flagged an honest "Writes" against master "Wrote 92 pytest tests".
 * Closed and exact: only verbs plausible on a resume, each a past tense or participle of ONE base, so no entry can
 * merge two different words. Applied to both sides inside stemToken, like every other stem rule. Never add a
 * synonym here ("cut" for "reduced"): that is a different word, and synonyms stay flagged on purpose.
 */
const IRREGULAR_VERB_BASE: ReadonlyMap<string, string> = new Map([
  // Writing and building
  ["wrote", "write"], ["written", "write"], ["rewrote", "rewrite"], ["rewritten", "rewrite"], ["built", "build"], ["rebuilt", "rebuild"], ["made", "make"],
  // Leading and teaching
  ["led", "lead"], ["taught", "teach"], ["drove", "drive"], ["driven", "drive"], ["ran", "run"],
  // Results and ownership
  ["grew", "grow"], ["grown", "grow"], ["won", "win"], ["held", "hold"], ["kept", "keep"], ["brought", "bring"],
  // Process verbs
  ["sent", "send"], ["spent", "spend"], ["began", "begin"], ["begun", "begin"], ["chose", "choose"], ["chosen", "choose"],
  // Taking on and giving
  ["took", "take"], ["taken", "take"], ["undertook", "undertake"], ["gave", "give"], ["given", "give"], ["understood", "understand"],
]);

/**
 * A light stem of one lowercase token, so an inflection of a master word grounds the same as the
 * word itself (live row 957991ec, 2026-11-23: "automating" vs master "automate", "gate" vs
 * "gating", 8 of its 10 grounding findings were inflections or neutral verbs).
 *
 * Deliberately NOT Porter: only plural, -ing and -ed endings come off, then a doubled final
 * consonant and a final "e", so two forms of one word meet ("gate"/"gating" -> "gat"). Rule 5
 * compares stems from BOTH sides, so the stem need not be a real word, only the same for both.
 * Looser matching (a synonym table, a real lemmatizer) would widen what an invention can hide
 * behind, so synonyms ("queries" vs "questions") stay flagged on purpose.
 *
 * @param token One lowercase token from tokenizeText.
 * @returns Its stem; an irregular past (IRREGULAR_VERB_BASE) is stemmed from its base; tokens of 3 letters or
 *   fewer and tokens with a digit come back unchanged.
 */
export function stemToken(token: string): string {
  // An irregular past goes to its base first, so "wrote" then stems exactly like "writes" (r5, live row a06fd6b8).
  const base = IRREGULAR_VERB_BASE.get(token) ?? token;
  // Short tokens ("api", "aws", "go") and versions/metrics ("es2020") have no suffix worth removing.
  if (base.length <= 3 || /\d/.test(base)) return base;
  // Working copy, trimmed step by step.
  let stem = base;
  // "queries"/"bodies": the plural of a -y word goes back to its -y form.
  if (stem.endsWith("ies") && stem.length > 4) stem = stem.slice(0, -3) + "y";
  // "pushes"/"indexes"/"processes": the -es plural after a sibilant drops both letters.
  else if (/(?:s|x|z|ch|sh)es$/.test(stem)) stem = stem.slice(0, -2);
  // "layers"/"tracks": a plain plural drops its s; "ss"/"us"/"is" are not plurals ("express", "status", "redis").
  else if (stem.endsWith("s") && !/(?:ss|us|is)$/.test(stem)) stem = stem.slice(0, -1);
  /* Derivation (orch re-gate 2026-11-24, approveCheck fixture): the summary check read a tailored "integration",
     "automated" and "scaling" as inventions against master "Integrated", "automation" and "scalable": the same
     word, a different part of speech. "-tion" drops "ion" so "integration"/"automation" meet "integrat"/"automat"
     from "-ed"; "-able" drops whole so "scalable" meets "scal" from "scaling". The base-length floors stop short
     words collapsing ("action", "table", "capable" stay whole). Nouns that only share a root still differ. */
  const derived = stem.endsWith("tion") && stem.length - 3 >= 5 ? stem.slice(0, -3)
    // "-able" only with a 4-letter base left, so "capable"/"table" are untouched.
    : stem.endsWith("able") && stem.length - 4 >= 4 ? stem.slice(0, -4)
    // Neither suffix: no derivation step.
    : null;
  // A derived stem is final: no -ing/-ed or final-e step may trim it further.
  if (derived !== null) return derived;
  // "queried": a -y verb's past goes back to its -y form, as long as a 2-letter base remains.
  if (stem.endsWith("ied") && stem.length >= 5) stem = stem.slice(0, -3) + "y";
  /* Otherwise -ing or -ed, only when 3 letters stay, so "used" is not gutted. NO -er (peer 1 review, 2026-11-23): it let master
     "contains" ground a tailored "container", a tech noun, which is exactly the invention rule 5 exists to catch. */
  else {
    // The first suffix that fits wins; at most one comes off.
    for (const suffix of ["ing", "ed"]) {
      // Too short a base would merge unrelated words, so the guard is a 3-letter minimum.
      if (stem.endsWith(suffix) && stem.length - suffix.length >= 3) {
        // Drop the suffix.
        stem = stem.slice(0, -suffix.length);
        // "running" -> "runn" -> "run"; ll/ss/zz are kept because "fill"/"pass" end that way.
        if (/([b-df-hj-np-tv-z])\1$/.test(stem) && !/(?:ll|ss|zz)$/.test(stem)) stem = stem.slice(0, -1);
        // One suffix only.
        break;
      }
    }
  }
  /* -ment (r7, 2026-11-24): live row 389233df flagged a summary's "development" against master "Developed": a noun
     and its verb, so "development"/"deployment" now meet "develop"/"deploy" from -ed. AFTER the -ed loop on purpose:
     "implemented" -> "implement" -> "imple" lands where "implement" does, and "experimented" meets "experiment". The
     5-letter base floor keeps short words whole ("document", "comment", "payment", "element" are not derivations). */
  if (stem.endsWith("ment") && stem.length - 4 >= 5) stem = stem.slice(0, -4);
  // "gate"/"automate" lose the final e so they meet "gat"/"automat" from "gating"/"automating".
  if (stem.length > 3 && stem.endsWith("e")) stem = stem.slice(0, -1);
  // The comparable stem.
  return stem;
}

/**
 * Tokenize a given string into lowercase word tokens, stripping punctuation.
 *
 * @param text The input string to tokenize.
 * @returns An array of lowercase string tokens.
 */
export function tokenizeText(text: string): string[] {
  // Convert text string to lowercase
  const lower = text.toLowerCase();

  // Split string using non-alphanumeric characters as delimiters
  const rawTokens = lower.split(/[^a-z0-9]+/);

  // Filter out any zero-length empty string elements produced by punctuation
  const validTokens = rawTokens.filter((token) => token.length > 0);

  // Return the array of valid token strings
  return validTokens;
}

/**
 * Extract digit sequences (metrics) from a given string.
 * Strips comma separators (e.g. "1,000" -> "1000") before extracting runs of digits.
 *
 * @param text The text from which to extract numbers.
 * @returns Array of string representations of numbers.
 */
export function extractMetrics(text: string): string[] {
  // Strip comma separators between numeric digits (e.g., convert "1,000" to "1000")
  const cleaned = text.replace(/(\d),(?=\d)/g, "$1");

  // Extract all contiguous runs of digit characters
  const matches = cleaned.match(/\d+/g);

  // Return extracted digit strings array or an empty array if no matches found
  return matches ?? [];
}

/**
 * Rule 5, the content and metric fidelity check, for ONE bullet: the numbers and the words in
 * `text` that its master bullet, the master's skill names and the allowlist do not supply.
 *
 * One function so the auditor and the review page's AI box (apps/web aiEdit.ts) apply the same
 * definition of "grounded" (2026-10-31). Order and duplicates are kept exactly as the auditor's
 * finding reasons have always printed them.
 *
 * @param text The bullet text being judged.
 * @param masterText The master bullet it rewords.
 * @param skillTokens Tokens of every master skill name (MasterIndex.skillTokens).
 * @returns The ungrounded metrics and the ungrounded word tokens; both empty means grounded.
 */
export function bulletGroundingGaps(
  text: string,
  masterText: string,
  skillTokens: ReadonlySet<string>,
): { readonly metrics: readonly string[]; readonly terms: readonly string[] } {
  // Every number the master bullet states.
  const masterMetrics = new Set(extractMetrics(masterText));
  // Numbers in the text the master bullet does not state: invented or inflated.
  const metrics = extractMetrics(text).filter((m) => !masterMetrics.has(m));
  // The master bullet's own words are always allowed.
  const allowedTokens = new Set(tokenizeText(masterText));
  // So is any word of any master skill name.
  for (const token of skillTokens) allowedTokens.add(token);
  // Stems of the master's words and skill tokens, so an inflection grounds (2026-11-23). Built
  // before the allowlist is added: the allowlist is a closed list matched exactly, never by stem.
  const allowedStems = new Set([...allowedTokens].map(stemToken));
  // And the fixed rhetorical vocabulary.
  for (const token of ALLOWED_RHETORICAL_WORDS) allowedTokens.add(token);
  // Words that are not numbers, not in any of the three sources, and not an inflection of a master word.
  const terms = tokenizeText(text).filter((token) => !/^\d+$/.test(token) && !allowedTokens.has(token) && !allowedStems.has(stemToken(token)));
  // Both lists; the caller decides how to report them.
  return { metrics, terms };
}

/**
 * Structure holding indexed master profile nodes for fast O(1) lookup.
 */
export interface MasterIndex {
  /** Map of bullet id -> { bullet, parentId } */
  readonly bullets: ReadonlyMap<NodeId, { readonly bullet: MasterBullet; readonly parentId: NodeId }>;
  /** Map of parent id -> parent section kind */
  readonly parentNodes: ReadonlyMap<NodeId, string>;
  /** Set of skill ids in master */
  readonly skillIds: ReadonlySet<NodeId>;
  /** Map of skill id -> skill name */
  readonly skillNames: ReadonlyMap<NodeId, string>;
  /** Set of all valid skill name tokens in master */
  readonly skillTokens: ReadonlySet<string>;
  /** Set of all master node IDs (global ID space) */
  readonly allIds: ReadonlySet<NodeId>;
}

/**
 * Build an index of all nodes in a MasterProfile.
 *
 * @param master The master profile to index.
 * @returns A structured MasterIndex object.
 */
export function buildMasterIndex(master: MasterProfile): MasterIndex {
  // Initialize map of bullet ID to its bullet object and parent node ID
  const bullets = new Map<NodeId, { bullet: MasterBullet; parentId: NodeId }>();

  // Initialize map of top-level parent node ID to section kind
  const parentNodes = new Map<NodeId, string>();

  // Initialize set of all skill IDs
  const skillIds = new Set<NodeId>();

  // Initialize map of skill ID to skill name
  const skillNames = new Map<NodeId, string>();

  // Initialize set of all skill name tokens
  const skillTokens = new Set<string>();

  // Initialize set tracking all IDs in the global node space
  const allIds = new Set<NodeId>();

  // Iterate over master skills to build skill lookups
  for (const skill of master.skills) {
    // Add skill ID to skill set
    skillIds.add(skill.id);

    // Map skill ID to canonical skill name
    skillNames.set(skill.id, skill.name);

    // Track skill ID in global ID set
    allIds.add(skill.id);

    // Tokenize skill name
    const tokens = tokenizeText(skill.name);

    // Add each skill name token to skill tokens set
    for (const token of tokens) {
      // Add individual token string to set
      skillTokens.add(token);
    }
  }

  // Check if master profile contains summary node
  if (master.summary !== null) {
    // Add summary node ID to global ID set
    allIds.add(master.summary.id);
  }

  // Helper function to index parent section entries and their nested bullets
  const indexParents = (
    // Parents array
    parents: readonly { readonly id: NodeId; readonly bullets: readonly MasterBullet[] }[],
    // Section kind string
    kind: string,
  ): void => {
    // Loop through each parent item in the section
    for (const parent of parents) {
      // Map parent ID to section kind
      parentNodes.set(parent.id, kind);

      // Track parent ID in global ID set
      allIds.add(parent.id);

      // Loop through nested bullets under this parent entry
      for (const bullet of parent.bullets) {
        // Map bullet ID to bullet object and parent node ID
        bullets.set(bullet.id, { bullet, parentId: parent.id });

        // Track bullet ID in global ID set
        allIds.add(bullet.id);
      }
    }
  };

  // Index experience parent nodes and bullets
  indexParents(master.experience, "experience");

  // Index projects parent nodes and bullets
  indexParents(master.projects, "projects");

  // Index education parent nodes and bullets
  indexParents(master.education, "education");

  // Index achievements parent nodes and bullets
  indexParents(master.achievements, "achievements");

  // Index certifications parent nodes and bullets
  indexParents(master.certifications, "certifications");

  // Return completed master index object
  return {
    // Bullets map reference
    bullets,
    // Parent nodes map reference
    parentNodes,
    // Skill IDs set reference
    skillIds,
    // Skill names map reference
    skillNames,
    // Skill tokens set reference
    skillTokens,
    // All IDs set reference
    allIds,
  };
}

/**
 * The skill and technology terms a text names: every curated-vocabulary hit (the same vocabulary the
 * ATS score counts) plus every master skill name it contains. Word-bounded and case-insensitive through
 * keywordAppearsIn, so "Node.js"/"NodeJS", "React"/"React.js" and "C++" match as whole terms and "Go" is
 * never read out of "Google". Exported for the auditor tests (peer 3, 2026-11-07).
 */
export function skillTermsIn(text: string, masterSkillNames: Iterable<string>): string[] {
  // Vocabulary hits first; a Set so a term named twice is one term.
  const terms = new Set<string>(extractJdKeywords(text));
  // Then the owner's own skill names, which the vocabulary may not list (e.g. "RAG Pipelines").
  for (const name of masterSkillNames) if (keywordAppearsIn(name, text)) terms.add(name);
  // In a stable order, so a finding's reason reads the same on every run.
  return [...terms];
}

/**
 * Detect all anti-fabrication violations and hallucinations in a tailored profile.
 *
 * Compares the tailored resume (`ResolvedResume`) and raw tailor refs (`TailoredProfile`)
 * against the source master profile (`MasterProfile`).
 *
 * @param master The pinned master profile.
 * @param resume The resolved tailored resume.
 * @param tailorRefs Optional raw tailored profile containing raw refs.
 * @param jobDescription The posting, or null/absent; without it the jd_keyword_dropped check is skipped.
 * @returns Array of AuditFinding objects describing any detected discrepancies.
 */
/* Summary skill terms that may ground by STEM, not only by exact word (r7, 2026-11-24; closed 2026-12-03).
   WHY A CLOSED SET: stemming throws away a term's own word-bounded pattern, so an open rule let "React" ground on
   "Reacted". Only process words, whose inflections genuinely say the same thing, are listed. Lower-case keys. */
const STEMMABLE_SUMMARY_TERMS: ReadonlySet<string> = new Set([
  // Live row cc6e2229: summary "Debugging", master bullet "debugged".
  "debugging",
  // Same shape: "monitored" in a bullet states monitoring.
  "monitoring",
  // "tested" states testing.
  "testing",
  // "cached" states caching.
  "caching",
]);

export function detectAuditFindings(
  master: MasterProfile,
  resume: ResolvedResume,
  tailorRefs?: TailoredProfile | null,
  // Optional: callers before 2026-11-07 pass three arguments and keep their exact findings.
  jobDescription?: string | null,
): AuditFinding[] {
  // Initialize findings accumulator array
  const findings: AuditFinding[] = [];

  // Step 1: Build lookup index for master profile
  const index = buildMasterIndex(master);

  // The posting's keywords, read once, by the SAME vocabulary that fills selected_jd_keywords, so the
  // finding speaks about the words the ATS score counts. No posting: nothing to keep, no check.
  // Read as TEXT (N1, 2026-11-07): a stored HTML posting's attributes and footer must never be read as
  // the posting's words.
  const jdKeywords = jobDescription ? extractJdKeywords(postingText(jobDescription) ?? "") : [];

  // SKILL TIED TO ITS ENTRY (Teja ruling 2026-11-07 ~22:10 IST, "flag it for review"): the master has no
  // per-entry skills field, so an entry's tie is the text of its OWN master bullets. Read once from the
  // pinned master. A tailored bullet naming a skill outside this text claims it in a place Teja may not
  // be able to defend ("built X using AWS" on a project that never used AWS).
  const entryBulletText = new Map<NodeId, string>();
  // Experience and projects only: the two sections where "I used X here" is a claim about real work.
  for (const entry of [...master.experience, ...master.projects]) entryBulletText.set(entry.id, entry.bullets.map((b) => b.text).join("\n"));

  // SIBLING SOURCES (S43, 2026-11-24): an AI-written tailored bullet lists in `sources` every master bullet its text
  // draws on (TailoredBullet.sources, tailor #5). Rule 5 grounded only against the `ref` bullet, so an honest merge of
  // two sibling bullets was flagged for the second one's words. The list lives on the raw tailor refs, not on the
  // ResolvedResume, so it is read here once, keyed by section + entry ref + bullet ref (an entry ref is unique only
  // within its section, a bullet ref only within its entry). tailor_refs is stored JSON, so every level is shape-checked
  // and anything unexpected simply leaves the key out, which means "no sources": today's single-bullet grounding.
  const tailoredSources = new Map<string, unknown>();
  // Keys seen twice: an ambiguous key must not pick one list at random, so it falls back to the ref bullet only.
  const ambiguousSourceKeys = new Set<string>();
  // The five bullet-bearing sections, by the same names auditParentSection is called with below.
  for (const sectionName of ["experience", "projects", "education", "achievements", "certifications"] as const) {
    // Read through `unknown`: a stored row from before a section existed may lack it, and a malformed one may not be a list.
    const entries: unknown = tailorRefs ? (tailorRefs as unknown as Record<string, unknown>)[sectionName] : undefined;
    // No list, nothing to key; the section keeps today's grounding.
    if (!Array.isArray(entries)) continue;
    // Each tailored entry of the section.
    for (const entry of entries) {
      // Its ref and bullets, read loosely and checked below.
      const { ref: entryRef, bullets } = (entry ?? {}) as { ref?: unknown; bullets?: unknown };
      // Without a string ref and a bullet list there is no key to build.
      if (typeof entryRef !== "string" || !Array.isArray(bullets)) continue;
      // Each tailored bullet of the entry.
      for (const tb of bullets) {
        // Its ref and sources, read loosely; `sources` is validated where it is used.
        const { ref: bulletRef, sources } = (tb ?? {}) as { ref?: unknown; sources?: unknown };
        // A bullet without a string ref cannot be matched to a resume bullet.
        if (typeof bulletRef !== "string") continue;
        // NUL separators: no NodeId contains one, so two different triples can never build the same key.
        const key = `${sectionName}\u0000${entryRef}\u0000${bulletRef}`;
        // Seen before: mark it ambiguous instead of letting the last copy win silently.
        if (tailoredSources.has(key)) ambiguousSourceKeys.add(key);
        // Recorded as held, `undefined` included (that is the old reword path).
        tailoredSources.set(key, sources);
      }
    }
  }

  // Step 2: Audit Skills Section
  // Loop through skills in tailored resume
  for (let i = 0; i < resume.skills.length; i++) {
    // Get skill entry at index i
    const skill = resume.skills[i];

    // Guard against undefined elements
    if (!skill) continue;

    // Construct path identifier string for audit finding
    const path = `skills[${i}]`;

    // Check if skill ref exists in master skills index
    if (!index.skillIds.has(skill.ref)) {
      // Record unresolved skill reference finding
      findings.push({
        // Finding kind for unresolved reference
        kind: "unresolved_ref",
        // Path in tailored profile
        path,
        // The same place by refs, the review page's key (additive, 2026-11-07; path stays positional)
        ref_path: `skills.${skill.ref}`,
        // Claim string quoted for reviewer
        claim: skill.name,
        // Explanation reason string
        reason: `Skill ref "${skill.ref}" does not exist in master profile`,
        // Auditor confidence score
        confidence: 1.0,
      });
    } else {
      // Fetch canonical master skill name
      const masterName = index.skillNames.get(skill.ref);

      // Verify skill name matches canonical master skill name
      if (masterName && masterName.toLowerCase() !== skill.name.toLowerCase()) {
        // Record unfaithful skill name rewording finding
        findings.push({
          // Finding kind for unfaithful rewording
          kind: "unfaithful_rewording",
          // Path in tailored profile
          path,
          // The same place by refs, the review page's key (additive, 2026-11-07; path stays positional)
          ref_path: `skills.${skill.ref}`,
          // Claim string quoted for reviewer
          claim: skill.name,
          // Explanation reason string
          reason: `Skill name "${skill.name}" differs from master skill name "${masterName}"`,
          // Auditor confidence score
          confidence: 0.9,
        });
      }
    }
  }

  // Step 3: Audit Bullet-Bearing Parent Sections (Experience, Projects, Education, Achievements, Certifications)
  // Higher order helper function for auditing parent sections
  const auditParentSection = <T extends { readonly ref: NodeId; readonly bullets: readonly { readonly ref: NodeId; readonly text: string; readonly master_text?: string }[] }>(
    // Parent section items array
    items: readonly T[],
    // Section name string
    sectionName: string,
    // Claim label generator callback
    getClaimLabel: (item: T) => string,
  ): void => {
    // Loop through each item in parent section
    for (let i = 0; i < items.length; i++) {
      // Get section entry at index i
      const item = items[i];

      // Guard against undefined elements
      if (!item) continue;

      // Construct parent section path identifier
      const parentPath = `${sectionName}[${i}]`;

      // Check if parent entry ref exists in master index
      if (!index.parentNodes.has(item.ref)) {
        // Record unresolved parent entry reference finding
        findings.push({
          // Finding kind for unresolved reference
          kind: "unresolved_ref",
          // Path in tailored profile
          path: parentPath,
          // The same place by refs, the review page's key (additive, 2026-11-07; path stays positional)
          ref_path: `${sectionName}.${item.ref}`,
          // Claim string
          claim: getClaimLabel(item),
          // Explanation reason
          reason: `${sectionName} entry ref "${item.ref}" does not exist in master profile`,
          // Confidence score
          confidence: 1.0,
        });
      }

      // Loop through each bullet under this parent entry
      for (let j = 0; j < item.bullets.length; j++) {
        // Get bullet entry at index j
        const bullet = item.bullets[j];

        // Guard against undefined elements
        if (!bullet) continue;

        // Construct bullet path identifier
        const bulletPath = `${parentPath}.bullets[${j}]`;

        // Fetch bullet info from master index
        const masterBulletInfo = index.bullets.get(bullet.ref);

        // Handle case where bullet ref is absent from master
        if (!masterBulletInfo) {
          // Bullet ref does not exist anywhere in master profile
          findings.push({
            // Finding kind
            kind: "unresolved_ref",
            // Bullet path
            path: bulletPath,
            // The same place by refs, the review page's key (additive, 2026-11-07; path stays positional)
            ref_path: `${sectionName}.${item.ref}.${bullet.ref}`,
            // Bullet text claim
            claim: bullet.text,
            // Reason explanation
            reason: `Bullet ref "${bullet.ref}" does not exist in master profile`,
            // Confidence score
            confidence: 1.0,
          });
        } else {
          // Check for MISATTRIBUTION: Bullet exists in master, but belongs to a different parent node
          if (masterBulletInfo.parentId !== item.ref) {
            // Record misattributed bullet finding naming claimed and actual parent refs
            findings.push({
              // Misattributed bullet kind
              kind: "misattributed_bullet",
              // Bullet path
              path: bulletPath,
              // The same place by refs, the review page's key (additive, 2026-11-07; path stays positional)
              ref_path: `${sectionName}.${item.ref}.${bullet.ref}`,
              // Bullet claim text
              claim: bullet.text,
              // Reason explanation
              reason: `Bullet ref "${bullet.ref}" belongs to master parent "${masterBulletInfo.parentId}" but was rendered under "${item.ref}"`,
              // Confidence score
              confidence: 1.0,
              // Referenced bullet node ID
              ref: bullet.ref,
              // Claimed parent ref rendered under
              claimed_parent_ref: item.ref,
              // Actual parent ref in master profile
              actual_parent_ref: masterBulletInfo.parentId,
            });
          }

          // Fidelity is checked against the PINNED master's bullet only, never the resume's own master_text copy (it lives in the audited object, so it could agree with a fabrication; 2026-11-04).
          const masterText = masterBulletInfo.bullet.text;

          // S43: the texts rule 5 may ground against. Always the ref bullet; plus each declared sibling source.
          const groundingTexts = [masterText];
          // This bullet's declared sources, if the tailor refs hold exactly one list for it.
          const sourcesKey = `${sectionName}\u0000${item.ref}\u0000${bullet.ref}`;
          // An ambiguous key reads as "no sources": never widen on a guess.
          const declaredSources: unknown = ambiguousSourceKeys.has(sourcesKey) ? undefined : tailoredSources.get(sourcesKey);
          // Absent, not a list or empty: today's single-bullet grounding, unchanged.
          if (Array.isArray(declaredSources)) {
            // Each id once, so a repeated source never adds a duplicate finding.
            for (const sourceId of new Set<unknown>(declaredSources)) {
              // The ref bullet is already in the corpus.
              if (sourceId === bullet.ref) continue;
              // Resolved through the PINNED master only; a non-string can never resolve.
              const sourceInfo = typeof sourceId === "string" ? index.bullets.get(sourceId) : undefined;
              // An id the master lacks widens nothing and is reported like any other unresolved id (fail closed).
              if (!sourceInfo) {
                // The existing kind for "a ref the master does not have".
                findings.push({
                  // Unresolved reference kind
                  kind: "unresolved_ref",
                  // Bullet path
                  path: bulletPath,
                  // The same place by refs, the review page's key
                  ref_path: `${sectionName}.${item.ref}.${bullet.ref}`,
                  // Bullet text claim
                  claim: bullet.text,
                  // Names the bad id so the fix is obvious
                  reason: `Bullet sources id "${String(sourceId)}" does not exist in master profile`,
                  // Deterministic lookup
                  confidence: 1.0,
                });
                // Nothing to add to the corpus.
                continue;
              }
              // Only a sibling under the ref bullet's TRUE master parent vouches (the validator's own sources rule):
              // a bullet from another entry would let one job's facts ground a claim about a different job.
              if (sourceInfo.parentId !== masterBulletInfo.parentId) continue;
              // A real sibling: its words and numbers ground this bullet too.
              groundingTexts.push(sourceInfo.bullet.text);
            }
          }

          // Rule 5 in its one shared definition (also run by the review page's AI box); the corpus joined with
          // newlines so tokens and metrics never fuse across two source texts.
          const gaps = bulletGroundingGaps(bullet.text, groundingTexts.join("\n"), index.skillTokens);

          // Invented or inflated metrics.
          const inventedMetrics = gaps.metrics;

          // If invented metrics exist, push audit finding
          if (inventedMetrics.length > 0) {
            // Record unfaithful metric finding
            findings.push({
              // Unfaithful rewording kind
              kind: "unfaithful_rewording",
              // Bullet path
              path: bulletPath,
              // The same place by refs, the review page's key (additive, 2026-11-07; path stays positional)
              ref_path: `${sectionName}.${item.ref}.${bullet.ref}`,
              // Claim text
              claim: bullet.text,
              // Reason explanation
              reason: `Bullet text introduces ungrounded metric(s): ${inventedMetrics.join(", ")}`,
              // Confidence score
              confidence: 0.95,
            });
          }

          // Words the master bullet, the master skills and the allowlist do not supply.
          const ungroundedTokens = gaps.terms;

          // If ungrounded terms exist, push audit finding
          if (ungroundedTokens.length > 0) {
            // Built as a typed value first: `words` is not on the shared AuditFinding type yet, and an
            // object literal pushed straight into AuditFinding[] would fail the excess-property check.
            const termsFinding: UngroundedTermsFinding = {
              // Unfaithful rewording kind
              kind: "unfaithful_rewording",
              // Bullet path
              path: bulletPath,
              // The same place by refs, the review page's key (additive, 2026-11-07; path stays positional)
              ref_path: `${sectionName}.${item.ref}.${bullet.ref}`,
              // Claim text
              claim: bullet.text,
              // Reason explanation
              reason: `Bullet text contains ungrounded term(s) not found in master: ${ungroundedTokens.join(", ")}`,
              // Confidence score
              confidence: 0.85,
              // The same words as data, so a reader marks them without parsing `reason` (the jd_keyword_dropped precedent)
              words: [...ungroundedTokens],
            };
            // Recorded like every other finding.
            findings.push(termsFinding);
          }

          // SKILL NOT TIED TO THIS ENTRY: only for experience and projects (the entries the map holds).
          if (sectionName === "experience" || sectionName === "projects") {
            // The entry's own master text; missing (unreachable after the unresolved check) is "", so it FAILS
            // CLOSED and every term flags instead of passing vacuously.
            const tiedText = entryBulletText.get(item.ref) ?? "";
            // Every skill term the tailored bullet names that this entry's master bullets never mention.
            const untied = skillTermsIn(bullet.text, index.skillNames.values()).filter((term) => !keywordAppearsIn(term, tiedText));
            // One finding per bullet, naming the skills and the entry so Teja can act on it.
            if (untied.length > 0) {
              // Flags the row for individual review, the same routing as every finding.
              findings.push({
                // The existing kind whose definition names this case ("a technology swapped for the one the JD asked for").
                kind: "unfaithful_rewording",
                // Bullet path
                path: bulletPath,
                // The same place by refs, the review page's key
                ref_path: `${sectionName}.${item.ref}.${bullet.ref}`,
                // The tailored text, as written
                claim: bullet.text,
                // Names the skills and the entry, so the fix (remove, or confirm you used it there) is obvious.
                reason: `Bullet names skill(s) your master never ties to ${getClaimLabel(item)}: ${untied.join(", ")}. Keep only if you used them there.`,
                // Deterministic word match against the pinned master
                confidence: 0.9,
              });
            }
          }

          // JD KEYWORD DROPPED (P2 #17, Teja ruling A 2026-11-07): a posting keyword the PINNED master
          // bullet has and the tailored bullet lost. keywordAppearsIn on both sides, so "Go" is not
          // credited from "Google" and a master "C" never stands in for a posting's "C++".
          const droppedKeywords = jdKeywords.filter((keyword) => keywordAppearsIn(keyword, masterText) && !keywordAppearsIn(keyword, bullet.text));

          // One finding per bullet, naming every keyword it lost.
          if (droppedKeywords.length > 0) {
            // Record the dropped-keyword finding; it flags the row for individual review by design.
            findings.push({
              // The kind added for this check
              kind: "jd_keyword_dropped",
              // Bullet path
              path: bulletPath,
              // The same place by refs, the review page's key (additive, 2026-11-07; path stays positional)
              ref_path: `${sectionName}.${item.ref}.${bullet.ref}`,
              // The tailored text, as written, so the reviewer sees what lost the word
              claim: bullet.text,
              // The words to put back
              reason: `Bullet dropped posting keyword(s) the master bullet has: ${droppedKeywords.join(", ")}`,
              // Deterministic: both sides are matched by the same rule
              confidence: 1.0,
              // The same words as data, so the review page labels them without parsing `reason` (peer 3, 2026-11-07)
              keywords: droppedKeywords,
            });
          }
        }
      }
    }
  };

  // Run audit on experience section
  auditParentSection(resume.experience, "experience", (exp) => `${exp.company} - ${exp.role}`);

  // Run audit on projects section
  auditParentSection(resume.projects, "projects", (proj) => proj.name);

  // Run audit on education section
  auditParentSection(resume.education, "education", (edu) => `${edu.institution} - ${edu.degree}`);

  // Run audit on achievements section
  auditParentSection(resume.achievements, "achievements", (ach) => ach.label);

  // Run audit on certifications section
  auditParentSection(resume.certifications, "certifications", (cert) => cert.label);

  // Step 4: Audit Summary Section if present
  if (resume.summary !== null && resume.summary.length > 0) {
    // Path identifier for summary section
    const summaryPath = "summary";

    // Check raw tailor refs if provided
    if (tailorRefs && tailorRefs.summary) {
      // Verify summary has non-empty references
      if (tailorRefs.summary.refs.length === 0) {
        // Record missing summary references finding
        findings.push({
          // Summary unsupported kind
          kind: "summary_unsupported",
          // Summary path
          path: summaryPath,
          // The same place by refs, the review page's key (additive, 2026-11-07; path stays positional)
          ref_path: "summary",
          // Claim text
          claim: resume.summary,
          // Reason explanation
          reason: "Summary paragraph declares zero supporting master references",
          // Confidence score
          confidence: 0.9,
        });
      }

      // The PICKED summary variant's paragraph id (pending #11, 2026-11-07): the owner's own text, so
      // citable, exactly as the validator rules it. An unpicked variant stays uncitable.
      const pickedVariantSummaryId = (master.summary_variants ?? []).find((variant) => variant.id === tailorRefs.summary_variant)?.summary.id;

      // Check each declared reference in summary.refs
      for (const ref of tailorRefs.summary.refs) {
        // Verify reference exists in master profile global ID space, or is the picked variant's paragraph
        if (!index.allIds.has(ref) && ref !== pickedVariantSummaryId) {
          // Record invalid summary node reference finding
          findings.push({
            // Summary unsupported kind
            kind: "summary_unsupported",
            // Summary path
            path: summaryPath,
            // The same place by refs, the review page's key (additive, 2026-11-07; path stays positional)
            ref_path: "summary",
            // Claim text
            claim: resume.summary,
            // Reason explanation
            reason: `Summary references node ID "${ref}" which does not exist in master profile`,
            // Confidence score
            confidence: 0.95,
          });
        }
      }

      // SUMMARY NUMBERS (Teja ruling D4, 2026-11-07 10:38 IST): every number the printed summary states must
      // appear in a node the summary CITES. Valid refs only prove the cited ids exist; without this a summary
      // citing a real bullet could still print "40 engineers" that no node ever said.
      // Each citable node's own text, keyed by id, read from the PINNED master (never the audited resume).
      const citableText = new Map<NodeId, string>();
      // The owner's default summary paragraph, when the master has one.
      if (master.summary !== null) citableText.set(master.summary.id, master.summary.text);
      // The picked variant's paragraph, the only variant text the refs check above accepts.
      const pickedVariant = (master.summary_variants ?? []).find((variant) => variant.id === tailorRefs.summary_variant);
      // Keyed by its paragraph id, exactly the id a ref names.
      if (pickedVariant) citableText.set(pickedVariant.summary.id, pickedVariant.summary.text);
      // Every bullet, by its own id (a bullet citation vouches for that bullet only).
      for (const [bulletId, info] of index.bullets) citableText.set(bulletId, info.bullet.text);
      // Every skill name, by its id: a skill like "Python 3" can carry a number.
      for (const [skillId, name] of index.skillNames) citableText.set(skillId, name);
      // An entry citation vouches for its own fields AND its bullets; the bullet texts joined once per entry.
      const bulletsText = (bullets: readonly MasterBullet[]): string => bullets.map((b) => b.text).join(" ");
      // Experience: role, company and the printed dates, which is where years in a summary come from.
      for (const e of master.experience) citableText.set(e.id, [e.role, e.company, e.start_display, e.end_display, bulletsText(e.bullets)].join(" "));
      // Projects: the name plus its bullets.
      for (const p of master.projects) citableText.set(p.id, [p.name, bulletsText(p.bullets)].join(" "));
      // Education: degree, field (nullable, so `?? ""`) and institution plus its bullets.
      for (const ed of master.education) citableText.set(ed.id, [ed.degree, ed.field ?? "", ed.institution, bulletsText(ed.bullets)].join(" "));
      // Achievements and certifications share one shape: label, nullable description, bullets.
      for (const a of [...master.achievements, ...master.certifications]) citableText.set(a.id, [a.label, a.description ?? "", bulletsText(a.bullets)].join(" "));
      // The numbers the CITED nodes state, by the same extractMetrics rule bullets use ("500+" counts as "500").
      // An unresolvable ref contributes nothing: it already has its own finding above.
      const citedMetrics = new Set(extractMetrics(tailorRefs.summary.refs.map((ref) => citableText.get(ref) ?? "").join(" ")));
      // Summary numbers no cited node states, each named once so the reason lists it once.
      const unsupportedMetrics = [...new Set(extractMetrics(resume.summary))].filter((m) => !citedMetrics.has(m));
      // One finding for the whole summary, listing every unsupported number.
      if (unsupportedMetrics.length > 0) {
        // Flags the row for individual review (ruling D4).
        findings.push({
          // The existing summary kind: the summary claims something its sources do not support.
          kind: "summary_unsupported",
          // Summary path
          path: summaryPath,
          // The same place by refs, the review page's key (additive, 2026-11-07; path stays positional)
          ref_path: "summary",
          // The printed summary, as the reviewer will read it
          claim: resume.summary,
          // The numbers to verify or remove
          reason: `Summary states number(s) no cited node supports: ${unsupportedMetrics.join(", ")}`,
          // Deterministic match, same confidence as the invented-bullet-metric finding
          confidence: 0.95,
        });
      }

      // SUMMARY PROSE GROUNDING (S34, 2026-11-24): the checks above prove the refs exist, the numbers are cited and the
      // vocabulary skills exist somewhere, but not the summary's own WORDS. Live row cac40516 (HackerRank) printed
      // "Applied AI Researcher ... Proficient in PyTorch" with findings_count 0: "researcher" is a role noun no
      // vocabulary lists and the master never states. Rule 5's one shared definition (bulletGroundingGaps: stems,
      // allowlist, numbers skipped) now runs over the summary too, not a fork of it.
      // Only with at least one ref: a ref-less summary already has its own finding above and keeps exactly that.
      if (tailorRefs.summary.refs.length > 0) {
        // The corpus is EVERY citable text of the pinned master, exactly the D4 map: the default summary, the PICKED
        // variant (an unpicked variant does not vouch, as in the refs check), every bullet, every skill name, and every
        // entry with its role/company/name/dates. Not only the CITED nodes, by measurement (2026-11-24, all 32 live
        // v52 rows): a cited-only corpus flagged 27 of 32 summaries, mostly the employer name and plain words of
        // uncited bullets, because a summary cites 2-3 bullets yet speaks for the whole profile. Wording no
        // master text states at all is the S34 failure ("researcher", "PyTorch" were in no master version), and the
        // whole-master corpus still catches it. Which node a summary cites stays D4's question (numbers).
        const summaryCorpus = [...citableText.values()].join("\n");
        // The ungrounded words; metrics are ignored here because D4 above already owns summary numbers. Then the
        // summary-only framing list, matched exactly (never by stem), so prose connectives do not flag.
        const summaryTerms = bulletGroundingGaps(resume.summary, summaryCorpus, index.skillTokens).terms.filter((word) => !SUMMARY_FRAMING_WORDS.has(word));
        // One finding for the whole summary, naming each unmatched word once.
        if (summaryTerms.length > 0) {
          // De-duplicated: a summary repeating an invented word names it once.
          const words = [...new Set(summaryTerms)];
          // Typed first, for the same excess-property reason as rule 5's finding.
          const summaryTermsFinding: UngroundedTermsFinding = {
            // The kind enums.ts defines for exactly this: summary prose its declared refs do not support.
            kind: "summary_unsupported",
            // Summary path
            path: summaryPath,
            // The same place by refs, the review page's key
            ref_path: "summary",
            // The printed summary, as the reviewer will read it
            claim: resume.summary,
            // The words to verify or remove
            reason: `Summary contains ungrounded term(s) not found in its cited master nodes, master summary or skills: ${words.join(", ")}`,
            // Same confidence as rule 5's bullet word finding: same machinery, same false-positive profile
            confidence: 0.85,
            // As data, so the review page marks each word (perWordFindings) without parsing `reason`
            words,
          };
          // Recorded like every other finding.
          findings.push(summaryTermsFinding);
        }
      }
    }

    // SUMMARY WORDS (pending P1 #7a, 2026-11-07): D4 checks only the summary's NUMBERS. Its skill and
    // technology words must also exist somewhere in the pinned master: a skill name, any bullet, the default
    // summary, or the PICKED variant's own paragraph (an unpicked variant's words do not vouch). Outside the
    // tailorRefs block on purpose: with no refs there is no variant, so the pool is smaller and the check
    // fails CLOSED rather than being skipped the way D4 is.
    const pickedSummaryText = (master.summary_variants ?? []).find((variant) => variant.id === tailorRefs?.summary_variant)?.summary.text ?? "";
    // Everything the master says, as one text to match whole words against.
    const masterWords = [
      // The default summary, when there is one.
      master.summary?.text ?? "",
      // The chosen variant's paragraph, or "" when none was chosen.
      pickedSummaryText,
      // Every skill name.
      ...index.skillNames.values(),
      // Every bullet of every section.
      ...[...index.bullets.values()].map((info) => info.bullet.text),
    ].join("\n");
    /* Stems of the same corpus (r7, 2026-11-24): live row cc6e2229 flagged a summary's "Debugging" though a master
       bullet says "debugged", because this check matched exact tokens only. Bullet TAGS stay out on purpose: a tag
       would then vouch for tech its bullet text never states, which is the fail-open this check exists to stop. */
    const masterStems = new Set(tokenizeText(masterWords).map(stemToken));
    // Summary terms the master never states, exactly or as an inflection.
    const unknownTerms = skillTermsIn(resume.summary, index.skillNames.values()).filter((term) => {
      // The exact, word-bounded match first: it handles "Node.js", "C++" and multi-word names.
      if (keywordAppearsIn(term, masterWords)) return false;
      // The term's own tokens, to decide whether a stem match is safe.
      const tokens = tokenizeText(term);
      /* Stem match only for a single plain word ("Debugging"). "C++" tokenizes to "c" and would ground on any stray
         "c"; "Machine Learning" would ground on "machine" in one bullet and "learning" in another. Both stay exact. */
      /* AND only for a CLOSED list of process words (2026-12-03): a tech name that is also an English word would
         otherwise ground on ordinary prose ("React" on "Reacted", "Spark" on "Sparked", "Express" on "Expressed",
         "Helm" on "Helmed", "Go" on "go-to"), which is the fail-open this check exists to stop. A new process word is
         added here on purpose, with the live row that needed it. */
      if (!STEMMABLE_SUMMARY_TERMS.has(term.toLowerCase())) return true;
      // A process word as one plain token, grounded by any inflection the master states ("debugged").
      return !(tokens.length === 1 && tokens[0] === term.toLowerCase() && masterStems.has(stemToken(tokens[0])));
    });
    // One finding for the whole summary, naming every unknown term.
    if (unknownTerms.length > 0) {
      // Flags the row for individual review.
      findings.push({
        // The summary's existing kind: prose its master does not support.
        kind: "summary_unsupported",
        // Summary path
        path: "summary",
        // The same place by refs, the review page's key
        ref_path: "summary",
        // The printed summary, as the reviewer will read it
        claim: resume.summary,
        // The words to verify or remove
        reason: `Summary names skill(s) your master profile never mentions: ${unknownTerms.join(", ")}`,
        // Deterministic word match against the pinned master
        confidence: 0.9,
      });
    }
  }

  // Step 5 (brief 5 B.3b, 2026-12-04): every printed date must be the pinned master's, verbatim. Time-free, so it runs
  // for every caller of this function, the web Approve re-check and the retailor script included.
  findings.push(...detectDateDrift(master, resume));

  // Return accumulated audit findings array
  return findings;
}

/* DATES ARE PRINTED VERBATIM (brief 5 B.3b, 2026-12-04). The tailor never computes, shortens or reformats a date:
   "quietly shortening employment dates" so a role's output-per-year looks better is discoverable at a background check
   and worse than the perception problem it hides. The contract already says `*_display` is printed verbatim; this makes
   it a check, not a convention. STRICT equality, no trimming or case folding: "Jun 2025" for "June 2025" is a reformat.
   Read against the PINNED master the caller passes (master dates changed across versions; never the latest master).
   Live 2026-12-04: 0 of 1,681 printed dated entries differ, so a finding here is a real regression.
   OVERLAP, on purpose: auditorMasterFactsDrop (auditor/master-facts.ts) already FAILS a changed date in the auditor and
   in scripts/retailor-claude/apply.ts (:124), both before this runs. The only new coverage is the web Approve re-check:
   after an attest re-pins a row to a newer master whose dates changed, the stored resume's stale dates flag here. */
export function detectDateDrift(master: MasterProfile, resume: ResolvedResume): AuditFinding[] {
  // One finding per drifted field.
  const findings: AuditFinding[] = [];
  // The shape the three dated sections share, printed and master side.
  type Dated = { readonly start_display: string; readonly end_display: string };
  // One section: its printed entries beside the pinned master's entries, plus the label a reviewer recognises.
  const checkSection = <P extends Dated & { readonly ref: NodeId }>(
    // The section name, as path and ref_path spell it.
    sectionName: string,
    // The printed entries.
    printed: readonly P[],
    // The pinned master's entries of the same section.
    held: readonly (Dated & { readonly id: NodeId })[],
    // The entry's human label, for the reason.
    label: (entry: P) => string,
  ): void => {
    // Each printed entry, by position for `path`.
    printed.forEach((entry, i) => {
      // Its master node by id.
      const source = held.find((node) => node.id === entry.ref);
      // An unresolved entry already has its unresolved_ref finding; with no master date there is nothing to compare.
      if (source === undefined) return;
      // Both printed dates.
      for (const field of ["start_display", "end_display"] as const) {
        // Strict: stored JSON may hold anything, and only the master's exact string passes (undefined flags too).
        if (entry[field] === source[field]) continue;
        // Named field, printed value and the master's, so the fix is a copy.
        findings.push({
          // The kind added for this check.
          kind: "date_not_verbatim",
          // The exact field, positional like every other path.
          path: `${sectionName}[${i}].${field}`,
          // The same place by refs, the review page's key.
          ref_path: `${sectionName}.${entry.ref}`,
          // The printed value; String() so a malformed stored value still renders.
          claim: String(entry[field]),
          // What it says against what the master says.
          reason: `${label(entry)} prints ${field} "${String(entry[field])}", but the master's is "${source[field]}". Dates are printed exactly as the master states them.`,
          // Deterministic string comparison.
          confidence: 1.0,
        });
      }
    });
  };
  // Experience: the dates a background check compares with HR records.
  checkSection("experience", resume.experience, master.experience, (e) => `${e.company} - ${e.role}`);
  // Projects: a project's span is the same kind of claim.
  checkSection("projects", resume.projects, master.projects, (p) => p.name);
  // Education: the degree's dates, which B.2 below also reads.
  checkSection("education", resume.education, master.education, (ed) => `${ed.institution} - ${ed.degree}`);
  // Return every drifted field.
  return findings;
}

// An in-progress marker inside the printed entry: any of the brief's consistent forms ("Sep 2027 (expected)",
// "2025 - present", "In progress, expected ..."). Whole words, so "presentation" or "expectedly" never count.
const IN_PROGRESS_MARKER = /\b(expected|present|in progress|ongoing|pursuing)\b/i;
// Month stems by UTC month index, so a summary's "Sep" or "September" compares with end_date's month.
const MONTH_STEMS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
// A completion date the summary states: "graduating Sep 2027", "graduating in September, 2027", "expected June 2027",
// "Expected graduation Sep 2027", "class of 2027". The month is optional; a four-digit year is required, so "expected
// to ship" is never read as a date. Months come from MONTH_STEMS, the one list the comparison below indexes.
// ponytail: season words ("Fall 2027", "Summer 2027") are not parsed, so such a claim is never compared; map seasons to
// months here if a live summary ever uses one.
const SUMMARY_DATE_CLAIM = new RegExp(String.raw`\b(?:graduating|expected(?:\s+graduation)?|class of)\s+(?:in\s+)?(?:(${MONTH_STEMS.join("|")})[a-z]*\.?,?\s+)?(\d{4})\b`, "gi");
// "graduate"/"graduated" as a finished status. Not "undergraduate"/"postgraduate" (no word boundary inside them) nor
// "under graduate"/"post-graduate" (the lookbehind). Not when the next word makes it a job, a level or a course of study
// ("graduate student", "Graduate Engineer Trainee", "graduate-level", "graduate programme"): the lookahead. Global,
// because each hit is checked on its own for a completed credential named right before it (see the loop below).
const GRADUATE_CLAIM = /(?<!\b(?:under|post)[\s-]?)\bgraduated?\b(?![\s-]+(?:students?|programs?|programmes?|engineers?|trainees?|roles?|positions?|schemes?|level)\b)/gi;
// "holds a B.Tech" / "holds a bachelor's degree": the degree stated as already held.
const HOLDS_DEGREE_CLAIM = /\bholds?\s+(?:a|an)\s+(?:B\.?\s?Tech|bachelor'?s?|degree)\b/i;
// "completed my degree": the same claim in the first person.
const COMPLETED_DEGREE_CLAIM = /\bcompleted\s+(?:my|his|her|a|the)\s+degree\b/i;
// The ISO calendar-date shape end_date is stored in.
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

// end_date as a UTC date, or null for anything that is not a real ISO calendar date (CLAUDE.md section 6: never ask a
// lenient parser; Date.parse("2027") and Date.parse("-5") both "succeed"). The round trip rejects "2027-02-31".
function parseIsoDate(value: unknown): Date | null {
  // Only a string can be an ISO date.
  if (typeof value !== "string") return null;
  // The exact YYYY-MM-DD shape, nothing around it.
  const match = ISO_DATE.exec(value);
  // Any other shape is unparseable here.
  if (match === null) return null;
  // Built from its parts in UTC, so the local time zone never shifts the day.
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  // Date.UTC rolls an impossible day into the next month; the round trip catches that.
  return date.toISOString().slice(0, 10) === value ? date : null;
}

/* A CLOSED YEAR RANGE READS AS A COMPLETED CREDENTIAL (brief 5 B.2, 2026-12-04). Two checks:
   (a) credential_in_progress_unmarked: a printed education entry whose PINNED master end_date is after `asOf` must say
       so inside the entry ("expected", "present", ...). A bare "2027" reads as a finished degree, and a summary line
       does not fix it: the entry is where a reader checks the credential. Live: master v2-v52 edu_mlrit prints "2027"
       with end_date 2027-06-01, so those rows flag; v53+ prints "Sep 2027 (expected)" and passes.
   (b) completion_date_disagrees: with an in-progress entry, the summary must not name another completion date nor call
       the degree finished. Its own kind: a contradiction between two parts of one resume is worse than either alone.
   INFERRED, NOT DECLARED: MasterEducation has no in-progress flag, so "in progress" is end_date > asOf. A declared flag
   on the master would be stronger; until it exists, this inference is the check.
   `asOf` is the audit moment, INJECTED: no clock is read here, so the same inputs always give the same findings and a
   test can pin any date. An invalid Date throws (the auditor's per-row catch makes that a failure, never a pass). */
export function detectCredentialCompletion(master: MasterProfile, resume: ResolvedResume, asOf: Date): AuditFinding[] {
  // A NaN date compares false with everything, so every entry would read "finished" and pass: refuse it instead.
  if (!(asOf instanceof Date) || Number.isNaN(asOf.getTime())) throw new Error("detectCredentialCompletion: asOf must be a valid Date");
  // The findings of both checks.
  const findings: AuditFinding[] = [];
  // The in-progress entries, with their master end date and a label, for check (b).
  const inProgress: { readonly label: string; readonly end: Date; readonly endIso: string }[] = [];
  // Each printed education entry, by position for `path`.
  resume.education.forEach((entry, i) => {
    // Its PINNED master node by id.
    const source = master.education.find((node) => node.id === entry.ref);
    // Unresolved: it already has its unresolved_ref finding, and there is no master date to read.
    if (source === undefined) return;
    // The master's end date. Null or malformed SKIPS the entry: null may mean "current" or "unknown", and reading an
    // absent value as "in progress" would make missing data an answer (CLAUDE.md section 6).
    const end = parseIsoDate(source.end_date);
    // Unknown end, or already ended by the audit moment: nothing to mark.
    if (end === null || end.getTime() <= asOf.getTime()) return;
    // The reviewer's name for the entry.
    const label = `${entry.institution} - ${entry.degree}`;
    // Kept for check (b); parseIsoDate returned non-null, so end_date is the ISO string.
    inProgress.push({ label, end, endIso: source.end_date as string });
    // Marked inside the entry: check (a) passes. String() because stored JSON may hold a non-string.
    if (IN_PROGRESS_MARKER.test(String(entry.end_display))) return;
    // Unmarked: the printed range reads as a finished degree.
    findings.push({
      // The kind added for check (a).
      kind: "credential_in_progress_unmarked",
      // The field to fix.
      path: `education[${i}].end_display`,
      // The same place by refs, the review page's key.
      ref_path: `education.${entry.ref}`,
      // The printed end, as a reader sees it.
      claim: String(entry.end_display),
      // Why it misleads and the fix: a marker inside the entry, never in the summary.
      reason: `${label} prints "${String(entry.end_display)}" with no in-progress marker, but the master's end date ${source.end_date} is after the audit date. It reads as a finished degree; the entry itself must say "expected" or "present".`,
      // Inferred from end_date vs asOf (no declared flag), so just below certain.
      confidence: 0.95,
    });
  });
  // The summary, when there is one to compare.
  const summary = resume.summary;
  // Check (b) needs an in-progress entry and some summary text.
  if (inProgress.length === 0 || typeof summary !== "string" || summary.length === 0) return findings;
  // Every contradicting phrase, quoted as written.
  const contradictions: string[] = [];
  // Each completion date the summary states.
  for (const match of summary.matchAll(SUMMARY_DATE_CLAIM)) {
    // The stated year.
    const year = Number(match[2]);
    // The stated month by index, or null when only a year is stated.
    const month = match[1] ? MONTH_STEMS.indexOf(match[1].toLowerCase()) : null;
    // Agrees when some in-progress entry ends in that year (and month, when one is stated).
    const agrees = inProgress.some(({ end }) => end.getUTCFullYear() === year && (month === null || end.getUTCMonth() === month));
    // A different date is the contradiction this check exists for.
    if (!agrees) contradictions.push(match[0]);
  }
  // The degrees of master entries already FINISHED at asOf ("Diploma"): a graduate phrase naming one of them is a true
  // statement about that credential, not about the in-progress one. Same date rule as check (a), so the two agree.
  const completedDegrees = master.education
    // Only entries with a real end date on or before the audit moment; unknown ends vouch for nothing.
    .filter((node) => { const end = parseIsoDate(node.end_date); return end !== null && end.getTime() <= asOf.getTime(); })
    // Compared lower-case, as the summary text below is.
    .map((node) => node.degree.toLowerCase());
  // Each "graduate"/"graduated" hit, judged on its own (matchAll copies the global regex, so no lastIndex state leaks).
  for (const hit of summary.matchAll(GRADUATE_CLAIM)) {
    // The text right before the hit, to see which credential the word is attached to.
    const before = summary.slice(0, hit.index).trimEnd().toLowerCase();
    // SMALLEST TIE RULE: skipped only when the word directly before it is a finished entry's degree, as a whole word
    // ("Diploma graduate (2024), pursuing B.Tech"). Anything else ("recent graduate", "graduated from MLRIT") flags.
    // ponytail: a finished credential named AFTER the word ("graduated from TKR with a Diploma") still flags; widen to
    // the clause if live summaries phrase it that way.
    if (completedDegrees.some((degree) => degree.length > 0 && before.endsWith(degree) && !/\w/.test(before.charAt(before.length - degree.length - 1)))) continue;
    // Quoted as written.
    contradictions.push(hit[0]);
  }
  // The other completed-status claims; non-global patterns, so exec keeps no state between calls.
  for (const pattern of [HOLDS_DEGREE_CLAIM, COMPLETED_DEGREE_CLAIM]) {
    // The first hit of this pattern, if any.
    const hit = pattern.exec(summary);
    // Quoted as written.
    if (hit !== null) contradictions.push(hit[0]);
  }
  // One finding for the whole summary, naming every contradicting phrase.
  if (contradictions.length > 0) {
    // The in-progress entries and their master end dates, for the reason.
    const entries = inProgress.map(({ label, endIso }) => `${label} (master end date ${endIso})`).join("; ");
    // Flags the row for review.
    findings.push({
      // The kind added for check (b).
      kind: "completion_date_disagrees",
      // Summary path
      path: "summary",
      // The same place by refs, the review page's key
      ref_path: "summary",
      // The printed summary, as the reviewer reads it
      claim: summary,
      // The phrases and the entry they contradict.
      reason: `Summary says ${contradictions.map((c) => `"${c}"`).join(", ")}, but ${entries} is still in progress. The summary and the education entry must give the same completion date.`,
      // Word patterns over prose: confident, not certain.
      confidence: 0.9,
    });
  }
  // Both checks' findings.
  return findings;
}
