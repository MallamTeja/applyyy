# Resume tailoring: master, tailor, validator, auditor, chat edits, one page, PDF gate

_Rewritten 2026-12-03 against origin/main `515985a1`; updated for `73c0916b` (`549f82d0` skills + headline,
`9b70fc9f` detector stems). Code wins over this page._

This page is the feature view: how Teja's one master resume becomes a resume for one job, and what stops it
from saying anything untrue. The per-function detail (entry points, every check, edge cases, live checks) lives in:

| Function | Doc |
|---|---|
| `tailor` | [../../functions/tailor.md](../../functions/tailor.md) |
| `auditor` | [../../functions/auditor.md](../../functions/auditor.md) |
| `resume-assist` (AI resume chat) | [../../functions/resume-assist.md](../../functions/resume-assist.md) |
| `cover-letter`, `skill-gap`, `interview-prep` | [cover-letter](../../functions/cover-letter.md), [skill-gap](../../functions/skill-gap.md), [interview-prep](../../functions/interview-prep.md) |
| Gemini model selection, fallback, keys | [../../technical/ai-and-llm.md](../../technical/ai-and-llm.md) |

---

## 1. What it is

For each job that passes screening and scoring, the system writes a resume made only of things already in Teja's
master resume. Gemini may choose, reorder and reword. It may not add a fact.

| Part | What it does | Where |
|---|---|---|
| Master profile | Teja's full resume as structured JSON; every node has a stable id; each change is a new immutable version | table `master_profiles` |
| Tailor | Gemini picks master nodes by **ref** for one posting; code shapes skills, applies content rules, sets the master headline | `supabase/functions/tailor/`, `supabase/functions/_shared/tailor/` |
| Validator | Resolves every ref against the master version used; refuses the whole resume if one ref lies | `supabase/functions/_shared/tailor/validator.ts:636` |
| One-page fit | Shrinks type first, then trims bullets down to fixed floors; refuses if the floors do not fit | `packages/resume-template/src/page-fit.ts`, `supabase/functions/_shared/tailor/page-trim.ts` |
| Auditor | Independent second check against the **pinned** master; re-gates the job; `audit_clean` or `audit_flagged` | `supabase/functions/auditor/`, `supabase/functions/_shared/audit/` |
| Resume chat | Teja types an edit; the server applies it, checks it, saves it, replies in plain words | `supabase/functions/resume-assist/`, `supabase/functions/_shared/resume-edit/` |
| Template | One pure HTML renderer for preview, download and the submitted PDF | `packages/resume-template/src/render-resume-html.ts` |
| PDF send gate | The worker refuses to send a PDF that is not one page, has no readable text, or holds banned text | `worker/src/render-resume-pdf.ts:79` |

## 2. Why it exists

One generic resume scores badly in ATS keyword matching; writing one per job by hand is slow; an AI writing it
invents things. Since submission is automatic after approval, an invented claim is worse than a generic resume.

**Design: make the lie unwritable, then also detect it.** A tailored skill is a bare `ref` with no text, so Gemini
cannot type a new skill. A bullet must carry a ref to a master bullet, and its words are checked against that
bullet. The validator (code, no AI cost) runs first; the auditor runs after it as defence in depth; the approval
page re-runs the audit on an edited row before approving it (`apps/web/src/features/approval/approveCheck.ts:72`).

## 3. Teja's rulings that shape the resume

Quotes come from code comments; the comment is the cited place.

