# Manual apply lane

_Checked against code at `515985a1` (2026-12-03). Code citations are `path:LINE` on that commit._

The Manual apply lane is where a job goes when the bot cannot submit it. Teja sees the job, the reason the bot
stopped, a ready "kit" of answers and the tailored resume, and applies by hand. Every question he answers there is
saved into the answer bank, so the bot can answer it next time.

Teja's ruling, 2026-11-07 22:55: "if something is not able to apply by bots take the kit and push the job into
manual section ... I will answer those questions ... and also add those answers in answer bank ... so the answer
bank grows". Same ruling: the bot never ticks a declaration for him.

---

## 1. What it is

| Part | What it does | Where |
|---|---|---|
| **Manual apply page** | `/manual-apply`: every job waiting on Teja, with its kit, resume and buttons | `apps/web/src/features/manual-apply/ManualApplyPage.tsx` |
| **Bot-can't-apply reason** | One line per card: why the bot stopped, from recorded facts only | `apps/web/src/features/manual-apply/botCantApply.ts:79` |
| **Application kit** | For one job: open the live form, plan every field from our data, render the resume, save one event note. Never fills or submits | `worker/src/apply-kit.ts`, `worker/src/apply-kit-sweep.ts`, `.github/workflows/apply-kit.yml` |
| **Answer bank growth** | An open question on a card has an input; saving writes `answer_bank` as Teja (attested), then asks for a kit rebuild | `apps/web/src/features/settings/answerBankStore.ts:637`, `:707` |
| **dispatch-apply** | Starts `apply-kit.yml` on every approve, and in kit-only mode after every answer save | `supabase/functions/dispatch-apply/handler.ts` ([doc](../../functions/dispatch-apply.md)) |

CLI details for the kit builder: [docs/worker/README.md, apply-kit](../../worker/README.md).

---

## 2. Rulings that shape it

| Date | Ruling | Where it lives |
|---|---|---|
| 2026-10-09 | Eligibility questions may be answered automatically, but ONLY from Teja's own stored answers | `answer_bank.attested_by_human`, `supabase/migrations/20261009160000_answer_bank_attested_by_human.sql:2-12` |
| 2026-10-24 16:20 | "the kits need to generated automatically by system, dynamically not by you" | `worker/src/apply-kit-sweep.ts:1-2`; triggers in `.github/workflows/apply-kit.yml` |
| 2026-11-05 12:04 | "Mark applied" and "Mark failed" on each Manual apply card | `supabase/migrations/20261105121500_human_resolves_approved_from_manual_apply.sql:3-18` |
| 2026-11-05 14:47 | Kits "must run every time a job is in the queue" | `supabase/functions/dispatch-apply/handler.ts:8-12` |
| 2026-11-05 | Each blocking question is answered once and stays visible | `supabase/migrations/20261105230000_unanswered_questions.sql` |
| 2026-11-07 22:55 | Bot can't apply -> Manual lane with the kit; answers grow the bank; the bot never ticks declarations | `worker/src/plan-fill.ts:60-73` |
| 2026-11-07 23:02 | Never list Teja's hand-applying as a task or to-do ("that's not work, never mind those") | standing rule for reports and handoffs |

---

## 3. How it works

### 3.1 Flow

```mermaid
flowchart TD
  A[Teja approves a job] --> B[dispatch-apply]
  B --> K[apply-kit.yml: kit sweep]
  B -->|only if auto_apply_on_approve = true| P[apply.yml: applier drain]
  P -->|submit OK| AP[applied]
  P -->|bot stops| BL[blocked_needs_human + block_reason]
  P -->|run ends: workflow_run| K
  K --> N[application_events note, kind apply_kit]
  BL --> M[Manual apply card]
  N --> M
  M -->|Teja answers a question, Save| AB[answer_bank row, attested_by_human = true]
  AB -->|kit_only: true| B
  M -->|Mark applied / Mark failed| R[applied or failed, human edge]
```

### 3.2 Which rows the page lists

There is no "manual" status. A row is in the lane because of its status and its kit. The page merges two
sources by application id (`apps/web/src/features/manual-apply/manualApplyData.ts`):

1. Rows in a manual-action status: `needs_verification`, `blocked_needs_human`
   (`MANUAL_ACTION_STATUSES`, `apps/web/src/data/humanLanes.ts:445`).
2. Rows with a kit that are still open: `approved`, `applying`, `needs_verification`, `blocked_needs_human`
   (`KIT_OPEN_STATUSES`, `apps/web/src/features/manual-apply/applyKit.ts:242`).

An `approved` row with no kit yet shows as **Kit pending**, never hidden
(`apps/web/src/features/manual-apply/ManualApplyPage.tsx:534`).

