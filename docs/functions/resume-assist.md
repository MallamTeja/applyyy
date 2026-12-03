# `resume-assist` edge function (the AI resume chat)

_Written 2026-12-03 against origin/main `515985a1`. Code wins over this page._

## What it does

The chat box on the approval page. Teja types an instruction ("rm lightgbm", "add group MLOps", "put harness eng
first"). Gemini turns it into a list of typed edit ops. The server then **applies every op itself**, checks the
end state (one page, floors, content rules, grounding), saves the row, and writes a plain-words reply into the chat.
There is no Apply button. The apply keeps running if Teja closes the chat, the tab or the job.

## Where the code lives

| What | Where (snapshot `515985a1`) |
|---|---|
| Wiring (`Deno.serve`), dependencies | `supabase/functions/resume-assist/index.ts:27` |
| Handler and gates | `supabase/functions/resume-assist/assist.ts:2314` |
| Request parser | `supabase/functions/resume-assist/assist.ts:337` (server-apply fields `:518-542`) |
| Op union (`AssistOp`) | `supabase/functions/resume-assist/assist.ts:227` |
| Model schema enum (op kinds) | `supabase/functions/resume-assist/assist.ts:740` |
| Prompt rules (personal details, dictated words) | `supabase/functions/resume-assist/assist.ts:675-705` |
| Response mapping (`answerFor`) | `supabase/functions/resume-assist/assist.ts:2488` |
| Server-side apply (`applyOnServer`) | `supabase/functions/resume-assist/server-apply.ts:96` |
| Op -> server action (`resolveWireOp`, `WireOp`, `ServerAction`) | `supabase/functions/_shared/resume-edit/resolve-ops.ts:36`, `:64` |
| Plan one chat answer (`planServerEdits`) | `supabase/functions/_shared/resume-edit/server-plan.ts:203` |
| Readable reply (`replyText`, S45) | `supabase/functions/_shared/resume-edit/server-plan.ts:273-307` |
| Save with guards (`saveTailoredEdit`) | `supabase/functions/_shared/resume-edit/save-tailored-edit.ts` |
| One-page check after an edit (`fitEditToOnePage`) | `supabase/functions/_shared/resume-edit/page-fit-edit.ts` |
| New skill / new bullet into the master | `supabase/functions/_shared/resume-edit/attest-skill.ts`, `attest-bullet.ts` |
| Master read/insert | `supabase/functions/_shared/resume-edit/master-store.ts:261-335` |
| Web client | `apps/web/src/features/approval/aiEdit.ts` (`withServerApply` `:599`), `AiEditPanel.tsx` |

## Request and response

`POST /functions/v1/resume-assist` with the caller's JWT. Body: `instruction`, the resume's current
`summary/sections/entries/bullets/skills/categories`, `history`, and for the server apply `server_apply: true`,
`application_id`, `apply_maps`, optional `chat_id`.

- **Streaming** with `Accept: application/x-ndjson` (`assist.ts:2395`): `status` events
  (thinking / switching_model / retrying / applying), `note`, then a final `result`.
- Without that header: one JSON answer (`assist.ts:2397-2403`).
- Success body: `{status:"ok", ops, dropped, rejected, note, usage}` (`assist.ts:2508`). The server apply adds
  `applied` (one outcome per action) and `chat_saved` (`assist.ts:2392`).

## Ops

The model may emit these kinds (`assist.ts:740`): `edit`, `remove`, `add_skill`, `remove_skill`, `move`,
`move_section`, `move_entry`, `add_back`, `new_bullet`, `remove_entry`, `set_role`, `add_group`, `move_skill`,
`fit_group`. `add_group` and `fit_group` exist only for the model: the parser expands them into `add_skill` /
`remove_skill` (`assist.ts:87`).

| Teja asks | Becomes | Master write? |
|---|---|---|
| "rm X" / remove a bullet, skill, entry | `remove`, `remove_skill`, `remove_entry` | No |
| "add X" (skill) | `attest_skill` | Only when neither the pinned nor the latest master holds X (`attest-skill.ts:249-255`, `:305-313`); then the row is repinned to the new version (`:351`) |
| "add group …" | expands to `add_skill` per skill | As above |
| "add point …" (bullet) | `new_bullet` -> `attest_bullet` | Always a new master version first (`attest-bullet.ts:253`, `:295`) |
| Move / reorder | `move_*` actions | No |
| Change a job title | `set_role`; the Aczen title is held to an allow-list (`tailored-edits.ts:1180`) | No |
| Reword a bullet | `edit` | No. Words the master does not ground come back as **suggested, not applied** (`server-plan.ts:181-200`, `:228-230`) |

**Personal details are excepted.** Name, email, phone, links and location are refused by the prompt rule at
`assist.ts:683`; entry names, companies, dates and education at `assist.ts:693`. No op kind targets identity.
There is no separate code-level refusal of an identity edit; the closed op union is the control.

**Words Teja never dictated.** `new_bullet` text must come from his instruction; the parser refuses other words
(`assist.ts:702-705`).

**Swap pairs.** A `remove_entry` plus an `add_back` in the same section is kept or cut as a pair. If the 12-op cap
(`MAX_OPS`, `assist.ts:82`) would cut one half, both go (`assist.ts:2130-2179`). Server-side, the pair folds in
order and the end state is checked once (`server-plan.ts:244-248`).

## Server-side apply

`applyOnServer` (`server-apply.ts:96`):

1. `loadRow` (`:60`) reads the application and the master at the row's pin (`:72`). Only `awaiting_approval` rows
   are edited (`:66`).
2. Each op resolves to a server action (`:102`).
3. Resume-only actions fold one by one in `planServerEdits`. Each passes `bulletGroundingGaps` (`server-plan.ts:191`),
   the same grounding the auditor uses. The end state gets one `fitEditToOnePage` call (`:245`). If it fails, every
   applied action is refused (`:248`) and the reply says why.
4. `saveTailoredEdit`: shape check, repin consistency, `tracesToMaster`, then an UPDATE guarded by
   `status = 'awaiting_approval'` and `updated_at` (`save-tailored-edit.ts:357-411`). One `application_events` row
   per edit, `event_type 'note'`, `agent 'human'`, `source 'ai_chat_auto'` (`save-tailored-edit.ts:300-315`,
   `server-apply.ts:143`).
5. Skill and bullet attests run one at a time on a freshly read row (`server-apply.ts:165-196`). Each runs
   `fitEditToOnePage` before writing, and `checkMasterProfile` gates the new master (`attest-skill.ts:287`).

The edit event is attributed to `human` because Teja asked for it in his own words; the agent key is not what
decides this path.

## The chat reply (S45)

`replyText(outcomes, note)` (`server-plan.ts:273-307`; Teja 2026-11-24 13:42, "very shit reply"). It opens with
exactly "Done." or "Nothing changed.", then: "Removed: X (you typed 'y')." (typo match `closestPrinted`,
`resolve-ops.ts:109-120`), "Added to <group>: …", "Also: …", "Could not do: …", "Suggested, not applied: …", the AI
note, and "Resume still fits one page." when anything applied. It is saved as the assistant row in
`resume_chat_messages` with `ops: []` (`assist.ts:562-572`, capped at 2000 chars). The web recognises a server reply
by that opening (`apps/web/src/features/approval/aiEdit.ts:1257`).

## Teja rulings that shape it

- 2026-11-10: the assistant must "add group / add skills / add points"; content from the master or dictated by Teja.
- 2026-11-21 15:34: "every edit he prompts in the resume chat is applied and done … NO Apply button" and "Edits must
  land even if he closes the chat, the tab or the job, so the apply runs server-side" (`server-plan.ts:3`,
  `server-apply.ts:3-4`).
