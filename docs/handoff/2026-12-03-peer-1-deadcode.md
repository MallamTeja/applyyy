# Peer 1 (applyyy-0c) — F2 dead-code wipe, 2026-12-03

Base: HEAD = `515985a1`, after the F1 units in `2026-12-03-peer-1-wip.md` were listed (no file overlap with them).
Method: a fresh scan per partition (web; supabase/functions; worker + packages + scripts + workflows). Before every
cut, `git grep -nw <name>` over the WHOLE repo (worker/ and apps/web import function code by relative path), plus
`scripts/retailor-claude` (untracked, imports `_shared/tailor` and `auditor`). Kept anything a closed-union or
shape-control test uses. F2 + X1 (the orch's stale-comment list from peer 2's bridge §7) together:
41 files, +110 / −978 lines. Base for the commit: origin/main `73c0916b` (U1–U9 committed; U4 held in the tree).

## Pathspec (one commit; do NOT include `_shared/tailor/prompt.ts` or `prompt.test.ts`, which are U4, held)

`.github/workflows/apply-kit.yml .github/workflows/ci.yml .github/workflows/prescreen-drain.yml .github/workflows/scout.yml apps/web/src/data/supabase.ts apps/web/src/data/useAuth.ts apps/web/src/features/approval/AiEditPanel.css apps/web/src/features/approval/aiEdit.ts apps/web/src/features/discovery/WebScoutPanel.css apps/web/src/features/followup/FollowUpNudgesPage.tsx apps/web/src/features/settings/companyCatalog.ts apps/web/test/apiContracts.test.ts apps/web/test/auth.test.ts apps/web/test/manualApplyResolveE2e.test.ts apps/web/test/pageFitEdit.test.ts apps/web/test/support/e2eDist.ts docs/README.md docs/audit/2026-11-24-dead-code-audit.md docs/audit/2026-11-24-master-v52-audit.md docs/ops/2026-11-05-self-hosted-runner.md docs/product/README.md docs/product/glossary.md docs/product/history-timeline.md docs/product/roadmap-and-open-gaps.md docs/product/user-journey.md docs/product/vision-and-why.md packages/resume-template/README.md packages/shared-types/src/enums.ts supabase/functions/_shared/ats/registry.ts supabase/functions/_shared/http/transport.ts supabase/functions/_shared/interview-prep/prep-generator.ts supabase/functions/_shared/resume-edit/attest-skill.ts supabase/functions/_shared/resume-edit/page-fit-edit.test.ts supabase/functions/_shared/resume-edit/page-fit-edit.ts supabase/functions/_shared/resume-edit/save-tailored-edit.ts supabase/functions/_shared/robots/last-good-store.ts supabase/functions/_shared/tailor/validator-ats.ts supabase/functions/_shared/tailor/validator.ts supabase/functions/auditor/index.ts supabase/functions/cover-letter/index.ts supabase/functions/email-tracker-intake/index.ts supabase/functions/follow-up/index.ts supabase/functions/jd-refetch/handler.ts supabase/functions/matcher/tech-pregate.ts supabase/functions/rls-proof/index.ts supabase/functions/scout-web/core.ts supabase/functions/scout-web/handler.ts worker/src/apply-kit-sweep.ts worker/src/ats-parse-check.ts worker/src/cli/scout.ts worker/test/postscreen-drain-workflow.test.ts`

`validator-ats.ts` is a TRACKED deletion: stage it with `git add -- supabase/functions/_shared/tailor/validator-ats.ts`
(git records the removal), then commit with the same pathspec.

## Deleted

Peer 2: remove every item below from the docs.

**Files**
- `supabase/functions/_shared/tailor/validator-ats.ts` (132 lines): zero importers. Listed as safe by S44 but not removed then.

**Exports / functions**
- `_shared/resume-edit/page-fit-edit.ts`: the T10 card-preview cluster `AddedItem`, `OverflowPreview`,
  `PREVIEW_ADDED_REF`, `withAdded`, `overflowPreview`, `previewAdd`, `overflowNotice`, and `applyAllNotice`
  (114 lines), plus their tests in `page-fit-edit.test.ts` and `apps/web/test/pageFitEdit.test.ts` (6 tests). They fed the chat
  Apply cards and the "Apply all" button that Teja's S44a ruling removed (05585479). KEPT: `planBatch`, `trimNotice`,
  `fitEditToOnePage` (live in server-plan.ts and ApprovalQueuePage.tsx).
