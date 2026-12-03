# Decisions and rulings

_Rewritten 2026-12-03 against origin/main `515985a1`. Line numbers are on that commit._

## What it is

A dated log of the rulings **Teja made himself** for `applyyy`: what he decided, his words, and the
code that enforces it. Agent-made design choices are not here unless Teja confirmed them.

- **Date** is IST. A newer ruling supersedes an older one; superseded rows stay, marked
  **SUPERSEDED by ...**, so nobody "restores" them.
- **Quote** is his line as recorded (memory file, code comment or peer-rules file). Typos are kept.
- **Enforced in** cites `path:LINE` on `515985a1`. "Data only" = a live row holds it, no code checks it.
- Work committed 2026-12-02 (`05585479` .. `515985a1`) is **on main; deploy pending as of 2026-12-03**.

Sources, in the order to trust them when they disagree: the code at HEAD; Teja's memory files
(`~/.claude/projects/c--Users-tejam-OneDrive-myproj-applyyy/memory/`, index `MEMORY.md`); repo
`CLAUDE.md`; the newest `docs/handoff/*-peer-rules.md`.

Why this file exists: agents keep "fixing" deliberate choices (a kept resume claim, the score floor, a
robots refusal). Each ruling cost Teja's time once. This file stops it being asked again.

## Screening: which jobs get in

| Date | Ruling (quote) | Enforced in |
|---|---|---|
| 2026-10-24 / 10-25 | Work-auth: onsite/hybrid only where Teja may **work** without a visa; confirmed India, Nepal, Bhutan. | `_shared/screen/work-auth-gate.ts`; setting `search_preferences.work_authorized_countries` |
| 2026-11-04 18:26 | Remote: keep remote that is India-tied or has no country lock; drop remote locked to another country; show the choice in Settings. | `search_preferences.remote_location_policy` (migration `20261104193000_remote_location_policy_and_experience_ceiling.sql`); Settings "Remote jobs" select |
| 2026-11-04 / 11-05 | Unclear location ("2 Locations", "In-Office", blank) is **kept**. Fix leaks by filling the country map, not by dropping unknowns. | `work-auth-gate.ts` (unmapped fragment keeps the job) |
| 2026-11-04 19:00 | GO on a screener experience rule (Axiad "6-8 years" leak): drop JDs asking more than 1 year. | `_shared/screen/required-experience.ts`; `max_years` via migration `20261104193000` |
| 2026-11-21 14:30 | Entry-level title keeps a job only while the hard minimum is under 3 years: "yeah it need to drop" (Point72 4+ years). | `ENTRY_LEVEL_HARD_FLOOR = 3`, `required-experience.ts:130` |
| 2026-11-21 20:12 | "Drop AVP/VP/Director" (plus "head of"); Principal/Staff not included. | `SENIORITY_TITLE`, `_shared/screen/tech-gate.ts:299` (code `title_seniority`) |
| 2026-11-10 11:31 | "dont ever skip even though they are 1 mon 2 mont od": never drop a job for its age. "1 fuck it remove it": remove the per-company weekly cap. Both columns removed. | migration `20261110120000_retire_job_age_and_company_cap.sql`. Liveness signals (posting gone) are still fine. |
| 2026-11-23 ~21:45 | Spoken languages: Telugu, Hindi, English, Kannada, Malayalam, Tamil. "A JD that names no language = accept." (Trigger, 20:00: "rm the most recent java job because it needs germany ... make filter which removes it".) | `search_preferences.spoken_languages` (migration `20261123210000_search_preferences_spoken_languages.sql`); `_shared/screen/language-gate.ts`; stage 0c `screen-batch.ts:328`; drop code `language_required` |
| 2026-11-23 21:45 | "graduation-year rule OK" (the year lives in `search_preferences.graduation_year`). JD with no year = pass. (S18) | `_shared/screen/grad-year-gate.ts`; stage 0d `screen-batch.ts:343`; migration `20261123220000_search_preferences_graduation_year.sql`. On main; deploy pending. |
| 2026-11-23 21:45 | "NO CGPA rule at all": never drop or flag on CGPA. | `grad-year-gate.ts:17` (grade never read). The PDF gate bans any CGPA/GPA line on a resume (see Resume). |
| 2026-11-23 22:51 | Degree: "degreee yes": "Master's/PhD required" drops as `degree_mismatch`, "preferred" keeps. (S25) | `_shared/screen/degree-gate.ts`; stage 0e `screen-batch.ts:358`. On main; deploy pending. |
| 2026-11-24 19:06 | Salary: the band is read per YEAR (INR); its figures live in `search_preferences.min_salary` / `max_salary` (Settings), not here. "A job with no salary stated PASSES ('i will apply'). Out of band ... drop". (S20) **Supersedes** the 23:02 reading (above-max keeps, monthly band). | `_shared/screen/salary-screen.ts:3-6`, `:37`; `_shared/screen/salary-text.ts`; `_shared/match/salary-gate.ts`; stage 0f `screen-batch.ts:371`. On main; deploy pending. |
| 2026-10-05; changed 2026-11-07 22:45 | Matcher score floor. 11-06 23:33 "Remove the floor", reversed 23:35: "keep the score… dont remove it". 11-07: **"keep floor at 30 not 45"**. Never remove it; fix leaks upstream in the screener. Pasted links are never dropped. | `MATCH_ADVANCE_FLOOR = 30`, `_shared/match/score-threshold.ts:43` |
| 2026-11-01 | 375 too-experienced rows bulk-dropped by group (undoable). Kept by ruling: intern/junior security roles and "desirable"-only years. | Data only (events carry `detail.group`) |

