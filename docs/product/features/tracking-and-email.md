# Tracking and email: what happens after you apply

_Checked against code at 515985a1 (2026-12-03). Live: `email-tracker-intake` deployed 2026-11-23 14:48Z,
`gmail-sync` 2026-11-05 17:33Z (re-check with the Supabase MCP `list_edge_functions`, by `updated_at`)._

## What it is

After an application is sent, the employer answers by email. This feature reads those emails and uses
them to keep each application's status true, without Teja copying anything by hand.

| Part | Where it runs | Job | Reference |
|---|---|---|---|
| Gmail tracker script | Google Apps Script, inside Teja's Gmail | Finds job mail and posts it to Supabase. Does no thinking. | `supabase/functions/_shared/apps-script/email-tracker.gs` |
| `email-tracker-intake` | Supabase edge function | Classifies, matches, stores, and moves status when it is safe. | [docs/functions/email-tracker-intake.md](../../functions/email-tracker-intake.md) |
| `gmail-sync` | Supabase edge function | Lets the web app ask for a sync now without exposing the script's secret. | [docs/functions/gmail-sync.md](../../functions/gmail-sync.md) |
| Emails page (`/emails`) | `apps/web` | Shows captured job mail with its class, filters, a read mark, and "Add to Applied". | `apps/web/src/features/emails/EmailMonitoringPage.tsx` |

The watched mailbox is the single portal email, the same address as the app login (secret `APPLYY_APP_USER_EMAIL`;
Teja ruled one email everywhere on 2026-10-24 13:08 IST). The intake compares `To` against it in
`supabase/functions/email-tracker-intake/decide.ts:911` (owner read at `index.ts:113`).

Example: Greenhouse sends "Thank you for applying to Acme". The script posts it to the intake. The intake
reads it as `application_received`, finds Teja's one `applying` row at Acme, checks that Gmail verified
the sender, and moves the row `applying -> applied`. A week later Acme sends an interview invite. The
intake reads it as `interview_invite` and moves the row to `interview`.

## Why it exists

The worker submits forms, but a submit does not prove the employer got it. Rows the worker cannot prove
end at `applying`, and a sweep later moves them to `needs_verification`, which only a human can clear.
After that, every outcome (assessment, interview, rejection, offer) arrives only by email. Without the
tracker the pipeline board would stop at "applied" and slowly become false.

## Rulings that shape it

| Date | Ruling |
|---|---|
| 2026-09-09 | The tracker mailbox is Teja's personal Gmail, not his college Workspace account. See `docs/setup/gmail-tracker-apps-script.md`. |
| 2026-09-10 | Apps Script, not the Gmail API, IMAP or Zoho: no refresh token to expire, no restricted-scope review. `docs/decisions/2026-09-10-gmail-continuous-read-write-vs-zoho.md`. |
| 2026-10-09 23:24 IST | Teja: a verified Greenhouse receipt may mark an application `applied` with no human check (`supabase/migrations/20261009235000_tracker_confirms_applied.sql`). |
| 2026-10-23 10:44 IST | Teja narrowed it: a receipt confirms `applying -> applied` only. `needs_verification` stays human-only, because greenhouse.io signs real receipts for all its tenants. |
| 2026-10-23 | Teja: hourly background run plus on-demand sync from the dashboard, at most once a minute. The secret left the browser. |
| 2026-10-23 | Teja: a receipt moves nothing by class alone. "We received your application" on an `applied` row is an event, not evidence of screening. |
| 2026-11-04 20:35 IST | Teja: "Keep subjects from ATS senders", even on a blanked row (`supabase/functions/email-tracker-intake/decide.ts:560`). |
| 2026-11-05 12:31 IST | Teja: capture all job mail, alerts included, as `job_alert`; "Inbox + one-click add" on the Emails page. |

## How it works

```mermaid
flowchart TD
  G[Teja's Gmail] -->|hourly trigger or on-demand| S[Apps Script email-tracker.gs]
  W[Emails page] -->|POST + user JWT| GS[gmail-sync]
  GS -->|POST + sync secret in body| S
  S -->|POST batch + intake secret header| I[email-tracker-intake]
  I --> C[classify: parser.ts + classifier.ts + decide.ts]
  C --> M[match to one application or none]
  M --> E[(email_events upsert, dedup)]
  E --> R[receipt confirm: applying to applied]
  E --> P[replay sweep: owed outcome moves]
  R --> A[advance_application_status]
  P --> A
  I --> AR[(agent_runs: agent = tracker)]
  E --> W
```

### 1. The Apps Script (a dumb pipe)

