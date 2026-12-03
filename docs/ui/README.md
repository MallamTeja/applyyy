# `docs/ui/`: the applyy console's interface docs

_Index rewritten 2026-12-03 against `origin/main` `515985a1`; audit status updated for `73c0916b` (`0a493988`, S23
accessibility). Web changes are live on the next Vercel deploy of `main`._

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

## Audit findings: status at `73c0916b`

Still open:
- **C4 (half):** Blocklist "Unblock" deletes with no confirm (`apps/web/src/features/settings/BlocklistPage.tsx:245-251`).

Closed by `0a493988` (S23 accessibility, 2026-12-03):
- **C6:** error toasts stay until closed; success and info still close after 3.2 s (`autoDismissMs`, `apps/web/src/app/Toast.tsx:26`).
- **C4 (half):** Watchlist "Remove" now asks first with `InlineConfirm` (`apps/web/src/features/settings/WatchlistPage.tsx:474-504`).
- **A3:** the job card opens the JD by keyboard: `role="button"`, `tabIndex={0}`, Enter/Space (`apps/web/src/features/discovery/DiscoveredJobsPage.tsx:1255`).
- **A4:** the discovery modal is a labelled `role="dialog"`; Escape closes it only when no scan runs (`apps/web/src/features/pipeline/DiscoveryModal.tsx:151`, `:198`).
- **A5:** `role="dialog"` moved from the JD backdrop to the panel, named by the job title; Escape closes it (`apps/web/src/features/discovery/DiscoveredJobsPage.tsx:1406-1410`, `:607`).
- **A7:** Answer bank Yes/No use `aria-pressed` plus a visible check mark, not colour alone (`apps/web/src/features/settings/BoolToggle.tsx:24-45`).
- **A14:** a "Skip to content" link is the first Tab stop (`apps/web/src/app/AppShell.tsx:242`, target `:380`).
- **Focus rings** on every focusable element, `[tabindex]` included (`apps/web/src/styles/base.css:99`).
- **L3:** the undefined `.button--disabled` class is gone; the button uses `disabled` (`apps/web/src/features/referral/ReferralOutreachPage.tsx:335`).

Guards: `apps/web/test/s23Static.test.ts`, `s23Css.test.ts`, `s23A11yE2e.test.ts`.

Every other finding: check it against the tree before you pick it.

## The theme across all four audits

The token system (`tokens.css`, `base.css`) is sound. Almost every finding was a component that did not use it:
literal colours, invented radii, undefined variables, dark rules keyed on an attribute the default state removes.
The fix is to bring component stylesheets up to the token file, not to redesign.