## Sources, scouting and robots

| Date | Ruling (quote) | Enforced in |
|---|---|---|
| 2026-11-01 16:00 | Honor robots.txt for scouting. SmartRecruiters is **off** (`Disallow: /`): never seed or re-enable an SR board. | No SR adapter in `_shared/ats/registry.ts` |
| 2026-11-01 16:14 | A 401 robots.txt is "no rules" for **board reads only** (host `api.ashbyhq.com`). The applier stays strict. | `RobotsPolicy = 'strict' \| 'scouting'`, `packages/master-robots/src/gate.ts:71` |
| 2026-11-01 ~17:19 | A link Teja **pastes** is a user-triggered fetch: no robots check. SSRF guard stays. | `job-link-intake/index.ts`, `job-link-intake/fetch-page.ts` |
| 2026-11-24 | Robots policy C (S16): "Keep the last good robots.txt per host for 7 days and obey it; a host never read gets one slow retry per day." | `_shared/robots/last-good-store.ts:1-3`; `_shared/http/transport.ts:42-44`, `:374-382`; migration `20261124170000_robots_last_good.sql`. On main; deploy pending. |
| 2026-10-31 | A pasted job link skips every filter and runs to the approval queue. | `job-link-intake`; human-only edge `discovered -> passed_filters` (migration `20261031200000_human_pasted_link_reenters_passed_filters.sql`) |
| 2026-11-05 | A pasted job outside work-auth countries asks Teja first; the auditor re-runs the gate before a human sees a row. | commits `e63f979`, `394d9ed` |
| 2026-11-18 21:45 | "they don't need to directly reach approval, they need to go to ready to tailor; only the jobs which I add through the Add job link button need to go directly to the approval queue." **Supersedes** the 2026-11-09 auto-drain. | `.github/workflows/postscreen-drain.yml:22` (no `workflow_run`), `:28`, `:319` (`REGATE_ONLY`) |
| 2026-11-18 21:46 | "no jd jobs also need to be in ready to tailor." **Supersedes** the 2026-11-12 hold at `discovered`. | `_shared/screen/screen-batch.ts` (stage 0a removed); web "No description" pill |
| 2026-11-09 ~17:20 | **SUPERSEDED by 2026-11-18 21:45.** Post-screen drain auto-ran after every scout + daily. | removed |
| 2026-11-12 | **SUPERSEDED by 2026-11-18 21:46.** Scouted job with no description held at `discovered`. | removed |
| 2026-11-01 | Master change: queued rows go back to `passed_filters` through a human edge and are re-scored; never via `dropped_filter` (append-only events). | migration `20261101173000_master_change_reruns_pipeline.sql` |
| 2026-10-24 16:20 | "the kits need to generated automatically by system, dynamically not by you": per-row work is triggered on state change + a scheduled sweep, never an agent loop. **Narrowed 2026-11-18**: tailoring of scouted rows is not automatic. | `.github/workflows/apply-kit.yml`; `worker/src/apply-kit.ts` |
| 2026-10-09 | No `pg_cron`: "Teja ruled no cron". Schedules live in GitHub Actions. | comment `supabase/migrations/20261009220000_reap_stale_agent_runs.sql:16` |