### 3.3 The "Bot can't apply" reason

`botCantApplyReasons(row, kit)` (`apps/web/src/features/manual-apply/botCantApply.ts:79`) reads only recorded
facts. A guessed reason would send Teja to fix the wrong thing (repo `CLAUDE.md` §6).

| Source | Reason text |
|---|---|
| Workday job, by URL or `ats_provider` | "Workday needs a candidate account" (`botCantApply.ts:36`) |
| Kit skipped with `robots_refused` | "the site's robots.txt refuses bots" (`:38`) |
| Kit skipped with `no_apply_url` | "the job has no form link" (`:89`) |
| Row parked at `blocked_needs_human` with a known `block_reason` | words from `PARK_WORDS` (`:43`), e.g. `captcha` = "a captcha stops the bot" |
| Kit has open required fields | "N questions need you" (`:97`) |

`PARK_WORDS` is a `Record` over the closed `BlockReason` union, so a new enum value fails `tsc` until it gets
words. Overlaps fold: `login_required` on a Workday job says only the Workday line (`:95`).

### 3.4 The application kit

**What a kit holds** (contract v1, parsed all-or-nothing by `parseApplyKit`,
`apps/web/src/features/manual-apply/applyKit.ts:134`): the form URL, generation time, the resume file in the
private `resumes` bucket, and every form field in form order with label, value or `null`, source, `required`,
input type and options. Sources (`applyKit.ts:22`): `identity`, `tailored`, `answer_bank`, `derived`,
`unanswered`. A kit that does not prove its whole shape shows as "Kit unreadable", never half-shown
(`ManualApplyPage.tsx:539-541`): Teja pastes these answers into a real employer form.

**How it is built** (`worker/src/apply-kit.ts`):
1. The row must be in `KIT_STATUSES` (`approved`, `applying`, `needs_verification`, `blocked_needs_human`,
   `worker/src/apply-kit.ts:39`).
2. Robots gate before the page loads. A definite refusal gets a resume-only kit; the form is never opened
   (`worker/src/apply-kit.ts:290-299`).
3. Open the live form and read the fields.
4. Plan every field with `planFill` (`worker/src/plan-fill.ts`), the SAME planner the bot uses, so the kit shows
   exactly what the bot would type.
5. Render a fresh resume through `renderResumePdf`, the same send gate the applier uses: exactly one page, and
   since `c0fcebe4` (2026-12-02) ATS-readable with no banned text (`worker/src/render-resume-pdf.ts:116-141`).
6. Append ONE `application_events` note with `detail.kind = 'apply_kit'` (`worker/src/apply-kit.ts:412`).

**What it can never do, by construction.** The page port `KitPage` has only `goto`, `extractFields`,
`detectBlocker`, `postingClosed` and `readMenuOptions` (`worker/src/apply-kit.ts:138`). The gateway port
`KitGateway` (`:119`) has no status, claim or release method. A kit cannot submit and cannot move a row.

**Skips and "not a form".** `KitSkip` codes are `robots_refused`, `posting_closed`, `no_apply_url`
(`worker/src/apply-kit.ts:48-53`). `posting_closed` needs the page's own evidence (`:323`). A page with controls
but no email box or no resume upload gets a resume-only kit; the kit, the applier and the rehearsal share one
predicate, `formShapeBlockersFor` (`worker/src/apply-one.ts:566`), returning `no_form_fields`,
`no_email_field` or `no_resume_field`.

**When a kit is due** (`worker/src/apply-kit-sweep.ts:4-16`): the row waits on Teja and has no kit newer than its
last status change, its newest answer-bank edit, or its newest master version (K1). Rows parked because no kit can
be built (`no_apply_url`, `posting_closed`) are never due (W29, `:130-132`).

**Triggers** (kits are made by the system, never a hand-dispatched agent loop, Teja 2026-10-24):

| Trigger | When | Source |
|---|---|---|
| `workflow_run` | after every applier run, any conclusion | `.github/workflows/apply-kit.yml:21-25` |
| `schedule` | daily `0 12 * * *` (17:30 IST), the backstop | `.github/workflows/apply-kit.yml:29` |
| `workflow_dispatch` | `dispatch-apply` on approve or answer save; by hand; or its own re-dispatch | `.github/workflows/apply-kit.yml:32-40`, `:157-175` |

Up to 25 kits per run by default (`APPLY_KIT_SWEEP_CAP`, `worker/src/cli/apply-kit.ts:59-66`). It stops starting
rows after 3000 s (`worker/src/cli/apply-kit.ts:181`). Concurrency group `applyy-apply-kit` keeps one running and
one pending run (`.github/workflows/apply-kit.yml:49-54`). The sweep honours the kill switch
(`worker/src/apply-kit-sweep.ts:206`); a single `--id` run does not (`worker/src/cli/apply-kit.ts:10-11`).

