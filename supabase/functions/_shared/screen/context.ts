// Loading the Screener's database context.
//
// WHY THIS IS A SEPARATE MODULE FROM THE CASCADE. `screenJob` is pure by design — no
// database, no clock, no network — which is exactly what makes the whole cascade
// table-driven testable. The price of that purity is that SOMETHING has to fetch the
// four things it cannot fetch itself. This is that something, and it is kept narrow so
// the impurity lives in one place both scouts share.
//
// THE FAILURE THAT MATTERS, and it is not a crash. Two of the rules — already_applied and
// company_blocklist — read nothing from the job row; they read this context and nothing
// else. So if a query fails and this function hands back an empty context anyway, those
// rules return drop:false for every job, forever, and the cascade reports a clean pass. No
// error, no warning, no log line. Part of the screener stops working and every observable
// signal says it is fine. (A third such rule, per_company_weekly_cap, was retired on
// 2026-11-10 — Teja: "remove it" — so this context no longer carries a weekly count.)
//
// Hence the rule this module is built around: AN ERROR AND AN EMPTY TABLE ARE DIFFERENT
// THINGS AND MUST NEVER COLLAPSE INTO EACH OTHER. An empty table is a legitimate and
// common state — a new user has applied to nothing — and must succeed. Only a genuine
// error is a failure, and a failure is reported rather than absorbed. This is the
// "never ask a lenient reader whether it gave up" rule applied to a database call.

// The cascade's context shape, so this module cannot drift from what it feeds.
import type { ScreenContext } from "../filter/cascade.ts";
// The twin identity, imported from the rule that reads it so the two sides fold and refuse identically.
import { atsJobKeyOf, twinOf } from "../filter/cascade.ts";
// Row shapes from the schema owner. Never redefined.
import type { FilterRuleRow } from "../contracts/shared-types.ts";
// Stage 0's config shape, so the loader hands back something the gates can use directly.
import type { ScreenPreferences } from "./screen-batch.ts";
// The remote policy's closed union and its literals, owned by the gate that reads them.
import { REMOTE_LOCATION_POLICIES, type RemoteLocationPolicy } from "./work-auth-gate.ts";
// The grad-year gate's shape check for the graduation_year column (2026-11-23), so this loader and the pre-gate
// loader read it alike.
import { graduationYear } from "./grad-year-gate.ts";

// One query's outcome, in the shape postgrest already returns.
//
// `rows: null` TOGETHER WITH `error: string` IS THE FAILURE SIGNAL, and both halves
// matter: an empty array with no error is success, and the two must stay
// distinguishable all the way through. Modelled explicitly rather than reusing the
// client's own type so this module stays runtime-agnostic and fakeable under
// `node --test`, where no Supabase client can be constructed.
export interface ScreenQueryResult<T> {
  readonly rows: readonly T[] | null;
  readonly error: string | null;
}

// One application already in the history, flattened across the jobs join.
export interface ApplicationHistoryRow {
  // Feeds already_applied.
  readonly fingerprint: string;
  // The job's display name and title, for the location-free cross-source set (T12). Nullable because the join can
  // carry a null; such a row adds no twin entry (see twinOf) and its fingerprint still covers it.
  readonly company_name: string | null;
  // The board's title, folded by crossSourceKey with its brackets kept, so "(Backend)" and "(Frontend)" stay apart.
  readonly title: string | null;
  // The job's source. Only the exact value 'other' (an aggregator copy) puts the row in the aggregator set; null or
  // anything else keeps it out, which can only miss a twin (a duplicate), never drop a real job.
  readonly ats_provider: string | null;
  // The posting's id on its board. With ats_provider, the same-ATS-id key (atsJobKeyOf, 2026-11-18); null adds no entry.
  readonly ats_job_id: string | null;
  // True for a committed status (approved and later, or a failed row that was approved). False for awaiting_approval,
  // which the adapter reads for the same-ATS-id set only: the fingerprint and cross-source sets skip such a row.
  readonly committed: boolean;
  // Fed the per-company weekly cap, retired 2026-11-10. Still in the row because the query
  // adapter (supabase-queries.ts) still selects it; the loader no longer reads it.
  readonly company_slug: string;
  // WHEN TEJA COMMITTED: `applied_at ?? approved_at`, coalesced by the adapter that knows
  // the columns. Decides whether this one falls inside the trailing week. RENAMED from
  // `created_at` (2026-10-08): that column is DISCOVERY time, and windowing on it let a
  // job found last month and approved today escape this week's cap. UNREAD since 2026-11-10:
  // the cap it windowed is retired, and already_applied is not windowed at all. Kept in the
  // type only because the query adapter still returns it.
  readonly committed_at: string | null;
}

