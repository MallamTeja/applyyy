# docs/tailor — resume tailoring, auditing and the resume chat

Start with the feature page, then the function you are changing. Code wins over every page here; each page names
the snapshot it was checked against.

## Current-state docs

| Doc | What it covers |
|---|---|
| [../product/features/resume-tailoring.md](../product/features/resume-tailoring.md) | The whole feature: master versions, tailor, validator, one-page rule, auditor, chat edits, template, visible URLs, PDF send gate, Teja's rulings table |
| [../functions/tailor.md](../functions/tailor.md) | `tailor`: `scored -> tailored|failed`, skill groups (min 6 + line-fill, Skill_Ranking tiers, AI group >= 5), held-title headline, floors, validator, Gemini |
| [../functions/auditor.md](../functions/auditor.md) | `auditor`: screen gates re-run before a human, content rules, master facts, grounding detector, `audit_clean` vs `audit_flagged`, the daily approval-queue re-gate |
| [../functions/resume-assist.md](../functions/resume-assist.md) | `resume-assist`: the chat's op kinds, server-side apply (no Apply button), master writes on add, personal-details exception, S45 reply |
| [../functions/cover-letter.md](../functions/cover-letter.md) | `cover-letter`: daily grounded letter from the pinned master |
| [../functions/skill-gap.md](../functions/skill-gap.md) | `skill-gap`: daily count of JD skills the master lacks (no AI) |
| [../functions/interview-prep.md](../functions/interview-prep.md) | `interview-prep`: daily prep pack for `interview` rows (not grounded in the master) |
| [../technical/ai-and-llm.md](../technical/ai-and-llm.md) | Gemini model selection, the S30 fallback, key pool, retries |

## Records (point-in-time, not reference)

| Doc | What |
|---|---|
| [2026-11-18-tailoring-findings-and-plan.md](2026-11-18-tailoring-findings-and-plan.md) | Analysis of chat edits, tailored resumes and master versions as of 2026-11-18; Teja's rulings; the plan and eval loop |
| [2026-11-18-architecture-changes.md](2026-11-18-architecture-changes.md) | Why the resume chat streams, fails fast and caches its prompt; the truth model; two-layer queue re-tailor write |

Both records predate the server-side chat apply (2026-11-21), the held-title headline and line-fill (2026-11-24 ruling,
on main 2026-12-02) and Skill_Ranking tiers. Where they disagree with the current-state docs, the current-state
docs and the code win.

## Quick live checks

```sql
select version, created_at from master_profiles order by version desc limit 1;   -- master in use for new tailorings
select status, count(*) from applications where status in ('scored','tailored','audit_clean','audit_flagged','awaiting_approval') group by 1;
```

Deployed function versions: Supabase MCP `list_edge_functions`, compare `updated_at` for `tailor`, `auditor`,
`resume-assist`.
