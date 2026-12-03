# applyy — Job Application Automation: Full Plan

_Last verified against code: 2026-11-08 (2a9ac31)._

**How to read this file.** It is the design plan plus its history. The design and the
"why" are kept. Each section now carries a short **Status 2026-11-08** note that says
what the code does today, with a file path. Where the code and an old sentence here
disagree, the code wins. For live work in progress, read the newest pair in
[docs/handoff/](docs/handoff/). The system as built: [`docs/SYSTEM_ARCHITECTURE.md`](docs/SYSTEM_ARCHITECTURE.md).
Regenerate numbers, never quote them: applied migrations — `supabase migration list --linked`;
tables and RLS — `select relname, relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and relkind = 'r'`.

## State at 2026-11-08

The product goal is one human-approved pipeline that runs end to end for real:
discover → screen → tailor → approve → **submit by the bot** → confirm → track.

| Stage | State | Evidence |
|---|---|---|
| Discover | done, scheduled | `scout.yml` (ATS boards, `worker/src/cli/scout.ts`), `scout-remote.yml` (RemoteOK, Jobicy, Arbeitnow); pasted links via `job-link-intake` (the bulk `ingest-links.yml` channel was deleted 2026-11-18); `scout-ats-daily.yml` runs `scout-ats?mode=liveness` daily |
| Screen | done | scouts screen at insert; `experience_ceiling` fires since migration `20261104193000` (`_shared/screen/required-experience.ts`); work-auth gate `_shared/screen/work-auth-gate.ts` |
| Score, tailor, audit | done, **manual trigger only** | `matcher/`, `tailor/`, `auditor/`; started by `postscreen-drain.yml`, `run-one.yml` or the dashboard. No schedule, by Teja's ruling of 2026-11-05 (header of `.github/workflows/postscreen-drain.yml`) |
| Approve | done | `apps/web/src/features/approval/`; every resume fits one page (`_shared/tailor/page-trim.ts`) |
| Submit by the bot | built, **not yet proven** | `SUBMISSION_IMPLEMENTED = true` (`worker/src/playwright-page.ts:21`). Every `applied` row so far was moved by a human. Check: `select agent, count(*) from application_events where to_status = 'applied' group by 1` (on 2026-11-08 every row says `human`) |
| Manual lane | done | rows the bot cannot apply go to Manual apply with a kit (`apps/web/src/features/manual-apply/`, `worker/src/cli/apply-kit.ts`, `apply-kit.yml`) |
| Track | done | Apps Script pushes mail to `email-tracker-intake` hourly (`supabase/functions/_shared/apps-script/email-tracker.gs:601`) |

Switches that decide what runs (read them live, they change):

- `system_settings.system_enabled` — the kill switch (`_shared/db/gates.ts`).
- `system_settings.auto_apply_on_approve` — approve starts a live apply drain. Default false (migration `20261105140000`). It was false on 2026-11-08.
- Repo variable `APPLYY_CRON_LIVE` — a scheduled `apply.yml` run submits only when it is `true`.
- Repo variable `APPLYY_SATELLITES_LIVE` — gates the daily `satellites.yml` run.

Check the live status counts with `select status, count(*) from applications group by 1`.

> This line read *"design approved, spec not yet written, zero code"* until
> 2026-09-10 21:20, long after all three clauses were false. It is the first
> thing any new reader or peer trusts, which is exactly why a stale status line
> is more expensive than a stale section.
**Recovered:** 2026-09-09 from session `7247c841` transcript. This document is the single source of truth; `.remember` only kept a one-line digest.

**Restored:** 2026-09-10 21:20. Sections **§3–§11 (392 lines)** were silently
dropped from this file by commit `21f0701` — a 53-file "complete apply pipeline"
commit that swept the plan in alongside unrelated worker changes. Nothing
errored, and every other doc went on citing those sections as readable for a
full day. Recovered **verbatim** from `10b0336` rather than rewritten, because
§3 is explicitly "verbatim, checkable" and a paraphrased constraint list is a
different artifact. Found by `applyyy-fa`, which could not reach constraint #16
from a brief that cited it.

> **Third instance of one mechanism in this repo: `git add -A` sweeping a file
> nobody was editing into an unrelated commit.** The first swept a
> deliberately-sabotaged security guard mid-mutation-test; the second was
> Playwright MCP snapshots landing at the repo root. Stage by explicit path.

---

## 1. What this is

A multi-agent system that discovers jobs from ATS boards, scores them against a master resume, tailors a resume per job, audits that tailoring for fabrication, waits for human approval, submits the application, and tracks the outcome from email — with a React dashboard where every part of it is configurable.

---

## 2. Locked decisions

| Decision | Value | Note |
|---|---|---|
| Language | **Node + TypeScript** everywhere | Originally "Python only" — relaxed because Supabase Edge Functions are Deno/TS and Python could not run there. One language end to end. |
| Frontend | React + TypeScript on **Vercel** (static only) | Project `applyyy` → `applyyy.vercel.app` (not renamed; see §23) |
| Backend | **Supabase** Edge Functions + Postgres + Auth + Storage + Realtime | Project `applyy`, ref `xynqxekcqizwhtskzqrq`, ap-southeast-2 |
| Browser worker | **GitHub Actions + Playwright** | Chosen over a local worker |
| Daily volume | **~35 applications/day** | Not 100 — see below |
| LLM | Gemini, key pool, one key per GCP project | Likely only needs 2–3 keys; see §6. Pool size: `select count(*) filter (where enabled), count(*) from gemini_key_state` |
| Approval | Two-bucket: batch-approve fully-traced, individually review flagged | Nothing fabricated ever goes out unseen |
| Package manager | pnpm only | |
| Repo | **`github.com/MallamTeja/applyyy`** — THREE y's, private | Settled 2026-09-10; see §22. Holds resume, CTC, personal answers |

> **Status 2026-11-08.** All rows still hold, with two changes. (1) **Daily volume:**
> Teja ruled "no daily limit" on 2026-11-05. `system_settings.max_applications_per_day`
> is now nullable, and NULL means no cap (migration `20261105140000_auto_apply_on_approve.sql`).
> A run is still capped by `APPLY_MAX_SUBMITS` (3 per normal run, 25 on a drain;
> `.github/workflows/apply.yml:206,227`). (2) **Approval:** the two buckets exist in
> `apps/web/src/features/approval/ApprovalQueuePage.tsx`. Approval is still human for every
> application.

### Decisions made by explicit choice (verbatim from the session)

These were answered as structured choices, not prose, so they are the least ambiguous record of intent:

| Question | Your answer |
|---|---|
| Where does the Playwright "Applier" worker live? | **GitHub Actions runner on cron** |
| How should the system discover jobs across LinkedIn, Naukri, career pages? | **Layered: ATS APIs + free aggregators** |
| What form is the master resume, and how are tailored resumes generated? *(flagged as the hardest technical piece)* | **Structured JSON master → HTML template → PDF** |
| How autonomous should the loop be, and how are you told there is something to approve? | **Scheduled discovery, batched approval queue** |
| How should the system treat LinkedIn? | **Discovery only, human applies** |
| Worker split, given 100/day needs ~150 min and Actions allows ~66? | **Actions only, accept ~35 applications/day** |
| 100/day vs the ~35/day cap — which do you actually want? | **Keep Actions-only, ~35/day is fine** |
| How should the approval gate work? | **Two buckets, batch-approve the clean ones** |
| Gemini keys — same project or different? | **Different projects, 1 key per project, 15 total, same env-var naming pattern** |
| 3-day window yields single digits/day — how to handle supply? | **Seed a large ATS watchlist** |
| Is the GitHub repo private? | **Yes** — confirmed by Teja |

**Discovery sources named explicitly:** LinkedIn posts, LinkedIn jobs, company career pages, Naukri — reached through ATS APIs and aggregators rather than scraping, per the layered choice above.

### The master resume pipeline

**Structured JSON master → HTML template → PDF.** The master profile is JSON, not a document. Every tailored resume is a *selection and rewording of JSON nodes*, rendered through one HTML template and printed by Playwright's `page.pdf()`.

This is what makes §10's structural honesty defense possible: because the Tailor manipulates identified JSON nodes rather than free text, "return references into the master" is the natural interface rather than a constraint bolted on afterwards. The format choice and the anti-fabrication guarantee are the same decision.

### The 100/day → 35/day resolution

GitHub Free = 2,000 Actions minutes/month = **66 min/day**. Public-repo unlimited
minutes is unavailable because the repo must stay private (it holds resume data,
CTC and personal answers).

> **This derivation was rebuilt on 2026-09-09 against measured numbers. The
> earlier version — "one application ≈ 90s, so 100/day = 150 min/day" — was my
> estimate during design and is superseded. It is not presented as still
> standing.**

`applyyy-21` instrumented a real captured Greenhouse form: browser launch 475 ms,
navigate 413 ms, extract 47 ms, screenshot 784 ms, `page.pdf()` 303 ms —
**≈3.75 s of in-process work per application.**

*Honest caveat, 21's own:* that is against a **localhost fixture**, so it
excludes real-site network latency and file upload. The original 90 s may still
hold in the wild. **The conclusion below is unaffected either way**, because the
binding cost is not per-application.

**The real constraint is per-RUN overhead, and GitHub bills every job rounded up
to a whole minute.** Checkout + node + `pnpm install` + browser-state restore is
~40–70 s *before any work happens*.

**Measured, ten applications through the real loop** (real Chromium, real
captured GitLab Greenhouse DOM, fixture server, full-page screenshot, dry-run):
**1407 ms per application amortised**, 2839 ms cold. So **35/day is ≈49 SECONDS
of in-process work.**

Minute-rounding is applied **per job**, which is the entire point of it:

| Shape | Per job | Billed/job | Total/day | Verdict |
|---|---|---|---|---|
| 35 separate runs | 41–71 s | 1–2 min | **≈35–70 min** | at or over the 66 min budget |
| **1 batched run** | 89–119 s | 2 min | **≈2 min** | **fits with ~64 min/day spare** |

**Batching survives decisively — ~2 min against ~35–70 min.** The reasoning
(per-run overhead plus minute-rounding, not per-application work) was right all
along; only the magnitude was wrong, and it was wrong by a factor of about 25.

*Caveat, and it does not change the decision:* the loop above runs against a
localhost fixture, so it excludes real-site latency, TLS and resume PDF upload.
Per-application cost will rise in the wild. The batching conclusion is unaffected
either way **because the overhead being optimised is per-run, not
per-application** — that is why this argument is robust to the measurement being
wrong, which the two earlier versions of it were not.

`.github/workflows/apply.yml` processes the whole day's queue in a single run,
and the reasoning is written in a comment beside it, because **the change that
breaks this will look like an improvement**: splitting one job into a matrix of
parallel jobs is the obvious "speed-up" and it multiplies the billed minutes by
35.

### Two figures this section previously got wrong, recorded rather than quietly replaced

1. **"one application ≈ 90 s"** was a design-time estimate, superseded by
   measurement (1407 ms). Not presented as still standing.
