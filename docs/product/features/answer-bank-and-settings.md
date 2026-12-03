# Answer bank and Settings

_Written 2026-12-03 against `origin/main` `515985a1`. Every `path:LINE` below was read at that commit. Code lives
in `apps/web/src/features/settings/` unless a path says otherwise._

## What it is

The Settings area is the six Configuration pages where Teja tells the system **who he is, what he wants, and what
he allows**. Agents read these settings; only Teja's browser writes them.

| Route (`apps/web/src/App.tsx`) | Page file | Controls | Writes |
|---|---|---|---|
| `/search-preferences` (`:140`) | `SearchPreferencesPage.tsx` | What to look for, and the pipeline controls (kill switch, daily cap, apply-on-approve) | `search_preferences`, `system_settings` |
| `/master-profile` (`:141`) | `MasterProfilePage.tsx` | The master resume as structured JSON | `master_profiles` (insert-only versions) |
| `/answer-bank` (`:142`) | `AnswerBankPage.tsx` | Answers to application-form questions | `answer_bank` |
| `/filters` (`:143`) | `FiltersPage.tsx` | The code-only filter cascade | `filter_rules` |
| `/watchlist` (`:144`) | `WatchlistPage.tsx` | Which ATS boards the scouts poll | `company_watchlist` |
| `/blocklist` (`:145`) | `BlocklistPage.tsx` | Companies never to apply to | `company_blocklist` |

The rail lists them under "Configuration" (`apps/web/src/app/routes.ts:97-131`).

## Why it exists

The last step of the pipeline is a bot filling a real form in Teja's name. A bot that guesses can lie. So **the
system never invents an answer**: a required question with no stored answer parks the row at
`blocked_needs_human`. The answer bank is where stored answers live, and the database, not the browser, decides
whether a human wrote each one.

The other pages exist to cut cost and noise: cheap code filters run before any Gemini call, and the watchlist
decides which boards are polled at all.

## Rulings that shape this area

| Date | Ruling (Teja) | Code |
|---|---|---|
| 2026-10-09 | Eligibility answers fill automatically only from answers he saved himself. | `answer_bank.attested_by_human` + trigger, `20261009160000_answer_bank_attested_by_human.sql` |
| 2026-10-09 | The located-in-country and employment-restrictions questions carry a suggested default, "offered as a suggestion only" (values in code, not repeated here). | `answerBankStore.ts:185-186`, `:207-208` |
| 2026-11-01, confirmed 2026-11-04 | "a hard requirement above 1 year drops the job" (experience ceiling). | `filtersStore.ts:22`, `EARLY_CAREER_MAX_YEARS = 1` `:26` |
| 2026-11-01 | SmartRecruiters off (robots ruling); removed from the add list 2026-11-06. | `companyCatalog.ts:63-64`, `:78-79` |
| 2026-11-04 | Remote policy: a remote job locked to another country drops (`unlocked_or_authorized`). | `SearchPreferencesPage.tsx:104-105`; `20261104193000_remote_location_policy_and_experience_ceiling.sql:52` |
| 2026-11-01 / 2026-11-04 19:06 | No native browser dialogs; deletes confirm inline. | `AnswerBankPage.tsx:38-39`; `EligibilityAnswers.tsx:225-227` |
| 2026-11-05 | Auto-apply ships off and locked; "Teja turns it on only after one proven live submit". | `SearchPreferencesPage.tsx:139-140`, `:965-966` |
| 2026-11-05 22:55 IST | Each blocking required question is answered once, on the Answer bank page. | `UnansweredQuestions.tsx:2` |
| 2026-11-10 11:31 IST | Remove the per-company weekly cap; job age: "dont ever skip even though they are 1 mon 2 mont old". | `filtersStore.ts:28-33`; `20261110120000_retire_job_age_and_company_cap.sql` |
| 2026-11-21 15:34 | Master and resume edits land server-side, even with the tab closed (S9i). | `masterAdd.ts:1-2`, `masterStore.ts:1-2` |
| 2026-11-23 | Spoken-languages gate. | `SearchPreferencesPage.tsx:96`; `20261123210000_search_preferences_spoken_languages.sql` |
| 2026-11-23 22:51 (S25) | "Master's/PhD required" drops as `degree_mismatch`; "preferred" keeps. | screener: `supabase/functions/_shared/screen/degree-gate.ts:1-4` |
| 2026-11-24 19:06 (S20) | Salary band read per YEAR from `search_preferences.min_salary` / `max_salary` / `salary_currency`; out of band drops; no salary stated passes. | screener: `supabase/functions/_shared/screen/salary-screen.ts:3-13` |
| S18 | Postings closed to the user's graduation year drop (`grad_year_mismatch`), read from `search_preferences.graduation_year`. | `20261123220000_search_preferences_graduation_year.sql:22-26` |