### 3.5 dispatch-apply: approve mode and kit-only mode

| Mode | Request body | Dispatches |
|---|---|---|
| Approve (default) | anything else | `apply-kit.yml` always; `apply.yml` drain only if `system_settings.auto_apply_on_approve` is exactly `true` (`handler.ts:124`) |
| Kit-only | exactly `{"kit_only": true}` (`handler.ts:165-178`) | `apply-kit.yml` only, **never `apply.yml`**; reads no switch and no approved count |

A missing `GITHUB_APPLY_DISPATCH_TOKEN` is a named `503 dispatch_token_missing`, never a silent 200
(`handler.ts:106`, `:148`). Saving an answer must never start a submit, whatever the switch says.

### 3.6 Answering a question on the card

`openQuestions(kit)` (`botCantApply.ts:136`) lists the kit's required, unanswered fields (not the resume upload).
For each, it asks the worker's real planner whether a saved answer would ever be used (`savedAnswerWouldClear`,
`apps/web/src/features/settings/unansweredQuestionsView.ts:100`).

- **Answerable:** the card shows an input. The save key is the planner's own `questionKey(label)`
  (`worker/src/plan-fill.ts:29`), so the answer saved here is the one the next kit fills.
- **Not answerable:** no input. Every checkbox and every never-fill label. An input the bot never reads would be
  a dead control.

Save path (`saveBankAnswer`, `apps/web/src/features/settings/answerBankStore.ts:637`):
1. The browser writes the `answer_bank` row as Teja's own session, with no `x-applyy-agent-key` header.
2. The trigger from `20261009160000_answer_bank_attested_by_human.sql` stamps `attested_by_human = true` and
   overwrites whatever the client sent (`:12`).
3. `requestKitRebuild` (`answerBankStore.ts:707`) calls `dispatch-apply` with `{ kit_only: true }`. It never
   throws and never fails the save.
4. The card says which happened (`botCantApply.ts:169-173`): rebuild started; saved but rebuild not started (the
   next scheduled kit run fills it); or saved in this browser only (the bot never reads a local-only save).

The Answer bank page uses the same save. Its "Unanswered questions" section reads `unanswered_questions`, written
by the worker through `record_unanswered_questions()` (`worker/src/supabase-gateway.ts:238`) whenever `planFill`
refuses a required field.

### 3.7 Declarations: why the bot never ticks them

`worker/src/plan-fill.ts` refuses these even when a bank row exists:

| List | Examples | Behaviour |
|---|---|---|
| `NEVER_FRAGMENTS` (`:42`) | birth / age, criminal, security clearance, background check, pay history | never automatic |
| `NEVER_TOKENS` (`:58`) | `dob`, `sex` (whole word only) | never automatic |
| `DECLARATION_TOKENS` (`:73`) | `agree`, `confirm`, and other signing verbs (Teja 2026-11-07: "the bot never ticks a declaration", `:60`) | never automatic |
| checkbox controls (`:525`) | any `kind === 'checkbox'` | never filled |
| EEO, eligibility, opinion (`:127`, `:145`, gated at `:536`) | gender, race, veteran; sponsorship; relocation, on-site | filled ONLY from an attested row |

"I understand this is an in-person role" is deliberately NOT a declaration: Teja ruled (2026-10-24) it is answered
from his attested row (`worker/src/plan-fill.ts:68-70`).

### 3.8 Closing a row from the card

Each card has **Mark applied** and **Mark failed**. They call `advance_application_status()` as `human`. Migration
`20261105121500_human_resolves_approved_from_manual_apply.sql` added the human-only edges `approved -> applied` and
`approved -> failed`; `blocked_needs_human` and `needs_verification` already had them
(`20260909234900_status_transition_guard.sql`). The row's `updated_at`, kept exactly as read, guards against a stale
click (`apps/web/src/features/manual-apply/manualApplyData.ts:40`).

Race safety: the worker moves `approved -> applying` only right before the click. If Teja moves first, the worker's
later move has no edge and is refused before any submit.

The page also has a **Left your queue** section (`LeftQueueSection.tsx`, `leftQueue.ts`): approved jobs that moved
elsewhere, who moved them, why, and a Re-open.

---

## 4. Rules and guardrails