| Date | Ruling | Code |
|---|---|---|
| 2026-11-07 22:43 | "the tailored resume and the resumes after applying edits need to be in 1 page only, this is rule" | `_shared/tailor/page-trim.ts:3`, `worker/src/render-resume-pdf.ts:116` |
| 2026-11-07 (D1) | An invented skill ref is dropped and recorded, not fatal | `_shared/tailor/tailorer.ts:721` |
| 2026-11-07 (A, D4) | A posting keyword the master bullet had and the tailored bullet lost is a finding; summary numbers must be in a cited node | `_shared/audit/detector.ts:796`, `:893` |
| 2026-11-08 15:36 + 15:46 | Content rules: max 2 projects, `proj_applyy` always one, education >= 2, Aczen >= 4 bullets | `_shared/tailor/content-rules.ts:1`, `page-trim.ts:61` |
| 2026-11-08 16:06 | "every tailored resume prints a summary matched to the role" | `_shared/tailor/content-rules.ts:224` |
| 2026-11-09 20:41 | ">= 5 certifications and EVERY achievement"; neither is ever trimmed | `_shared/tailor/content-rules.ts:6`, `page-trim.ts:55`, `:67` |
| 2026-11-10 12:14 | "every resume needs to contain an AI skill group with min 5 AI…" skills, most JD-relevant, master only | `_shared/tailor/page-trim.ts:70`, `tailorer.ts:187` |
| 2026-11-12 13:57 | "at least 5 skill groups" | `_shared/tailor/tailorer.ts:177` |
| 2026-11-18 | Each group ships its profile core first, then JD-ranked master skills | `_shared/tailor/tailorer.ts:173` |
| 2026-11-21 15:34 | Resume chat: "every edit he prompts in the resume chat is applied and done … NO Apply button"; applied server-side | `_shared/resume-edit/server-plan.ts:3`, `resume-assist/server-apply.ts:3` |
| 2026-11-21 18:54 | "my ai need to full autonomous able to do most of things except those personal details" | `resume-assist/assist.ts:677` |
| 2026-11-23 (S32) | A JD must-have the master holds is never dropped; since 2026-12-03 not even by the 7-group cap (one-line overflow group) | `_shared/tailor/tailorer.ts:304`, `:321` |
| 2026-11-24 13:42 (S45) | Chat replies were a "very shit reply"; now plain "Done." / "Nothing changed." replies | `_shared/resume-edit/server-plan.ts:268` |
| 2026-11-24 14:55 (S46) | Headline never shows a role title Teja never held ("Site Reliability Engineer"? "nope"); the auditor still enforces it for any headline that is not the owner's own | `auditor/master-facts.ts:96-105`, `_shared/tailor/content-rules.ts:359` |
| 2026-11-24 14:55 | "Skills per group = min 6, then fill the line" | `_shared/tailor/tailorer.ts:178` |
| 2026-11-24 19:06 | Master headline stays "Full Stack AI Engineer" (memory `applyyy-2026-11-24-salary-and-1906-rulings`) | master data, not code |
| 2026-12-02 23:40 | "headline = master headline always", whatever the job (code comment); the tailor no longer picks a held title | `_shared/tailor/tailorer.ts:751` |
| 2026-12-03 | JD-named skills are seated first, before unnamed Keep skills ("Teja's Skill_Ranking order", code comment) | `_shared/tailor/tailorer.ts:359-365` |
| 2026-11-24 23:55 | Skill_Ranking tiers (jobhuntt `Skill_Ranking.md`) pick the skills | `_shared/tailor/skill-profile.ts:17` |

Banned resume text (graduation year, CGPA, named claims) is enforced at the PDF gate; each pattern carries its
ruling date in `worker/src/ats-parse-check.ts:207-238`.

## 4. How it works

### 4.1 The flow

```mermaid
flowchart TD
  M[(master_profiles<br/>newest version)] --> T
  S[application at 'scored'] --> T[tailor]
  T -->|master trusted, posting fenced| G[Gemini]
  G -->|refs JSON| SH[dedupe, drop invented skills,<br/>shape skills, content rules, master headline]
  SH --> V{validator}
  V -->|bullet words only| RW[one bullet rewrite] --> V
  V -->|other violation| F[failed]
  V -->|ok| FIT{one page at floors?}
  FIT -->|no| F
  FIT -->|yes| TS[tailored]
  TS --> A[auditor: pre-gate, already applied,<br/>content rules, master facts, detector]
  A -->|gate / rule / fact fails| F
  A -->|0 findings| AC[audit_clean] --> AA[awaiting_approval]
  A -->|1+ findings| AF[audit_flagged] --> AA
  AA -->|daily regate_queue| DF[dropped_filter]
  AA -->|Teja chats edits: server applies| AA
  AA -->|Teja approves; edited rows re-audited| AP[approved]
  AP --> WK[worker renders PDF;<br/>send gate: 1 page, readable, no banned text]
```