- 2026-11-21 18:54 (S9j): "my ai need to full autonomous able to do most of things except those personal details"
  (`assist.ts:677`).
- 2026-11-11: "it need to allow me to change the internship titles or roles too, by prompting it" (`assist.ts:254`).
- 2026-11-23 21:22 (S9k): "put harness eng at first place" in the AI group (`assist.ts:249`).
- 2026-11-24 (S44a): remove the old Apply / "Apply all" cards (`apps/web/src/features/approval/AiEditPanel.tsx:10`).
- The resume rules (one page, floors, AI group >= 5, certs, achievements) still hold after every edit; see
  [tailor.md](tailor.md).

## DB

- **Reads:** `applications` (`tailored_profile, updated_at, tailor_refs, selected_jd_keywords, status`),
  `master_profiles` (pin and newest), `system_settings` (kill switch).
- **Writes:** `applications.tailored_profile` (and on a repin `master_version`, `tailor_refs`),
  `application_events`, `master_profiles` (insert-only; triggers `assign_version` and `assign_content_hash` set the
  rest, `master-store.ts:306-335`), `resume_chat_messages`, `agent_runs`.
- **No status change.** No RPC.
- **Freeze backstop:** `guard_tailored_profile_freeze` (`20261006190000_freeze_tailored_profile_outside_review.sql`).
- **Master pin:** `applications.master_version`, `tailored_profile->>'master_version'` and
  `tailor_refs->>'master_version'` must agree (`save-tailored-edit.ts:286-291`, `:366-374`).