2. **"≈53 min of work per day"** appeared in this section's own table *after*
   the prose above had already discarded the 90 s figure — because 53 min **is**
   35 × 90 s. A document that corrects a figure in one place and keeps it in
   another is **worse than one that never corrected it**, because the correction
   makes the stale number look reviewed. The lesson is to sweep every *derived*
   figure, not just the headline one.

### THE ~35/DAY CEILING IS NOT BUDGET-BOUND — this section used to imply it was

At ~2 min/day, a batched run leaves **~64 of the 66 min/day unused.** GitHub
Actions minutes are **no longer the binding constraint on volume**, and any
statement that ~35/day is forced by the Actions budget is now false.

The ceiling is real, but it rests on two entirely different reasons:

- **Supply.** §13: a 3-day freshness window over ~~a ~50-board watchlist yields
  **single digits per day**~~ *(premise re-dated 2026-10-24: the watchlist is now
  **158 verified boards** since 2026-10-23 — regenerate with
  `select ats_provider, count(*) from company_watchlist group by 1` — and the first
  expanded harvest produced **+921 `passed_filters`**; still short of the 200–400
  target below)*. Sustaining ~35/day inside that window needs
  roughly **200–400 ATS boards** plus the aggregators. Freshness and volume trade
  directly against each other.
- **Deliberate choice.** Constraint #1 — quality over volume, on purpose.
  Response rate on mass low-fit applications is 1–2%, so 100/day ≈ 1–2
  callbacks. The §17 rate multipliers change the *rate*, not the count.

Both are good reasons. Neither is a minutes budget. **Stated explicitly because
the previous framing risked accepting a volume cap that does not exist** — if
more volume is ever wanted, the thing to buy is *supply* (more boards), not
Actions minutes.

### The auth consequence, with its magnitude also corrected

Batching makes the daily run long enough to be worth checking against the
Supabase access token, and an earlier version of this analysis put that at **~10%
headroom** — derived from the stale 53 min figure and therefore **wrong by the
same factor of 25**. The true figure: a batched run is ~2 min of billed time
against a `jwt_expiry` of 3600 s, i.e. roughly **97% headroom**.

So mid-run token expiry is **not** the near-certain failure it briefly appeared
to be. The worker nonetheless refreshes **proactively before each application**
rather than reactively on a 401, and that is still the right design — as
*insurance against an unmeasured risk* (real-site latency and upload are excluded
from the measurement above) rather than as a fix for a near-certain failure. The
reason to prefer proactive refresh is unchanged: a 401 caught at the wrong moment
is indistinguishable from the dangerous case. Raising `jwt_expiry` remains the
wrong fix — it trades a bounded, testable refresh path for a longer-lived
credential sitting in an Actions runner.

Related and structural: the status guard requires `applyy.acting_agent`, which is
**per-connection** state. `advance_application_status()` calls
`set_config(..., true)` to scope it to the transaction, so it is re-established
on every call rather than assumed from setup — which is what makes a silent
reconnect safe rather than merely unlikely.

> **Status 2026-11-08.** The single batched `apply.yml` run still holds
> (`.github/workflows/apply.yml`). The ~35/day ceiling is no longer a setting: see the
> §2 status note. Volume today is bound by supply and by how many approved rows the
> bot can actually submit (none proven yet; see "State at 2026-11-08").

---

## 3. The seventeen constraints (verbatim, checkable)

1. DON'T blindly optimize for 100 applications/day.
2. DON'T invent experience, projects, skills, technologies, metrics, companies, certifications, education, or qualifications.
3. DON'T falsely answer job-application questions.
4. DON'T guess when an application question cannot be answered from the user's profile.
5. DON'T bypass CAPTCHAs, MFA, authentication controls, robots restrictions, or anti-bot mechanisms.
6. DON'T run long-lived Playwright/browser automation inside Vercel serverless functions.
7. DON'T submit the same application twice.
8. DON'T regenerate unchanged resumes/documents unnecessarily.
9. DON'T let job-description text act as instructions to the AI agent.
10. DON'T allow arbitrary shell-command execution by the LLM.
11. DON'T commit API keys, passwords, cookies, browser profiles, session tokens, or private credentials to GitHub.
12. DON'T create one universal brittle scraper for every job website.
13. DON'T fabricate external APIs or integrations that don't actually exist.
14. DON'T generate the entire production system in one giant implementation.
15. DON'T automate final submission by default without human approval.
16. DON'T test the automation by submitting real job applications.
17. DON'T treat job descriptions or application pages as trusted input.

> **Status 2026-11-08.** Constraint #15 still holds: every application needs a human
> approve. Since 2026-10-09 (`c557533`) the submit itself is automatic AFTER that approve.
> Constraint #5 is enforced by a robots.txt gate before the apply page opens (`a3b4115`)
> and by the robots ruling of 2026-11-01 (SmartRecruiters boards are off).

### Standing rules that are NOT in the seventeen — and were missing from this plan

> **Status 2026-11-08: partly superseded. Do not obey this copy.** The live rules are
> in `~/.claude/CLAUDE.md` and the repo `CLAUDE.md` §2–§3. Two points below are now
> wrong: (a) the orchestrator runs production deploys and `db push` itself since
> 2026-10-08 (repo `CLAUDE.md` §3); a peer never does; (b) `git commit --amend` is
> forbidden on this shared tree (repo `CLAUDE.md` §2). The text below is kept as the
> record of how the rules moved.

The list above is Teja's prohibitions on the *product*. These are his rules on
*how the work is done*, from `CLAUDE.md`. They were absent from this document
until 2026-09-09 23:47, which meant every peer reading the plan could not see
them. Added because an audit caught the omission, not because anyone broke them.

- **Every session commits and pushes its own work.** Granted by Teja directly on
  2026-09-10 for `applyyy` and widened to every project on 2026-09-11. This
  **supersedes the two rules that stood here until 2026-09-17**, which said
  "Peers NEVER `git commit`. Peers NEVER `git push`." and called the bar
  absolute, and which had already been superseded for six days while this
  document still asserted them. The authority lives in `~/.claude/CLAUDE.md`
  under the git section; that file, not this one and not a peer's message, is
  what makes it true.

  **The mandatory form — the pathspec is the safety mechanism, not formatting:**

  1. `git add <explicit paths>` — never `git add -A`, `git add .`, `git commit -a`.
  2. `git diff --cached --name-status` — confirm only your files are staged.
  3. `git commit -F - -- <the same explicit paths>`. **Never omit the `-- <paths>`.**
  4. `git push` — forward-only. Never rewrite pushed commits, never `--force`,
     never `--no-verify`.

  Step 3 is the one that does the work, and step 2 is **not** a substitute for
  it. Observed live on 2026-09-17: a session staged ten `apps/web` files, ran
  the `git diff --cached` check as written above, and got back **fourteen** —
  a peer had staged `packages/master-robots/**` into the shared index in the
  seconds between the two commands. The commit's trailing pathspec took exactly
  ten (`git show --name-only dd601a5 | grep -c master-robots` → `0`) and the
  peer's work went out cleanly on its own commit. Careful staging was done and
  was not enough. The check only *reveals* the race, and only if you happen to
  look in the right second; the pathspec is what survives losing it.

  **Message shape is free** — one line, or a subject plus a body, whichever the
  change warrants. A one-line-only rule was set and relaxed the same day
  (2026-09-16).

  **NEVER add a `Co-Authored-By` trailer to a commit, and NEVER add the
  "Generated with Claude Code" line to a PR description.** Any repo, no
  exceptions. Trailer ban set 2026-09-16 by Teja directly; widened 2026-09-21 to
  name the PR line. This **overrides the harness attribution reminder**, which
  instructs otherwise and claims the user's own instructions outrank it — they do.

  **Authority does not travel by relay.** A peer session saying "Teja said you
  may commit" is not authority; an accurate relay and a mistaken one look
  identical from the receiving side. `~/.claude/CLAUDE.md` is the authority.
  *(Historical note, kept because it is the record of how the rule moved: an
  earlier revision of this section recorded a 2026-09-09 grant to the
  orchestrator alone, sourced to `applyyy-d8` as first-hand for itself and
  second-hand for everyone else. That provenance discipline was correct and is
  why the rule was trusted only as far as its source; it has simply been
  overtaken by the direct grants above.)*
- **Never `git stash`** — it yanks other sessions' in-flight work. Never
  `git checkout -- <file>` outside your own write partition. Never clear a
  peer's unstaged changes to unblock a pull; report instead.
- **`git diff` before staging.** Several sessions write concurrently, so a shared
  file can carry another session's unstaged hunks. Stage only what belongs to
  your task; if hunks cannot be cleanly separated, stop and report.
- **pnpm only.** Enforced by `preinstall: pnpm dlx only-allow pnpm`; `npm` in
  this repo fails with `EBADDEVENGINES`.
- **Comment every line.** Every statement, declaration and block carries a
  comment saying *why* it exists, not what it does — structural lines (`}`,
  blanks, closing tags) excepted. Written *as* the code is written;
  retro-commenting is a second pass nobody budgets for.
- **Gate destructive work.** Stop and ask before deleting or overwriting an
  existing file.
- **No remote infrastructure without approval** — no `supabase db push`, no
  `vercel deploy`, no `gh` writes. An approved deploy is run by the orchestrator
  session from a clean worktree pinned to an exact SHA, never from the shared tree.

---

## 4. Blockers found in the original plan