File: `supabase/functions/_shared/apps-script/email-tracker.gs`. The repo copy is the source of truth;
the editor copy is a deployment of it. Ship it with `scripts/push-apps-script.sh <sha> "<why>" [--dry-run]`,
which builds from `git show <sha>:...` and updates the one existing deployment, so the Web App URL never
changes.

- `applyyIngest` (`email-tracker.gs:215`) runs the Gmail searches, posts messages in chunks to the
  intake, and labels each sent thread `applyy-ingested` (`:62`). A label, not `is:unread`: read state
  belongs to Teja.
- Search window `newer_than:2d` (`:70`), wider than the hourly interval, so an outage loses nothing.
  Two searches (`applyySearchQueries_`, `:147`): lifecycle mail (keywords plus ATS sender domains), then
  job boards and alerts. Social and Forums tabs are excluded (`:139`). At most 200 threads per run (`:180`).
- Each message carries headers, Gmail labels, the topmost `Authentication-Results` header, and the plain
  body cut to 4096 characters (field `snippet`, `:176`).
- No mail found: it still posts an empty batch. That is the heartbeat.
- `applyyInstallTrigger` (`:588`) installs one hourly trigger (`:601`) and removes duplicates.
- `doPost` (`:677`) serves the on-demand sync, checks `APPLYY_SYNC_SECRET`, and enforces a 60-second
  cooldown (`:756`). `doGet` (`:669`) refuses, because a secret in a URL ends up in logs.
- Script properties (names only): `APPLYY_INTAKE_URL`, `APPLYY_INTAKE_SECRET`, `APPLYY_SYNC_SECRET`,
  `APPLYY_LAST_ONDEMAND_RUN` (`:278`, `:280`, `:719`, `:749`).

### 2. The intake

See [docs/functions/email-tracker-intake.md](../../functions/email-tracker-intake.md) for entry points,
status edges and secrets. Per call: check the secret and the contract; open an `agent_runs` row
(`agent = 'tracker'`); classify; match; upsert `email_events`; try the guarded receipt confirm for
newly stored receipts; run the replay sweep; answer 202.

### 3. Classification

Pure rules, no Gemini: `supabase/functions/_shared/email/parser.ts`, `classifier.ts`, and
`classifyMessage` (`supabase/functions/email-tracker-intake/decide.ts:127`). The classes are the
`email_classification` enum (`EMAIL_CLASSIFICATIONS`, `packages/shared-types/src/enums.ts:314`).

| Class | Meaning | Status it targets |
|---|---|---|
| `interview_invite` | Interview invitation | `interview` |
| `oa_invite` | Online assessment (HackerRank, CodeSignal ...) | `oa_pending` |
| `rejection` | A no, including ones that open "thank you for applying" | `rejected` (terminal) |
| `recruiter_outreach` | Recruiter or employer contact | `employer_screening` (only from `applied`) |
| `offer` | Offer | `offer` (only from `interview`) |
| `application_received` | Receipt or auto-reply | none by class; see the receipt confirm |
| `job_alert` | Board alert or recommendation | none, ever |
| `other` | Out-of-office and similar | none |
| `unclassified` | Nothing recognised, or mail Teja sent himself | none |

- Order matters: lifecycle outcomes first, the receipt reading only when no outcome matched, `job_alert`
  last. A receipt that describes the hiring process is still a receipt, and an alert never hides a
  rejection.
- Mail from the owner's own address is `unclassified` with signal `owner_sent` (`decide.ts:134`), so a
  forwarded rejection never moves a row.
- A reply that quotes an old rejection is cut at "On ... wrote:" before classifying
  (`stripQuotedHistory`, `supabase/functions/_shared/email/parser.ts:393`; 170bd0e5, 2026-11-23).
- Confidence gate (`passesConfidenceGate`, `decide.ts:188`): a terminal move needs 0.8, any other move
  0.7. Below it the email is stored with its class and nothing moves.

### 4. Matching

`matchApplication` (`decide.ts:351`) returns one application id or `null`. `null` means none OR more than
one: the tracker never guesses.

- Strongest evidence: the sender's own domain against the job's company slug. A careers suffix is
  allowed from a closed list. Look-alike domains do not match.
- Fallback: the company slug as whole words in the sender's display name or the subject. Never the
  address (spoofable) and never the body (bodies mention other companies).
- A tie between two rows at the same company is broken only by the job title named in the email.
- Pools (`matchTrackedFirst`, `decide.ts:510`): tracked statuses first (`applying`, `needs_verification`,
  `applied`, `employer_screening`, `oa_pending`, `interview`). Only if none match, match-only statuses
  (`awaiting_approval`, `approved`, `blocked_needs_human`). Match-only rows are linked, never moved.
