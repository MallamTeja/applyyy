# `cover-letter` edge function

_Written 2026-12-03 against origin/main `515985a1`. Code wins over this page._

## What it does

A daily batch agent. It drafts a cover letter for rows that have a tailored resume but no letter yet, and stores it
in `applications.cover_letter`. The letter may mention only facts from the pinned master profile or the tailored
resume. It never changes an application's status.

## Where the code lives

| What | Where (snapshot `515985a1`) |
|---|---|
| HTTP entry | `supabase/functions/cover-letter/index.ts:66` |
| Batch loop | `supabase/functions/cover-letter/run.ts:107-219` |
| Statuses it serves (`COVER_LETTER_STATUSES`) | `supabase/functions/cover-letter/run.ts:32` |
| Prompt and response schema | `supabase/functions/cover-letter/cover-letter-prompt.ts:70`, schema `:195-210` |
| Grounding rule in the prompt | `supabase/functions/cover-letter/cover-letter-prompt.ts:97-99` |
| Reply parser (`MIN_LETTER_WORDS`) | `supabase/functions/cover-letter/parse-letter.ts:14-43` |
| Master pin resolution | `supabase/functions/_shared/audit/pinned-master.ts` (used at `run.ts:150`, `:165`) |

Request: `POST /functions/v1/cover-letter`, empty body, the caller's JWT. `?limit` default 10, max 25
(`index.ts:33-35`).

Caller: `.github/workflows/satellites.yml` (daily cron, `?limit=5`; scheduled runs only when the repo variable
`APPLYY_SATELLITES_LIVE` is `true`). The web only reads the letter (`apps/web/src/features/approval/queuePrefetch.ts:65`).
The header comment at `index.ts:14-15` ("Nothing invokes this function today") is stale.

## How it works

1. Reads `applications` + `jobs` at `tailored`, `audit_clean` or `audit_flagged` with a `tailored_profile` and no
   letter (`run.ts:121-140`). `awaiting_approval` is excluded (2026-10-08, `run.ts:29-31`) so a letter cannot land
   while Teja reviews the row.
2. Resolves the master the resume was tailored against. Anything but `pinned` skips the row with no Gemini call.
3. Calls Gemini with the fenced prompt. The job description is inside `<untrusted_job_description>`
   (`cover-letter-prompt.ts:112`).
4. Accepts only a JSON object with a string `coverLetter` of at least 50 words.
5. Writes `cover_letter` and `cover_letter_generated_at` together, guarded (`run.ts:193-203`).

The tailor clears the letter when it re-tailors a row (`_shared/tailor/persist.ts:134`), so a letter never
describes an older resume.

## DB

- **Reads:** `applications` + `jobs`, `master_profiles` (at the pin), `system_settings` (kill switch).
- **Writes:** `applications.cover_letter`, `applications.cover_letter_generated_at`, `agent_runs` (agent
  `cover_letter`, `index.ts:96`). Columns, CHECK and agent enum value: `20261004210000_agent_names_and_cover_letter.sql`.
- **No status edges, no RPC.** The client type has no `rpc` (`run.ts:5-9`).

## Config (names only)

Env: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APPLYY_APP_USER_EMAIL`, `APPLYY_APP_USER_PASSWORD`, `APPLYY_AGENT_KEY`,
`GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`, `GEMINI_API_KEY_<n>`. Repo variable `APPLYY_SATELLITES_LIVE`.
`system_settings.system_enabled`.

Gemini: `generateGeminiContent` with no model option, so `GEMINI_MODEL` and the S30 fallback apply as for every
caller. See [../technical/ai-and-llm.md](../technical/ai-and-llm.md).

## Teja rulings

- "automate, don't hand-dispatch" (2026-10-24): per-row work runs on a schedule (`.github/workflows/satellites.yml:4-6`).

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| Master pin missing or invalid | Row skipped, `master_pin_<kind>`, no Gemini spend; stays queued | `run.ts:168-173` |
| Malformed stored resume | Prompt build throws; caught per row | `run.ts:175`, `:211` |
| Gemini 403/429/5xx or transport failure | Nothing stored, `gemini_call_failed: <reason>`; retried next run | `run.ts:181-184` |
| Off-schema or short reply (< 50 words) | Nothing stored, `reply_not_a_cover_letter`; retried | `run.ts:188-191`, `parse-letter.ts:14` |
| Two runs write the same row | Write is guarded by `cover_letter is null`; the second write matches nothing | `run.ts:200` |
| Row moved to `awaiting_approval` mid-run | Write guarded by the status list; no write | `run.ts:203` |
| Kill switch off | Run skipped | `index.ts:118` |

## How to check it live

```sql
select status, count(*) filter (where cover_letter is not null) as with_letter, count(*) from applications
  where tailored_profile is not null group by 1;
select started_at, status, rows_in, rows_out, error_count from agent_runs where agent = 'cover_letter' order by started_at desc limit 10;
```

```bash
gh run list --workflow=satellites.yml --limit 5
gh variable list | grep APPLYY_SATELLITES_LIVE
```