- **A kit never submits and never moves a row.** Enforced by the narrow `KitPage` and `KitGateway` ports.
- **The kit and the bot use one planner** (`planFill`). A fork would let them disagree.
- **No guessed reasons.** The card's reason comes only from recorded facts.
- **No dead inputs.** A question gets an input only if the planner would use the saved answer.
- **Attestation is server-side.** Only a browser save as Teja stamps `attested_by_human`. Never route around it.
- **Kit-only never submits.**
- **Kits are automatic**: state change plus a scheduled sweep, never a per-row agent loop (Teja, 2026-10-24).
- **No native browser dialogs.** Confirmations use `apps/web/src/app/InlineConfirm.tsx`.
- **Teja's hand-applying is not a task** (Teja, 2026-11-07 23:02).

---

## 5. Edge cases and failure modes

| Case | What happens | Code |
|---|---|---|
| Kit row in wrong status or missing | Kit build throws | `worker/src/apply-kit.ts:270-276` |
| No master profile | Kit build throws | `worker/src/apply-kit.ts:282` |
| No `apply_url` | Typed skip `no_apply_url`; never due again; card says "the job has no form link" | `worker/src/apply-kit.ts:460`; `apply-kit-sweep.ts:130`; `botCantApply.ts:89` |
| Malformed kit note | All-or-nothing parse fails; card shows "Kit unreadable", never a partial form | `applyKit.ts:134`; `ManualApplyPage.tsx:539-541` |
| Unreadable kit-inputs timestamp | Throws the whole sweep | `worker/src/apply-kit-sweep.ts:226` |
| Page is not a form | Resume-only kit; only the page's own evidence makes `posting_closed` | `worker/src/apply-kit.ts:310-323` |
| robots.txt definite refusal | Resume-only kit, form never opened | `worker/src/apply-kit.ts:290-299` |
| robots.txt timeout / 5xx / `wait` | Plain error: row stays due, run red, retried next sweep | `worker/src/apply-kit.ts:299` |
| Form page 4xx/5xx | Not specifically handled: ends as a resume-only kit or a per-row failure | checked `worker/src/apply-kit.ts:302-323` |
| Run timeout | Stops starting rows after 3000 s; a per-row failure does not stop other rows | `worker/src/cli/apply-kit.ts:181`; `worker/src/apply-kit-sweep.ts:252-298` |
| Resume fails the send gate | Render throws; that row's kit fails, other rows still run | `worker/src/render-resume-pdf.ts:124-141`; `worker/src/apply-kit-sweep.ts:268-298` |
| Kit-rebuild request fails (network, signed-out tab) | Answer still saved; card says the scheduled run will fill it | `answerBankStore.ts:707-718`; `botCantApply.ts:171` |
| Answer bank read failed earlier | Every write refused while the read error stands | `ManualApplyPage.tsx:358`; `answerBankStore.ts:646` (`blockedWrite`, `:510`) |
| Burst of approves or saves (duplicate request) | Coalesced by the concurrency group (one running, one pending) | `.github/workflows/apply-kit.yml:49-54` |
| Stale Mark applied / Mark failed click | Refused by the `updated_at` guard | `manualApplyData.ts:40` |
| Teja marks applied while the bot holds the claim | The bot's `approved -> applying` has no edge; refused before any click | `20261105121500_human_resolves_approved_from_manual_apply.sql` |

## 6. How to check it live

```bash
gh run list --workflow=apply-kit.yml --limit 10      # kit sweeps: when, and green or red
```

```sql
-- Rows waiting on Teja
select status, block_reason, count(*) from applications
where status in ('approved','applying','needs_verification','blocked_needs_human') group by 1, 2;
-- Newest kits and kit skips
select application_id, detail->>'kind' as kind, created_at from application_events
where detail->>'kind' in ('apply_kit','apply_kit_skipped') order by created_at desc limit 20;
-- Questions blocking the most applications
select * from unanswered_questions limit 20;
-- Machine-written answers fill nothing until Teja re-saves them
select count(*) filter (where attested_by_human) as attested, count(*) filter (where not attested_by_human) as not_attested from answer_bank;
```

## 7. Known gaps and open questions

- **Unattested answers fill nothing.** `planFill` treats a row a machine wrote as no row
  (`worker/src/plan-fill.ts:16`). CLI-inserted answers leave their questions open until Teja re-saves them.
- **Attestation gap:** any holder of Teja's JWT who omits the agent-key header is treated as human (repo
  `CLAUDE.md` §7).
- **No automatic "route to manual" for good rows.** A row reaches the lane only when the bot parks it, a kit is
  written, or it is approved.

## 8. Related docs

- [Auto-apply](auto-apply.md)
- [Worker CLIs](../../worker/README.md)
- [dispatch-apply](../../functions/dispatch-apply.md)
- [Answer bank and settings](answer-bank-and-settings.md)
- [Edge functions](../../functions/README.md)
