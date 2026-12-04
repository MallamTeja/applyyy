/**
 * The skill preference profile: WHICH master skills every tailored resume ships, as DATA.
 *
 * WHY THIS EXISTS (docs/tailor/2026-11-18-tailoring-findings-and-plan.md §1-§2, §4): 1,221 of 1,403 chat edit ops
 * (87%) were Teja topping up skills by hand, the SAME skills on almost every resume (Cursor 41/64 apps, Postman 40,
 * Git 37, ...). The tailor picked skills by exact JD name only, so the skills a reviewer expects of every SDE intern
 * never shipped unless the JD spelled them. Teja's ruling (2026-11-18): **core + JD fill** — each group ships a fixed
 * core, then fills to its size with JD-ranked master skills; a never-list is blocked.
 *
 * A CODE FILE, NOT A system_settings COLUMN: no migration, versioned with the engine that reads it, reviewed in a diff.
 * The weekly learning loop (§6) proposes edits to THIS file for Teja to accept.
 *
 * TRUTH: every name below is a spelling from the master (v52, 2026-11-24). A name the master does not hold is simply
 * skipped by the engine (it matches no master skill), so this file can never add a skill the owner lacks: the master
 * stays the only source (repo rule "master-only content").
 *
 * WHERE THE VALUES COME FROM (Teja, 2026-11-24 23:55, jobhuntt `Skill_Ranking.md`; replaces the 2026-11-18 keep7
 * derivation): Teja ranked every master skill by hand. `core` = his "Keep" list for the group, in his order; `priority1`
 * / `priority2` = "Rarely, priority 1/2" (fill the line's remaining room, P1 before P2); `jdOnly` = "Only if the JD asks"
 * (eligible only when the posting names it); `never` = "Remove" plus the rulings made elsewhere. The tier lists are
 * global and keyed by NAME, not by category, because the master files some skills under another heading than the
 * ranking does (R sits in master "Data Science", Linux in "Tools").
 */

/** One display group's preferences. The group IS the master category of the same name (the renderer groups by it). */
export interface SkillGroupPreference {
  // Exact master category name this row applies to.
  readonly category: string;
  // The group's Keep pool, in this order of preference: picked after the JD-named skills and before P1 / P2 (a pool, not
  // "every one", since Teja 2026-12-03 16:41).
  readonly core: readonly string[];
  // The fewest skills the group shows when the master holds that many. The engine floor SKILLS_PER_GROUP_MIN (6, Teja
  // 2026-11-24 14:55) applies on top, so a row min only matters above 6. Live rows set 0 since 2026-12-04 (keepRow): Keep
  // is a pool now (Skill_Ranking.md line 5), so the engine's 6 is the only floor and the 28-35 budget decides the rest.
  readonly min: number;
  // The most skills the group shows. Since Teja 2026-11-24 14:55 ("min 6, then fill the line") the live rows set no count:
  // the printed line is the limit. A finite max is for a deliberately small group (tests pin the rule with one).
  readonly max: number;
  // Tie-break position when two groups cover the JD equally (lower first); from the median order on Teja's resumes.
  readonly order: number;
}

/** The whole profile: per-group rows, the never-list, twin spellings, and JD aliases. */
export interface SkillProfile {
  // Per master category.
  readonly groups: readonly SkillGroupPreference[];
  // Skills that never ship, whatever the JD or the model says (removed by Teja and absent from his resumes).
  readonly never: readonly string[];
  // Twin spellings of one skill: the FIRST name is kept, every later one is dropped when the first is seated.
  readonly twins: readonly (readonly string[])[];
  // Extra phrases a JD may use for a master skill ("Data Structures" for DSA); matched word-bounded, case-insensitive.
  readonly aliases: Readonly<Record<string, readonly string[]>>;
  // Skill_Ranking "priority 1": fills a group's remaining line room first. Optional so test profiles that pin other rules
  // compile unchanged (absent = no tier, the old behaviour).
  readonly priority1?: readonly string[];
  // Skill_Ranking "priority 2": fills only after every priority-1 name of the group was tried. Optional, as above.
  readonly priority2?: readonly string[];
  // Skill_Ranking "Only if the JD asks": a master skill here ships only when the posting names it (aliases count).
  // Optional, as above.
  readonly jdOnly?: readonly string[];
}

// No count cap for any live row since Teja 2026-11-24 14:55 ("fill the line"): the line is the limit. Infinity, not a
// number, so every reader's min(max, ...) means "no cap" with no second code path. Was 10 (2026-11-21), 7 (2026-11-12).
const MAX = Number.POSITIVE_INFINITY;