S18, S20 and S25 are screener work on `main` (`515985a1`); the function deploys are pending as of 2026-12-03.

## How it works

### 1. Answer bank (`/answer-bank`)

The page hosts three parts (`AnswerBankPage.tsx:1-28`):
- the bank table, where custom questions are added with `AddQuestionModal.tsx` and deleted with an inline confirm;
- **Eligibility answers** (`EligibilityAnswers.tsx`): location, employment restrictions, primary language, open-source links, and EEO;
- **Unanswered questions** (`UnansweredQuestions.tsx`): one card per required question the worker refused.

**The one save path** is `saveBankAnswer` in `answerBankStore.ts`:
- It upserts `answer_bank` on `user_id,question_key` (`:679-681`; constraint `answer_bank_user_question_key`, `20260909234800_supporting_tables.sql:405`).
- The payload **never** sends `attested_by_human` (`:669-677`).
- After a remote save lands, it calls `dispatch-apply` with `{kit_only: true}`, which rebuilds apply kits only and never runs the applier (`:700-713`).
- Delete removes by `question_key`, with RLS scoping it to the user (`:734-737`). Only custom questions can be deleted (`AnswerBankPage.tsx:658`).

**Who wrote this answer.** The `BEFORE INSERT OR UPDATE` trigger `stamp_answer_attestation` overwrites the
client's value (`20261009160000_answer_bank_attested_by_human.sql:55-74`):

```
attested_by_human = (agent_key_state() = 'missing'  -- no x-applyy-agent-key header
                     AND JWT role = 'authenticated') -- a signed-in user
```

A worker or edge function (which sends the key), the SQL editor, the MCP and the CLI all write `false`. The
stamp is recomputed on every write. The web reads only a literal `true` as attested; its states are
`attested | unattested | unsaved` (`answerBankStore.ts:362-370`). Labels: "Saved by you" / "Needs your save"
(`EligibilityAnswers.tsx:68-70`).

**Eligibility keys are a verbatim contract with the worker** (`answerBankStore.ts:166-172`; `ELIGIBILITY_KEYS`
`:266`, `EEO_QUESTIONS` `:318`). Suggestions only prefill a draft; only a Save click writes
(`EligibilityAnswers.tsx:9-12`). Suggestions read the master read-only (`:131-135`).

**Unanswered questions** reads `unanswered_questions` and `applications` (`UnansweredQuestions.tsx:243`, `:254`)
and never writes `unanswered_questions` (`:7`). Save is offered only when the worker's real `planFill`
(imported from `worker/src/plan-fill.ts`) would use the answer. Any other card is listed as "Needs a planner rule"
(`unansweredQuestionsView.ts:23`, `:94-108`; `UnansweredQuestions.tsx:6-9`).

### 2. Search preferences (`/search-preferences`)