## Config (names only)

Env: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APPLYY_APP_USER_EMAIL`, `APPLYY_APP_USER_PASSWORD`, `APPLYY_AGENT_KEY`,
`GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`, `GEMINI_API_KEY_<n>`. `system_settings.system_enabled`.

## Gemini

Interactive settings (`assist.ts:2357-2373`): `interactive: true`, `maxRetries: 2`, 15 s timeout, 8 s first-chunk
timeout, low thinking, `MAX_OUTPUT_TOKENS` 2048 (`:90-92`). Model: `GEMINI_MODEL`, else the code default. S30
fallback: a 503 on the primary switches to `GEMINI_FALLBACK_MODEL`; any transient failure on the fallback switches
back (`_shared/gemini/client.ts:601-612`). The stream reports a switch as `switching_model`. See
[../technical/ai-and-llm.md](../technical/ai-and-llm.md).

## Edge cases and failure modes

| Case | What happens | Where |
|---|---|---|
| Not POST / refused caller / no DB | 405 / 401-403 / 503 | `assist.ts:2318-2333` |
| Bad JSON or bad request shape | 400 | `assist.ts:2344`, `:2349` |
| Kill switch off / unreadable | 409 `disabled` / 503 | `assist.ts:2353-2355` |
| Every Gemini key cooling or budget spent | 429 `quota` | `assist.ts:2490` |
| Gemini overloaded | 503 `upstream_unavailable` | `assist.ts:2492` |
| Other Gemini error, or reply not valid ops | 502 `error` | `assist.ts:2494`, `:2504` |
| Reply cut at the token cap | 502 `truncated`, "Ask for fewer changes at once." | `assist.ts:2498` |
| More than 12 ops | Extra ops dropped and named in `rejected`; swap pairs dropped whole | `assist.ts:82`, `:2130-2179` |
| Row not at `awaiting_approval` | Not edited | `server-apply.ts:66`, `save-tailored-edit.ts:409` |
| Row changed between read and save (`changed_elsewhere`) | Re-read and re-planned once | `server-apply.ts:148-156` |
| End state misses one page or a floor | Every action in that answer refused; reply says what did not land | `server-plan.ts:245-248` |
| Server time budget (60 s) runs out | Stops before the next step; "The server ran out of time…" | `index.ts:21`, `server-apply.ts:93`, `:117`, `:171` |
| Tab closed mid-apply | Apply continues (`EdgeRuntime.waitUntil`) | `index.ts:58` |
| Two prompts at once on one row | Each save is `updated_at`-guarded; the loser re-plans once on a fresh read | `save-tailored-edit.ts:410`, `server-apply.ts:148-156` |
| Personal-detail edit asked | Refused by prompt rule only; no op can express it | `assist.ts:683` |

## How to check it live

```sql
-- The master version in use: the newest, and the pins on queued rows
select version, created_at from master_profiles order by version desc limit 1;
select id, master_version, tailored_profile->>'master_version' as tp_pin, tailor_refs->>'master_version' as refs_pin
  from applications where status = 'awaiting_approval';
-- Recent chat edits applied by the server
select created_at, application_id, detail->>'kind', detail->>'source' from application_events
  where event_type = 'note' and detail->>'source' = 'ai_chat_auto' order by created_at desc limit 20;
```

S45 reply and detector grounding (`05585479`, 2026-11-24): on main; check the deployed `updated_at` for
`resume-assist` with MCP `list_edge_functions`.

Tests (repo root): `node --test "supabase/functions/resume-assist/*.test.ts" "supabase/functions/_shared/resume-edit/*.test.ts"`.
