# `docs/ui/`: the applyy console's interface docs

_Index rewritten 2026-12-03 against `origin/main` `515985a1`._

This folder holds the UI rules and records for the web console (`apps/web`). For what each page does, read
[docs/features/web-app.md](../features/web-app.md).

## Files

| File | Kind | What it is |
|---|---|---|
| [`theming-convention.md`](./theming-convention.md) | **Convention** (binding) | Colours are `light-dark()` or tokens; `[data-theme='dark']` colour rules are dead. Has the check command. |
| [`audit-color-and-theming.md`](./audit-color-and-theming.md) | Record, 2026-09-17 | `K*` findings: contrast, token drift, hue meaning. |
| [`audit-accessibility.md`](./audit-accessibility.md) | Record, 2026-09-17 | `A*` findings: focus, keyboard, ARIA, live regions, hit targets. |
| [`audit-layout-and-typography.md`](./audit-layout-and-typography.md) | Record, 2026-09-17 | `L*` findings: undefined tokens, states that lie, type scale. |
| [`audit-copy-and-ux.md`](./audit-copy-and-ux.md) | Record, 2026-09-17 | `C*` findings: vocabulary, error messages, empty states, destructive actions. |
| [`2026-11-01-review-structure-edits-contract.md`](./2026-11-01-review-structure-edits-contract.md) | Record, 2026-11-01 | Structural resume edits on the Approval queue. The manual controls were removed 2026-11-07; the AI chat drives the ops now. |

Records are history. Their line numbers are from the commit they were taken at, so search by selector or text,
and re-check a finding against the tree before you pick it.

## Rules that bind every UI change

| Rule | Enforced by |
|---|---|
| **No native browser dialogs, ever**: no `alert`, `confirm`, `prompt`, `beforeunload`. Teja ordered it 2026-11-01 14:04 IST and widened it app-wide 2026-11-04 19:06 IST. | AST scan of `apps/web/src`: `apps/web/test/inlineConfirm.test.ts` (item 6, header `:11`) |
| A write with **no undo** confirms inline with `apps/web/src/app/InlineConfirm.tsx` (one open confirm app-wide, action runs at most once, focus starts on Cancel). Used by: Answer bank delete, recovery moves (System health), Manual apply "Failed / skip", "Left your queue" Re-open, Applied stage moves, Add-job-link work-auth / revive questions. | `inlineConfirm.test.ts`, `inlineConfirmMountE2e.test.ts` |
| A **reversible** move is one click, with Undo where it applies (Teja 2026-11-21 14:45, "one click everywhere, no confirm steps"). | e.g. `apps/web/src/features/discovery/rejectJob.ts:3-6` |
| A `<dialog>` element is page UI, not a browser popup, and is allowed (`apps/web/src/features/discovery/AddJobLinkPanel.tsx:545`). | — |
| **Theming:** `light-dark()` or semantic tokens from `apps/web/src/styles/tokens.css`. The only `[data-theme='dark']` rules allowed are the `--lift` box-shadow in `tokens.css` (`:274`, `:293`). | [theming-convention.md](./theming-convention.md), `apps/web/test/theme.test.ts` |
| **JSX comments between tags are `{/* */}`.** A `//` line there renders as visible text, and tsc does not see it. | AST guard `apps/web/test/noJsxCommentText.test.ts` |
| **No emoji** in source (Teja 2026-11-05). Plain symbols such as `✓ ✕ →` are allowed. | `apps/web/test/noEmoji.test.ts` |
| **Self-hosted fonts**, `font-display: swap`; the CSP allows fonts only from `'self'`. | `apps/web/test/selfHostedFonts.test.ts` |
| **One chunk per page** (`React.lazy`): page code ships as `/assets/<Page>-<hash>.js`. | `apps/web/test/routeChunks.test.ts` |
| **A failed read is not "empty".** Show the error, never a friendly zero. | `apps/web/src/data/readState.ts:96` |

To list the stylesheets that use the token system today:
`git grep -l "light-dark(" -- 'apps/web/src/*.css'`.

## Checking that prod web is current

Grep the live bundle for two sentinels: one that must be PRESENT, and one that must be ABSENT and is proven to
exist in the old source. Page code is in `/assets/<Page>-<hash>.js`, not `index-*.js`, so grep every chunk the
entry imports. The worked command is in
[web-app.md, "Is prod web current?"](../features/web-app.md#is-prod-web-current).

## Audit findings still open at `515985a1`

Re-checked for this index:
- **C6:** every toast, errors included, closes after 3.2 s (`apps/web/src/app/Toast.tsx:35`).
- **C4:** Watchlist "Remove" (`apps/web/src/features/settings/WatchlistPage.tsx:486`) and Blocklist "Unblock" delete with no confirm.
- **A3:** the job description opens only by a mouse click on a bare `<div>` with no role or `tabIndex` (`apps/web/src/features/discovery/DiscoveredJobsPage.tsx:1232-1235`).
- **A5:** `role="dialog"` sits on the JD modal's backdrop, not the modal (`DiscoveredJobsPage.tsx:1365-1369`).
- **L3:** `.button--disabled` is used (`apps/web/src/features/referral/ReferralOutreachPage.tsx:335`) but no stylesheet defines it.

Every other finding: check it against the tree before you pick it.

## The theme across all four audits

The token system (`tokens.css`, `base.css`) is sound. Almost every finding was a component that did not use it:
literal colours, invented radii, undefined variables, dark rules keyed on an attribute the default state removes.
The fix is to bring component stylesheets up to the token file, not to redesign.