- Unmatched stored emails are re-matched on every run (`rematchUnmatched`, `decide.ts:411`), so an email
  that arrived before its application existed can still link later.

### 5. Receipts and confirmation

A receipt confirms a submit only when all of these hold (`receiptConfirmsApplied`, `decide.ts:838`;
`verifyReceiptSender`, `decide.ts:774`):

- The sender is in `CONFIRMING_VENDOR_DOMAINS` (`greenhouse.io`, `greenhouse-mail.io`, `decide.ts:472`).
- Gmail's topmost `Authentication-Results` header shows DKIM or SPF pass for that domain. Missing or
  malformed refuses.
- It arrived after the row last entered `applying`.
- The email names this job's title, and its `To` is the owner's address.
- Exactly one loaded row matches, and it is at `applying` (`CONFIRMABLE_STATUSES`, `decide.ts:477`).
  Never `needs_verification`.
- The row has not changed since it was read (`p_expected_updated_at`).

The Health page recovery queue (`apps/web/src/features/health/RecoveryQueue.tsx`) shows the matched
receipt beside "I applied", so Teja sees the evidence before he clears a row by hand.

### 6. Outcome moves and the replay sweep

`replayStoredMoves` (`supabase/functions/email-tracker-intake/replay.ts:199`) re-drives every stored,
matched, movable email that has no tracker note for its message id yet. `advance_application_status`
writes that note in the same transaction as the move, so "note exists" means "move committed".

- Oldest first. An email older than a move the tracker already made on that row, or older than a human's
  move into an employer stage, is stale and never replayed (`replayQueue`, `decide.ts:666`).
- Every move needs the kill switch on (`system_settings.system_enabled = true`; `mayAdvanceStatus`,
  `decide.ts:530`). Unreadable means off. Emails are stored even when moves are off.
- A refused move adds to the run's `error_count`, so Health stops showing green.
- A wrong move to `interview` can be undone by a human through the `interview -> applied` correction edge
  (`supabase/migrations/20261112160000_interview_applied_human_correction.sql`).

### 7. Sync now

See [docs/functions/gmail-sync.md](../../functions/gmail-sync.md). The browser calls it with the user's
JWT; it posts to the Web App with `APPLYY_GMAIL_SYNC_SECRET` in the body. That secret is separate from
the intake secret (W16, 2026-11-02).

### 8. The Emails page

Files: `apps/web/src/features/emails/EmailMonitoringPage.tsx`, `emailView.ts` (pure view rules),
`emailSync.ts` (sync call), `EmailInsights.tsx`, `emailStats.ts`.

- Opening the page asks for a sync at most once a minute. The browser cap is advisory; the script's
  cooldown is the real gate.
- Each row shows its class through a closed label map (`classLabel`, `emailView.ts:39`). Unknown values
  read "Unclassified".
- Filters live in the URL: type (default "All job mail", which hides `other` and `unclassified`), tracked
  or not, text, date range, sort.
- "Mark read" sets `email_events.read_at` in this app only. Gmail's read state never changes; that would
  need the wider `gmail.modify` scope.
- "Add to Applied" is for an unmatched email about an application. Teja confirms company and title in an
  inline confirm, then one call to `public.track_email_as_applied`
  (`supabase/migrations/20261105220000_track_email_as_applied_link_existing.sql`). It reuses an existing
  job when exactly one job has the same company and title; otherwise it creates one. The new
  application goes `discovered -> applied` as `human` in one transaction. That edge
  (`supabase/migrations/20261105124600_email_add_to_applied_and_read_at.sql:38`) exists only for this RPC.
  Never automatic.
- An Insights panel counts job emails, the tracked share, rejections, interviews, and mail Teja sent
  (badged "Sent by you").

## Data

- `email_events`: one row per Gmail message, unique on `(user_id, provider_message_id)`. Table from
  `supabase/migrations/20260909234800_supporting_tables.sql`. An `unclassified` and unmatched row is
  stored with body and `To` blanked; its subject is kept only when an ATS sent it.
- `agent_runs` with `agent = 'tracker'`: one per intake call.
- `application_events`: the tracker's moves, with the message id in the note.

## Rules and guardrails

- All intelligence lives in the repo. The script only moves bytes.
- One secret per entry point: intake secret (Apps Script `APPLYY_INTAKE_SECRET` = Supabase
  `EMAIL_INTAKE_SHARED_SECRET`); sync secret (Apps Script `APPLYY_SYNC_SECRET` = Supabase
  `APPLYY_GMAIL_SYNC_SECRET`). Never in the repo, never in the browser.