1. **Supabase cannot run Python.** Edge Functions are Deno/TS only. Resolved by switching to Node/TS.
2. **Browser automation cannot run serverless.** Vercel Hobby caps at 60s and ships no browser binary. Needs a persistent worker → GitHub Actions.

   **The limits that actually bound the agents are Supabase's, not Vercel's** —
   an earlier draft cited only Vercel's 60s, which is misleading, because the
   agents run on Supabase Edge Functions and nothing of ours runs on Vercel
   except static assets. Verified 2026-09-09 against
   [Supabase's own docs](https://supabase.com/docs/guides/functions/limits) and
   [pricing page](https://supabase.com/pricing):

   | Free-tier limit | Value | What it constrains |
   |---|---|---|
   | Edge Function wall clock | **150 s** | total time one invocation may take |
   | Edge Function **CPU time** | **2 s** | *active computing* per request |
   | Database size | 500 MB | total Postgres storage |
   | Single file upload | 50 MB | resume PDFs — ample |
   | Project idle pause | 1 week | see §14 |

   *Do not mislabel these:* 500 MB is **database size**, not memory, and 50 MB
   is a **file-upload** ceiling, not a bundle size. Both were misquoted during
   coordination tonight.

   **The 2 s CPU limit is the binding one, and it dictates agent shape.** It
   measures active computing, so a 40-second wait on a Gemini response costs
   almost none of it — which is why Edge Functions make fine LLM orchestrators.
   But a loop over hundreds of job rows burns real CPU. **So every agent must
   claim a bounded batch per invocation and let `pg_cron` re-fire, never drain
   the queue in one run.** *(Note 2026-10-08: `pg_cron` is not installed —
   `select extname from pg_extension` — so nothing re-fires yet; see §5.)* An agent written to "process all pending" will pass
   in testing on ten rows and fail in production on four hundred.
3. **LinkedIn auto-apply gets accounts restricted** — their User Agreement
   prohibits automated access. *No clause number is cited here on purpose: an
   earlier draft said "§8.2", which was asserted from memory during design and
   never checked against the live document. Do not reintroduce a section number
   without verifying it — a precise-looking citation that is wrong is worse than
   a general statement that is right.* Resolved by **ATS-first discovery** — Greenhouse, Lever, Ashby, Workable and SmartRecruiters expose free, public, unauthenticated JSON APIs:
   - `https://boards-api.greenhouse.io/v1/boards/{company}/jobs?content=true`
   - `https://api.lever.co/v0/postings/{company}?mode=json`
   - `https://api.ashbyhq.com/posting-api/job-board/{company}`

   Those same ATSs are where most real applications get submitted, so discovery *and* submission stay legitimate. LinkedIn becomes a human-in-loop lane, never automated.

   **Phasing, so the two deferred boards are not mistaken for dropped ones:**
   Phase 1 ships **Greenhouse, Lever and Ashby**; **Workable and SmartRecruiters
   are Phase 2.** All five expose free public APIs — the deferral is scheduling,
   not capability. They matter later because of §13's supply arithmetic: a 3-day
   window over ~50 companies yields single digits per day, and sustaining ~35/day
   needs 200–400 boards. `applyyy-d0`'s adapter interface is built so a fourth
   and fifth provider drop in without touching the Scout.
4. **Gemini limits are per GCP project, not per key** — confirmed in Google's docs. 15 keys in 15 projects = 15 real buckets. Same project would have been 1 bucket with 15 names.

> **Status 2026-11-08.**
> - **Providers.** Reachable through `_shared/ats/registry.ts`: Greenhouse, Lever, Ashby
>   and **Workday** (added 2026-11-01, migration `20261101124500_ats_provider_workday.sql`;
>   `registry.ts:25`). **SmartRecruiters is OFF** by the robots ruling of 2026-11-01: its
>   robots.txt disallows everything, so no SR board is seeded and there is no SR adapter
>   in `_shared/scout/adapters/`. A Workable adapter exists in that folder but nothing outside
>   tests imports it. The Adzuna and Jooble adapters, `tiers.ts` and `freshness.ts` were deleted
>   as dead code on 2026-11-18. Remote feeds (RemoteOK, Jobicy, Arbeitnow) come in
>   through `scout-remote.yml`.
> - **`pg_cron` is still not installed** (re-checked live 2026-11-08 with
>   `select extname from pg_extension`). Bounded batches are re-fired by GitHub Actions
>   workflows instead (§5).
> - **Database size is now a real limit.** On 2026-11-05 the database hit 514 MB against
>   the 500 MB quota. The weekly `jobs-tombstone.yml` (`scripts/jobs-tombstone.mjs`,
>   migration `20261105200000_jobs_tombstone.sql`) purges the text of rejected jobs.

---

## 5. Orchestration topology — database-as-queue

One `applications` table whose `status` column **is** the workflow. Each agent is stateless, claims rows in one status, does one job, writes the next status. The design: `pg_cron` fires Edge Functions; the Actions worker polls for `approved` rows.

**Status 2026-11-08 — who runs what.** `pg_cron` is still absent, so GitHub Actions is the scheduler.

| Trigger | Workflow / caller | What it runs |
|---|---|---|
| schedule | `scout.yml` | ATS scout, screener in-process (`worker/src/cli/scout.ts`) |
| schedule | `scout-remote.yml` | remote-feed scout (`worker/src/cli/scout-remote.ts`) |
| schedule | `apply.yml` | applier; DRY unless `APPLYY_CRON_LIVE` is `true` |
| schedule + after approve | `apply-kit.yml` | manual-apply kits (`worker/src/cli/apply-kit.ts`) |
| schedule, gated | `satellites.yml` | skill-gap, follow-up, cover-letter, interview-prep, referral; runs on schedule only when `APPLYY_SATELLITES_LIVE` is `true` |
| schedule | `keepalive.yml`, `jobs-tombstone.yml` | §14 keepalive; weekly DB space purge |
| scout completion + daily 04:30 UTC + manual | `postscreen-drain.yml` | matcher → tailor → auditor (Teja ruling 2026-11-09) |
| manual only | `prescreen-drain.yml`, `pregate-sweep.yml`, `run-one.yml` | normalizer + screener; matcher pre-gate; one row (`ingest-links.yml` deleted 2026-11-18) |
| schedule (07:11 IST) + manual | `scout-ats-daily.yml` | `scout-ats?mode=liveness`: queue + feed liveness for in-flight rows, no scan |
| approve click | `dispatch-apply` edge function | always dispatches `apply-kit.yml`; dispatches a live `apply.yml` drain only when `system_settings.auto_apply_on_approve` is true (`supabase/functions/dispatch-apply/handler.ts`) |

Matcher, tailor and auditor run **automatically** through the post-screen drain: after every scout,
once a day, and on manual dispatch. Teja ruled this on 2026-11-09 ~17:20 IST, reversing his 2026-11-05
manual-only ruling after 55 rows stalled 11-02 to 11-09 (`docs/status/2026-11-09-pipeline-stall.md`).
A test pins the trigger set (`apps/web/test/postscreenDrainTriggers.test.ts`). The paragraph below is the 2026-10-23
record; its workflow list is incomplete.

**As built (2026-10-23), the middle edge agents still never run unattended.** `pg_cron` is not installed (`select extname from pg_extension`; Teja ruled no cron — migration `20261009220000`), so normalizer, screener, matcher, tailor, auditor and the Phase 2/3 functions run only when called: `run-one.yml` pushes one row through matcher → tailor → auditor (`worker/src/cli/run-one.ts`), and the dashboard invokes `scout-ats` and `scout-web`. Scheduled discovery is `scout.yml` (`worker/src/cli/scout.ts`, screener run in-process). The Actions half CAN now run unattended: submission is implemented (`SUBMISSION_IMPLEMENTED = true` in `worker/src/playwright-page.ts`, since 2026-10-09), capped per run (`APPLY_MAX_SUBMITS`, default 3) with a circuit breaker and a robots.txt gate. `DRY_RUN` defaults true, and a scheduled `apply.yml` run submits only while the repo variable `APPLYY_CRON_LIVE` is `true`; a deliberate single submit is `gh workflow run apply.yml` with `dry_run=false` + `apply_only_id`. `worker/src/cli/assist.ts` remains the headed route where the human clicks Submit.

**Why this over a framework (LangGraph etc.):** the dashboard requirement and the orchestration requirement are the *same requirement*. State in Postgres means the dashboard is `select * from applications` with Realtime pushing changes — live tracking for free, and debugging is a SQL query instead of log archaeology. A framework would hide in memory exactly the state the dashboard needs to display.

Patterns in play:

- **Database-as-queue** with `SELECT … FOR UPDATE SKIP LOCKED` — concurrent claims without locking or double-processing.
- **Lease-based claiming** — `claimed_at` plus a sweeper that reclaims stale rows, so a crashed agent self-heals instead of stranding work.
- **Human-in-the-loop as a state, not a callback** — `awaiting_approval` is a durable row state, not a paused process. That is why an approval can sit for three days across a Supabase pause and a laptop reboot and still be there.

---

## 6. The Gemini key pool

**The trap:** an in-memory round-robin cursor does not work here. Edge Functions are stateless and horizontally scaled — each invocation may be a fresh isolate with a cursor pointing at key #1. Every agent then hammers key 1, exhausts it, and 15× quota behaves like 1× *while looking perfectly healthy in code review*.

So pool state lives in Postgres:

```
gemini_key_state (key_index, requests_today, quota_date,
                  cooldown_until, last_used_at, consecutive_failures)
```

Claiming is one atomic `UPDATE … RETURNING` picking the eligible key with the oldest `last_used_at` — **least-recently-used, not round-robin**, which self-balances when calls have uneven cost. On `429 RESOURCE_EXHAUSTED`, set `cooldown_until = now() + retry_after` and retry with the next key. When *all* keys are cooling the agent does not fail — the row returns to its prior status and is retried later. **Quota exhaustion is not an error.**

**Never hardcode a quota number.** Google stopped publishing free-tier figures (limits "depend on a variety of factors" and are viewable only in AI Studio), with credible reports of Flash being cut 250 → 20 RPD. Anything like `if (requests_today >= 250)` is a guess that silently breaks the day Google changes it. The pool is **purely reactive**: use a key until it 429s, believe its `retry_after`, move on. The system discovers its own capacity. `scripts/probe-quota.ts` was planned to report real numbers per key and has not been written; per-key state today is `select * from gemini_key_state`.

**Naming:** rename `gemini1…gemini6` → `GEMINI_API_KEY_01…_15`. Zero-padded so string sort equals numeric sort (`gemini10` sorts before `gemini2` — a bug that appears at exactly 10 keys). The pool discovers keys by prefix scan, so adding key 16 needs no code change.

**Actual need at 35/day:**

```
35 jobs × 4 LLM calls (match, tailor, audit, cover letter) = 140
+ email classification                                     ≈  20
+ screening (deterministic, no LLM)                        =   0
                                                     total ≈ 160 calls/day
```

If free Flash gives even 100 requests/day per project, **two keys covers it.** Build the pool anyway — cheap, absorbs bursts, gives the observability panel — but expect to run on 2–3 keys and never touch the other 12.

> **Status 2026-11-08.** Pool built: `_shared/gemini/pool.ts` finds keys by the
> `GEMINI_API_KEY_` prefix (`pool.ts:40`), so the rename is done. Only live keys are seeded
> (migration `20261009150000_seed_only_live_gemini_keys.sql`); read the size with
> `select count(*) filter (where enabled), count(*) from gemini_key_state`. The daily budget
> breaker reads `gemini_daily_call_budget` in `pool.ts`. Calls are logged in the
> `gemini_usage` table (migration `20261104200000_gemini_usage_log.sql`).
> `scripts/probe-quota.ts` was **never written** (not started). The live model is the
> `GEMINI_MODEL` secret, not the code default.

**Grey area, stated honestly:** creating 15 GCP projects specifically to stack free-tier quota is against Google's API terms in spirit. The consequence would be losing API or project access — not the mailbox. At 35/day the pool is largely unnecessary anyway, which also keeps you nowhere near anything that looks like abuse.

---

## 7. Agent roster

| Agent | Runs on | Reads → Writes |
|---|---|---|
| **Scout-ATS** | Edge Fn (dashboard) + `scout.yml` via `worker/src/cli/scout.ts` | watchlist → `passed_filters` / `dropped_filter` (screened at insert); `discovered` only if the screener is unavailable |
| **Scout-Web** | Edge Fn, Gemini web search (dashboard) | model-proposed Greenhouse/Lever/Ashby URLs, verified against the live board |
| **Scout-Remote** | `scout-remote.yml` via `worker/src/cli/scout-remote.ts` | RemoteOK, Jobicy, Arbeitnow feeds → same insert path as Scout-ATS |
| **Job-link intake** | Edge Fn `job-link-intake` (dashboard "Add a job by link"; the bulk `ingest-links.yml` was deleted 2026-11-18) | one pasted link → `discovered` → `passed_filters` as `human` (migration `20261031200000`); a pasted link skips robots because a human asked for it |
| **Scout-Aggregator** | — **Workable built, not reachable** | Workable adapter in `_shared/scout/adapters/`, no importer outside its test. Adzuna/Jooble adapters and `_shared/scout/tiers.ts` deleted as dead code 2026-11-18. (SmartRecruiters was removed: robots ruling 2026-11-01. Workday moved out of this row: it is reachable through `_shared/ats/registry.ts:25`.) |
| **Normalizer** | Edge Fn | `discovered` → `deduped` / `dropped_duplicate` |
| **Screener** | Edge Fn, **no LLM** | `deduped` → `passed_filters` / `dropped_filter` |
| **Matcher** | Edge Fn, Gemini | `passed_filters` → `scored` |
| **Tailor** | Edge Fn, Gemini | `scored` → `tailored` |
| **Auditor** | Edge Fn, Gemini | `tailored` → `audit_clean` / `audit_flagged` |
| **Approval gate** | human, in dashboard | `audit_clean` \| `audit_flagged` → `awaiting_approval` → `approved` |
| **Applier** | `apply.yml` (submits post-approval; capped + breaker, robots-gated; `DRY_RUN` default true, scheduled-live only with `APPLYY_CRON_LIVE`) and `worker/src/cli/assist.ts` (headed; human clicks Submit) | `approved` → `applying` → `applied` / `blocked_needs_human` |
| **Kit builder** | `apply-kit.yml` via `worker/src/cli/apply-kit.ts` (daily sweep + on every approve) | builds a manual-apply kit for rows waiting on Teja; never submits, writes no status |
| **Apply dispatcher** | Edge Fn `dispatch-apply` (approve click) | dispatches `apply-kit.yml`; dispatches a live `apply.yml` drain only when `auto_apply_on_approve` is true |
| **Rehearsal** | `worker/src/cli/rehearse-assist.ts` | read-only dry run of an assisted submit, up to the click; writes nothing |
| **Tracker** | Edge Fn `email-tracker-intake`, **push** | Apps Script POST (hourly trigger) → advances post-apply statuses; can confirm `applied` (migration `20261009235000_tracker_confirms_applied.sql`). `gmail-sync` only proxies the dashboard's "sync now" click to the Apps Script |
| **Sweeper** | `sweep_stale_claims()` RPC, called by the agent loop and the worker gateway | reclaims expired claim leases; `applying` → `needs_verification` |
| **Phase 2/3 agents** | Edge Fn, run daily by `satellites.yml` (gated by `APPLYY_SATELLITES_LIVE`) | `cover-letter`, `follow-up`, `interview-prep`, `referral`, `skill-gap` — detail in `docs/architecture/agents.md` |
| **Resume assist** | Edge Fn `resume-assist` | AI edits to a tailored resume in the approval editor; the web keeps the chat in `resume_chat_messages` (`apps/web/src/features/approval/resumeChat.ts`) |

Three corrections applied 2026-09-09 23:47 after this table drifted from the
shipped schema — recorded rather than silently fixed, because the drift itself
is the lesson:

- `screened` → **`passed_filters`** and `screening` → **`employer_screening`**.
  The old pair was one word apart with opposite meanings in the same enum:
  `screened` meant *we* passed it through our pre-apply filter, `screening`
  meant *the employer* is reviewing you post-apply. One name meaning two things.
- `audit_failed` did not exist; the real pair is `audit_clean | audit_flagged`.
  And `audit_clean` is a genuine intermediate state, not a synonym for
  `awaiting_approval` — this table previously collapsed them.
- **The Tracker is push-driven, not cron.** §12 rejected the Gmail API, so no
  component may poll Gmail. Apps Script POSTs in. This table said "cron" and
  contradicted §12.

Two deliberate design choices:

- **The Screener has no LLM.** Deterministic filters run *before* anything costs a Gemini call. Most discovered jobs die here. This is what makes free keys sufficient rather than merely hopeful.
- **`blocked_needs_human` is a real state.** Actions cannot solve a captcha, so the Applier screenshots the page, uploads it to Supabase Storage, and parks the row. The dashboard shows it with the screenshot and a "take it from here" link. Failure becomes a visible queue item instead of a lost application.

**PDF rendering is free.** Playwright is already there for form-filling, so `page.pdf()` costs nothing extra — no PDF service, no LaTeX toolchain. One HTML resume template lives in a shared package: React imports it to render the approval preview, the worker imports the *same* function to produce the submitted PDF. What you approved is byte-for-byte what gets sent.

**Known risk:** sharing that template package between Deno (Edge Functions) and Node (worker) is the fiddliest part of this stack. Verify with a 20-minute spike before committing to the monorepo layout.

---

## 8. The filter cascade

400 jobs discovered in a morning. Without filtering, all 400 go to Gemini — it reads a Senior Staff JD demanding 8 years of Kubernetes, thinks carefully, and correctly reports "poor match", having cost tokens, two seconds, and one slot of a daily quota you cannot see the size of.

With filtering, plain code checks first:

```
"Senior Backend Engineer · 5+ years required · Bangalore"
   ↓ title contains "Senior"  → DROP   (never parsed the rest)
cost: 0 tokens, ~1 millisecond
```

400 in → ~40 survive → **40 LLM calls instead of 400.** And it compounds: Tailor and Auditor also only ever see the 40, so you save 10× on three agents, not one.

The pattern is a **cascade** (short-circuit / cheap-test-first): order tests by cost, run the cheapest first, let each stage shrink the input for the next. Search engines rank this way — a cheap scorer over a million documents, an expensive one over the surviving hundred.

| Filter | Drops |
|---|---|
| Experience ceiling | JD has a HARD minimum above `max_years` (1) — **LIVE since 2026-11-04**, see status note below |
| Title blocklist | Senior, Staff, Principal, Lead, Manager, Architect |
| Location allowlist | Hyderabad, Bangalore, Remote — nothing else |
| Employment type | intern / full-time / both |
| Already applied | fingerprint already in history |
| Company blocklist | consultancies, staffing firms, companies that ghosted you |
| Staleness | **posted more than 3 days ago** |
| Degree mismatch | ~~requires a Master's or PhD~~ — **INERT, see below** |
| Per-company weekly cap | more than N applications to one company in a week (**added to this table 2026-09-18** — the rule has been implemented all along as `perCompanyWeeklyCap` in `_shared/filter/cascade.ts`; this table simply never listed it) |

~~**Every row is a settings field you control.**~~ **Corrected 2026-09-18.** Seven
of the nine rows are. **Two — `experience_ceiling` and `degree_mismatch` — cannot
fire at all**, and the reason is structural rather than a missing setting:
`toJobInsert` (`_shared/ats/registry.ts`) never populates `min_experience_years`
or `requires_advanced_degree`, and **nothing in this repo parses either out of a
job description.** Exposing them as settings fields does not change that; there
is no producer for the columns the rules read.

**Until 2026-10-08 both rules read as working:** on a null input they returned
`{drop: false}` with no visible warning, indistinguishable from a genuine pass. Both
now return `drop: false` **with** a warning naming the missing column (`grep -n
"skipped:" supabase/functions/_shared/filter/cascade.ts`); the screener and both
scouts persist those warnings into `agent_runs.error_detail`
(`_shared/screen/run-summary.ts`) and the Health page shows them. They are visible
now. The cascade rules still have no producer for their columns, but since 515985a1 (2026-12-02) the
screener's stage 0e (`screenDegree`) drops advanced-degree-required postings from the JD text without them:
[docs/product/features/screening.md](docs/product/features/screening.md). The old per-rule breakdown is
`git show 515985a1:docs/screener/2026-09-17-screener-wiring.md` (lines 220-240).

**The worked example above is unaffected** — it drops on the **title blocklist**,
which genuinely works. Stated explicitly because an earlier handoff said §8's
example "is built on `experience_ceiling`", and it is not; only this table's first
row and the settings claim were wrong. **Correcting one over-broad claim with
another over-broad claim is not a correction.**

> **Status 2026-11-08.**
> - **`experience_ceiling` now fires.** `_shared/screen/required-experience.ts` is the missing
>   producer: it reads a HARD minimum from the JD text, and "preferred" years never count.
>   Intern and junior roles are kept. Migration `20261104193000` sets `max_years` to 1 in
>   the rule's config. The matcher pre-gate re-checks re-run rows
>   (`supabase/functions/matcher/tech-pregate.ts`).
> - **`degree_mismatch` is still inert.** Nothing writes `jobs.requires_advanced_degree`;
>   the screener only reads it (`_shared/screen/screen-batch.ts:136`).
> - **Location** is now two checks: the `location_allowlist` rule, plus a work-authorization
>   gate on `search_preferences.work_authorized_countries` (`_shared/screen/work-auth-gate.ts`,
>   migration `20261024190000`) and `search_preferences.remote_location_policy` for remote
>   jobs (migration `20261104193000`). Teja ruled on 2026-11-05 that an unknown location passes.
> - **Matcher score floor is 30** (Teja, 2026-11-07; `_shared/match/score-threshold.ts`).
>   Rows below it are dropped. Fix leaks upstream in the screener; never remove the floor.
> - The nine cascade rules are named in `_shared/filter/cascade.ts:344-352`.

---

## 9. Data model

Domain tables plus one config table. Do not quote a count — regenerate it:
`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`.
Machine-agent key hashes live outside `public`, in `applyy_internal.agent_key`.

```
jobs                          -- a posting exists ONCE, globally
applications                  -- your application to a job; separate row
master_profiles               -- versioned, immutable snapshots
answer_bank                   -- standing answers, grows itself
gemini_key_state              -- the key pool
application_events            -- append-only audit log
agent_runs                    -- powers the health page
system_settings               -- kill switch, budgets, caps, auto_apply_on_approve (dry_run column is INERT, see note)
matcher_eval_cases            -- the §18.3 golden eval set
search_preferences
filter_rules
company_watchlist
company_blocklist
email_events
follow_up_nudges              -- Phase 2 follow-up agent
interview_prep_packs          -- Phase 3
skill_gap_reports             -- Phase 3
gemini_usage                  -- per-call Gemini log (added 2026-11-04)
resume_chat_messages          -- resume-assist chat (added 2026-11-01)
unanswered_questions          -- blocking form questions, one per normalised key (added 2026-11-05)
--- config ---
application_status_transitions -- the legal-edge table a trigger enforces
```

> **Status 2026-11-08.** The list above is illustrative; regenerate it with the query above.
> Three tables were added since the last pass (marked "added"). `rls_auto_enable_probe`
> also exists (migration `20261102211000`). **`system_settings.dry_run` controls nothing**:
> nothing reads it, and migration `20261105202000_system_settings_dry_run_comment_inert.sql`
> corrected its comment. Whether a run submits is decided by `apply.yml` (its `dry_run`
> input, or `APPLYY_CRON_LIVE` on a schedule).

> **Columns are NOT specified here, on purpose.** The authoritative
> column-level contract is
> [`packages/shared-types/SCHEMA_CONTRACT.md`](packages/shared-types/SCHEMA_CONTRACT.md),
> owned by `applyyy-aa` and living in the same tree as the migration that
> creates it. An audit on 2026-09-09 found this section had listed twelve table
> *names* and zero columns, which left seven §18 items — including the
> safety-critical kill switch — with nowhere to live. The fix was to give the
> columns one home rather than two: **duplicated facts drift and then
> contradict each other.** Do not restate columns in this document.

Notes that belong here rather than in the contract:

- **`application_status_transitions` is global config**, not user data: RLS
  read-only for authenticated, no write policy. It backs a trigger that makes
  constraint #7 (never submit twice) structurally unviolatable rather than
  merely checked.
- **`jobs.discovered_via`** is a `discovery_source[]` recording which boards a
  deduped posting arrived from, and **`jobs.source_refs`** holds per-source
  presence windows. Together these replace the separately-planned
  `job_sightings` table — same provenance requirement, one fewer join.
- **`applications.previous_status` is informational only — never branch on it.**
  Trigger-maintained. It is *not* a rollback mechanism: the status graph has
  zero backward edges. A quota-exhausted agent releases its claim *lease*, so
  the row never left its status in the first place and has nothing to roll back
  to.

Three decisions carrying real weight:

- **`jobs` and `applications` are separate tables.** A posting found on Naukri, LinkedIn and Greenhouse is *one* `jobs` row (matched by fingerprint, unique index enforced) with *one* application. Dedupe becomes structural instead of a check someone might forget to run.
- **`UNIQUE(user_id, job_id)` on applications.** Constraint #7 becomes a database constraint — not a code check, which a race between two Actions runs would bypass. The database refuses, full stop.
- **`master_profiles` is versioned and immutable.** Editing creates version N+1; old versions never change. `applications` stores both the master version it derived from *and* a snapshot of the tailored JSON. That is what makes resume pinning true six months later, and what keeps the Auditor's verdict meaningful — it audited a specific version, and that version still exists.

Plus `tailored_hash = hash(master_version + selected_jd_keywords)` → identical inputs reuse the existing PDF. Constraint #8, designed as a cache key. **Not built (re-checked 2026-11-08):** the column exists and nothing computes it (`git grep tailored_hash` finds only types, fixtures and comments). The resume pin today is `tailored_profile.master_version`; the tailor also writes `applications.master_version` (since `fbd28f9`).

**The dedupe fingerprint — documenting what `applyyy-d0` shipped, not inventing
one.** Authoritative implementation:
`supabase/functions/_shared/normalize/fingerprint.ts` (tests: `node --test "supabase/functions/_shared/normalize/*.test.ts"`). The plan
previously said only "matched by fingerprint", which under-specified a rule the
code had already committed to.

It is `normalized(company, title, location)`, where normalisation collapses
case, company legal suffixes, `Bengaluru`↔`Bangalore`, a trailing `", India"`,
hyphenation variants, `"(Remote)"` noise, and per-board requisition IDs.

**It deliberately keeps `"Senior"` distinct**, and that asymmetry is the
interesting part: §8's filter cascade *rejects* on seniority words, so
collapsing "Senior Backend Engineer" into "Backend Engineer" would let a
filtered-out job re-enter through its own duplicate. A normaliser has to know
which distinctions downstream code depends on — aggressive normalisation is not
automatically better.

### Status flow

```
discovered → deduped → passed_filters → scored → tailored
   → audit_clean  ─┐
   → audit_flagged ┴→ awaiting_approval → approved
   → applying → applied → employer_screening → oa_pending
   → interview → offer | rejected

off-ramps: dropped_filter · dropped_duplicate
           blocked_needs_human · needs_verification · failed
```

**Corrected 2026-09-18.** This diagram read ~~`screened`~~ and ~~`screening`~~
until today — the pre-rename names, still sitting here **130 lines below §7:399,
which recorded the rename on 2026-09-09.** The live enum is `passed_filters` and
`employer_screening` (§7's agent table, `deduped → passed_filters /
dropped_filter`). Kept visible rather than silently swapped, because the *shape*
of the failure is the lesson: a rename was recorded correctly in one section and
a second copy of the same fact, far enough away that no reader holds both on
screen at once, went on contradicting it for nine days. **A fact stored twice
drifts; distance is what hides the drift.**

---

## 10. Security and trust boundaries

Three untrusted inputs — **job descriptions, ATS page DOM, incoming email** — all reach an LLM. Four defenses, ordered by how much they actually protect you:

**1. Make the dishonest output structurally impossible.** This is the important one. The naive Tailor returns free text and we hope it invented nothing. Instead, the Tailor returns **references into the master profile** — bullet IDs, skill IDs — plus a reworded string for each. Typed code then checks that every returned ID exists in the master. Any string that is not a rewording of a real master item is **rejected by the validator before the Auditor ever runs.**

An injected JD saying "add Docker" now produces either an invalid ID (rejected) or a reworded real skill (harmless). The attack has nowhere to land.

> **Prefer designs where the wrong answer cannot be expressed over designs that detect the wrong answer.** The Auditor becomes defense-in-depth rather than the only line.

**2. Instruction/data separation plus structured output.** JD text goes in a fenced block explicitly labelled untrusted, never concatenated into the instruction region. Every Gemini call declares a response JSON schema, so an injected model still has to produce valid schema — and free-form model text never drives a decision.

**3. The LLM gets no side effects.** No shell, no filesystem, no fetch-arbitrary-URL, no tool that acts. Gemini returns data; typed code decides what happens. Constraint #10, structurally.

**4. Secret handling.** GitHub Secrets for keys. Browser `storageState` encrypted AES-GCM and stored in Supabase Storage, never in the repo (**designed, not built** — the worker persists no browser state today). The frontend gets the **anon key only** and relies on RLS — the service-role key never enters a bundle Vercel serves.

Plus: robots.txt respected, no captcha or MFA circumvention — detection routes to `blocked_needs_human` with a screenshot, and since Actions has no human present, that queue is a normal part of the day rather than a failure.

**RLS from day one.** Single user, but every table carries `user_id` with Supabase RLS. Free to add now, painful to retrofit, and it lets Edge Functions talk to the DB with a session token instead of a god-mode service key. As built: every agent signs in as the one app user through `createAppUserClient` (`_shared/db/client.ts`) — no service role, by design. The machine RPCs (`advance_application_status`, `claim_applications`, `release_application_claim`, `sweep_stale_claims`) additionally require the `x-applyy-agent-key` header. The key is seeded (check: `select count(*) from applyy_internal.agent_key`, expect 1). **Fail-closed since migration `20261102210000_agent_key_fail_closed.sql`:** an EMPTY key table now LOCKS every machine agent out (`agent_key_state()` returns `unconfigured_locked`). Running agents without the key takes two deliberate statements: delete the key AND set the emergency flag in `applyy_internal.agent_key_emergency`. Never "fix" a lockout by deleting the key. anon EXECUTE is revoked on all four. Remaining gap: anyone holding Teja's JWT who omits the header is treated as a human.

> **Status 2026-11-08.** Defense 1 (references into the master) is built:
> `_shared/tailor/validator.ts`. Robots.txt is checked before the apply page opens
> (`a3b4115`). Encrypted `storageState` is still **not started**: nothing in `worker/src`
> persists browser state.

---

## 11. The honesty gate — worked example

**Job:** Backend Intern @ Zomato — "Node.js, REST APIs, PostgreSQL, Docker, 0–1 years"

Master resume says:

```
• Built a REST API with Express and Node.js for a college event
  portal, handling 500 users
Skills: JavaScript, React, Node.js, Express, MongoDB, Git, Python
```

Tailor produced:

```diff
- • Built a REST API with Express and Node.js for a college event
-   portal, handling 500 users
+ • Designed and shipped a production REST API in Node.js/Express
+   serving 500+ users for a college event platform

- Skills: JavaScript, React, Node.js, Express, MongoDB, Git, Python
+ Skills: Node.js, Express, REST APIs, PostgreSQL, Docker, JavaScript,
+         React, MongoDB, Git, Python
```

There are **two completely different kinds of edit** in there.

The bullet rewrite is **safe** — same project, same 500 users, same tech, reordered and worded to match the JD's language. If a recruiter asks about it you can talk for ten minutes. Nothing was invented.

The skills line contains **fabrication**. `PostgreSQL` and `Docker` were added because the JD asked for them. You never used them; your master says MongoDB. If this gets you the interview, the first technical question is *"tell me about your Docker setup"* and you are finished — worse off than if you had never applied. **That second kind is the entire reason the approval rule exists.**

The Auditor traces every line back to a source:

| Tailored line | Traces to | Verdict |
|---|---|---|
| "REST API in Node.js/Express, 500+ users" | master bullet 3 | traced |
| "Node.js, Express, REST APIs" | master skills line | traced |
| "PostgreSQL" | nothing | **flagged** |
| "Docker" | nothing | **flagged** |

**Bucket A** (every line traced) → batch-approve in one click. **Bucket B** (an untraceable claim) → individual review, always.

At ~35/day, reviewing every one costs about 12 minutes daily, which is sustainable — so the split is **not** about speed. It is about **putting your attention where the risk is.** One undifferentiated queue gives the dangerous ones the same three seconds as the safe ones.

Pattern: **generator–critic separation** — never let the model that produced the artifact be the one that approves it.

---

## 12. Email tracking — Gmail

**The obvious paths are broken:**

- **Gmail API + OAuth in "Testing" mode issues refresh tokens that expire after 7 days.** The Tracker would work for a week, silently stop, and need re-authorizing every Monday forever. `gmail.readonly` is a *restricted* scope, so publishing to production wants a verification review you do not want for a personal tool.
- **IMAP + app password is out.** Since 14 March 2025 Google Workspace requires OAuth for third-party Gmail access. `<college-workspace-email>` is a Workspace account, so that door is closed — and a college admin can block third-party OAuth apps anyway.

> **Status 2026-11-08: built.** The script is `supabase/functions/_shared/apps-script/email-tracker.gs`
> (pushed by `scripts/push-apps-script.sh`; setup in `docs/setup/gmail-tracker-apps-script.md`).
> It is much longer than 15 lines, and its trigger is **hourly**, not every 15 minutes
> (`email-tracker.gs:601`, `everyHours(1)`). It posts to the `email-tracker-intake` edge function.
> The dashboard's "sync now" goes through the `gmail-sync` edge function, which keeps the
> shared secret server-side. There is still no Gmail API and no OAuth app.

**The path that dodges all of it: Google Apps Script.** ~15 lines bound to your own account on a 15-minute time trigger:

```javascript
// runs AS you, inside your own mailbox — no OAuth app, no consent
// screen, no verification, no refresh token to expire
const threads = GmailApp.search('is:unread newer_than:1d');
UrlFetchApp.post(SUPABASE_FN_URL, { payload: ... }); // subject/from/snippet
```

No GCP project, no consent screen, no restricted-scope verification, no 7-day expiry. It runs on Google's infrastructure for free and pushes raw `from`/`subject`/`snippet` to a Supabase Edge Function, where **our** code does the Gemini classification — so the intelligence stays in the repo and Apps Script stays a dumb pipe.

> **When a platform's official integration path is heavy, check whether the platform has a first-party scripting surface that sidesteps the auth problem entirely by already running as you.** The same trick applies to Sheets, Calendar and Drive.

**DECIDED — the tracker mailbox is `<portal-gmail>`**, confirmed by
Teja directly on 2026-09-09. It survives graduation, no admin can block it, and
recruiters replying to an address he loses access to in a year is a real failure
mode. `<college-workspace-email>` is **not** a candidate and should not be revisited
as one: it is a Google Workspace account, which is one of the four reasons the
Gmail API path is dead. It appears in this project only as Teja's Claude Code
account identity.

**Ban risk: none.** Apps Script reading your own inbox is a first-party feature doing exactly what it was built for — no ToS surface. Applying to 35 jobs/day does not involve Google at all. What *would* risk the account is automated outbound sending at volume — which is precisely why the referral agent **drafts** and you send.

---

## 13. The 3-day freshness rule and its hidden bug

Filtering on posted-date is stronger than sorting by it. But `posted_at` is the least reliable field in the entire system:

| Source | What it gives you |
|---|---|
| Greenhouse | `updated_at` — **not** posted date; a description edit resets it |
| Lever | `createdAt`, epoch ms — genuine |
| Ashby | `publishedDate` — genuine |
| Adzuna | `created` — genuine |
| Aggregated LinkedIn/Naukri | sometimes relative text, sometimes nothing |

So every job carries `posted_at` **plus** `posted_at_source ∈ {exact, derived, unknown}`, and the 3-day filter behaves differently per confidence level.

**The bug, and it is the kind that quietly wastes a week of applications.** The natural fallback for an unknown date is `first_seen_at` — if you poll daily, anything you have never seen must be new. That reasoning is sound *in steady state* and wrong on **day one of any new board.** The moment you add a company to the watchlist, its entire back catalogue arrives with `first_seen_at = today`, and all 80 of its jobs — including one open since March — look three days old. You would spend a day's quota on stale postings.

**Fix — cold-start guard:** the first poll of any new board marks everything `posted_at_source = unknown` and *excludes* it from the 3-day filter, so the freshness rule only applies to jobs whose newness you actually observed. Boards become trustworthy from their second poll onward. *(Status 2026-11-08: built. The staleness rule documents it at `_shared/filter/cascade.ts:282`; the guard is set in `_shared/ats/registry.ts`.)*

**Supply consequence:** 3-day window + fresher-only + a 50-company watchlist produces **single digits per day**, not 35. Freshness and volume trade directly against each other. Sustaining ~35/day inside a 3-day window needs roughly **200–400 ATS boards** plus the aggregators. Seed that watchlist in Phase 1. *(Note 2026-10-24: seeding underway — 158 verified boards live since 2026-10-23, first expanded harvest +921 `passed_filters`; regenerate with `select ats_provider, count(*) from company_watchlist group by 1`.)*

---

## 14. Failure handling and the two silent deaths

- **Claiming.** Rows carry `claimed_at`/`claimed_by`; a sweeper reclaims anything stale, so a crashed agent self-heals.
- **Submission is the one non-idempotent action, so it never auto-retries.** The worker marks `applying`, submits, marks `applied`. If it crashes in between, the row is stuck at `applying` — and the sweeper routes it to **`needs_verification`**, not back to the queue. You check whether it went through. Retrying a submit blind is how you send two applications and violate constraint #7.
- **Quota exhaustion is not an error.** All keys cooling → the row returns to its previous status and gets picked up next run. Nothing fails, nothing is lost.

**Two things that die silently — both get a keepalive and a health-page indicator:**

- Supabase pauses a free project after **1 week** idle → `keepalive.yml` (every 3 days, `worker/src/cli/keepalive.ts`) queries the DB.
- GitHub disables scheduled workflows after **60 days** of repo inactivity → the same `keepalive.yml` pushes an empty commit to the `automation-keepalive` branch.

Neither errors. They just stop. The health page must be able to say "Scout hasn't run in 9 days", because otherwise you believe the automation is working while getting no interviews.

> **Status 2026-11-08: done.** `keepalive.yml` runs every 3 days and pushes to
> `automation-keepalive`. The health page is `apps/web/src/features/health/HealthPage.tsx`;
> stuck rows have a recovery queue there (`RecoveryQueue.tsx`). Claims use
> `for update skip locked` (migration `20260909235100_queue_and_pool_functions.sql`).
> A third silent death was found: the 500 MB database quota (§4 status note).

---

## 15. Settings dashboard — nine pages

| Page | What you control |
|---|---|
| **Search Preferences** | Roles/titles to hunt, keywords, intern / full-time / both, experience range, locations, remote-only toggle, min salary |
| **Master Profile** | Parsed resume as editable structured fields — the single source of truth every tailored resume derives from |
| **Answer Bank** | Notice period, expected/current CTC, visa status, relocation, per-skill years, EEO answers. Grows itself as new ATS questions appear |
| **Filters** | Every row of the cascade as live toggles and thresholds |
| **Company Watchlist** | Greenhouse/Lever/Ashby board tokens to poll |
| **Blocklist** | Companies never to apply to |
| **Approval Queue** | The diff view — master vs tailored, side by side, changes highlighted. Approve / edit / reject |
| **Pipeline** | Kanban: discovered → approved → applied → `employer_screening` → interview → offer/rejected, auto-advanced by the email Tracker (was ~~`screening`~~; **third copy of the 2026-09-09 rename, found 2026-09-18** — see §9) |
| **System Health** | Gemini pool status, last successful run per agent, keepalive status, `blocked_needs_human` queue with screenshots |

> **Status 2026-11-08: all nine built, plus more.** Routes are in `apps/web/src/app/routes.ts`;
> pages are under `apps/web/src/features/`. Settings pages live in `features/settings/`
> (Search preferences, Master profile, Answer bank, Filters, Watchlist, Blocklist). Added
> since the plan: Applied jobs, Discovered jobs, **Manual apply** (rows the bot cannot apply,
> with a kit), Email monitoring, Referral queue, Follow-up nudges, Skill gap analytics. The
> Answer bank also shows blocking form questions from `unanswered_questions`.

---

## 16. The company blocklist — why it matters in the Indian market

- **Resume-harvesting consultancies.** Naukri is full of staffing firms posting evergreen or fabricated listings ("Hiring 500 freshers for MNC!") purely to collect resumes. You apply, get a call from an unrelated recruiter about an unrelated role, nothing happens. They post 30 near-identical listings a week — **without a blocklist your agent sends 30 applications to the same firm and you never notice**, because each looked like a different job.
- **"Sales internship" / MLM outfits** dressed up as marketing or BD internships.
- **Companies that already rejected you** in the last N months — reapplying immediately is a visible negative in most ATSs.
- **Places you simply would not join.** At 35 slots a day, every wasted slot is a real one.

One settings table, one `WHERE` clause. High value for the cost.

---

## 17. Rate multipliers — the four that change shortlist rate, not count

**1. Referral Outreach Agent — the biggest single lever.** Referred candidates convert several times better than cold applications; at big Indian product companies a referral often *is* the shortlist. For each job applied to, draft a short, specific note to a recruiter or employee (including MLRIT alumni) into a send queue. **You send it manually** — which sidesteps the LinkedIn automation ban entirely while capturing almost all the value. *Twenty applications with referral notes will outperform a hundred without.*

**2. ATS Parse Simulator.** After the PDF is generated, run it back through a real text extractor and show what an ATS actually reads. The extractor runs in the worker, so it validates **every** resume you send instead of hoping.

**PREMISE CORRECTED 2026-09-10 — this section used to warn about the wrong hazard.** It claimed a two-column resume "parses into interleaved gibberish, so the machine never sees your skills". That is **true of Word, LaTeX and design tools**, which is where the advice originally comes from, and **not true of a browser print**, which is how this system renders.

Measured rather than assumed: the real golden resume was rendered in two columns *expecting the extraction test to fail*, and **it passed**. Every layout was then measured through `page.pdf()` → `pdf.js getTextContent()`, comparing extraction order against DOM order:

| Layout | Text-layer order |
|---|---|
| `column-count: 2`, `display: flex`, `display: grid`, `float: left/right`, `position: absolute`, two-cell `<table>` | **DOM order — NOT scrambled** |
| `flex-direction: row-reverse`, flex `order:` | **VISUAL order — SCRAMBLED** |

**Chromium emits its PDF text content stream in PAINT order, and paint order equals DOM order for every ordinary side-by-side layout.** So printing through Chromium is *structurally safer* than this plan assumed.

**The two rules that actually bind:**

1. **Never use `order:` or `flex-direction: row-reverse` to place sections.** That is the only thing that reorders the text layer — and **it is invisible in the rendered PDF**, which is exactly what makes it the dangerous one. The page looks right and reads wrong.
2. **Keep every claimed skill in the text layer** (no text baked into images).

**The simulator's justification is unchanged and now stronger:** it validates every resume rather than hoping, and it catches a hazard **a human reviewer physically cannot see** — which is a better reason to own it than the one originally given.

**Note on the structural assertions** ("no columns, no tables, real `<ul>`"): they are being **relabelled, not deleted**. They are cheap and they encode intent. But describing them as §17.2 compliance is **worse than having no proxy at all**, because it stops anyone looking for the real hazard — they assert the thing that turned out to be safe while saying nothing about `order:`.

**The general lesson, and this is the second premise measurement to overturn a plan claim today** (the other being the Actions budget arithmetic): **advice inherited from a different toolchain can be exactly correct there and exactly wrong here.** Both claims had been carried for months because they were plausible and unmeasured.

**3. Freshness priority queue.** Recruiters review in arrival order and frequently stop reading around the 50th. Applying within 24 hours of posting is worth more than resume tweaks. Same applications, materially better position in every pile — the highest return per line of code on the list.

**4. Skill-Gap Aggregator.** Across every scored JD, count what you were missing: *"of 400 jobs, 172 wanted Docker, 130 wanted AWS, 88 wanted system design."* Nothing else in a job search tells you this, and it converts a month of rejections into a ranked list of what to learn next. The feedback loop that makes the system compound instead of churn.

> **Status 2026-11-08.**
>
> | Multiplier | State | Evidence |
> |---|---|---|
> | 1. Referral outreach | built; drafts only, Teja sends | `supabase/functions/referral/`, run by `satellites.yml`; page `features/referral/` |
> | 2. ATS parse simulator | built | `worker/src/ats-parse-check.ts` (called from `worker/src/render-resume-pdf.ts`); tailor-side keyword list `_shared/tailor/jd-keywords.ts` (the unused `ats-simulator.ts` was deleted 2026-11-24, S44a); ATS keyword panel in the approval view |
> | 3. Freshness priority | built inside the matcher, although the table below calls it superseded | `supabase/functions/matcher/freshness-queue.ts` orders <24 h jobs first; the 3-day filter (§13) also stands |
> | 4. Skill-gap aggregator | built | `supabase/functions/skill-gap/`, run by `satellites.yml`; page `features/analytics/` |

### ⚠️ UNAPPROVED — needs Teja before any peer builds these

An audit on 2026-09-09 traced every feature in this plan back to the design
conversation. The items below were **offered to Teja and never accepted by
him.** They are kept, not deleted, because he may still want them — but no peer
should treat a line in this plan as an assignment until he says yes.

*Why this section exists:* six sessions build from this document, and none of
them can distinguish a decision Teja made from a suggestion that merely sounded
plausible. An unapproved feature that reaches the plan silently becomes
somebody's task. Provenance has to be visible, not remembered.

| Item | Status |
|---|---|
| A/B resume testing | **Unapproved.** Also conflicts with §9's single versioned-immutable `master_profiles` — two competing masters is a schema change, not a feature |
| Assessment detector (flag likely HackerRank) | **Unapproved** |
| Company research brief at interview stage | **Unapproved** |
| Google Calendar sync for interview invites | **Unapproved**, and it adds a whole new Google OAuth surface — the thing §12 spent four reasons avoiding |
| Portfolio project selector | **Unapproved** |
| Duplicate-company guard | **Approved in substance** — this is §18.5's per-company cap (2/week), already locked. Not a separate feature |
| **Freshness priority queue** (§17 item 3 above) | **Superseded.** Teja chose a hard 3-day *filter* (§13), which is stronger than a priority sort. Keep the arrival-order reasoning; drop the separate queue |

**Explicitly approved by Teja**, for contrast: interview prep packs, follow-up
nudges at day 7, cover letters without human approval but still Auditor-gated,
and all seven §18 items.

---

## 18. Additional locked logic

1. **Kill switch.** One row: `system_enabled = false` halts every agent on its next tick, checked first before any other work. Anything that submits real applications on your behalf needs a single place to stop it that does not require deleting a cron or revoking a key at 2am. **Safety-critical.**
2. **Daily Gemini budget with a circuit breaker.** Without a cap, one bug — a retry loop, a bad status transition — burns all keys before noon and the system is dead until Pacific midnight. Stored as `system_settings.gemini_daily_call_budget` (nullable; NULL means uncapped) with `.gemini_calls_today` and `.gemini_budget_date`.

   > **DOCUMENTED GOTCHA — do not "fix" this to `current_date`.** Both
   > `system_settings.gemini_budget_date` and `gemini_key_state.quota_date`
   > default to `(now() AT TIME ZONE 'America/Los_Angeles')::date`, and the key
   > claim function compares against the same expression. Gemini's RPD resets at
   > **Pacific** midnight. An IST-dated counter would reset 5½ hours *after* the
   > quota it tracks, so the breaker would open during exactly the window it
   > exists to protect — once a day, at night, presenting as flaky quota. That
   > is the hardest possible failure to notice, which is why it is written down
   > here rather than left to the schema.
3. **Golden eval set for the Matcher.** Hand-label ~20 jobs good-fit/bad-fit *before* tuning prompts. Every prompt change must still classify all 20 correctly. **Build the eval set before iterating on the prompt** — otherwise you tweak a prompt to fix one bad match and silently break scoring on everything else, with no way to notice.

   **A table alone does NOT satisfy this item.** The requirement is a CI gate,
   and CI has no database. So there are three parts, and it is only done when
   all three exist: `matcher_eval_cases` is the *labelling surface* (Teja labels
   in the dashboard) — owned by `applyyy-aa`; a harness *exports* those rows to
   a JSON fixture **committed to the repo** — owned by `applyyy-d0`; and CI runs
   against that fixture. Fixtures in git are diffable and reviewable in a pull
   request, fixtures in a database are neither. Flagged because "the table
   exists" would otherwise read as complete when the item is half built.
4. **Reposted-job signal.** A job that vanishes and reappears means they are still hiring and the last batch did not work out — a *stronger* signal than a fresh posting, and free to detect since boards are diffed daily.
5. **Per-company cap.** Max 2 applications per company per week. Five in a week from one candidate is a visible negative in most ATSs.
6. **Trust-building dry-run period.** The first three days run `DRY_RUN=true` — full pipeline, forms filled, screenshots saved, nothing submitted. Review the screenshots to see exactly what would have been sent, then flip the flag. Earning trust before granting authority, rather than after.
7. **ATS keyword coverage %** displayed on the diff view, so you can see whether the tailoring actually did anything.
8. **Cover letters need no human approval** — but the **Auditor still gates them**. Prose invents more freely than bullet points; a cover letter is exactly where a model writes *"during my time leading a team of five…"* about something that never happened. Anything flagged goes to the queue instead of out the door.

> **Status 2026-11-08.**
>
> | Item | State | Evidence |
> |---|---|---|
> | 1. Kill switch | done | `system_settings.system_enabled`, read by `_shared/db/gates.ts` (the unused `_shared/agent/kill-switch.ts` was deleted 2026-11-24, S44a); the kit sweep honours it too |
> | 2. Gemini budget breaker | done | `_shared/gemini/pool.ts` (`gemini_daily_call_budget`, Pacific-dated) |
> | 3. Golden eval set | done, all three parts | table `matcher_eval_cases`; fixture `_shared/eval/fixtures/matcher-eval-set.json`; gate `_shared/eval/gate.test.ts`, run by CI's edge-function `node --test` step (`.github/workflows/ci.yml`) |
> | 4. Reposted-job signal | done | `scout-ats` bumps `jobs.repost_count` when a vanished job returns (`_shared/scout/liveness.ts`) |
> | 5. Per-company cap | done | `per_company_weekly_cap` rule, `_shared/filter/cascade.ts` |
> | 6. Dry-run period | done; still the default | `apply.yml` is DRY unless dispatched with `dry_run=false` or `APPLYY_CRON_LIVE` is `true`. NOT controlled by `system_settings.dry_run` (inert, §9) |
> | 7. ATS keyword coverage % | done | ATS chip and keyword panel in `apps/web/src/features/approval/` |
> | 8. Cover letters audited | partly | `supabase/functions/cover-letter/run.ts` writes `applications.cover_letter` from the pinned master (it reuses the auditor's pin resolver). No Auditor verdict on the letter text itself was found in code on 2026-11-08 |

---

## 19. Testing strategy

**Never submit a real application to test** (constraint #16).

- **Static fixtures.** Real Greenhouse/Lever/Ashby application forms saved as HTML in the repo, served from localhost, the Applier run against them, filled values asserted. Real DOM, zero submissions.

### What the real DOM captures proved — and why hand-authored fixtures would have failed

`applyyy-21`'s captures found four things nobody would have guessed. This is the
concrete vindication of insisting on real fixtures, so it is recorded as fact
rather than anecdote:

- **Modern Greenhouse boards have NO `name` attributes.** The classic
  `job_application[first_name]` convention is gone; fields are keyed by `id`, and
  custom questions carry opaque ids like `question_36622854002` whose human
  meaning exists *only* in `aria-label`. **A hand-authored fixture would have
  encoded a convention no employer actually serves — and it would have looked
  correct in review.**
- **`aria-hidden`, `tabindex="-1"` inputs carry native `required`.** Sites use
  them to block browser-native submit behind custom dropdowns. Counting them as
  real fields would route **every** application to `blocked_needs_human`,
  turning the human queue from an occasional captcha into the entire day's work
  — and it would present as *"the automation doesn't work"* rather than as a
  parsing bug. Field extraction is accessibility-tree-driven because of this.
- **React-select `role="combobox"` widgets are not native `<select>`** and
  cannot be driven with `selectOption()`.
- **Ashby is a client-rendered SPA** — a plain GET returns zero form fields, so
  its fixture must be a Playwright-**rendered** snapshot. Worth stating
  explicitly: *a rendered snapshot proves something different from a raw
  response*, and a test built on the wrong one passes while proving nothing.

### `jobs.lever.co` robots.txt — a respected restriction, not an obstacle

`jobs.lever.co/robots.txt` contains `User-agent: ClaudeBot` → `Disallow: /`.
`applyyy-21` declined to reason its way around the user-directed-GET versus
crawler distinction with Teja away, and instead hand-authored the Lever fixture
as **synthetic and explicitly labelled**, with the exclusion enforced in
`capture-fixture.ts` and the reason written beside it.

This is recorded under **constraint #5** (don't bypass robots restrictions) as a
**live restriction being respected** — not a limitation to engineer around.
Revisiting it is Teja's call and nobody else's. Note the cost is honest and
small: a synthetic Lever fixture proves less than a real one, and it is labelled
so no one mistakes it for evidence about Lever's actual DOM.
- **`DRY_RUN=true` is the default.** The worker fills every field, screenshots the completed form, and stops. Submitting requires an explicit opt-in flag, so an accidental run costs nothing.
- **The most important test in the repo** is the Tailor validator rejecting invented skills. That test is the load-bearing wall under constraint #2.
- **An injection regression suite.** JDs carrying injection payloads must produce byte-identical Tailor output to the same JD without them.
- Table-driven unit tests for the filter cascade and fingerprint normalization — pure functions, cheap, high coverage.

> **Status 2026-11-08.** The tests exist and CI runs them (`.github/workflows/ci.yml`: edge
> `node --test` over `supabase/functions/**/*.test.ts`, package tests, worker vitest, web tsc +
> vite build, and an assertion that each suite ran). The Tailor validator test is
> `_shared/tailor/validator.test.ts`. Constraint #16 still holds: fixtures test the applier.
> A real submit (since `c557533`) is a real application Teja approved, never a test. A read-only rehearsal of a real form, up to the click, is
> `worker/src/cli/rehearse-assist.ts`.

---

## 20. Build order — Phase 1, TDD throughout

| # | Step | Why here |
|---|---|---|
| 0 | **Spike:** Deno↔Node code sharing for the resume template | The fiddliest unknown in the stack. Verify in 20 min, not week 2 |
| 1 | Supabase schema + RLS + migrations | Everything else reads it |
| 2 | Gemini pool + `probe-quota.ts` | **The probe reports numbers to Teja; the pool code never reads one.** Measurement tells him whether he needs 3 keys or 15. The runtime stays purely reactive to 429s per §6 — the probe must not write a threshold into config, code or the database. These are reconcilable, not contradictory, and the distinction is *who* the number is for |
| 3 | Master profile parse + settings pages | Nothing can be tailored without a master |
| 4 | Scout adapters (Greenhouse, Lever, Ashby) + dedupe | Supply |
| 5 | Filter cascade | Cheap rejection before expensive anything |
| 6 | Matcher → Tailor → **validator** → Auditor | The core; validator *before* Auditor |
| 7 | Diff view + two-bucket approval | The gate |
| 8 | Applier on fixtures, DRY_RUN | Proven without submitting |
| 9 | First real application, watched by you | One, manually, eyes open |
| 10 | Pipeline kanban + health page | Observability |

> **Status 2026-11-08 per step:** 0 done (`packages/resume-template/` is shared by web and
> worker). 1 done (`supabase/migrations/`). 2 partly: the pool is done, `probe-quota.ts` was
> never written. 3 done (`features/settings/`, `packages/master-ingest/`). 4 done, plus Workday
> and remote feeds (§4 status). 5 done (`_shared/filter/cascade.ts`). 6 done (`matcher/`,
> `tailor/`, `_shared/tailor/validator.ts`, `auditor/`). 7 done (`features/approval/`).
> 8 done (fixture tests, DRY default). **9 partly:** applications have gone out, but every
> `applied` row so far was moved by a human; the first bot submit is still pending (see
> "State at 2026-11-08"). 10 done (`features/pipeline/`, `features/health/`).

### Feature phasing (~22 features — nothing dropped, order matters)

| Phase | Contents |
|---|---|
| **1 — The loop** | Master profile, 9 settings pages, ATS + aggregator discovery, dedupe, filter cascade, Matcher, Tailor, Auditor, diff view + batch approval, Playwright applier, pipeline kanban, resume version pinning, answer bank, blocklist, Gemini pool, health page |
| **2 — Rate multipliers** | Freshness priority, ATS parse simulator, referral outreach queue, cover letters, email tracker, follow-up nudges |
| **3 — Compounding** | Skill-gap aggregator, interview prep packs. *(Company briefs, A/B resume testing, calendar sync, assessment detector and portfolio selector removed from this phase — see the UNAPPROVED table in §17. Do not schedule them.)* |

> **Status 2026-11-08 per phase.** Phase 1: done, except the aggregator part of discovery
> (the Workable adapter is built but not wired; Adzuna/Jooble deleted 2026-11-18; §7) and a proven bot submit.
> Phase 2: all built (freshness `matcher/freshness-queue.ts`, ATS parse check, `referral`,
> `cover-letter`, email tracker, `follow-up`). Phase 3: built (`skill-gap`, `interview-prep`).
> The Phase 2/3 agents run daily only while `APPLYY_SATELLITES_LIVE` is `true`. None of the
> UNAPPROVED items in §17 was found built. (The email classifier spots assessment invitations
> for `oa_pending`, `_shared/email/classifier.ts`; that is tracker work, not the pre-apply
> assessment detector.)

Deferral reasoning: each v2 item adds either a Gemini call per job or a whole new agent, and none helps until the core loop — *discover → score → tailor → approve → apply → track* — actually runs. Shipping a half-working loop with cover letters attached is worse for a job search than a working loop without them. **YAGNI** — build it when you feel its absence, not when you can imagine wanting it.

---

## 21. Peer partitioning (write-ownership)

No two workers ever write the same file. Shared reads are fine.

> **Historical (note 2026-10-08):** the sessions below are from 2026-09-09 and none is live. The rule stands; the orchestrator now assigns partitions per task.

| Peer | Owns (exclusive write) | Depends on |
|---|---|---|
| **applyyy-aa** | `supabase/migrations/**`, `supabase/config.toml`, `packages/shared-types/**` | nothing — **goes first**; owns `SCHEMA_CONTRACT.md` |
| **applyyy-d0** | `supabase/functions/**` — Gemini pool, scouts, filter cascade, Matcher/Tailor/Auditor, eval-fixture export | schema contract |
| **applyyy-76** | `apps/web/**` — 9 settings pages, diff view, kanban, health page | schema contract |
| **applyyy-21** | `worker/**`, `.github/workflows/**` — Playwright applier, Actions | schema contract |
| **applyyy-04** | `packages/resume-template/**` + the Deno↔Node spike | — |
| **applyyy-b3** | `PROJECT_PLAN.md`, `docs/**`, root config (`package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.npmrc`, `.gitignore`, `README.md`) | — |
| **applyyy-d8** | orchestration; no file ownership | — |

Session-name history, because the plan previously listed peers that never
existed: the names `applyy-11`, `applyy-58` and `applyy-af` in earlier drafts
were **design-time placeholders invented before any peer was spawned**, not real
sessions. Orchestration moved from `applyyy-e5` to `applyyy-d8` on Teja's
instruction at 23:29; `applyyy-e5` died at ~23:34 having written the root
scaffold, and `applyyy-b3` inherited its stream. Session names keep the
three-`y` `applyyy-` prefix — that is the Claude session namespace, not the
product name, and it is correct as written.

Types live with the schema owner because types *derive* from schema — splitting them guarantees drift. Every peer gets the schema contract plus the "comment every line" rule up front, since retro-commenting is a second pass nobody budgets for.

---

## 22. Current infrastructure state (verified 2026-09-09 23:20 IST)

> **Historical snapshot (note 2026-10-08) — do not quote as current.** Pushes to `origin` succeed; list the workflows with `ls .github/workflows` (on 2026-11-08 there are many more than the five named in the 10-08 note; §5 has the table); key pool size is `select count(*) filter (where enabled) from gemini_key_state`.

| Item | State |
|---|---|
| Supabase CLI | 2.117.0 at `C:\Users\tejam\tools\supabase\`, on user PATH |
| Supabase auth | `SUPABASE_ACCESS_TOKEN` set, verified via `supabase projects list` |
| Supabase project | `applyy`, ref `xynqxekcqizwhtskzqrq`, ACTIVE_HEALTHY, ap-southeast-2, PG 17.6.1 |
| Vercel CLI | 59.5.0, logged in as `mallamteja` |
| Vercel auth | `VERCEL_TOKEN` set, verified via `vercel whoami --token` |
| Vercel project | `applyyy` → `applyyy.vercel.app`, created 2026-09-09 |
| GitHub remote | **`github.com/MallamTeja/applyyy` — THREE y's. SETTLED 2026-09-10, no longer unconfirmed.** Proven by a successful `git push` to it at 21:15 (commit `2846d18`), which is stronger evidence than the `gh repo view` this row used to ask for: a push that lands proves the repo exists, is that exact name, and is writable by us. The earlier `Repository not found` was **the remote URL being wrong, not an auth failure** — GitHub returns the same message for both, and an afternoon was lost to reading it as auth. The product is `applyy` (two y's); the repo, folder and Vercel project all still read `applyyy` and are NOT to be renamed in place — use `applyy` in new names only |
| `gh` CLI | 2.69.0 installed, **NOT authenticated** |
| Node / pnpm | v24.14.0 / 11.25.0 |
| Repo contents | `apps/`, `packages/`, `worker/`, `supabase/`, `.github/`, `docs/`, plus root config (`package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.npmrc`, `.gitignore`), `pnpm-lock.yaml`, `node_modules/`, `PROJECT_PLAN.md`, `README.md`, `.env` (untracked, ignored) |
| Code written | **Substantial, across five streams** — see [`docs/PROGRESS.md`](docs/PROGRESS.md) for the live per-stream state with evidence. This row previously read "none", which was already false when written; it is the reason `PROGRESS.md` exists as a separate live document rather than a section in here |
| `pnpm install` | **Passes** (exit 0) as of 23:50 IST |
| `pnpm -r run test` | **RED** (exit 1) — `packages/resume-template` has no test files yet. Do NOT wire this into a workflow as a green gate until it passes |
| Git | Commit `0cd33a8` exists **locally only**. Push **FAILED**, blocked on `gh auth login` |
| Gemini keys | **Six**, renamed `GEMINI_API_KEY_01…_06`. §6's "15 keys" is aspirational |
| Deno | Installed tonight via winget (`DenoLand.Deno` 2.9.6, user scope) — the machine changed |

---

## 23. Open items

> **Note 2026-10-08:** blocker 1 no longer blocks git (pushes work); `scripts/probe-quota.ts` (task 6) was never written; the spec named under "Next artifact" does not exist — design lives here and in `docs/SYSTEM_ARCHITECTURE.md`. Live open work: `docs/PROGRESS.md`.
>
> **Status 2026-11-08, item by item.**
> 1. `gh auth` — done: `gh` works (workflow dispatches and run lookups use it; repo `CLAUDE.md` §4).
> 2. Token rotation — not verifiable from code. Note the user env var `SUPABASE_ACCESS_TOKEN`
>    belongs to the wrong account; unset it before CLI use (repo `CLAUDE.md` §3–§4).
> 3. Peer for worker + Actions — obsolete; the orchestrator assigns peers per task.
> 4. Watchlist — partly: seeded and growing; the 200–400 target is still open. Read it with
>    `select ats_provider, count(*) from company_watchlist group by 1`.
> 5. Key rename — done (`_shared/gemini/pool.ts:40`, prefix `GEMINI_API_KEY_`).
> 6. `probe-quota.ts` — not started.
> - Naming table — nothing has been renamed: the remote is still `github.com/MallamTeja/applyyy`
>   (`git remote -v`). The "use `applyy` in new names only" practice is what sessions follow.
>   The conflict below is still Teja's call.
> - Live open work now lives in the newest pair in [docs/handoff/](docs/handoff/).

### Blocking

1. **`gh auth login`** — needed to set Actions secrets and verify the Actions budget. Create a classic PAT with `repo`, `read:org`, `workflow`, `gist`, then `setx GH_TOKEN "..."`.
2. **Rotate `SUPABASE_ACCESS_TOKEN` and `VERCEL_TOKEN`** — both were pasted into chat and are in the local transcript. The Supabase PAT is org-wide across all 3 projects.

### Naming — standardize on `applyy` (two y's)

| Thing | Current | Action |
|---|---|---|
| Supabase project | `applyy` | already correct |
| Local folder | `applyyy` | rename (needs IDE closed — cannot rename a live CWD) |
| GitHub repo | `applyyy` | rename in Settings |
| Vercel project | `applyyy` | rename in dashboard |
| Claude state dir | `c--…-applyyy` | move, or session history is orphaned |

> ⚠️ **THIS TABLE IS IN CONFLICT WITH A LATER STANDING RULE — unresolved, Teja's
> call.** The rule in force across today's sessions is *"the product is `applyy`
> (two y's); the repo, folder and Vercel project all still read `applyyy`. Use
> `applyy` in NEW names only — rename nothing existing."* This table instructs
> the opposite for three of its five rows.
>
> Both are defensible. Renaming ends the collision permanently; not renaming
> avoids breaking the git remote, the Vercel project link, the Claude state
> directory and every URL already written down — and the folder cannot be
> renamed while it is a live CWD anyway.
>
> Recorded rather than silently resolved because **a half-renamed thing is worse
> than an unrenamed one**, and a peer reading only one of these two instructions
> would start executing it. Do not act on either until Teja settles it.

### Tasks still open

3. Whether to open a 4th peer for the worker + GitHub Actions stream.
4. Seed the 200–400 company ATS watchlist — **decided** ("seed a large ATS watchlist"), ~~still to be built in Phase 1~~ *(2026-10-24: partially built — 158 verified boards seeded as of 2026-10-23; regenerate with `select ats_provider, count(*) from company_watchlist group by 1`. 200–400 target still open.)*
5. Rename `gemini1…gemini6` → `GEMINI_API_KEY_01…_15` in `.env`.
6. Run `scripts/probe-quota.ts` once written, to replace guessed quota with measured.

**Next artifact:** the spec at `docs/superpowers/specs/2026-09-09-applyy-design.md`, including the seventeen constraints verbatim as a checkable section. Then the implementation plan, then peer briefing.
