// The per-provider deferral trace the CLI scout writes into agent_runs.error_detail (2026-12-04).
//
// WHY THIS EXISTS. On five scout.yml runs Workday deferred 65-71 of ~73 boards (robots.txt 429 and,
// since this change, list-page 429), yet the only record was a console.log line: the run closed
// `succeeded` with a null error_detail, so the health page could not tell "Workday is blocked"
// from "Workday is fine". company_watchlist has no column for it and consecutive_failures must not
// be overloaded (a deferral is not a failure), so the run row carries it, labelled like the other
// non-error segments (`deadline:`, `rule_warnings:`). The web parses this exact format:
// `ats_deferred: workday=71/73,icims=1/4` (deferred/attempted, providers comma-separated).
//
// Pure on purpose: scout.ts runs main() on import and cannot be tested, so the format lives here.

// One provider's counts for the run. Mutable: scout.ts bumps them in its board loop.
export interface ProviderDeferral {
  // Boards of this provider the loop started (adapter found), deferred ones included.
  attempted: number;
  // Of those, boards skipped as "try later" (robots.txt 429/5xx or a list-page 429).
  deferred: number;
}

// The run's counts, keyed by ats_provider.
export type DeferralTally = Map<string, ProviderDeferral>;

// The entry for one provider, created at zero on first use, so scout.ts needs no setup per provider.
export function providerTally(tally: DeferralTally, provider: string): ProviderDeferral {
  // The existing entry, when this provider was seen earlier this run.
  const existing = tally.get(provider);
  // Reused, so every board of the provider adds to one count.
  if (existing !== undefined) return existing;
  // A fresh zeroed entry for a new provider.
  const created: ProviderDeferral = { attempted: 0, deferred: 0 };
  // Remembered against the provider.
  tally.set(provider, created);
  // Handed back for the caller to bump.
  return created;
}

// The `ats_deferred:` segment, ALWAYS: `ats_deferred: none` when nothing was deferred. The edge
// scout-ats writes the same agent (scout_ats) without the label, and the web reads the newest run
// that CARRIES it, so a CLI run that wrote nothing would hide behind an older deferral (2026-12-04).
export function atsDeferredSegment(tally: DeferralTally): string {
  // Only providers that deferred something: a zero would be noise the reader has to skip.
  const parts = [...tally.entries()]
    // Drop the providers with nothing deferred.
    .filter(([, counts]) => counts.deferred > 0)
    // Sorted by code unit, so the same run shape writes the same bytes on any machine
    // (localeCompare follows the runtime's locale and could reorder).
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    // `provider=deferred/attempted`, the pair the web parses.
    .map(([provider, counts]) => `${provider}=${counts.deferred}/${counts.attempted}`);
  // Nothing deferred: the explicit `none`, so the label is still there for the web to find.
  return `ats_deferred: ${parts.length === 0 ? 'none' : parts.join(',')}`;
}
// Placement is scoutRunClose's job (run-outcome.ts): it puts this segment first, inside the
// 1000-char cap's summary head and before `rule_warnings:`, which must stay last for the web.