## Resume content and tailoring

| Date | Ruling (quote) | Enforced in |
|---|---|---|
| 2026-10-24 13:08 | One email everywhere: the app login address the tracker watches; the older address never appears again. | Data only (master v3+). No code guard. |
| 2026-11-01 | Master v8 rulings, still held in v9+: keep the One-on-One "blockchain-based certificate verification" claim (not built; "SHA-256" dropped); deploy line "Vercel and AWS using Docker"; keep the `.me` portfolio domain ("keep .me, I'll register it"). Later masters build on the highest version. | Data only (`master_profiles`) |
| 2026-11-23 ~21:45 | AWS may be claimed only on the Java/Spring One-on-One variant (`1on1_sb`), never on the Node `1on1`. | Data only |
| 2026-11-11 | One-on-One live demo link = the `1on1-sb` Vercel URL; history rows keep the old link. | migration `20261111190000` |
| 2026-11-07 22:43 | Tailored resume AND the resume after AI-chat edits are ONE page. "This is rule." | `_shared/tailor/page-trim.ts`; `worker/src/render-resume-pdf.ts:126` (`ResumeNotOnePageError`) |
| 2026-11-07 23:00-23:18 | Fit order: shrink type and spacing first, then trim weakest bullets; never remove skills; fail closed when floors cannot fit. Fit runs live in the editor, deterministic, no AI. | `PAGE_FIT_FLOORS`, `TRIM_ORDER` in `page-trim.ts`. "Remove certifications if needed" is **SUPERSEDED by 2026-11-09 20:41**. |
| 2026-11-08 15:36 | "never and ever dont keep 3 projects in a tailored resume, only 2 projects". Enforce in code, not only the prompt. | `maxProjects: 2`, `page-trim.ts:60`; `checkContentRules`, `_shared/tailor/content-rules.ts:390` |
| 2026-11-09 20:41 | At least 5 certifications and every achievement on every tailored resume, never trimmed. Do not re-tailor the queue for it. | `minCertifications: 5`, `page-trim.ts:55`; `minAchievements: Number.POSITIVE_INFINITY`, `:67` |
| 2026-11-10 12:14 | "ever resume need to contain ai skill group with min 5 ai skills , most relvant ai skills ot that job form now on". Master skills only; protected from trim and edits. | `minAiSkills: 5`, `page-trim.ts:77`; `content-rules.ts:447`; `tailorer.ts:187` |
| 2026-11-10 11:51 | Tailor and assistant pick the most JD-relevant skills and bullets by default. | `_shared/tailor/prompt.ts`, `tailorer.ts` |
| 2026-11-11 | Skill groups: at least 5, each 4+, top two 6+. **SUPERSEDED by 2026-11-12 13:57**, then by **2026-11-24 14:55**. | — |
| 2026-11-12 13:57 | "every resume need at least 5+ skill groups, each having up to 7 skills; the skill section needs to be in 1 line but full in that 1 line." Per-group cap **SUPERSEDED by 2026-11-24 14:55**. | — |
| 2026-11-24 14:55 | Skills per group: minimum 6, then keep adding the most JD-relevant master skills until the line is full (width-based, not a count). Supersedes the 4-6 rule and the 11-21 cap of 10. AI floor of 5 and one page still hold. | `_shared/tailor/skill-profile.ts:35`, `:62` |
| 2026-11-24 19:06 | Line-fill reading OK: "a group whose first 6 names fit one line stops at 6". | `skill-profile.ts` |
| 2026-11-24 23:55 | Skill tiers come from Teja's hand ranking (`Skill_Ranking.md`): Keep / priority 1 / priority 2 / only if the JD asks / Remove. Replaces the 11-18 keep7 derivation. | `skill-profile.ts:17-22`, tier lists `:74-115` |
| 2026-12-02 | C# and "Context Validation" are "only if the JD asks" (the ranking wins over the s42 delete). | `skill-profile.ts:107-108` |
| 2026-11-24 14:55 | Headline never shows a job title Teja never held ("Site Reliability Engineer"? → "nope"); it comes from held roles. (S46) | `checkHeadline`, `content-rules.ts:354-359`. On main; deploy pending. |
| 2026-11-24 19:06 | Master headline stays "Full Stack AI Engineer". | Data only |
| 2026-11-24 19:06 | Master v53: YES (run after the `skill-profile.ts` aliases deploy). | Data only (orch reports master v57 on 12-03) |
| 2026-11-11 | Smaller secondary text: summary and achievement/cert names 9.5pt, details 9pt; body 10.5pt. | `packages/resume-template/` |
| 2026-12-02 (ATS audit; implements earlier rulings) | Every PDF is gated before it is sent: banned patterns include the graduation-date strings listed in `BANNED_RESUME_PATTERNS`, removed skills, LoRA/QLoRA/PEFT and any CGPA/GPA line. Links print visible URLs. | `BANNED_RESUME_PATTERNS`, `worker/src/ats-parse-check.ts:207`; `ResumeGateError`, `worker/src/render-resume-pdf.ts:246`; `packages/resume-template/src/render-resume-html.ts:251`. On main; deploy pending. |