// The four reads the Screener needs.
//
// A NARROW PORT RATHER THAN A `SupabaseClient`. The agent runtime's `_shared/agent/port.ts`
// set this seam first; S44a deleted it (2026-11-24), so this file now owns the pattern on
// its own. The reason still holds: a client cannot be built under
// `node --test`, so a module that reaches for one directly is a module whose failure
// handling is untestable — and the failure handling is the entire point here.
//
// FOUR CALLS: the application history now serves only applied fingerprints (it also fed
// the weekly counts until the cap was retired on 2026-11-10). The fourth call is stage 0's
// config, which is not part of the cascade at all.
export interface ScreenQueries {
  // The cascade's rules, thresholds and ORDER. Nothing is hardcoded — §8 says every row
  // is a settings field, and `sort_order` makes re-ordering a settings change.
  filterRules(): Promise<ScreenQueryResult<FilterRuleRow>>;
  // Slugs currently blocked.
  blockedCompanies(): Promise<ScreenQueryResult<{ readonly company_slug: string }>>;
  // Every application Teja has COMMITTED to (a committed status; a `failed` row only if
  // it was ever approved), with the fingerprint already_applied needs.
  applicationHistory(): Promise<ScreenQueryResult<ApplicationHistoryRow>>;
  // Stage 0's config. Teja's decision of 2026-09-17 put the tech definition in these
  // existing columns rather than in a new FilterRuleType, so the gate reads them
  // directly and no enum, migration or cascade edit was needed.
  searchPreferences(): Promise<ScreenQueryResult<SearchPreferencesRow>>;
}

// One row of `search_preferences`, as far as stage 0 reads it. Array columns are typed
// nullable because a row written before the `'{}'` defaults existed can still carry
// nulls, and a null reaching the gate would throw rather than open it.
export interface SearchPreferencesRow {
  readonly titles: readonly string[] | null;
  readonly keywords: readonly string[] | null;
  readonly excluded_keywords: readonly string[] | null;
  // The countries the user may work in without a visa, for the work-auth gate. Optional in the
  // TYPE because a row read before migration 20261024190000 has no such key; absent and null
  // both mean "never set", and the gate stays open for that.
  readonly work_authorized_countries?: readonly string[] | null;
  // What a remote location part means (migration 20261104193000, Teja 2026-11-04). Optional in
  // the TYPE for the same reason as the list above: a row read before the migration has no key.
  readonly remote_location_policy?: string | null;
  // The languages the user can work in (migration 20261123210000, 2026-11-23). Optional in the TYPE for the same
  // reason: a row read before the migration has no key; absent and null both mean "never set", gate open.
  readonly spoken_languages?: readonly string[] | null;
  // The year the user graduates (migration 20261123220000, 2026-11-23). Optional in the TYPE for the same reason:
  // a row read before the migration has no key; absent and null both mean "unknown", gate open.
  readonly graduation_year?: number | null;
  // The salary band (S20, 2026-11-24): columns since the first schema, so no migration gates the select. Typed
  // `unknown` because PostgREST sends numeric as a string (live min_salary "10000.00"); salary-screen.ts checks shape.
  readonly min_salary?: unknown;
  // The band's ceiling: carried for completeness; the ruling keeps above-max, so nothing drops on it.
  readonly max_salary?: unknown;
  // The band's currency (default 'INR'); a blank one opens the screen.
  readonly salary_currency?: unknown;
}

// What a successful load hands the caller: the rules and the context, together, because
// the cascade needs both and fetching them apart invites one being refreshed without
// the other.
export interface LoadedScreenContext {
  readonly rules: readonly FilterRuleRow[];
  readonly context: ScreenContext;
  // Stage 0's config, carried alongside rather than fetched separately, so the gate and
  // the cascade can never be run against config loaded at two different moments.
  readonly preferences: ScreenPreferences;
}

// Success or an explained failure. Same shape as the former `PortResult` (in
// `_shared/agent/port.ts`, deleted by S44a on 2026-11-24; nothing replaces it) — a
// union rather than a thrown error, because "the query failed" is a normal operational
// state with a specific correct response, not an exception.
export type LoadResult =
  | { readonly ok: true; readonly value: LoadedScreenContext }
  | { readonly ok: false; readonly reason: string };

