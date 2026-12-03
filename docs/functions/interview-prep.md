# `interview-prep` edge function

_Written 2026-12-03 against origin/main `515985a1`. Code wins over this page._

## What it does

A daily batch agent. For each application at `interview` that has no prep pack yet, it asks Gemini for a prep pack
(company overview, likely questions, points to stress, questions to ask) and inserts it into
`interview_prep_packs`. It never changes an application's status.

**Not grounded.** The prompt gets only the company, the job title and the job description (`prompt.ts:7-17`). It never
sees the master profile or the resume, and has no anti-fabrication rule. Yet the schema asks for "key experience
highlights the candidate should emphasize" (`prompt.ts:90`), so those highlights are the model's guess, not Teja's
facts. Read them that way.

## Where the code lives

| What | Where (snapshot `515985a1`) |
|---|---|
| HTTP entry | `supabase/functions/interview-prep/index.ts:78` |
| Queue read (`status = 'interview'`) | `supabase/functions/interview-prep/index.ts:159-167` |
| Existence check (idempotency) | `supabase/functions/interview-prep/index.ts:197-218` |
| Gemini call | `supabase/functions/interview-prep/index.ts:238` |
| Prompt and schema | `supabase/functions/_shared/interview-prep/prompt.ts:21`, schema `:49-108` |
| Reply parser | `supabase/functions/interview-prep/parse-pack.ts:39-76` |
| Insert | `supabase/functions/interview-prep/index.ts:265-284` |
| Web reader | `apps/web/src/features/pipeline/InterviewPrepPanel.tsx:115` |

Request: `POST /functions/v1/interview-prep`, the caller's JWT, `?limit` default 5, max 10 (`index.ts:40-43`).
Caller: `.github/workflows/satellites.yml` (daily, `?limit=5`; scheduled runs only when repo variable
`APPLYY_SATELLITES_LIVE` is `true`). `?force` no longer bypasses the kill switch (`index.ts:133-135`).

## DB

- **Reads:** `applications` + `jobs`, `interview_prep_packs` (existence), `system_settings`.
- **Writes:** `interview_prep_packs` insert (table: `20260918213000_phase3_tables_and_gap_fixes.sql:149`, RLS:
  `20261004200000_fix_phase3_regressions.sql:406`); `agent_runs` (agent `interview_prep`).
- **No status edges, no RPC.**

## Config (names only)

Env: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APPLYY_APP_USER_EMAIL`, `APPLYY_APP_USER_PASSWORD`, `APPLYY_AGENT_KEY`,
`GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`, `GEMINI_API_KEY_<n>`. `system_settings.system_enabled`. Repo variable
`APPLYY_SATELLITES_LIVE`. Model selection and the S30 fallback: [../technical/ai-and-llm.md](../technical/ai-and-llm.md).

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| Kill switch unreadable / off | 503 `kill_switch_read_failed` / 200 `halted_by_kill_switch` | `index.ts:142`, `:149` |
| Existence check fails | Row skipped (not treated as "no pack"), warning, retried next run | `index.ts:210-215` |
| Gemini 403/429/5xx or transport throw | Nothing stored, warning, retried next run | `index.ts:240-245`, `:255-260` |
| Off-schema reply (blank overview, empty list) | Nothing stored, warning; no fallback template | `index.ts:247-253`, `parse-pack.ts:39-76` |
| Insert fails | Logged, row counted as failed | `index.ts:287-289` |
| Two runs at once on the same row | Not handled in code: no unique constraint on `interview_prep_packs.application_id` (only a plain index, `20261004200000_fix_phase3_regressions.sql:436`). The workflow's fixed concurrency group `applyy-satellites` queues overlapping runs (`satellites.yml:31-33`); a manual call outside it could insert a second pack | `index.ts:197-207` |

## How to check it live

```sql
select a.id, a.status, p.created_at from applications a left join interview_prep_packs p on p.application_id = a.id where a.status = 'interview';
select application_id, count(*) from interview_prep_packs group by 1 having count(*) > 1;  -- duplicates
select started_at, status, rows_in, rows_out, error_count from agent_runs where agent = 'interview_prep' order by started_at desc limit 5;
```
