# Approval queue

_Written 2026-12-03 against `origin/main` `515985a1`. Every `path:LINE` below was read at that commit. Code
lives in `apps/web/src/features/approval/` unless a path says otherwise._

## What it is

The Approval queue (`/approvals`, the app's default route) is where Teja reads each tailored resume and decides:
**Approve** or **Reject**. It is the only door to submission. Nothing in the system moves an application to
`approved` except a human click here. After approval the worker submits by itself (repo `CLAUDE.md` §1).

On one card Teja sees:
- the job and its facts;
- the Fit and ATS scores;
- the resume preview, rendered with the worker's own renderer;
- the **claim notice** for any phrase the auditor could not trace to the master profile;
- an **AI resume chat** docked beside the card, which is the only way to edit;
- Approve and Reject.

## Why it exists

A Gemini-tailored resume can contain a claim that is not true. Once a row is approved, the bot sends it to a real
employer. This page is the last place a human can catch it.

- **Only a human approves.** The graph lists only `human` on `awaiting_approval -> approved` ("CONSTRAINT 15. A
  human, and only a human, opens this door.", `supabase/migrations/20260909234900_status_transition_guard.sql:131`).
  Machine agents are told apart by the `x-applyy-agent-key` header (repo `CLAUDE.md` §7).
- **Two buckets.** Bucket A means every line traces to the master; it can be approved as a batch. Bucket B means a
  claim, an edit or a dropped JD keyword; each row is reviewed alone. `deriveBucket` decides (`diffModel.ts:430`).

## Rulings that shape the page

| Date | Ruling (Teja, quoted where the code quotes it) | Code |
|---|---|---|
| Project plan, constraint 15 | Only a human approves. | `20260909234900_status_transition_guard.sql:131` |
| 2026-11-04 | The toolbar: sort, filter, search ("Teja asked 2026-11-04"). | `ApprovalQueuePage.tsx:2179`; `queueView.ts:20-36` |
| 2026-11-05 | "Check on Approve, hold for a 2nd click." | `approveCheck.ts:1-2`; `ApprovalQueuePage.tsx:1324` |
| 2026-11-06 | The docked AI chat. | `ApprovalQueuePage.tsx:704` |
| 2026-11-07 | Bulk-move warning (process rule, see below). | not in code |
| 2026-11-07 23:18 IST | "THE ONE-PAGE RULE, LIVE": every save is fitted to one page, by code. | `ApprovalQueuePage.tsx:1983`; `pageFitEdit.ts` |
| 2026-11-21 14:45 | "never a second confirm on Approve" (the one-click ruling). | `ApprovalQueuePage.tsx:531` |
| 2026-11-21 15:34 | "every edit he prompts in the resume chat is applied and done … NO Apply button". | `AiEditPanel.tsx:4-5` |
| 2026-11-24 (S44a) | "rm The old Apply / 'Apply all' cards in resume chat". | `aiEdit.ts:36`; `AiEditPanel.tsx:10` |
| 2026-11-24 (S45) | The chat reply must be readable ("very shit reply"). | `aiEdit.ts:55` |
| 2026-11-24 (S24) | The claim notice rewritten ("rip empathy ux"). | `diffModel.ts:387` |

## How it works

### Loading the queue

1. `startQueuePrefetch` runs at app load (`apps/web/src/App.tsx:22`). It fires only for `/approvals` or `/`, and only with a stored session (`queuePrefetch.ts:99`, `:105`). The page takes the result once, if it is under 30 s old (`queuePrefetch.ts:90`, `:115`; `ApprovalQueuePage.tsx:788`).
2. `readQueue` sends two reads in parallel (`queuePrefetch.ts:21`, `:78`):
   - the newest `master_profiles` row (`:27-37`);
   - `applications` at `awaiting_approval` with `jobs!inner`, excluding postings that are gone (`jobs.disappeared_at is null`, `:68-71`, S41b), ordered by `status_changed_at` desc (`:75`). The S41b reason: a row was approved a week after its posting left the board (`:59`).
3. Rows pinned to an older master version get one parallel read per version (`ApprovalQueuePage.tsx:842-859`).
4. Order: newest in review first, ties by id; the timestamp's shape is checked first (`queueOrder.ts:21-34`).
5. Job descriptions load after first paint, in one read (`ApprovalQueuePage.tsx:1041`, `:1052-1061`). The chat stays locked until they land (`jdPending`, `AiEditPanel.tsx:426`).
6. The resume preview mounts only when opened (`ApprovalQueuePage.tsx:2488-2490`).

### The claim notice (S24, `05585479`)

When the auditor finds words it cannot trace to the master, the card shows a notice instead of the old red alarm band.
- **Copy** (`claimNoticeCopy`, `diffModel.ts:396-411`):
  - heading "Check N phrase(s) before approving";
  - lead "…not in your master profile. It may be a fair rewording, or something you never did. Only you can tell.";
  - instruction "Keep each one that is true to unlock approval. To change or drop one, ask the AI chat."
- The function takes the **count only**. The old band spliced a claim into a sentence and printed "...social media. work." (`diffModel.ts:389-393`).
- **Render:** `FabricationAlert` renders `<section className="claim-notice">` (`DiffView.tsx:325`, `:346`), only when claims remain (`DiffView.tsx:1001-1002`). Each claim has an "It's true, keep it" toggle with `aria-pressed` (`:378-393`).
- **Gate:** Approve stays disabled until every claim is decided (`DiffView.tsx:921-923`).
- Test: `apps/web/test/claimNotice.test.ts`.

### The AI resume chat

- **Request:** `requestAssist` calls the `resume-assist` edge function. It streams NDJSON through `invokeEdgeStream` when progress is wanted, otherwise it uses `invokeEdge` (`aiEdit.ts:1473-1497`). Every ask carries `server_apply: true`, `application_id` and `chat_id` (`aiEdit.ts:115-125`, `:1143-1160`).
- **The server applies the edit**, even with the tab closed. The panel prints the reply (`replyText`, which starts "Done." or "Nothing changed.", S45), then re-reads the row (`AiEditPanel.tsx:334-356`; `ApprovalQueuePage.tsx:1632`).
- **Threads** live in `resume_chat_messages`, one or more per row, with the last 10 messages as history (`resumeChat.ts:20-24`, `:144-171`).
- **Closed op union, strict reader.** The 12 kinds are listed in `AssistOp` (`aiEdit.ts:181-203`). One unknown op, or a malformed `rejected` / `applied` list, refuses the whole answer (`aiEdit.ts:1521-1538`). Therefore **the web must ship before `resume-assist` emits a new op kind** (repo `CLAUDE.md` §3).
- **Server-only kinds:** `add_group` and `fit_group` are expanded server-side (`supabase/functions/resume-assist/assist.ts:86-87`).
- **Personal details** (name, email, phone, links, location) are never changed by the chat. This is a server prompt rule (`assist.ts:677-683`) with no web-side code; `set_role` is the job-title exception (`assist.ts:693`).
- **Old stored op cards** render as plain text, with no Apply button (S44a, `aiEdit.ts:36-39`).

### Saving an edit: one write path

`saveTailoredEdit` (`supabase/functions/_shared/resume-edit/save-tailored-edit.ts:349`, re-exported by
`saveTailoredEdit.ts:6`) runs these steps in order:
1. resume shape check (`:354`);
2. re-pin consistency (`:363-372`);
3. `tracesToMaster` (`:376`);
4. `UPDATE applications set tailored_profile` filtered on `status = 'awaiting_approval'` and the expected `updated_at` (`:385-411`);
5. an `application_events` note as `human` (`:300-315`).

The database backstop is `guard_tailored_profile_freeze`: `tailored_profile` is writable only at `scored`,
`audit_flagged` and `awaiting_approval` (`20261006190000_freeze_tailored_profile_outside_review.sql:82`, `:87`).

**Attest** puts a new skill or bullet into the master first, then re-pins the row (`ApprovalQueuePage.tsx:1725`,
`:1836`; `_shared/resume-edit/attest-skill.ts:4-13`).

### Approve and Reject

The single write is `settle(ids, 'approved' | 'dropped_filter')`. It calls `advance_application_status` with
`p_agent: 'human'` (`ApprovalQueuePage.tsx:1204-1206`, `:1358-1373`). `p_expected_updated_at` is sent for
approvals only (`save-tailored-edit.ts:231-234`).

| Click | Edge | Migration |
|---|---|---|
| Approve (one card, or the Bucket A batch) | `awaiting_approval -> approved` | `20260909234900_status_transition_guard.sql:131` |
| Reject | `awaiting_approval -> dropped_filter` (there is no `rejected` status; the toast says "rejected", `:1502`) | `20260909234900_status_transition_guard.sql:132` |
| (not on this page) re-tailor | `awaiting_approval -> passed_filters` (human) | `20261101173000_master_change_reruns_pipeline.sql:45` |

**The re-check:** an edited row (one with edits) is re-audited on Approve by `checkBeforeApprove`
(`approveCheck.ts:72`). Anything but `clean` holds the row; a second click on the same stamp sends it
(`ApprovalQueuePage.tsx:1324-1351`).

**After approve:** one `dispatch-apply` call per approve action, and only when at least one row moved
(`ApprovalQueuePage.tsx:1490`; `dispatchApply.ts:38`).
- The function always dispatches `apply-kit.yml`.
- It dispatches `apply.yml` only when `system_settings.auto_apply_on_approve` is true (`supabase/functions/dispatch-apply/handler.ts:119-124`).
- The toasts say which of the two happened (`approveDispatchToast.test.ts`).

## Bulk-move warning (2026-11-07, process rule)

On 2026-11-07 a re-tailor of queue rows ran while Teja was approving, and it swallowed his approve clicks. Teja's
ruling: before any bulk status move on queue rows (re-tailor, sweep, re-gate), tell him to stay off the Approval
queue until it finishes, then tell him when it is done.

**No code enforces this** (no hit in `features/approval/`). The page's stale-click guard (below) names a click
that lost the race, but it cannot prevent the race.

## Edge cases and failure modes

| Case | What happens | Code |
|---|---|---|
| No Supabase client | "Not connected to the database. Nothing was recorded." | `ApprovalQueuePage.tsx:1221` |
| Queue read fails | "Could not reach the application queue…", never an empty "done" state | `ApprovalQueuePage.tsx:803` |
| No session at prefetch | Prefetch skipped (an RLS read would come back empty, not failed) | `queuePrefetch.ts:105` |
| Posting gone from the board | Row excluded from the queue | `queuePrefetch.ts:71`; `approvalGonePostings.test.ts` |
| Row changed since load (another tab, an agent, a re-tailor) | RPC refuses with PT409; the card says why nothing was approved | `ApprovalQueuePage.tsx:1392-1429`; migration `20261008130000_advance_status_expected_updated_at_and_master_version.sql` |
| Guard refusal 42501 / 23514 | The row is re-read before any claim; unconfirmed rows stay locked | `ApprovalQueuePage.tsx:1387-1394`, `:1461` |
| Double click / Approve all | Rows lock before the first await; at most 4 settle at once | `ApprovalQueuePage.tsx:1231-1235`, `:402` |
| Reject on a stale card | No stamp gate on rejects | `ApprovalQueuePage.tsx:380-383` |
| Re-audit cannot run (no master, no resume, auditor throws, bad shape) | `unverified`: held, fail closed | `approveCheck.ts:79-107` |
| `resume-assist` 503 (Gemini busy) | "The AI is busy right now; try again in a minute." | `aiEdit.ts:1340`, `:1504-1510` |
| `resume-assist` 429 | No branch of its own; the function's `message` is shown if present, else a plain sentence | `aiEdit.ts:1512-1514` |
| Session revoked | One refresh and retry, then sign out with a plain sentence | `aiEdit.ts:1484`; `apps/web/src/data/edgeCall.ts:145` |
| AI answer with an unknown op or a malformed list | Whole answer refused: "The AI answer had an unexpected shape." | `aiEdit.ts:1521-1538` |
| AI answer lands after the page unmounts | No write | `approvalUnmountedWrite.test.ts` |
| JD not loaded yet | Chat locked | `AiEditPanel.tsx:426` |
| Save on a row that moved | The UPDATE matches zero rows (status and stamp filter); the save reports it, never throws | `save-tailored-edit.ts:405-411` |
| Attest: master insert succeeds, row update fails | The master keeps the new version; the row is unchanged (two writes, not one transaction) | `_shared/resume-edit/attest-skill.ts:4-13` |
| `dispatch-apply` fails after approve | "Approved, but GitHub did not start the run: …"; the approval stands | `ApprovalQueuePage.tsx:1201` |

## How to check it live

- The edges: `select * from application_status_transitions where from_status = 'awaiting_approval'`.
- What is waiting: `select count(*) from applications where status = 'awaiting_approval'`.
- Auto-apply switch: `select auto_apply_on_approve from system_settings`.
- Deployed `resume-assist` / `dispatch-apply`: Supabase MCP `list_edge_functions` (read `updated_at`). Work after
  2026-11-24 is on `main`; deploy pending as of 2026-12-03.
- Web tests: `cd apps/web && node --test "test/approval*.test.ts" "test/approve*.test.ts" "test/aiEdit*.test.ts" "test/claimNotice.test.ts"`.

## Known gaps

- The bulk-move warning is a process rule with no code.
- "Human" means "no agent key": anyone holding Teja's JWT who omits the header is treated as human (repo `CLAUDE.md` §7).
- Attest is two writes, not one transaction (see the table above).
- Stale comments: `aiEdit.ts:1145` ("nine shapes"; there are 12). `save-tailored-edit.ts:223` names two human edges out of `awaiting_approval`; there are three. The shared twin headers (`save-tailored-edit.ts:1-4`, `attest-skill.ts:1-3`) still say "TEMPORARY TWIN", but the web files are re-exports now.

## Related docs

[Web app](../../features/web-app.md) · [Resume tailoring](resume-tailoring.md) · [Matching and scoring](matching-and-scoring.md) ·
[Auto apply](auto-apply.md) · [Manual apply lane](manual-apply-lane.md) · [UI docs](../../ui/README.md)