- `_shared/interview-prep/prep-generator.ts`: `buildFallbackPrepPack` (62 lines with its import).
- `apps/web/src/data/supabase.ts`: `requireSupabase` (26 lines).
- `apps/web/src/data/useAuth.ts`: `isSessionValid` (15 lines) + its 6 test cases (auth.test.ts, apiContracts.test.ts).
  Its docstring claimed it ran before authenticated requests; nothing ever called it.
- `apps/web/src/features/settings/companyCatalog.ts`: `NO_BOARD_FOUND_PORTAL_UNKNOWN`,
  `NO_BOARD_FOUND_WORKDAY_BELIEVED`, `POLLABLE_COMPANIES`. KEPT: `isPollable`, `PollableCompany`, `PROBED_ABSENT_COMPANIES`.
- `worker/src/ats-parse-check.ts`: `ATS_CHECK_AGENT` (+ its now-unused `AgentName` import). KEPT: `checkAtsReadability`
  (LIVE since c0fcebe4 via render-resume-pdf.ts — the 11-24 audit's "only tests call it" is now wrong) and `extractPdfText`.

**CSS classes**
- `AiEditPanel.css`: `.ai-chat__group`, `__ops`, `__op`, `__op--applied`, `__hold`, `__change`, `__where`, `__old`,
  `__new`, `__audit`, `__audit--clean`, `__done`, `__op--rejected`, `__not-done` (127 lines; the S44a Apply-card styles).
- `WebScoutPanel.css`: `.web-scout__input--block` (the pasted-text box; intake is link-only since 85ef531).

**Stale comments corrected (no code change)**
- Per-company weekly cap (removed 2026-11-10) no longer described as active: `scout-web/core.ts:331`,
  `scout-web/handler.ts:345`, `_shared/ats/registry.ts:265`, `:344`, `packages/shared-types/src/enums.ts:345`
  (the enum value stays: Postgres cannot drop it).
- `worker/test/postscreen-drain-workflow.test.ts:1-2`: triggers now match the yml (daily re-gate + manual dispatch, 11-18).
- `.github/workflows/ci.yml:211`: "Measured 83 == 83 locally." → no stored count (live count is 121 → 120 after this
  wipe). The Deno file-count assertion counts both sides at run time, so no number needed changing.

- `rls-proof/index.ts`: `MAX_INCIDENTAL_ROWS` (dead const; the check it served is gone). `docs/functions/rls-proof.md:46` cites it.

No workflows, env vars, secrets or features were deleted.

## Gates (git-archive export of 515985a1 + U1–U9 + U4 + F2 + X1 overlaid; tailored-rescore* left out)

| Gate | Result |
|---|---|
| Deno check, CI file list | 120 files, 120 Check lines, exit 0 (121 before: validator-ats.ts deleted; the CI assertion counts both sides, no edit needed) |
| functions `node --test "supabase/functions/**/*.test.ts"` | tests 2653, pass 2650, fail 0, cancelled 0, skipped 3 (U5 gaps), ✖ lines 0 |
| worker tsc / vitest | exit 0 / 75 files, 1007 tests pass |
| web tsc / vite build / e2e build | 0 / 0 / 0 |
| web `node --test "test/**/*.test.ts"` | tests 1691 (1703 − the 12 deleted tests), pass 1690, fail 1 → **flake**: e2eSuite "13. System Health … 8 days" read "7 days" under full-suite load; `node --test test/e2eSuite.test.ts` alone = 18/18. That test and its code are untouched today. Re-run on CI. |
| shared-types `node --test` | 30/30 |

## X1 — stale comments (peer 2 §7), re-measured one by one

Fixed (comment only, each re-checked against code): `_shared/tailor/validator.ts:97` (no audit_failed status; refusals go to
failed via failTailorApplication); `auditor/index.ts:246,254` (8 drop reasons, migration 20261123220000) and `:312` (the tailor
HAS written master_version since fbd28f9f); `cover-letter/index.ts:14` (satellites.yml calls it daily); `follow-up/index.ts:26`
(no template fallback); `jd-refetch/handler.ts:20` (7 re-screen stages); `email-tracker-intake/index.ts:22,268` (hourly trigger,
everyHours(1)); `_shared/http/transport.ts:43` + `_shared/robots/last-good-store.ts:133` (S16 last-good is wired in jd-refetch
and the worker scout ONLY, not scout-ats: peer 2 was right); `matcher/tech-pregate.ts` ("three stages" → every pre-gate stage);
`worker/src/cli/scout.ts:6-12` (screened on insert; stale yml cite); `scout.yml:73,97` and `prescreen-drain.yml` (line cites →
names); `apply-kit.yml:153` + `apply-kit-sweep.ts` shouldRedispatch doc (built OR skipped); `aiEdit.ts:917,1145` (no "nine");
`save-tailored-edit.ts:1-4,223` and `attest-skill.ts:1-3` (one copy, not a twin; 3 human edges); `FollowUpNudgesPage.tsx:9`
(no snooze); `manualApplyResolveE2e.test.ts` header (one click since S6); `packages/resume-template/README.md` (8 line cites →
names). Already committed inside U1/U3/U6: `scout-ats/index.ts:1-6`, `matcher/index.ts` drop-code comment, `AnswerBankPage.tsx:647`.

Left as is: `AiEditPanel.css:232,252` (already fixed by the F2 cut); migration headers `20261124170000`, `20261009131000` ("WRITTEN,
NOT APPLIED"): applied migrations are history and this round owns NEW migration files only; `prescreen-drain.yml` backlog sizes
(1,114 / 1,424): they explain why the page caps were chosen.

Decided, not edited:
- `matcher/freshness-queue.ts`: still zero importers, but the 11-10 orch handoff records "kept (W23)". Reversing that is
  Teja's call, so it is under "Needs a ruling". Recommend delete (git keeps it; CI never type-checks it).
- `ADZUNA` / `JOOBLE` secrets: `git grep` finds no reader in code. Deleting a Supabase/GitHub secret is a live write, so it
  goes to the orch (list the exact names first, then `supabase secrets unset …` / `gh secret delete …`).

## Needs a ruling (not cut)

- `matcher/freshness-queue.ts` (237 lines, zero importers): S44 says delete; `2026-11-10-1355-orchestrator-handoff.md:63`
  says "kept (W23)". CI never type-checks it.
- `companyCatalog.ts` `PROBED_ABSENT_COMPANIES` (55 lines): unread by code, kept as a research record so nobody
  re-guesses tokens. Recommend moving the rows to `docs/harvest/`.
- `keyRole.ts` `isBrowserSafeKey`: test-only, and the live gate (`supabaseConfig.ts:119`) re-implements it inline.
  Recommend WIRING it in, not cutting.
- Test-only: `classifyRawEmail`, `formatGateReport`, `discoverConfiguredKeyIndices`, `indexMasterMetrics`.
- `pickHeldTitle` (content-rules.ts): only tests call it since the "master headline always" ruling (U5). Cut after U5 lands.
- `supabase/snippets/` (11 dated one-offs); `prescreen-drain.yml` / `pregate-sweep.yml` (manual runbooks, cited in docs: keep).
- Deferred to after F1 lands (in WIP files): `EmailMonitoringPage.css:252-280` (`settings-toggle`, `url-input`),
  `DiscoveredJobsPage.tsx` `smartrecruiters` filter option (count SR rows first), detector `extractMetrics` /
  `skillTermsIn` / `UngroundedTermsFinding`, tailorer `dedupeRepeatedRefs`, run-one `RESUME_STATUSES`,
  persist-jobs `WORKDAY_BACKFILL_LIMIT`.

## Deploy

Needs fn deploy: yes, but nothing behaves differently: `interview-prep` (prep-generator), `scout-web`, and every
function bundling `_shared/resume-edit` (resume-assist). Comments and dead exports only, so it can ride the next
deploy. Web ships on push.