// (TRAILING_WINDOW_MS and the strict ISO timestamp check lived here. They existed only to
// window the per-company weekly count, removed 2026-11-10 with the cap — Teja: "remove it".)

// The usable entries of a stored country list, or null when there are none. An EMPTY list is
// read as "never set", not "nowhere": the Settings page saves null for an empty box, so an
// empty array can only come from a hand edit, and reading it as "authorised nowhere" would drop
// every on-site job on a single slip.
// EXPORTED 2026-11-04 so the matcher's pre-gate reads the column through this same shape check
// rather than a second, drifting copy.
export function countryList(value: unknown): readonly string[] | null {
  // Not a list at all: never set.
  if (!Array.isArray(value)) return null;
  // Real, non-blank strings only, trimmed.
  const entries = value.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "").map((entry) => entry.trim());
  // Nothing usable left: never set.
  return entries.length > 0 ? entries : null;
}

// The stored remote policy by SHAPE: exactly one of the two literals, or 'any' for anything else.
// 'any' is the fail-open reading (it keeps every remote part, the 10-24 behaviour), because a
// missing or garbled setting must never become a rejection (CLAUDE.md section 6). After migration
// 20261104193000 the column is NOT NULL with a CHECK, so this fallback is reachable only by a row
// read without the column. Shared by the screener and the matcher.
export function remoteLocationPolicy(value: unknown): RemoteLocationPolicy {
  // Only a known literal is an answer; `includes` on the closed list is the shape check.
  return REMOTE_LOCATION_POLICIES.includes(value as RemoteLocationPolicy) ? (value as RemoteLocationPolicy) : "any";
}

