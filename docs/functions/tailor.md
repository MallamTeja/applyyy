# `tailor` edge function

_Written 2026-12-03 against origin/main `515985a1`; updated for `73c0916b` (`549f82d0`: JD-named skills seated first,
must-have overflow, master headline). Code wins over this page._

## What it does

Takes applications at `scored` and asks Gemini to build a one-page resume for each job **out of Teja's
master profile only**. Gemini answers with refs (master node ids), not free facts. The validator resolves every
ref against the master version the tailor read, and refuses the whole resume if one ref lies. A resume that
passes is stored on the row, and the row moves to `tailored`. The auditor then checks it a second time
([auditor.md](auditor.md)).

The feature view (master, tailor, validator, auditor, one page, template) is
[../product/features/resume-tailoring.md](../product/features/resume-tailoring.md).

## Where the code lives

| What | Where (snapshot `73c0916b`) |
|---|---|
| HTTP entry (`Deno.serve`) | `supabase/functions/tailor/index.ts:88` |
| Caller auth, then app-user sign-in (no service role) | `supabase/functions/tailor/index.ts:96`, second check `:115` |
| Master read (newest version) | `supabase/functions/tailor/index.ts:177` |
| Queue read (`scored`, live jobs only, oldest first) | `supabase/functions/tailor/index.ts:220-233` |
| Batch planning, skip reasons | `supabase/functions/_shared/tailor/tailor-batch.ts:32` |
| Gemini call (`generateGeminiContent`) | `supabase/functions/tailor/index.ts:249` |
| Prompt, `TAILOR_TEMPERATURE = 0.2` | `supabase/functions/_shared/tailor/prompt.ts:26` |
| Tailorer (parse, shape, content rules, headline, gate, page fit) | `supabase/functions/_shared/tailor/tailorer.ts` |
| Skill groups (`shapeSkillGroups`) | `supabase/functions/_shared/tailor/tailorer.ts:247` |
| Skill_Ranking tiers (data) | `supabase/functions/_shared/tailor/skill-profile.ts:73` |
| Content rules (projects, certs, achievements, summary, headline) | `supabase/functions/_shared/tailor/content-rules.ts` |
| Headline = master headline (`roleTitle`) | `supabase/functions/_shared/tailor/tailorer.ts:751` |
| Qualifier-free skill name (`skillBaseName`), tier match on either spelling (`tierSetHas`) | `supabase/functions/_shared/tailor/tailorer.ts:222`, `:231` |
| The honesty gate (`validateTailoredProfile`) | `supabase/functions/_shared/tailor/validator.ts:636` |
| One-page fit and floors (`PAGE_FIT_FLOORS`) | `supabase/functions/_shared/tailor/page-trim.ts:36-78` |
| Persist (write order, status move) | `supabase/functions/_shared/tailor/persist.ts:134`, `:145` |
| Response counters / call counter | `supabase/functions/tailor/page-counts.ts:34`, `supabase/functions/tailor/call-counter.ts:14` |
| Per-run time budget | `supabase/functions/_shared/agent/deadline.ts` |

### Request

`POST /functions/v1/tailor` with the caller's JWT.

- `?application_id=<uuid>`: tailor one row (`index.ts:121`). It still must be at `scored`.
- `?limit=<n>`: default `DEFAULT_BATCH_SIZE = 10` (`index.ts:59`), max `MAX_BATCH_SIZE = 25` (`index.ts:61`).

Callers: `.github/workflows/postscreen-drain.yml` (manual dispatch only since Teja's 2026-11-18 ruling, `?limit=3`;
see its header lines 14-22), `run-one.yml`, the web pipeline runner (`apps/web/src/data/pipelineRunner.ts`), and
`job-link-intake` for pasted links (`_shared/pipeline/row-pipeline.ts`).

## Pipeline, step by step

1. **Gates.** Kill switch `system_settings.system_enabled` (`index.ts:161`). Empty master: 409 `no_master_profile`
   (`index.ts:191`).
2. **Plan.** Rows with an unusable input go to `failed` with `tailor_input_unusable`. Two skips stay at `scored`:
   `liveness_unknown` and `posting_disappeared` (`index.ts:308`).
3. **Gemini.** One row at a time (`index.ts:316-322`, sequential so the key pool can pace). The model must echo the
   master version back. A different value is a `master_version_mismatch` violation.