- **Reads:** `system_settings` (only `system_enabled`, `max_applications_per_day`, `auto_apply_on_approve`; `:159-163`) and `search_preferences` (`:192-195`).
- **Writes:** upserts of both tables on `user_id` (`:404-406`, `:429-437`).
- **Kill switch:** starts false, like the column default (`:132-134`).
- **Daily cap:** defaults to 35. "No daily limit" saves `NULL` (`:135-138`, `:947-963`).
- **Apply automatically when I approve:** starts off and locked (`:139-140`, `:969-975`). The column comes from `20261105140000_auto_apply_on_approve.sql:22`.
- **Remote policy:** a closed select of `unlocked_or_authorized` (default) or `any`. A loaded value is accepted only if it is one of those two literals (`:686-704`, `:226`).
- **Work-auth countries, spoken languages:** an empty box saves `null`, which turns the gate off (`:92-99`, `:363-368`). The spoken-languages control stays locked until a read proves the column exists (`:100-103`, `:653-655`). The list Teja ruled on 2026-11-23 is not hard-coded in the web; the live row holds it.
- **Salary:** Min / Max / Currency, with currency defaulting to INR (`:129`, `:764-797`). The screener reads these as the per-year band (`salary-screen.ts:13`).
- **Graduation year:** not editable in the web (no `graduation_year` in `apps/web/src`). It is seeded from the master's latest education end year (`20261123220000…sql:25-26`).
- **Remote feeds:** the page opens the DiscoveryModal note "scouted daily at 07:00 IST"; there is no on-demand remote scan (`:1012-1013`, `:1030-1031`).

### 3. Filters (`/filters`)

- A live editor for `filter_rules`: read at `:235-236`, upsert on `user_id,rule_type` at `:338-339`. localStorage holds a cache (`filtersStore.ts:155-185`).
- Rules: experience ceiling, title blocklist, location allowlist, employment type, already applied, company blocklist, degree mismatch. The "Early Career SDE" preset is at `FiltersPage.tsx:214-226`.
- The retired types `staleness` and `per_company_weekly_cap` are kept out of load, save and render (`filtersStore.ts:33-39`; `FiltersPage.tsx:117-120`).
- The experience ceiling is enforced (no "Not enforced" note, `FiltersPage.tsx:61-64`). `degree_mismatch` still shows "Not enforced" (`:109-110`); see Known gaps.

### 4. Master profile (`/master-profile`)

- **What it is:** the resume as structured JSON. Each change inserts version N+1; old versions never change (`MasterProfilePage.tsx:1-10`).
- **Ways in:** a PDF upload parsed **in the browser** and never uploaded (`apps/web/src/features/profile/pdfExtractor.ts:7-9`), a JSON paste, or the "+ Add" builder (`:320`).
- **Upload review:** `MasterUploadReview.tsx` shows the diff, and Accept needs every risky row acknowledged.
- **Store:** `supabase/functions/_shared/resume-edit/master-store.ts`, latest read at `:263-268` and insert at `:331-335`, re-exported by `masterStore.ts:5`.

### 5. Watchlist and Blocklist

- **Watchlist (`company_watchlist`):**
  - Rows are read by company name, inserted (manual or suggestion), toggled and deleted (`WatchlistPage.tsx:110-113`, `:157-163`, `:218-224`, `:253-256`, `:268-271`).
  - Providers: `greenhouse`, `lever`, `ashby`, `workday`, `icims` (`companyCatalog.ts:65-82`). SmartRecruiters is excluded by the robots ruling; workable is excluded because its adapter is not registered (`:60`).
  - "Scan Watchlist Boards Now" calls `scout-ats` (`apps/web/src/data/discoveryService.ts:262`).
- **Blocklist (`company_blocklist`):** read newest first, insert, delete by id (`BlocklistPage.tsx:47-50`, `:84-91`, `:117-120`).

## Edge cases and failure modes