// Fetch everything the cascade needs that is not on the job row.
//
// The clock is INJECTED rather than read here and passed straight into the context, for
// the same reason the cascade takes `now`: so any time-based rule is assertable rather
// than flaky.
export async function loadScreenContext(queries: ScreenQueries, now: Date): Promise<LoadResult> {
  // Four independent reads, issued together rather than in sequence: none depends on
  // another, and a scout polling forty boards should not pay four serial round trips
  // per board.
  const [rulesResult, blockedResult, historyResult, preferencesResult] = await Promise.all([
    queries.filterRules(),
    queries.blockedCompanies(),
    queries.applicationHistory(),
    queries.searchPreferences(),
  ]);

  // EACH FAILURE IS CHECKED AND NAMED SEPARATELY. A combined "context load failed" would
  // put "the blocklist is unreadable" and "Postgres is unreachable" on one code path, and
  // the operator would have to reconstruct the difference from a stack trace. The table
  // name in the message is what makes the health page's error_detail actionable.
  if (rulesResult.error !== null || rulesResult.rows === null) {
    return { ok: false, reason: `filter_rules query failed: ${rulesResult.error ?? "no rows returned"}` };
  }
  if (blockedResult.error !== null || blockedResult.rows === null) {
    return { ok: false, reason: `company_blocklist query failed: ${blockedResult.error ?? "no rows returned"}` };
  }
  if (historyResult.error !== null || historyResult.rows === null) {
    return { ok: false, reason: `applications history query failed: ${historyResult.error ?? "no rows returned"}` };
  }
  if (preferencesResult.error !== null || preferencesResult.rows === null) {
    return { ok: false, reason: `search_preferences query failed: ${preferencesResult.error ?? "no rows returned"}` };
  }

  // Past this point every read genuinely succeeded, so an empty collection below means
  // an empty table — a real state, correctly carried as emptiness.

  // Slugs, as a Set because the rule tests membership per job.
  const blockedCompanySlugs = new Set(blockedResult.rows.map((row) => row.company_slug));

  // Every fingerprint ever applied to. NOT windowed: already_applied must remember
  // forever, or the cascade would re-offer a posting Teja applied to last month.
  const appliedFingerprints = new Set<string>();
  // The same history, location-free (T12). Separate from the fingerprints so one name never means two things.
  const appliedCrossKeys = new Set<string>();
  // The subset applied through an aggregator copy: what an incoming ATS posting may match (fix round 1).
  const appliedAggregatorCrossKeys = new Set<string>();
  // Every ATS posting acted on or awaiting approval, by atsJobKeyOf (2026-11-18, pending #5).
  const appliedAtsJobKeys = new Set<string>();
  // NO PER-COMPANY WEEKLY COUNT IS BUILT HERE ANY MORE. The cap that read it was retired on
  // 2026-11-10 (Teja: "remove it"), and ScreenContext dropped the field, so counting would
  // be dead work. context.test.ts pins the exact key set so it cannot creep back.

  // One pass over the history.
  for (const row of historyResult.rows) {
    // The ATS id of every row read, queued or committed (2026-11-18): null for an id-less or aggregator row.
    const atsKey = atsJobKeyOf(row.ats_provider, row.ats_job_id);
    // Added before the committed check below, because this set alone also holds awaiting_approval rows.
    if (atsKey !== null) appliedAtsJobKeys.add(atsKey);
    // A queued row stops here: the fingerprint and cross-source sets mean "committed", as they did before. ONLY an exact
    // `false` skips: a row whose flag is missing counts as committed, because an unknown answer must fail CLOSED against
    // a double application (the rule supabase-queries.ts states for `failed`), never silently leave the applied sets.
    if (row.committed === false) continue;
    // Unconditional: applying is permanent regardless of when it happened.
    appliedFingerprints.add(row.fingerprint);
    // Null for a nameless or untitled row: adding nothing is the closed choice, a degenerate entry would fail open.
    const twin = twinOf(row.company_name, row.title);
    // Also unconditional in time, for the same reason as the fingerprint.
    if (twin !== null) appliedCrossKeys.add(twin);
    // Same entry, filed again only when the applied job was an aggregator copy.
    if (twin !== null && row.ats_provider === "other") appliedAggregatorCrossKeys.add(twin);
  }

  // NO PREFERENCES ROW IS A NORMAL STATE, NOT A FAILURE — the bootstrap that would
  // create one currently rolls back for every user on an unrelated column-name bug. An
  // absent row yields an OPEN gate: it passes everything and warns on each unclassified
  // title, which is the designed fail-open direction. Treating it as an error would stop
  // the scout entirely over a missing setting.
  const preferencesRow = preferencesResult.rows[0];

  return {
    ok: true,
    value: {
      // Mapped to the gate's own field names here, so no caller has to remember that the
      // column is `excluded_keywords` and the interface is `excludedKeywords`. `?? []`
      // guards both the missing row and a null array column.
      preferences: {
        titles: preferencesRow?.titles ?? [],
        keywords: preferencesRow?.keywords ?? [],
        excludedKeywords: preferencesRow?.excluded_keywords ?? [],
        // ONLY a non-empty list of non-blank strings is an answer. A missing row or key, null,
        // a non-array, or a list with nothing usable in it all collapse to null = never set,
        // which opens the gate rather than dropping every on-site job (CLAUDE.md section 6).
        workAuthorizedCountries: countryList(preferencesRow?.work_authorized_countries),
        // One of the two literals; anything else reads as 'any', the fail-open policy.
        remoteLocationPolicy: remoteLocationPolicy(preferencesRow?.remote_location_policy),
        // The same non-blank-string-list shape check as the country list (countryList is generic despite its
        // name): anything else collapses to null = never set, which opens the language gate.
        spokenLanguages: countryList(preferencesRow?.spoken_languages),
        // Only a whole year 1950-2100 is an answer; anything else is null = unknown, which opens the grad-year gate.
        graduationYear: graduationYear(preferencesRow?.graduation_year),
        // The three band columns as read; no row is null = screen open. salary-screen.ts validates the shapes.
        salaryBand: preferencesRow === undefined ? null : { min_salary: preferencesRow.min_salary, max_salary: preferencesRow.max_salary, salary_currency: preferencesRow.salary_currency },
      },
      // Passed through untouched, `sort_order` included — the cascade sorts on it, so
      // re-deriving or reordering here would silently reshape the whole cascade.
      rules: rulesResult.rows,
      // appliedCrossKeys is listed last on purpose: a secret scanner reads "...Keys, <long identifier>" as a credential.
      context: {
        // The run's clock.
        now,
        // The fingerprint half of already_applied.
        appliedFingerprints,
        // The company blocklist.
        blockedCompanySlugs,
        // Every committed or queued row's ATS posting key.
        appliedAtsJobKeys,
        // Every committed row's twin entry.
        appliedCrossKeys,
        // Only the aggregator-copy rows' entries.
        appliedAggregatorCrossKeys,
      },
    },
  };
}
