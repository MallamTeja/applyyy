# Screening and filters

_Rewritten 2026-12-03 against origin/main `515985a1`._

The screener answers one question for every job a scout finds: **is this posting worth a Gemini
call?** It answers with plain code (no LLM). A "yes" puts the job in Ready to tailor
(`passed_filters`). A "no" records it as `dropped_filter` with a `drop_reason` that names the gate or rule.

Per-function docs: [screener](../../functions/screener.md), [normalizer](../../functions/normalizer.md),
[scout-ats](../../functions/scout-ats.md), [scout-web](../../functions/scout-web.md),
[matcher](../../functions/matcher.md) (pre-gate), [jd-refetch](../../functions/jd-refetch.md),
[job-link-intake](../../functions/job-link-intake.md). Neighbour feature docs:
[job discovery](job-discovery.md) (before this step) and [matching and scoring](matching-and-scoring.md) (after it).

**Deploy state:** stages 0d (grad year), 0e (degree) and 0f (salary band) are on main (`515985a1`);
deploy pending as of 2026-12-03. The live screener, scout-ats and matcher were last deployed
2026-11-23 (language gate included). Their migration (`20261123220000`) is already applied live.
Check: MCP `list_edge_functions` (`updated_at`), then compare with `git log -1 -- supabase/functions/_shared/screen/`.

---

## 1. What it is

A chain of cheap, deterministic gates. Each gate can only **keep** or **drop** a job. The first gate
that drops wins, and nothing after it runs. Order is cheapest test first: title string matches, then
whole-description scans, then the `filter_rules` cascade.

| Order | Gate | `drop_reason` it writes | Config | Code |
|---|---|---|---|---|
| 0 | Tech-role gate: built-in title rules, then your exclusions, campus-only check, your titles/keywords | `title_seniority`, `title_phd`, `title_non_software`, `tech_gate`, `campus_restricted`, `tech_gate_unclassified` | `search_preferences.titles`, `keywords`, `excluded_keywords` | `supabase/functions/_shared/screen/tech-gate.ts:414` |
| 0b | Work authorisation / location | `work_auth` | `search_preferences.work_authorized_countries`, `remote_location_policy` | `supabase/functions/_shared/screen/work-auth-gate.ts:556` |
| 0c | Required spoken language | `language_required` | `search_preferences.spoken_languages` | `supabase/functions/_shared/screen/language-gate.ts:211` |
| 0d | Graduation year | `grad_year_mismatch` | `search_preferences.graduation_year` | `supabase/functions/_shared/screen/grad-year-gate.ts:166` |
| 0e | Advanced degree required | `degree_mismatch` | none (the user holds no advanced degree; see the file header) | `supabase/functions/_shared/screen/degree-gate.ts:80` |
| 0f | Salary band | `salary_below_min`, `salary_above_max` | `search_preferences.min_salary`, `max_salary`, `salary_currency` | `supabase/functions/_shared/screen/salary-screen.ts:101` |
| 1+ | The cascade: enabled `filter_rules` in `sort_order` | the rule's own name | `filter_rules` rows (`enabled`, `sort_order`, `config`) | `supabase/functions/_shared/filter/cascade.ts:405` |

The stage order is fixed in `planScreenedApplications`, `supabase/functions/_shared/screen/screen-batch.ts:244`
(stage 0 at `:268`, 0b `:307`, 0c `:330`, 0d `:345`, 0e `:360`, 0f `:372`, cascade `:384`).

### Every drop code, and where the closed set is defined

`applications.drop_reason` is free text in the DB (no CHECK constraint; noted in
`supabase/migrations/20261123210000_search_preferences_spoken_languages.sql:19`). The closed set is
enforced in code:

- **Stage-0 codes:** `PreGateDropCode`, `supabase/functions/matcher/tech-pregate.ts:48`, the union of
  - `TechGateDropCode` (`tech-gate.ts:73`): `tech_gate`, `tech_gate_unclassified`, `campus_restricted`,
    `title_seniority`, `title_phd`, `title_non_software`
  - `WorkAuthDropCode` (`work-auth-gate.ts:66`): `work_auth`
  - `LanguageDropCode` (`language-gate.ts:27`): `language_required`
  - `GradYearDropCode` (`grad-year-gate.ts:26`): `grad_year_mismatch`
  - `DegreeDropCode` (`degree-gate.ts:27`): `degree_mismatch`
  - `SalaryDropCode` (`salary-screen.ts:28`): `salary_below_min`, `salary_above_max`
  - `ExperienceDropCode` (`required-experience.ts:28`): `experience_ceiling` (the matcher's twin of the cascade rule)
- **Cascade codes:** `FilterRuleType`, the DB enum `filter_rule_type`
  (`supabase/migrations/20260909234500_enums.sql:225`), keyed in `RULE_IMPLEMENTATIONS`
  (`supabase/functions/_shared/filter/cascade.ts:385`), so a new enum value without an implementation
  fails to compile: `experience_ceiling`, `title_blocklist`, `location_allowlist`, `employment_type`,
  `already_applied`, `company_blocklist`, `degree_mismatch`, plus the retired `staleness` and
  `per_company_weekly_cap` (never drop, never warn: `cascade.ts:361`).
- **Not a drop:** the screener's `failed` verdict uses `failure_reason`, closed to `missing_job_record`
  (`supabase/functions/_shared/screen/persist-verdict.ts:31`).

`degree_mismatch` and `experience_ceiling` each exist twice on purpose: once as a stage-0 or matcher
check and once as a cascade rule, under the same name so the dashboard groups them.

---

## 2. Why it exists

### The problem

- **Cost.** Gemini runs on a small pool of free keys. The matcher, the tailor and the auditor each
  spend calls per job. The cascade header says it plainly: cut 400 jobs to 40 before the matcher and
  you save on three agents, not one (`supabase/functions/_shared/filter/cascade.ts:3-8`). That is why
  the screener has no LLM.
- **Noise in Teja's queues.** Before the gates, every discovered posting became a queued application.
- **A wrong application costs real things:** a tailor run, review time, and an application slot.

### The rulings that shaped it

Each ruling followed a real leak Teja found in his own queue.

| Date | Ruling (Teja) | Where it lives now |
|---|---|---|
| 2026-09-17 | Discover tech jobs only; drop non-tech **before the matcher**; do not change the cascade, put the gate outside it. | `tech-gate.ts`, `screen-batch.ts:24` |
| 2026-10-09 | With titles or keywords configured, a title matching none of them drops (`tech_gate_unclassified`); with no config it passes and warns. Title terms match the job **title only**; only `keywords` may match the description head. | `tech-gate.ts:44-51`, `:414` |
| 2026-10-24 18:44 / 19:13 IST | "drop everything which need this us auth"; allowed = "indian + remote + india visa free countrys". Visa-free means visa-free **work**. | `work-auth-gate.ts:3-9`; list in `search_preferences.work_authorized_countries` (migration `20261024190000`) |
| 2026-11-01, confirmed 2026-11-04 | Drop a **hard** minimum above the configured ceiling; "preferred" years are wishes. Intern/junior titles keep a hard minimum only under `ENTRY_LEVEL_HARD_FLOOR` (2026-11-21). | `required-experience.ts:12-15`, `:130`; `filter_rules` `experience_ceiling.config.max_years` (migration `20261104193000`) |
| 2026-11-04 18:26 IST | "i dont need country lokced remote except indain remote jobs", then "i want remote jobs with no country lock too". | `remote_location_policy = 'unlocked_or_authorized'` (`work-auth-gate.ts:11-18`, `:47`) |
| 2026-11-05 | **Unknown location passes** ("2 Locations", "In-Office", blank). | `work-auth-gate.ts:600-601`; memory `applyyy-work-auth-leaks-2026-11-04` |
| 2026-11-06 23:33 IST | Drop AVP/VP/Intermediate grades, PhD-only titles, non-software titles at the tech gate, one code each. | `tech-gate.ts:73-84`, `titleRuleDrop` |
| 2026-11-07 10:14 IST | "Pay band UK/US only" is a chip on the approval card, **never** a drop. | `work-auth-gate.ts:719-763` (`payBandRegionWarning`) |
| 2026-11-10 11:31 IST | Age: "dont ever skip even though they are 1 mon 2 mont old". Per-company weekly cap: "remove it". | `cascade.ts:352-364`, `:393`, `:396`; migration `20261110120000` |
| 2026-11-18 21:45 / 21:46 IST | Scouted passes wait in Ready to tailor; only Add-job-link rows go straight to approval. "no jd jobs also need to be in ready to tailor." | `screen-batch.ts:274-287`; `screener/queue.ts:3` |
| 2026-11-23 20:00 IST | "rm the most recent java job because it needs germany ... make filter which removes it" (a German-only JD). A separate language gate, not a stretch of `work_auth`. | `language-gate.ts:3-8`; migration `20261123210000` |
| 2026-11-23 ~21:45 IST | Spoken languages: Teja named his six languages (the list belongs in `search_preferences.spoken_languages`). "A JD that names no language = accept." Graduation-year rule OK. **"NO CGPA rule at all."** | `language-gate.ts:211` (gate), `:255-256` (no signal keeps); `grad-year-gate.ts:3-17` |
| 2026-11-23 22:51 IST (S25) | "Master's/PhD required" drops as `degree_mismatch`; "preferred" keeps. | `degree-gate.ts:3-10` |
| 2026-11-24 19:06 IST (S20) | Salary band, per **year**, INR; "A job with no salary stated PASSES ('i will apply')"; below the minimum or above the maximum drops. | `salary-screen.ts:3-7`; band values in `search_preferences.min_salary` / `max_salary` (set by migration `20261123220000`) |

---

## 3. How it works

### 3.1 Where screening runs

One shared planner, `planScreenedApplications` (`supabase/functions/_shared/screen/screen-batch.ts:244`).
Every caller uses it, so two copies cannot drift.

| Caller | When | Row status |
|---|---|---|
| `worker/src/cli/scout.ts` (cron `.github/workflows/scout.yml`) | scheduled scan | **born** at `passed_filters` or `dropped_filter` |
| `supabase/functions/scout-ats/index.ts` | Scan started from the web | born at its verdict |
| `worker/src/scout/remote-run.ts` | remote-feed scan | born at its verdict |
| `supabase/functions/_shared/scout/workday-detail.ts` | Workday jobs needing a detail fetch | born at its verdict |
| `supabase/functions/screener/index.ts` | rows at `deduped` (scout-web, unscreened fallback) | `deduped -> passed_filters | dropped_filter` |

Why "born at its verdict": the scout already has the verdict, and inserting at `discovered` would
make it impersonate the normalizer. The insert guard `guard_status_insert` (migration `20260917130000`)
allows only `discovered`, `passed_filters` and `dropped_filter` on insert. The planner's own type,
`PlannedInsertStatus = "passed_filters" | "dropped_filter"` (`screen-batch.ts:79`), is narrower still;
`ScreenedInsertStatus` adds `discovered` only for the scouts' unscreened fallback when the screen
context fails to load (`screen-batch.ts:70-74`). These closed unions are a safety control: screening
code cannot create a row at `approved`.

A row that passes **waits** at `passed_filters`. Nothing scores scouted rows on its own (Teja
2026-11-18 21:45). Teja sends them on from the web (card or Discovery "Run pipeline") or by dispatching
`postscreen-drain.yml`. Pasted links take their own road: see [job-link-intake](../../functions/job-link-intake.md).

### 3.2 The flow for one job

```mermaid
flowchart TD
  A[Job from a scout] --> T{0 tech gate}
  T -- drop --> D[(dropped_filter + drop_reason)]
  T -- keep --> W{0b work auth}
  W -- drop --> D
  W -- keep --> L{0c language}
  L -- drop --> D
  L -- keep --> G{0d grad year}
  G -- drop --> D
  G -- keep --> E{0e degree}
  E -- drop --> D
  E -- keep --> S{0f salary band}
  S -- drop --> D
  S -- keep --> C{cascade: enabled filter_rules by sort_order}
  C -- first drop --> D
  C -- all pass --> P[(passed_filters = Ready to tailor)]
  P -->|human sends it| PG{matcher pre-gate: same stages again}
  PG -- drop --> D
  PG -- keep --> GM[Gemini scoring]
```

### 3.3 Fail open on missing data

Every gate drops **only on a positive signal**. Missing data never becomes a rejection (repo CLAUDE.md
section 6). Concretely:

- No `search_preferences` row, or a column that is null, malformed or all typos: that gate opens and
  warns in the run summary (`context.ts:257-281`, `work-auth-gate.ts:562`, `:578`, `language-gate.ts:215`, `:225`,
  `grad-year-gate.ts:168`, `salary-screen.ts:103-107`).
- A blank or thin JD (under 100 characters of role text, `jd-substance.ts:19`, `:67`) is screened on
  title and location; matching nothing configured is **not** a drop for it (`screen-batch.ts:283-287`).
  The web card shows a "No description" pill from the same function.
- A misconfigured cascade rule warns and passes (`cascade.ts:121-126`).

### 3.4 Stage 0: tech-role gate (`tech-gate.ts`)

Runs first because it is a string match on the title. Order inside it (`screenTechRole`, `:414`):

1. Built-in title rules (`titleRuleDrop`): seniority grade in the title or an explicit grade line in the
   JD (`title_seniority`), PhD-only title (`title_phd`, not when "preferred"), non-software titles
   (`title_non_software`: technician, technical writer, physical design, manufacturing / supplier quality /
   field service unless the title is clearly software, and generic engineering titles whose JD head names such a function).
2. Your `excluded_keywords`, matched against the **title only** (`tech_gate`).
3. Campus programmes restricted to a named institute (`campus_restricted`).
4. A match on a discipline title or a keyword (title + first 300 chars of the JD as text) keeps the job.
   Known software-role spellings and bare generic titles with no non-software signal also keep.
5. Otherwise `tech_gate_unclassified` (or pass-and-warn when no titles or keywords are configured).

### 3.5 Stage 0b: work authorisation (`work-auth-gate.ts`)

Rule in one line (`work-auth-gate.ts:20-24`): drop if a list is set AND every location part names a
place outside the list (remote parts too, under `unlocked_or_authorized`); OR the board names no place
and the JD's "Location:" line names only outside places; OR no part is in the list and the JD states a
US-specific legal requirement while the US is not on the list. Further positive signals added since:
remote beside foreign-only offices (`:636`), Ashby remote HQ country (`:648`), a title naming only
outside places when nothing else names a place (`:680`), a JD that locks remote work to outside
countries (`:698`). Unknown places and a bare "Remote" keep (`:600-601`). `jobs.work_arrangement` is
not read (`:31-33`).

### 3.6 Stage 0c: spoken language (`language-gate.ts`)

Drops when the JD **requires** fluency in a language not in `spoken_languages` (a non-softened
sentence, quoted in the reason), or when the JD body is mostly written in such a language (Latin-script
languages with known function words only). "German is a plus" keeps. A JD that names no language keeps.
Location is never read (`:17-18`). A language the gate's table (`LANGUAGES`, `:57`) does not know is
never judged; each language Teja named on 2026-11-23 has a table entry, so it resolves when listed in
Settings. See open question 1 for the live column.

### 3.7 Stage 0d: graduation year (`grad-year-gate.ts`)

Drops only when the user's year is known AND at least one non-softened statement ties a graduation
word ("graduate", "batch", "class of", "pass-out", ...) to adjacent years AND no such statement includes
the user's year (`:8-10`). Month and season names, ranges and "or later" are read; an unread shape keeps.
**No CGPA rule:** the grade is never read (`:17`). The year comes from `search_preferences.graduation_year`,
seeded from the latest master's education (migration `20261123220000`).

### 3.8 Stage 0e: advanced degree (`degree-gate.ts`)

Drops a statement that names an advanced degree, offers no bachelor's-level or "equivalent experience"
path, is not softened, and either says required/must/minimum or sits under a requirements heading
(`:8-10`). "Preferred", "Bachelor's or Master's", and degree mentions outside a requirements section keep.

### 3.9 Stage 0f: salary band (`salary-screen.ts`)

The posting's figure comes from `jobs.salary_min/max/currency` when they state a positive number,
otherwise from the first INR pay mention in the JD, normalised to per year (`salary-text.ts`). The
comparison is `evaluateSalaryGate` (`supabase/functions/_shared/match/salary-gate.ts:131`): a posting
whose ceiling is under the band's minimum drops `salary_below_min`; one whose floor is over the band's
maximum drops `salary_above_max`; an overlapping range passes. Keeps: no salary stated, a rupee figure
with no period (logged), another currency, no band or no band currency (`salary-screen.ts:17-18`, `:124-131`).

### 3.10 The cascade (`cascade.ts`)

Enabled `filter_rules` rows run in `sort_order` (`:414`); the first drop wins. Every threshold is a
setting, never a constant.

| Rule | Drops when | Notes |
|---|---|---|
| `experience_ceiling` | required years > `config.max_years` | years from `jobs.min_experience_years` if set, else parsed from the JD (`screen-batch.ts:186`, `required-experience.ts:146`) |
| `title_blocklist` | title contains a `config.blocked_titles` term (edge-aware word boundary) | `cascade.ts:228` |
| `location_allowlist` | no `config.allowed_locations` entry in the location text; an explicitly empty list drops all | `cascade.ts:244` |
| `employment_type` | type not in `config.allowed_types`; `unknown` never drops | `cascade.ts:265`, `:276` |
| `already_applied` | same fingerprint, same ATS posting id (applied or awaiting approval), or an aggregator twin of an applied job | `cascade.ts:318` |
| `company_blocklist` | `company_slug` in `company_blocklist` | `cascade.ts:344` |
| `degree_mismatch` | `jobs.requires_advanced_degree = true` and `config.candidate_has_advanced_degree` is not true | `cascade.ts:367` |
| `staleness`, `per_company_weekly_cap` | never (retired 2026-11-10) | `cascade.ts:361` |

### 3.11 The second look: matcher pre-gate, auditor re-gates, jd-refetch

A row can return to `passed_filters` by a human move, and a gate added later never saw old rows. So
the same stage-0 functions run again with **today's** config:

| Where | Runs on | On a drop |
|---|---|---|
| Matcher pre-gate (`supabase/functions/matcher/tech-pregate.ts`) | every `passed_filters` row before any Gemini call; `?mode=pregate_only` sweeps without Gemini | `passed_filters -> dropped_filter` (agent `matcher`) |
| Auditor re-gate (`supabase/functions/auditor/pregate.ts`) | `tailored` rows before a human sees them | see the auditor doc |
| Auditor queue re-gate (`supabase/functions/auditor/regate-queue.ts`) | `awaiting_approval` rows | `awaiting_approval -> dropped_filter` (agent `auditor`), only for the codes `guard_auditor_queue_drop_reason()` allows (`supabase/migrations/20261123220000_search_preferences_graduation_year.sql`, the closed list in the function body). `experience_ceiling` stays out (reported only). |
| [jd-refetch](../../functions/jd-refetch.md) | rows whose JD was re-fetched | re-runs the pre-gate on the new text |

Human-picked jobs (pasted links, `jobs.discovered_via` contains `manual`) skip the matcher pre-gate and
the score floor; see [matching and scoring](matching-and-scoring.md).

### 3.12 `dropped_filter` and revive

`dropped_filter` is a resting state, not a delete. Read the edges live, never assume them:

```sql
select * from application_status_transitions where from_status = 'dropped_filter' or to_status = 'dropped_filter';
```

The only way out is `dropped_filter -> passed_filters`, human only. Ways back: paste the job's link
(job-link-intake asks first, then records the overridden verdict), the Discovery Undo for your own
Reject, or SQL by the orchestrator followed by the pre-gate sweep
(`docs/screener/2026-11-06-bulk-revive-needs-pregate-sweep.md`).

---

## 4. Rules and guardrails

- **Every status change goes through `advance_application_status()`.** The screener writes the
  `drop_reason` first, then the status, through `_shared/screen/persist-verdict.ts:50`.
- **Fail open on missing data; drop only on a positive signal** (section 3.3).
- **`drop_reason` names the stage or rule, never prose.** The prose goes to the run summary
  (`DroppedJob.reason`, `screen-batch.ts:123`).
- **Stage-0 gates live outside the cascade enum** and read `search_preferences`, so no new
  `filter_rule_type` value or migration was needed for them.
- **One function per gate, called from every stage** (scouts, screener, matcher pre-gate, auditor
  re-gates, jd-refetch).
- **Required parameters, closed unions:** `ScreenPreferences` makes every caller state all gate inputs
  (`screen-batch.ts:136-151`); `RemoteLocationPolicy` is a closed union, never a boolean.
- **Never skip a job for its age; no per-company cap** (Teja 2026-11-10). Liveness (`disappeared_at`)
  is a separate question: gone is not old.
- **No CGPA rule** (Teja 2026-11-23).
- **Sweeps and drains are manual** (`pregate-sweep.yml`, `prescreen-drain.yml`: `workflow_dispatch` only).
  `postscreen-drain.yml` has a daily cron, but since 2026-11-18 the schedule only re-gates the approval
  queue. Live writes are run by the orchestrator on Teja's yes. Any bulk move into `passed_filters`
  is followed by the pre-gate sweep in the same session.
- **Fix a leak in the gate,** never with a score cutoff. The matcher's floor (30, Teja 2026-11-07) is a
  separate control.

## 5. How to check it live

```sql
-- Drops by cause.
select drop_reason, count(*) from applications where status = 'dropped_filter' group by 1 order by 2 desc;
-- Cascade config (an empty config means the rule warns and passes).
select rule_type, enabled, sort_order, config from filter_rules order by sort_order;
-- Gate inputs (read, do not paste values into docs).
select titles is not null as titles_set, work_authorized_countries is not null as countries_set,
       remote_location_policy, spoken_languages is not null as languages_set,
       graduation_year is not null as grad_year_set, salary_currency from search_preferences;
-- Recent screening warnings.
select started_at, agent, error_detail from agent_runs
where agent in ('screener','scout_ats','matcher') and error_detail is not null order by started_at desc limit 10;
```

Tests: `node --test "supabase/functions/_shared/screen/*.test.ts"` and
`node --test "supabase/functions/_shared/filter/*.test.ts"` from the repo root.

## 6. Edge cases and failure modes

Per-function tables: [screener](../../functions/screener.md#edge-cases-and-failure-modes),
[normalizer](../../functions/normalizer.md#edge-cases-and-failure-modes),
[matcher](../../functions/matcher.md#edge-cases-and-failure-modes). Gate-level cases:

| Case | What happens | Where |
|---|---|---|
| Screen context fails to load in a scout | scouts insert unscreened at `discovered`; the normalizer and screener pick them up later | `screen-batch.ts:70-74` |
| Screen context fails to load in the screener | whole run `failed`, no row judged | `supabase/functions/screener/index.ts:147` |
| Preference list holds only typos | gate opens and warns, never "authorised nowhere" / "speaks nothing" | `work-auth-gate.ts:578`, `language-gate.ts:225` |
| A null element inside `spoken_languages` | treated as no answer, no throw | `language-gate.ts:201-202` |
| Salary in a unit the reader cannot place | kept and logged (`console.warn`) | `salary-screen.ts:126-130` |
| Salary column `""` or `0` | not "stated"; falls back to JD text | `salary-screen.ts:82-91` |
| Experience number from boilerplate ("30 years of investing") | ignored at 20 or more years | `required-experience.ts:96`, `:155` |
| Cascade rule with no config | warns and passes | `cascade.ts:182`, `:232`, `:251`, `:269` |
| `already_applied` key with a blank id or the aggregator lane | no key, never a degenerate match | `cascade.ts:306-314`, `:289-296` |
| Same posting retitled on its ATS | dropped `already_applied` by ATS id when the first copy was applied or is awaiting approval | `cascade.ts:326` |
| Two scouted copies of one posting | the DB `UNIQUE(user_id, job_id)` and the cross-source twin check; `already_applied` is only the cheap pre-check | `cascade.ts:319-321`, `:330-336` |
| Screener path missing salary/ATS columns | salary from JD text only, no ATS-id or twin match on that path. Not handled. | `supabase/functions/screener/queue.ts:16` |
| Upstream 403/429/5xx, timeouts | not applicable to the gates (pure functions, no I/O); fetch failures belong to the scouts and jd-refetch | `screen-batch.ts:16-18` |

## 7. Known gaps and open questions

Re-measure each one before acting on it.

1. **The live `spoken_languages` list does not match the 2026-11-23 ruling.** Migration
   `20261123210000` seeded one language (`:30-37`) and said the rest are "a personal fact he adds in
   Settings". As read on 2026-12-03 the column still holds only that seed, not the six Teja named. Until it
   is updated, a JD that requires one of the other five drops as `language_required`. Live write = orchestrator.
2. **The cascade `degree_mismatch` rule has no producer for `jobs.requires_advanced_degree`** (on `515985a1` only readers: `cascade.ts:375`, `screen-batch.ts:190`, `screener/queue.ts:16`), so it always warns and skips.
   Stage 0e now covers the case from the JD text. Check: `git grep -n requires_advanced_degree -- supabase worker`.
3. **The screener's queue select omits salary, ATS-id and Ashby columns** (`screener/queue.ts:16`), so the
   `deduped` path judges less than the scouts' insert path. Low traffic, but the two paths differ.
4. **Many cascade rules may be enabled with `config = {}`** and so only warn. Run the `filter_rules`
   query in section 5.
5. **No page lists screener drops.** Bring one back by pasting its link, or by orchestrator SQL plus the sweep.
6. **Stale comment:** `prescreen-drain.yml` cites `normalizer/index.ts:30, screener/index.ts:37` for the
   max batch sizes; on `515985a1` they are `normalizer/index.ts:31` and `screener/index.ts:39`.

## 8. Related docs

- Functions: [screener](../../functions/screener.md), [normalizer](../../functions/normalizer.md),
  [matcher](../../functions/matcher.md), [scout-ats](../../functions/scout-ats.md),
  [scout-web](../../functions/scout-web.md), [jd-refetch](../../functions/jd-refetch.md),
  [job-link-intake](../../functions/job-link-intake.md), [robots gate](../../robots/robots-gate.md)
- Design history: `docs/design/2026-09-17-tech-only-discovery.md`; the screener-wiring record (removed 2026-12-03) is `git show 515985a1:docs/screener/2026-09-17-screener-wiring.md`
- Runbook: `docs/screener/2026-11-06-bulk-revive-needs-pregate-sweep.md`
- Product neighbours: [job discovery](job-discovery.md), [matching and scoring](matching-and-scoring.md)