/** Builds a row whose Keep list is the group's first pool to pick from, with no floor of its own. */
function keepRow(category: string, core: readonly string[], order: number): SkillGroupPreference {
  // min = 0 (was the Keep count until 2026-12-04): Teja 2026-12-03 16:41 (Skill_Ranking.md line 5) made Keep "the first pool
  // to pick from, no longer 'print every one'", so the engine's floor of 6 applies and the 28-35 budget (tailorer.ts) caps.
  return { category, core, min: 0, max: MAX, order };
}

/** The live profile. Edit THIS (never the engine) to change which skills ship. */
export const SKILL_PROFILE: SkillProfile = {
  // Keep lists in Skill_Ranking order; `order` is unchanged (the median group order on Teja's resumes, a seat tie-break).
  groups: [
    // Languages Keep (Teja 2026-11-24 23:55; TypeScript moved to priority 1).
    keepRow("Languages", ["Python", "Python Scripting", "SQL", "JavaScript", "HTML", "CSS"], 1),
    // Frameworks Keep.
    keepRow("Frameworks", ["React.js", "Node.js", "Express.js", "FastAPI"], 2),
    // Backend Engineering Keep (Caching moved to priority 2).
    keepRow("Backend Engineering", ["REST APIs", "Rate Limiting", "Idempotency", "Technical Documentation"], 3),
    // DevOps & Cloud Keep (AWS moved to priority 1).
    keepRow("DevOps & Cloud", ["Docker", "CI/CD & GitHub Actions", "Google Cloud Platform", "Monitoring"], 4),
    // Databases Keep (Redis moved to priority 2).
    keepRow("Databases", ["PostgreSQL", "MySQL", "Supabase", "DBMS"], 5),
    // AI Keep: 11 names, a pool (2026-12-04): the 28-35 budget and the group's two printed lines (SKILL_GROUP_MAX_LINES)
    // decide how many print. The engine's line fill skips a name that would add a third line, so the trimmed ones are the
    // long names at the END of this order (today Token Cost Optimization, Harness Engineering); a JD-named Keep is tried
    // first (tailorer.ts), so it is never the one cut.
    keepRow("AI", ["AI Agents & Workflows", "Multi-Agent Systems", "RAG Pipelines", "Prompt Engineering", "Context Engineering", "MCP Integrations", "LLM/SLM API Integration", "Prompt Builders", "Context Builders", "Token Cost Optimization", "Harness Engineering"], 6),
    // Tools Keep (YAML Flows is Keep now, so it left the never-list).
    keepRow("Tools", ["Git", "GitHub", "Postman", "Swagger/OpenAPI", "Cursor", "Claude Code", "Jira", "YAML Flows"], 7),
    // CS Fundamentals Keep (OS / CN moved to priority 1, both spellings there).
    keepRow("CS Fundamentals", ["DSA", "OOP", "System Design (LLD/HLD)"], 8),
    // Testing & Quality Keep (pytest moved to priority 1). Debugging & Troubleshooting is absent from master v52, so it
    // matches nothing until the master holds it.
    keepRow("Testing & Quality", ["Testing", "Unit Testing", "Integration Testing", "API Testing", "Playwright Testing", "Code review", "Debugging & Troubleshooting"], 9),
    // Machine Learning Keep (the group had no core before the ranking).
    keepRow("Machine Learning", ["Machine learning", "Scikit-learn", "Ensemble Learning", "Feature Engineering", "SHAP"], 10),
    // Data Science Keep (the group had no core before the ranking).
    keepRow("Data Science", ["EDA", "Data Cleaning", "Data Visualization", "Matplotlib", "Seaborn", "Jupyter", "Google Colab", "Kaggle", "SQL Analytics", "Power BI", "Tableau"], 11),
  ],
  // Skill_Ranking "priority 1", all groups. OS / CN carry both spellings: master v53 (S42b, Teja 2026-11-24 13:38) renames
  // them, and a name the master lacks matches nothing, so both are safe on v52 and v53.
  priority1: ["TypeScript", "R", "LangChain", "Tool Calling", "Guardrails", "System Prompts", "Prompt Injection Protection", "Prompt Caching", "Pandas", "NumPy", "TensorFlow", "Excel", "MongoDB", "Observability", "AWS", "Microsoft Azure", "pytest", "Operating Systems", "Operating Systems (OS)", "Computer Networks", "Computer Networks (CN)"],
  // Skill_Ranking "priority 2", all groups.
  priority2: ["Java", "Vector Search", "Quantization", "XGBoost", "LightGBM", "Gradient Boosting", "Redis", "pgvector", "Caching", "JUnit"],
  // Skill_Ranking "Only if the JD asks". C# and Context Validation: Teja 2026-12-02 (Context Validation: the ranking wins
  // over the s42 delete). Agile was never-listed before; the ranking moves it here. Next.js and Angular: Teja ruled
  // 2026-12-03 that they are shown only when the JD names them (they were never-listed "until Teja confirms").
  jdOnly: ["C", "C#", "Spring Boot", "Spring", "gRPC", "Claude API (Anthropic API)", "SKILL.md / Claude skills & plugins", "Context Validation", "Probability & Statistics (COSM)", "Discrete Mathematics", "Microservices", "Spark", "Kubernetes", "Linux", "Maven", "Agile", "Android Development", "Next.js", "Angular"],
  // Skills that never ship. Slack, .NET, Process Automation: Teja's removals (keep7). Spring Data JPA, Hibernate, Flyway,
  // Spring Security, Tooclarity: never (Skill_Ranking "Remove"). YAML Flows and Vector Search left this list (Keep /
  // priority 2 now); Agile went to jdOnly; Next.js and Angular went to jdOnly (Teja 2026-12-03).
  never: ["Slack", ".NET", "Process Automation", "Spring Data JPA", "Hibernate", "Flyway", "Spring Security", "Tooclarity"],
  // The long Debugging form is the one on 16 of 17 resumes; LLM/SLM API Integration replaced LLM Applications in v47.
  // ["Unit Testing", "Testing"] was dropped (Teja 2026-11-24 23:55): both are Keep, so neither is a twin to hide.
  twins: [
    ["Debugging & Troubleshooting", "Debugging"],
    ["LLM/SLM API Integration", "LLM Applications"],
  ],
  // How JDs say what the master names differently. Phrases only, word-bounded: never a bare short token like "OS".
  aliases: {
    "DSA": ["data structures", "algorithms"],
    "OOP": ["object-oriented", "object oriented", "OOPS"],
    "Operating Systems": ["operating system"],
    // v53 spelling (S42b): the same JD phrases as the pre-v53 name, so the rename loses no JD weight.
    "Operating Systems (OS)": ["operating system"],
    "Computer Networks": ["computer networking", "networking", "TCP/IP"],
    // v53 spelling (S42b).
    "Computer Networks (CN)": ["computer networking", "networking", "TCP/IP"],
    // S42a (v53 adds Kubernetes): JDs and titles write "K8s" (live Canonical 5c4d63bd "Software Engineer - Python and K8s").
    "Kubernetes": ["K8s"],
    "System Design (LLD/HLD)": ["system design", "distributed systems", "low-level design", "high-level design"],
    "DBMS": ["database management", "DBMS"],
    "REST APIs": ["REST", "RESTful", "REST API"],
    "CI/CD & GitHub Actions": ["CI/CD", "GitHub Actions", "continuous integration"],
    "Google Cloud Platform": ["GCP", "Google Cloud"],
    "AI Agents & Workflows": ["AI agents", "agentic", "LLM agents"],
    "RAG Pipelines": ["RAG", "retrieval-augmented", "retrieval augmented"],
    "Prompt Engineering": ["prompt engineering", "prompting"],
    "LLM/SLM API Integration": ["LLM", "LLMs", "large language model", "OpenAI API"],
    "Unit Testing": ["unit test", "unit tests", "unit testing"],
    "Swagger/OpenAPI": ["Swagger", "OpenAPI"],
    // "debug" / "troubleshoot" added 2026-12-03: JDs say "debug issues", and 15 of 22 JDs naming it lost the skill.
    "Debugging & Troubleshooting": ["debugging", "troubleshooting", "debug", "troubleshoot"],
    "Observability": ["observability", "logging", "tracing"],
    "Caching": ["caching", "cache"],
    "Machine learning": ["machine learning", "ML"],
    // 2026-12-03 skills audit: 10 of 10 JDs naming Claude / Anthropic printed no "Claude API". The bare "Claude API" also
    // comes from the qualifier strip (tailorer.ts skillBaseName); these cover "Anthropic" and a plain "Claude".
    // ponytail: "Claude" also matches a JD that only says "Claude Code"; accepted, the skill is confirmed (Teja 2026-11-24).
    "Claude API (Anthropic API)": ["Anthropic API", "Anthropic", "Claude"],
    // Same audit: 6 of 6 JDs saying "MCP" printed no "MCP Integrations" (the full name never appears in a posting).
    "MCP Integrations": ["MCP", "Model Context Protocol"],
    // Same audit; the key matches the master case-insensitively (aliasesOf), so v54's "Claude Skills & Plugins" still hits.
    "SKILL.md / Claude skills & plugins": ["SKILL.md", "Claude skills", "Claude plugins", "Agent Skills"],
  },
};