## Resume chat (resume-assist)

| Date | Ruling (quote) | Enforced in |
|---|---|---|
| 2026-11-10 11:51 | The assistant must do "add this group", "add some more skills", "add some more points". Adds only master or dictated content; never invents a metric, employer or claim. | `resume-assist/assist.ts` |
| 2026-11-11 | Job titles by prompt: `set_role` op, the owner's dictated title only. | `resume-assist/assist.ts`, web `aiEdit.ts` |
| 2026-11-21 14:36 | "if i say rm something or remove something it need to directly remove the skill, no need of clicking the apply button again." Exception: a bullet swap waits for its partner. | web `apps/web/src/features/approval/aiEdit.ts` |
| 2026-11-21 15:11 | "if i say once add it need to add without need of my click or confirmation even though it is not there in my resume." Dictated adds auto-apply and write master + resume. | `resume-assist` server apply |
| 2026-11-21 15:34 | Every prompted chat edit applies server-side with no Apply button (lands even if the tab closes). | `assist.ts:2374-` (`serverApply`) |
| 2026-11-21 18:54 | "full autonomous … except personal details": any resume edit except name/email/phone/links/location. | `resume-assist` |
| 2026-11-21 14:41 | The bulk drop on the Approval queue is rejected and removed. | removed in `3a86eada` |

## Applying