Edges by name and seed migration: [../../functions/tailor.md](../../functions/tailor.md#db),
[../../functions/auditor.md](../../functions/auditor.md#db). Read the live graph, not this picture:
`select * from application_status_transitions where from_status in ('scored','tailored','audit_clean','audit_flagged','awaiting_approval');`

### 4.2 The master profile and which version is used

- Table `master_profiles`: `version` (BEFORE INSERT trigger, max+1 per user), `profile` jsonb, `content_hash`.
  Insert-only. An unchanged upload does not mint a version (`UNIQUE (user_id, content_hash)`).
- New versions come from PDF upload/review (`packages/master-pdf`, `packages/master-ingest`), the Master page
  `+ Add` (`_shared/resume-edit/master-add.ts`), and the resume chat when Teja adds a skill or bullet the master
  lacks (`attest-skill.ts`, `attest-bullet.ts`).

| Reader | Version |
|---|---|
| tailor | newest (`supabase/functions/tailor/index.ts:177`); stored on the row as the pin |
| validator | the one the tailor passed; Gemini must echo it (`master_version_mismatch` otherwise) |
| auditor, cover-letter | the **pinned** version (`_shared/audit/pinned-master.ts`), no fallback to newest |
| resume chat | the pin; an attest that writes a new master repins the row (three pins move together) |
| skill-gap | newest |

The master version in use, live:

```sql
select version, created_at from master_profiles order by version desc limit 1;
select master_version, count(*) from applications where status in ('awaiting_approval','approved') group by 1;
```

A master change does not re-tailor queued rows by itself. Teja ruled 2026-11-24 19:06: no re-audit and no
re-tailor of the queue for that round (memory `applyyy-2026-11-24-salary-and-1906-rulings`).

### 4.3 Tailor, skills and headline

Full detail: [../../functions/tailor.md](../../functions/tailor.md). In short:

- **Skills** (`shapeSkillGroups`, `_shared/tailor/tailorer.ts:247`): 5-7 groups; the AI group always seated with
  >= 5 AI skills; each group seats 6, then fills the printed line with the next most relevant master skills, up to
  2 lines (`packages/resume-template/src/page-fit.ts:597`). Ranking (since 2026-12-03): every JD-named skill first
  by JD tier, then the unnamed core (Keep), then the unnamed rest by Skill_Ranking `priority1`/`priority2`. A group
  holding a JD must-have keeps a seat past the 7-group cap as a one-line group. `jdOnly` skills only when the JD
  names them; `never` skills never; both also match a master name without its qualifier ("Maven (basic)").
  Tiers and JD aliases are code in `_shared/tailor/skill-profile.ts`.
- **Headline:** the master headline, trimmed, whatever the job (`_shared/tailor/tailorer.ts:751`, Teja 2026-12-02
  23:40). A blank master headline counts as absent and the validator's fallback chain applies (`validator.ts:1078`).
  `pickHeldTitle` (`content-rules.ts:328`) no longer sets it.

### 4.4 The one-page rule

Two halves, both pure, shared by the tailor (Deno), the chat edits and tests:

1. **Typography ladder** (`packages/resume-template/src/page-fit.ts:67-78`): six rungs from body 10.5pt / 14 mm
   margin down to body 9.5pt / 7 mm margin. The renderer picks the widest rung that fits, so preview, download and
   PDF use the same rung.
2. **Content trim** (`_shared/tailor/page-trim.ts`, `fitToOnePage`): only when the densest rung overflows. Removes
   whole bullets, never shortens one. `TRIM_ORDER` (`:105`): project bullet over the soft cap of 4, then the
   weakest bullet by JD keywords, then a project from 4 to 3.

Floors (`PAGE_FIT_FLOORS`, `page-trim.ts:36-78`, change them only there): experience bullets 1, `exp_aczen` 4,
project bullets 3 (soft cap 4), achievement bullets 1, achievements all, certifications 5, projects at most 2,
education 2, AI skills 5. Skills, summary and education are never removed.

The fit is a **model** (Deno cannot lay out HTML). `worker/test/page-fit-calibration.test.ts` holds it to real
Chromium. The real check is at send time (4.7). Measure queued rows: `worker/src/cli/resume-pages.ts`.

### 4.5 The auditor

Full detail: [../../functions/auditor.md](../../functions/auditor.md). It re-runs the screener gates (work-auth
included) before a human sees the row, enforces content rules and master facts (a headline that is not the owner's own must be a held title),
and runs the grounding detector. Zero findings is `audit_clean`; any finding is `audit_flagged`
(`_shared/audit/audit.ts:61-64`). Clean rows may be batch-approved; flagged rows are reviewed one by one. Daily, it
also re-gates the approval queue itself and drops rows that now fail a gate.

### 4.6 Review and the resume chat

Folder `apps/web/src/features/approval/`. The edit logic moved server-side on 2026-11-21 (S9i): the web files
`attestSkill.ts`, `attestBullet.ts`, `saveTailoredEdit.ts`, `pageFitEdit.ts` now re-export
`supabase/functions/_shared/resume-edit/*`.

- `tailored_profile` is writable only at `scored`, `audit_flagged`, `awaiting_approval` (trigger
  `guard_tailored_profile_freeze`, `20261006190000_freeze_tailored_profile_outside_review.sql`). After approval it is
  frozen.
- **Chat edits** (full detail: [../../functions/resume-assist.md](../../functions/resume-assist.md)): every op is
  applied by the server, no Apply button. Remove ops and named adds apply directly. A new skill or bullet goes into a
  new master version first. A reworded bullet with words the master does not ground comes back "Suggested, not
  applied". Personal details are refused. Every end state must still fit one page and keep every floor.
- **Approve re-check** (`approveCheck.ts`): an edited row is re-audited on Approve; any error holds the approval.

### 4.7 The template, visible URLs and the PDF send gate

- `renderResumeHtml` (`packages/resume-template/src/render-resume-html.ts`) is pure and deterministic, single
  column. It takes a `ResolvedResume`, which holds no master, so it cannot resolve a ref by accident.
- **Visible URLs** (`c0fcebe4`, 2026-12-02): contact-line and project links print as short visible URLs
  (`linkText`, `render-resume-html.ts:256-262`: strips `https://`, `www.` and the trailing slash; the `href` is
  unchanged). Certifications and achievements keep their label. Achievements and certifications go side by side
  only when the stacked layout misses one page at the smallest type (`:657-663`).
- **PDF send gate** (`renderResumePdf`, `worker/src/render-resume-pdf.ts:79`), on every render site (apply-one,
  apply-kit, assisted submit, rehearse):
  1. exactly 1 page, else `ResumeNotOnePageError` (`:124-126`);
  2. text layer readable: every tailored skill present, headings in order (`checkAtsReadability`,
     `worker/src/ats-parse-check.ts:59`), else `ResumeGateError` (`:135-137`);
  3. no banned text (`BANNED_RESUME_PATTERNS`, `ats-parse-check.ts:207-238`), else `ResumeGateError` (`:139-141`).
  It runs before `approved -> applying` (`worker/src/apply-one.ts:857-890`). On a throw no status is written; the
  row stays `approved` and nothing is sent. It does not check that URLs are present. The web download is not gated.
- The worker runs from the repo on each workflow run, so the gate is in force on main; the web template ships on
  Vercel's push deploy.

## 5. Rules and guardrails

- No fact without a master node. New facts enter only through a new master version.
- Validator before auditor: a fabrication caught by code never costs a Gemini call.
- Payload before status; every status change through `advance_application_status()`.
- Removal, never shortening, to fit one page. Never remove skills, summary or education.
- Fail closed on overflow at every stage: tailor refuses, chat edit refuses, worker throws.
- One renderer for preview, download and submit.
- Do not "fix" Teja's deliberate master content (memory `applyyy-master-v8-rulings`).

## 6. Edge cases and failure modes (feature level)

Per-function tables are in each function doc. Across the feature:

| Case | What happens | Where |
|---|---|---|
| Master changes while rows wait | Rows keep their pin; auditor and chat use the pin, not the newest | `_shared/audit/pinned-master.ts:13-15` |
| Pin missing or version deleted | Auditor fails the row; cover-letter skips it | `auditor/index.ts:513-531`, `cover-letter/run.ts:168-173` |
| Gemini down or quota spent | Tailor leaves the row at `scored`; chat answers 429/503/502 | `tailor/index.ts:267`, `resume-assist/assist.ts:2490-2494` |
| Page model says one page, real PDF is two | Worker refuses to send; row stays `approved` | `worker/src/render-resume-pdf.ts:124-126` |
| JD must-haves span more than 7 skill groups | Extra must-have groups print as one-line groups; the page trim absorbs the line | `_shared/tailor/tailorer.ts:317-336` |
| Chat edit breaks a floor or the page | Whole answer refused, reply says why | `_shared/resume-edit/server-plan.ts:245-248` |
| Approve on an edited row whose re-audit errors | Approval held | `apps/web/src/features/approval/approveCheck.ts:72` |

## 7. Known gaps and open questions

- **Stale code comments:** `validator.ts:97` says a refused row "goes to audit_failed" (no such status; it goes to
  `failed`). `auditor/index.ts:312-313` says "nothing writes" `applications.master_version`, but the tailor writes it
  (`_shared/tailor/persist.ts:134`). `cover-letter/index.ts:14-15` says nothing invokes it; `satellites.yml` does.
- **`tailored_hash` is not built.** The column exists; nothing computes it.
- **Interview prep is not grounded** in the master ([interview-prep](../../functions/interview-prep.md)).
- **Re-tailor from `audit_flagged`** is a human-only edge with no UI lane wired.
- **Deploy state:** the 2026-12-02 tailor commits (`6bd612be` headline + line-fill, `d8933c0f` Skill_Ranking),
  `549f82d0` (skills + master headline) and `9b70fc9f` (detector stems) are on main; edge function deploy pending
  (D1) as of 2026-12-03. Check `updated_at` with MCP `list_edge_functions`.

## 8. Related docs

- [Tailor docs index](../../tailor/README.md)
- [Pipeline end to end](../../architecture/pipeline-end-to-end.md), [agents](../../architecture/agents.md)
- [Schema and status graph](../../db/schema-and-status-graph.md)
- [Edge functions reference](../../functions/README.md)
- [Web app](../../features/web-app.md), [approval queue](approval-queue.md)
- [AI and LLM usage](../../technical/ai-and-llm.md)