4. **Shape** (`tailorer.ts`). The tailorer dedupes repeated refs (`tailorer.ts:716`) and drops invented skill refs (D1,
   `tailorer.ts:725-729`). Then it seats the skill groups, applies the content rules, orders projects and achievements by
   JD relevance, and sets the headline to the master headline (`tailorer.ts:739-753`).
5. **Gate.** `validateTailoredProfile` (`validator.ts:636`). One violation refuses the whole row
   (`validator.ts:1054-1057`). A one-shot bullet rewrite runs only when every violation is a bullet-level
   `unverifiable_token`, `untraced_tech` or `dropped_metric` (`tailorer.ts:455`, retry call `:785`).
6. **One page.** `fitTailoredToOnePage` (`tailorer.ts:661`) shrinks type, then trims bullets down to the floors. It
   re-validates and fails closed on a mismatch (`tailorer.ts:678-681`).
7. **Persist** (`persist.ts`). The payload is written first, then the status moves. The order means a row can
   never sit at `tailored` with a null profile.

## The resume rules this function enforces

| Rule | Teja ruling | Code |
|---|---|---|
| One page, always | 2026-11-07 22:43: "the tailored resume and the resumes after applying edits need to be in 1 page only, this is rule" | `page-trim.ts:3`, `tailorer.ts:654` |
| Max 2 projects; `proj_applyy` is always one | 2026-11-08 ("proj_applyy is always one of the 2 projects") | `page-trim.ts:60-63`, `content-rules.ts:122-154` |
| Project bullets: target 4, floor 3; Aczen floor 4; education >= 2 | 2026-11-08 content rules | `page-trim.ts:43-51`, `:69` |
| >= 5 certifications and EVERY achievement, never trimmed | 2026-11-09 20:41: "certifications >= 5 and EVERY achievement" | `content-rules.ts:6`, `page-trim.ts:55`, `:67` |
| AI skill group, >= 5 AI skills, always seated | 2026-11-10 12:14: "every resume needs to contain an AI skill group with min 5 AI…" | `page-trim.ts:70-77`, `tailorer.ts:187` |
| At least 5 skill groups, at most 7 | 2026-11-12 13:57: "at least 5 skill groups" | `tailorer.ts:177`, `:202-204` |
| Skill line-fill: min 6 per group, then fill the line | 2026-11-24 14:55: "Skills per group = min 6, then fill the line" | `tailorer.ts:178`, `:374-390` |
| Skill_Ranking tiers pick the skills | 2026-11-24 23:55 (jobhuntt `Skill_Ranking.md`) | `skill-profile.ts:17`, `tailorer.ts:281-365` |
| JD must-have the master holds is never dropped, even past the 7-group cap | S32, 2026-11-23; overflow 2026-12-03 | `tailorer.ts:304`, `:321` |
| JD-named skills seated before unnamed Keep skills | 2026-12-03 ("Teja's Skill_Ranking order", code comment) | `tailorer.ts:363-365` |
| Headline = the master headline, whatever the job | 2026-12-02 23:40: "headline = master headline always" (code comment); replaces the S46 held-title pick | `tailorer.ts:751` |
| Every resume prints a summary matched to the role | 2026-11-08 16:06 | `content-rules.ts:224` |

### Skill groups

`shapeSkillGroups` (`tailorer.ts:247`):

- **Floor.** `SKILLS_PER_GROUP_MIN = 6` (`tailorer.ts:197`), capped by what the master holds (`tailorer.ts:374`). A lean
  (overflow) group's floor is only its JD-named skills, at least 1.
- **Line-fill.** It counts the lines the first six names print on, then adds more ranked names while the group
  stays on that many lines (`tailorer.ts:387-390`). The width model is the page fit's own:
  `packages/resume-template/src/page-fit.ts` `fillSkillLines` (`:605`). No group passes
  `SKILL_GROUP_MAX_LINES = 2` (`:597`). This replaced the 11-11 "4-6 per group" floor and the 11-21 cap of 10.
- **Selection order** (`tailorer.ts:352-365`, since 2026-12-03): every skill the JD names first, by JD tier
  (required > preferred > mentioned); then the unnamed core ("Keep") skills in profile order; then the unnamed rest
  (P1, P2, unranked). Before, unnamed Keep names filled the floor and JD-named skills (Claude API, MCP, Spring Boot,
  Debugging) were lost.