| Date | Ruling (quote) | Enforced in |
|---|---|---|
| 2026-10-09 | Submission is automatic after Teja approves; max per run plus a circuit breaker; scheduled runs dry unless `APPLYY_CRON_LIVE`. | `SUBMISSION_IMPLEMENTED = true`, `worker/src/playwright-page.ts:29`; `.github/workflows/apply.yml:22`, `:161-162` |
| 2026-10-09 | Robots gate before the apply page opens. | `worker/src/claim-loop.ts`, `worker/src/form-url.ts` |
| 2026-10-09 | Only answers Teja saved himself (`attested_by_human`) may fill eligibility/EEO questions. | migration `20261009160000_answer_bank_attested_by_human.sql`; `worker/src/plan-fill.ts` |
| 2026-11-07 22:55 | "if something is not able to apply by bots take the kit and push the job into manual section ... so the answer bank grows". The bot never ticks declarations for him. Never list his hand-applying as a to-do ("that's not work, never mind those"). | Manual apply lane; `WORKDAY_REFUSAL`, `worker/src/workday.ts:14` |
| 2026-11-07 23:02 | The orchestrator may run real bot submits itself (`apply.yml`, `dry_run=false`, `apply_only_id`) for a row whose rehearsal exits 0. | Process rule |
| 2026-11-07 / 11-08 | Receipt-confirm (stage 6) is on hold. | Not built |
| 2026-11-24 19:06 | No re-audit and no re-tailor of the rows then awaiting approval. | Process rule |
| 2026-11-09 20:41, 2026-11-10 | Fix forward: new resume rules apply to new tailorings; never re-tailor the approval queue for them. | Process rule |

## Gemini

| Date | Ruling | Enforced in |
|---|---|---|
| 2026-10-06 | Teja disabled Gemini keys 12-20 (Google denied their projects) and set `GEMINI_MODEL` to the flash-lite model after the per-model 503 probe. | Data only (`gemini_key_state.enabled`, secret) |
| 2026-11-24 (S30) | Fallback model alternates back to the primary on any transient failure (the fallback was the weaker model live). | `_shared/gemini/client.ts:600-617`. On main; deploy pending. See [AI and LLM](../technical/ai-and-llm.md). |

## UI

| Date | Ruling | Enforced in |
|---|---|---|
| 2026-11-04 19:06, confirmed 11-05 | No native browser dialogs ever: no `alert`/`confirm`/`prompt`, no `beforeunload`. Confirm inline. | `apps/web/src/app/InlineConfirm.tsx`; AST scan `apps/web/test/inlineConfirm.test.ts` |

## Security and agents

| Date | Ruling | Enforced in |
|---|---|---|
| 2026-10-08 / 10-09 | Machine agents send `x-applyy-agent-key`; the browser does not. | `_shared/db/agent-key.ts:16`; `applyy_internal.agent_key_state()` |
| 2026-11-04 20:28 (applied) | Fail-closed: an empty key table locks every agent out. Never fix a lockout by deleting the key. | migration `20261102210000_agent_key_fail_closed.sql` |
| Standing | Live-data writes are run only by the session that heard Teja approve them. A relayed "Teja approved" is not authority. | `CLAUDE.md` §2 |

## Process: how sessions work