| Case | What happens | Code |
|---|---|---|
| Answer bank read fails | Every write is blocked, local included | `answerBankStore.ts:501`, `:510`, `:646`, `:725`; `storeReadErrorBlocksSave.test.ts` |
| Filters read fails | Saves blocked | `storeReadErrorBlocksSave.test.ts` |
| `system_settings` read fails | Its controls stay locked; the search half still saves | `SearchPreferencesPage.tsx:141-144`, `:415-424` |
| `search_preferences` read fails | Save blocked | `SearchPreferencesPage.tsx:206-207` |
| `spoken_languages` column missing (PGRST204 risk) | Control stays locked | `SearchPreferencesPage.tsx:100-103` |
| Unknown `remote_location_policy` value loaded | Not accepted; the default stays | `SearchPreferencesPage.tsx:226` |
| A machine writes an answer row | Trigger stamps `attested_by_human = false`; the worker will not use it | `20261009160000…sql:66-70` |
| Attested flag is `null`, missing or `"true"` | Read as not attested | `answerBankStore.ts:364-370` |
| Kit rebuild dispatch fails after a save | Result `failed`; the saved answer stands | `answerBankStore.ts:698`, `:713` |
| Delete a custom question, double click | Inline confirm runs the delete at most once | `AnswerBankPage.tsx:677-723`; `apps/web/src/app/InlineConfirm.tsx:14-15` |
| Duplicate watchlist board (23505) | "Board token … is already registered under …" | `WatchlistPage.tsx:167`, `:227-228` |
| Duplicate blocklist company (23505) | "… is already on your blocklist." | `BlocklistPage.tsx:94-95` |
| Watchlist Remove / Blocklist Unblock | Deletes at once, **no confirm** (audit C4) | `WatchlistPage.tsx:480-486`; `BlocklistPage.tsx:245-251` |
| Watchlist scan returns an empty 2xx body | A message, not a throw | `watchlistScanEmptyBody.test.ts` |
| No Supabase client | Each page shows it and writes nothing | `WatchlistPage.tsx:135`; `BlocklistPage.tsx:73` |
| Unchanged master re-upload (23505) | Shown as "already stored", not as an error | `MasterUploadReview.tsx:1-46`; `masterStore.test.ts` |
| Non-numeric salary | Prevented by `type="number"` inputs; an empty box saves `null` | `SearchPreferencesPage.tsx:359-360`, `:771-772` |

## How to check it live

- `select attested_by_human, count(*) from answer_bank group by 1`
- `select reason, count(*) from unanswered_questions group by 1`
- `select work_authorized_countries, remote_location_policy, spoken_languages, min_salary, max_salary, salary_currency, graduation_year from search_preferences`
- `select system_enabled, max_applications_per_day, auto_apply_on_approve from system_settings`
- Web tests: `cd apps/web && node --test "test/answerBank*.test.ts" "test/eligibilityAnswers.test.ts" "test/searchPreferences*.test.ts" "test/filters*.test.ts" "test/master*.test.ts"`

## Known gaps

- **`degree_mismatch` "Not enforced" note** (`FiltersPage.tsx:109-110`). Since `515985a1` the screener's degree
  gate drops on its own, with no user input (`degree-gate.ts`). The note describes only the `filter_rules` rule and
  now reads as if no degree screening exists.
- **Salary labels name no period.** "Min Salary (Floor)" / "Max Salary (Ceiling)" (`SearchPreferencesPage.tsx:770-790`).
  The screener reads them as per year (`salary-screen.ts:13`).
- **Graduation year has no web control.** It can be changed only in the database.
- **JWT without the key reads as human** (repo `CLAUDE.md` §7).
- **Stale comment:** `AnswerBankPage.tsx:659` cites `answerBankDeleteConfirm.test.ts`, which does not exist. The
  coverage is in `inlineConfirm.test.ts`.

## Related docs

[Web app](../../features/web-app.md) · [Screening](screening.md) · [Job discovery](job-discovery.md) ·
[Manual apply lane](manual-apply-lane.md) · [Auto apply](auto-apply.md) · [Theming](../../ui/theming-convention.md)