- **Must-have overflow** (`tailorer.ts:317-336`): a group holding a JD must-have keeps a seat even past
  `SKILLS_MAX_GROUPS = 7` (`:202`). It is appended as a LEAN group that prints one line of its JD-named skills; the
  bullets' page trim absorbs the extra line. Only must-have groups overflow. The AI group takes the seat of the
  last group with no must-have; when every seat holds one, AI is appended instead, and is never lean.
- **Qualified master names** (`tailorer.ts:222-243`): `skillBaseName` strips a trailing parenthetical
  ("Maven (basic)" -> "Maven"). Tier sets (`never`, `jdOnly`, priority) and the JD match read both spellings, so a
  qualified name can no longer slip past `jdOnly`. Alias lookup is case-insensitive (`aliasesOf`).
- **Skill_Ranking tiers** live in code, not in `system_settings`: `SKILL_PROFILE` in `skill-profile.ts:73`.
  Tiers: `core` (Keep), `priority1` (`:104`), `priority2` (`:106`), `jdOnly` (`:109`: eligible only when the JD names
  the skill, `tailorer.ts:292`), `never` (`:113`), plus `twins` (`:116`) and `aliases` (`:121`). Aliases added
  2026-12-03: "debug"/"troubleshoot", "Anthropic"/"Claude" for the Claude API skill, "MCP", and "SKILL.md"/"Agent Skills"
  (`skill-profile.ts:144-155`).
  Changing a tier is a code change and a deploy.
- **Master only.** Every seated skill is a master skill. A profile name the master lacks matches nothing.

### Headline (the master headline)