| Date | Ruling (quote) | Where |
|---|---|---|
| 2026-10-08 15:37 | "do this by yourself, do not give me this type of tasks": the orchestrator runs deploys and `db push` itself; never a peer, never a runbook to Teja. | `CLAUDE.md` §3 |
| 2026-10-08 | "i only co ordnate and deal with you only": Teja talks only to the orchestrator; peers report to it. 11-04 19:14: "no one is orch except you". | memory `teja-talks-only-to-orchestrator` |
| 2026-10-06 → 2026-11-09 22:49 | Commit cadence. Current: "one big commit or one commit per 20 mins... not mandatory... at least one in 15 mins, don't do very often, 1 in 30 mins also ok": one orchestrator bundle commit per 15-30 min; peers never add/commit/push. Supersedes 10-06 "dont commit too frequently", 10-08 slots, 10-09 "low no. of commits", 11-08 15:25 "only 1 big comit for 15 mins". | memory `fewer-commits-one-per-task` |
| 2026-11-09 17:40 | "don't ask, just do pending work": take the recommended option and report it. Except approvals, classifier blocks, reversing his rulings. | memory `orch-decide-dont-ask` |
| 2026-11-07 09:49 incident | Warn Teja which page to stay off before a bulk status move. | memory `applyyy-bulk-move-warn-teja-first` |
| 2026-11-21 12:37 | "no /clear from now on": brief the next task directly. **Supersedes** the 11-07 clear-per-task rule. | memory `peer-fresh-context-per-task` |
| 2026-11-21 12:47 | "dont be idle, no idle from now on": keep a ready queue; a done peer gets its next brief in the same turn. | memory `orch-no-idle-peers` |
| 2026-11-24 11:10 | "any task or work add it to pending tasks list and things are done by orch agent and peers": a standalone session only files tasks. | memory `standalone-session-only-files-tasks` |
| 2026-11-24 11:31 | "each peer need to 3 tasks by spawning multiple agents": parallel tracks via subagents. Read as 2 per peer since 15:57. | memory `peer-three-parallel-tracks` |
| 2026-11-24 18:42 → 18:53 | Peer count: "drop 2 peers only", then "u have 3 peers". **SUPERSEDED by 2026-12-03 19:33.** | memory `applyyy-two-peers-max` |
| 2026-12-03 19:33 | "using only 2 peers, u can spawn multiple agents on them, sub agents and recon". | `docs/handoff/2026-12-03-1940-peer-rules.md:3` |
| 2026-12-03 19:34 | "wipe dead code and stale handoffs and docs too … make documentation for every feature and new things … fast and efficient but not dumb". | `docs/handoff/2026-12-03-1940-peer-rules.md:4-5` |
| 2026-10-23 | Progress reports lead with a % toward one real end-to-end pipeline, re-derived at ask time with its basis. | `CLAUDE.md` §1 |

## Rules for using this file

- Never reverse a ruling without a fresh one from Teja in the session that acts on it.
- Re-measure counts at ask time; this file avoids live numbers on purpose.
- When code and a ruling disagree, the code is what runs. Report the gap; do not silently fix either.
- Check a constant before changing it, e.g. `git grep -n "MATCH_ADVANCE_FLOOR = " -- supabase`.

## Open questions and conflicts

- **Salary text defaults are unruled.** `_shared/screen/salary-text.ts:13-15`: "INTERIM DEFAULTS (orch
  2026-11-24 19:57, asked of Teja, not yet ruled): a bare 'N Lakhs' reads PER YEAR ... the first ANNUAL one ...
  wins". Needs Teja's yes/no.
- **Next.js and Angular are off "until Teja confirms"** (`skill-profile.ts:111`).
- **Ashby form rendering** (host `jobs.ashbyhq.com` disallows `/api/`): open since 2026-11-10 13:29.
- **Locked-remote rule for pasted foreign jobs** is still listed open in memory `applyyy-work-auth-leaks-2026-11-04`.
- **Repo is public** (`gh repo view --json visibility`, 2026-12-03), while the `apply.yml` header says it "must
  stay private (it holds the resume, CTC and personal answers)". Was that deliberate?
- **Commit cadence:** `CLAUDE.md` §2 still says "One commit per finished task"; the newer 2026-11-09 22:49
  ruling (bundle per 15-30 min) wins per memory, but `CLAUDE.md` is not updated.
- **One email** has no code guard: a new master with another email would be stored silently.
- `degree_mismatch` now has a producer (`degree-gate.ts`, S25); older docs saying "no producer" are stale.

## Related docs

- [AI and LLM](../technical/ai-and-llm.md), [Security model](../technical/security-model.md),
  [Deploy and release](../technical/deploy-and-release.md), [CI and workflows](../ops/ci-and-workflows.md)
- [Vision and why](vision-and-why.md), [User journey](user-journey.md)
- [Gmail vs Zoho decision](../decisions/2026-09-10-gmail-continuous-read-write-vs-zoho.md)