- Store first, move second. A re-sent batch is a no-op.
- The tracker never guesses a match. Ambiguous means `null`.
- A receipt confirms `applying -> applied` only, from a DKIM/SPF-verified Greenhouse sender.
- Every status move goes through `advance_application_status()` and the transition graph.
- The kill switch is absolute for status moves; emails are still stored.
- `job_alert`, `other`, `unclassified` and `application_received` never move a status by class.
- Add to Applied is always a human click.
- No email is ever sent.

## Live checks (read-only)

```sql
select started_at, status, rows_in, rows_out, error_count from public.agent_runs
 where agent = 'tracker' order by started_at desc limit 10;   -- roughly hourly rows = trigger alive
select max(received_at) from public.email_events;
select classification, count(*) from public.email_events group by 1;
select * from public.application_status_transitions where 'tracker' = any(allowed_agents);
```

```bash
node --test "supabase/functions/email-tracker-intake/*.test.ts" "supabase/functions/_shared/email/*.test.ts" "supabase/functions/gmail-sync/*.test.ts"
```

## Edge cases and failure modes

Per-function tables are in [email-tracker-intake.md](../../functions/email-tracker-intake.md#edge-cases-and-failure-modes)
and [gmail-sync.md](../../functions/gmail-sync.md#edge-cases-and-failure-modes). Across the whole loop:

| Case | What happens | Where |
|---|---|---|
| Intake answers 429, 5xx, or the network fails | The script labels nothing and stops this run. The next run's `newer_than:2d` search re-sends the mail, so the search window is the retry queue. | `supabase/functions/_shared/apps-script/email-tracker.gs:483-488`, `:555`, `:70` |
| Intake answers 400/401/405 | The script stops the run and labels nothing. The same mail is re-sent every run until it leaves the 2-day window: **not handled** beyond a log line. | `email-tracker.gs:479-482`, `:548-550` |
| Intake answers 413 | The script halves the chunk and retries; a single oversize message is skipped | `email-tracker.gs:457-468` |
| Same mail sent twice (retry, overlapping trigger and sync) | Stored once (upsert on `user_id, provider_message_id`, `ignoreDuplicates`); only new rows can confirm a receipt | `supabase/functions/email-tracker-intake/index.ts:416-420` |
| Sync requested twice inside 60 s | The script answers `cooldown: true`; the page shows it, nothing runs | `email-tracker.gs:756`; `supabase/functions/gmail-sync/respond.ts:104` |
| Apps Script unreachable or slow from `gmail-sync` | 30 s abort, then 502 `upstream sync failed`; the hourly trigger still runs | `supabase/functions/gmail-sync/index.ts:81`, `:86-93` |
| Kill switch off or unreadable | Emails stored, no status moves; owed moves replay once it is on | `supabase/functions/email-tracker-intake/decide.ts:530-532`; `replay.ts:199` |
| Ambiguous match (two rows, no title in the mail) | Stored unmatched; never guessed | `supabase/functions/email-tracker-intake/decide.ts:351` |
| Add to Applied clicked twice | Idempotent: a re-run for an already-linked email returns its own application. An email linked to a different application is refused, never re-linked. | `supabase/migrations/20261105220000_track_email_as_applied_link_existing.sql:94-109` |

## Known gaps and open questions

- Only Greenhouse receipts can confirm a submit. Lever, Ashby and others are classified but not trusted
  to confirm. Adding one needs a verified DKIM sample.
- An outcome email that names no job title, from a company with two tracked rows, stays unmatched. A
  deliberate refusal, but it needs a human.
- Blanked rows cannot be re-read if the classifier improves; the text is still in Gmail.
- Stale comments contradict the hourly ruling. They change no behaviour, but they mislead a reader:
  - `supabase/functions/email-tracker-intake/index.ts:22` and `:268` say 15 minutes.
  - `apps/web/src/features/emails/emailSync.ts:7` describes a "ZERO CRON INVARIANT".
  - `applyyRemoveTriggers` (`email-tracker.gs:655`) says monitoring becomes on-demand only. Running it
    would undo the hourly ruling.
- Is the hourly trigger installed right now? The repo cannot prove it. The `agent_runs` query above can.

## Related docs

- `docs/setup/gmail-tracker-apps-script.md`: setup steps.
- `docs/architecture/pipeline-end-to-end.md`: the whole pipeline.
- `docs/db/schema-and-status-graph.md`: `email_events` and the transition graph.
- `docs/functions/README.md`: every edge function and the shared rules.
- `docs/features/web-app.md`: the web app.
- `docs/ops/ci-and-workflows.md`: CI and deploys.