Since `549f82d0` the tailor sets `headline_title` to the master's `identity.headline`, trimmed, whatever the job
(`tailorer.ts:751`; Teja 2026-12-02 23:40, "headline = master headline always"). The validator prints
`headline_title ?? variant.headline ?? master.identity.headline` (`validator.ts:1078`), so the master headline also
beats a picked variant's headline, and the stored refs rebuild the same header. A blank or missing master headline
counts as absent: `headline_title` is not set and the fallback chain applies. (Copied raw, a padded or blank headline
failed the validator's `ROLE_TITLE_SHAPE` and refused every row.)

`pickHeldTitle` (`content-rules.ts:328`, the S46 held-title pick) is still exported and tested but no longer sets
the headline.

## DB

- **Reads:** `master_profiles` (newest `version`), `applications` + `jobs!inner`, `system_settings`,
  `gemini_key_state`.
- **Writes:**
  - `applications`: `tailored_profile`, `tailor_refs`, `selected_jd_keywords`, `master_version`, and it clears
    `cover_letter` / `cover_letter_generated_at` (`persist.ts:134`). On failure it writes `failure_reason`
    (`persist.ts:70`).
  - `agent_runs` (agent `tailor`, `index.ts:135`, with `gemini_calls`).
  - `gemini_usage` (through the Gemini client).
  - No direct `application_events` insert: the DB trigger `log_status_change` writes the status event.
- **RPC:** `advance_application_status` with `p_agent: "tailor"`. Edges (from `20260909234900_status_transition_guard.sql`):
  - `scored -> tailored` (`persist.ts:145`).
  - `scored -> failed`, reason `tailor_validation_failed` or `tailor_input_unusable` (`persist.ts:58`, `:74-80`).
- **Freeze.** `guard_tailored_profile_freeze` (`20261006190000_freeze_tailored_profile_outside_review.sql`) allows
  `tailored_profile` writes only at `scored|audit_flagged|awaiting_approval`.

## Config (names only)

- Env: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APPLYY_APP_USER_EMAIL`, `APPLYY_APP_USER_PASSWORD`,
  `APPLYY_AGENT_KEY` (sent OUTBOUND as `x-applyy-agent-key`, `_shared/db/client.ts:121`; it is not the inbound auth).
- Gemini: `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`, `GEMINI_API_KEY_<n>`.
- `system_settings`: `system_enabled`, `gemini_daily_call_budget`.

## Gemini model and fallback

The tailor passes no model option, so the model is `GEMINI_MODEL`, else the code default
(`_shared/gemini/client.ts:755-769`). With `GEMINI_FALLBACK_MODEL` set, S30 (2026-11-24) applies: a 503 on the
primary switches to the fallback, and any transient failure on the fallback switches back (`client.ts:601-612`).
`maxRetries` bounds the loop. Full detail: [../technical/ai-and-llm.md](../technical/ai-and-llm.md).

Per-call timeout and retries come from the run's deadline plan (`_shared/agent/deadline.ts`: 150 s kill,
`DEFAULT_BUDGET_MS = 120000`, `DEFAULT_TIMEOUT_MS = 25000`, `DEFAULT_MAX_RETRIES = 3`).

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| Malformed `application_id` | 400 `invalid_application_id`, no run row | `index.ts:126-128` |
| Caller refused | 401/403 before the app-user password grant | `index.ts:99`, `:117` |
| DB sign-in fails | 503 `database_unavailable` | `index.ts:106` |
| Kill switch off | `skipped_disabled`, no Gemini spend | `index.ts:165-175` |
| No master profile | 409 `no_master_profile` | `index.ts:191` |
| Job posting gone / liveness unknown | Row stays at `scored` | `index.ts:308` |
| Other unusable input | `scored -> failed`, `tailor_input_unusable` | `index.ts:311` |
| Gemini 403/429/5xx, pool exhausted, transport error | Thrown, row stays at `scored`, counted in `failures` | `index.ts:267`, `:341-346` |
| Empty or safety-blocked Gemini reply | Thrown (not a refusal), row stays at `scored` | `index.ts:270-272` |
| Master headline blank or padded | Trimmed; blank = absent, so the row is not refused on `ROLE_TITLE_SHAPE`. Open: the auditor's owner-headline match is exact (untrimmed), so a padded master headline would reach `checkHeadline` and flag `master_facts` | `tailorer.ts:751`, `supabase/functions/auditor/master-facts.ts:99-101` |
| JD must-haves span more than 7 groups | Extra must-have groups seat as one-line lean groups; never dropped | `tailorer.ts:321`, `:336` |
| Master qualifies a name ("Maven (basic)") | Tiers and the JD match read the bare name too | `tailorer.ts:222`, `:231` |
| Malformed model JSON | Parse throws, row stays at `scored` | `tailorer.ts:580-651` |
| Model invents a fact / wrong ref / wrong master version | Refused after one bullet retry at most: `scored -> failed` | `validator.ts:1054`, `persist.ts:104` |
| Does not fit one page at the floors | Refused (`page_overflow` / `content_floor`) | `tailorer.ts:661-681` |
| Deadline reached | Remaining rows not started, reported as `deferred`, stay at `scored` | `index.ts:320-326` |
| Payload write fails | Status not moved | `persist.ts:141` |
| Two runs tailor the same row | Not locked in the function. The second `scored -> tailored` move is refused by the transition guard (row no longer `scored`), but its payload write may already have landed while the freeze allows it (`scored`) | `persist.ts:134-148`, `20261006190000_…sql` |

## How to check it live

```sql
-- Rows waiting for and produced by the tailor
select status, count(*) from applications where status in ('scored','tailored','failed') group by 1;
-- Recent tailor runs
select started_at, status, rows_in, rows_out, error_count, gemini_calls from agent_runs where agent = 'tailor' order by started_at desc limit 10;
-- Why rows failed in the tailor
select failure_reason, count(*) from applications where status = 'failed' and failure_reason like 'tailor_%' group by 1;
-- The master version in use (newest) and the pins on queued rows
select max(version) from master_profiles;
select master_version, count(*) from applications where status = 'awaiting_approval' group by 1;
```

Deployed version: Supabase MCP `list_edge_functions`, read `updated_at` for `tailor`. The 2026-12-02 commits
(`6bd612be` headline + line-fill, `d8933c0f` Skill_Ranking) and `549f82d0` (2026-12-03) are on main; deploy pending
(D1) as of 2026-12-03.

Tests run under Node, not `deno test` (`.github/workflows/ci.yml:214-222`). From the repo root:
`node --test "supabase/functions/_shared/tailor/*.test.ts" "supabase/functions/tailor/*.test.ts"`. Read `tests`,
`fail` and `cancelled` together. Guards include `content-rules-headline.test.ts`, `skills-line-fill.test.ts`,
`skill-ranking.test.ts`, `skills-selection-2026-12-03.test.ts`, `page-trim.test.ts`, `validator.test.ts`.
