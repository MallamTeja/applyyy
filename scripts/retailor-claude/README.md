# retailor-claude

Re-tailor an approval-queue row with Claude as the model instead of Gemini. Only the LLM call is replaced: the answer
is fed to the tailor's own `createTailorer` through its `callLlm` seam (`supabase/functions/_shared/tailor/tailorer.ts:599`),
so every deterministic guard runs unchanged. Then the auditor's gates, its detector, and two post-mortem checks run
(S32 JD must-have skills printed, S34 summary terms and titles traced; `docs/audit/2026-11-23-rejection-postmortem.md`).

`work/` holds personal data (master snapshot) and is gitignored.

## Per row (repo root, Git Bash)

```bash
# 1. READ-ONLY: snapshot row + latest master, render the exact Gemini prompt.
node --env-file=.env scripts/retailor-claude/fetch.ts <application_id>   # supabase-js as the owner (db.mjs); the CLI 403s since 2026-12-02
#    -> work/<id>/task.md   (system instruction + user content verbatim + response schema)
#    -> work/<id>/input.json (master, JD, updated_at guard, prompt sha256, current stored layers)

# 2. Claude answers task.md; save the JSON object as work/<id>/response.json.

# 3. OFFLINE: replay the tailor pipeline + auditor gates + S32/S34. Exit 0 = PASS, 1 = FAIL (reasons printed).
node scripts/retailor-claude/apply.ts <application_id> [response.json] [rewrite.json]
#    If the tailor asks for its one-shot bullet rewrite, apply writes work/<id>/rewrite-task.md;
#    answer it as work/<id>/rewrite.json and re-run apply.
#    PASS -> work/<id>/payload.json, precheck.sql, update.sql, postcheck.sql.  FAIL -> all four are deleted.

# 4. ORCHESTRATOR ONLY (live write, needs Teja's approval heard in its own window):
node --env-file=.env scripts/retailor-claude/write.mjs <application_id>   # exactly 1 row returned, else it refuses
#    Alternative: run precheck.sql / update.sql / postcheck.sql through the Supabase MCP (SELECT checks + the guarded UPDATE).
```

`update.sql` writes `tailored_profile`, `tailor_refs`, `selected_jd_keywords`, `master_version`, clears
`cover_letter`/`cover_letter_generated_at` (persist.ts does the same), and sets `audit_findings` to the detector's output.
Guard: `id` + `status in ('awaiting_approval','approved')` (Teja 2026-12-02; list in `db.mjs`) + `updated_at` from fetch time.
NOTE: the DB trigger `guard_tailored_profile_freeze` refuses any `tailored_profile` change once a row is `approved` (42501). No status change, no event row.
0 rows returned = the row changed since fetch: re-run steps 1-3.
