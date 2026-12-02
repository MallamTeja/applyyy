// Tests for loading the Screener's database context.
//
// WHAT IS ACTUALLY AT RISK HERE, and it is not the happy path. Two cascade rules —
// already_applied and company_blocklist — read nothing from the job row. They read this
// context. If a query fails and the loader hands back an EMPTY context anyway, both return
// drop:false for every job and the cascade reports a clean pass. Nothing errors. Nothing
// warns. The screener appears to work and silently stops enforcing those rules. (A third,
// per_company_weekly_cap, was retired on 2026-11-10; its count is gone from the context.)
//
// That is the failure pattern this whole parcel exists to clean up — missing data
// becoming an answer — so the loader must distinguish "no rows" from "the query
// failed", and these tests exist mainly to pin that distinction.
import { test } from "node:test";
// Strict, so an empty Set never quietly compares equal to undefined.
import assert from "node:assert/strict";
// Extension-suffixed specifier so this runs under Deno and `node --test` alike.
import { loadScreenContext, type ScreenQueries } from "./context.ts";
// Row shapes from the schema owner.
import type { FilterRuleRow } from "../contracts/shared-types.ts";
// The production twin key, so the expected set is computed the same way the loader computes it.
import { crossSourceKey } from "../normalize/fingerprint.ts";
// The same-ATS-id key builder (2026-11-18), imported from the rule so the test cannot fold ids differently.
import { atsJobKeyOf } from "../filter/cascade.ts";

// A fixed clock, so the context's `now` is assertable rather than flaky.
const NOW = new Date("2026-09-17T12:00:00.000Z");

// One stored rule, to prove rules are passed through rather than re-derived.
const STORED_RULE: FilterRuleRow = {
  id: "rule-title",
  user_id: "user-1",
  rule_type: "title_blocklist",
  enabled: true,
  config: { blocked_titles: ["senior"] },
  sort_order: 1,
  created_at: "2026-09-01T00:00:00.000Z",
  updated_at: "2026-09-01T00:00:00.000Z",
};

// A queries double that succeeds, with per-call overrides so each test breaks one thing.
function queries(overrides: Partial<ScreenQueries> = {}): ScreenQueries {
  return {
    filterRules: () => Promise.resolve({ rows: [STORED_RULE], error: null }),
    blockedCompanies: () => Promise.resolve({ rows: [{ company_slug: "badcorp" }], error: null }),
    applicationHistory: () => Promise.resolve({ rows: [], error: null }),
    searchPreferences: () =>
      Promise.resolve({ rows: [{ titles: ["engineer"], keywords: ["react"], excluded_keywords: ["sales"] }], error: null }),
    ...overrides,
  };
}

// --- the happy path ---------------------------------------------------------------

// The rules reach the cascade unaltered, including `sort_order` — the cascade sorts on
// it, so losing it would silently reorder the whole cascade.
test("stored filter rules are passed through with their ordering intact", async () => {
  const result = await loadScreenContext(queries(), NOW);
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.value.rules.length, 1);
  assert.equal(result.ok && result.value.rules[0]!.sort_order, 1);
});

// The blocklist is joined on the slug, so it has to arrive as a Set of slugs.
test("blocked company slugs arrive as a set the cascade can test membership against", async () => {
  const result = await loadScreenContext(queries(), NOW);
  assert.equal(result.ok && result.value.context.blockedCompanySlugs.has("badcorp"), true);
});

// Application history carries the fingerprint already_applied needs; every committed row
// lands in the applied-set.
test("application history yields applied fingerprints", async () => {
  const result = await loadScreenContext(
    queries({
      applicationHistory: () =>
        Promise.resolve({
          rows: [
            // committed_at = applied_at ?? approved_at; the loader no longer reads it (the
            // weekly cap it windowed is retired), but the row type still carries it.
            { fingerprint: "fp-old", company_slug: "zomato", committed_at: "2026-09-15T12:00:00.000Z" },
            { fingerprint: "fp-older", company_slug: "zomato", committed_at: "2026-09-16T12:00:00.000Z" },
          ],
          error: null,
        }),
    }),
    NOW,
  );
  // Both rows are remembered as applied.
  assert.equal(result.ok && result.value.context.appliedFingerprints.has("fp-old"), true);
  assert.equal(result.ok && result.value.context.appliedFingerprints.has("fp-older"), true);
});

// already_applied is NOT windowed, so an application from long ago must still block a
// repeat application.
test("an application older than a week still counts as applied", async () => {
  const result = await loadScreenContext(
    queries({
      applicationHistory: () =>
        Promise.resolve({
          rows: [{ fingerprint: "fp-ancient", company_slug: "zomato", committed_at: "2026-08-01T12:00:00.000Z" }],
          error: null,
        }),
    }),
    NOW,
  );
  // Still remembered, because we genuinely did apply to it.
  assert.equal(result.ok && result.value.context.appliedFingerprints.has("fp-ancient"), true);
});

// The retired cap must not creep back through the loader. Pinning the EXACT key set (a
// positive shape) rather than asserting one key is absent means any new field is a
// deliberate test edit, and putting applicationsThisWeekByCompany back turns this red.
test("the screen context carries no per-company weekly count (the cap is retired, Teja 2026-11-10)", async () => {
  // History with a row, so a resurrected count would have something to count.
  const result = await loadScreenContext(
    queries({
      applicationHistory: () =>
        Promise.resolve({
          rows: [{ fingerprint: "fp-recent", company_slug: "zomato", committed_at: "2026-09-16T12:00:00.000Z" }],
          error: null,
        }),
    }),
    NOW,
  );
  // A load failure would make the key check meaningless.
  assert.equal(result.ok, true);
  // Narrow the union; the assert above already guarantees it.
  if (!result.ok) return;
  // Exactly these three keys, nothing else.
  // appliedCrossKeys joined on 2026-11-10 (T12): a deliberate edit of this list, as the comment above asks.
  // Listed then sorted so the new name sits last on the line: a secret scanner misreads "...Keys", <long name> as a credential.
  // One name per line, indented: keeps a secret scanner from reading a name after a comma as a credential.
  assert.deepEqual(Object.keys(result.value.context).sort(), [
        "now",
        "blockedCompanySlugs",
        "appliedFingerprints",
        "appliedCrossKeys",
        "appliedAggregatorCrossKeys",
        // Joined 2026-11-18 (pending #5): the same-ATS-id set.
        "appliedAtsJobKeys",
      ].sort());
});

// 2026-11-18, pending #5: the same-ATS-id set holds committed AND queued rows; the other sets stay committed-only.
test("2026-11-18: the same-ATS-id set holds committed and awaiting_approval rows; a queued row adds no fingerprint", async () => {
  // Canonical's applied copy, a queued posting, an id-less row, and an older row with no committed flag at all.
  const result = await loadScreenContext(
    queries({
      applicationHistory: () =>
        Promise.resolve({
          rows: [
            // Applied: both kinds of entry.
            { fingerprint: "fp-applied", company_slug: "canonical", company_name: "Canonical", title: "Web Frontend Engineer", ats_provider: "greenhouse", ats_job_id: "5150422", committed: true, committed_at: null },
            // Waiting for approval: only the ATS key.
            { fingerprint: "fp-queued", company_slug: "acme", company_name: "Acme", title: "Backend", ats_provider: "lever", ats_job_id: "abc-1", committed: false, committed_at: null },
            // No id: no ATS key, fingerprint still counted.
            { fingerprint: "fp-noid", company_slug: "x", company_name: "X", title: "Y", ats_provider: "greenhouse", ats_job_id: null, committed: true, committed_at: null },
            // The flag is missing (an old fixture or a partial row): counted as committed, fail closed.
            { fingerprint: "fp-noflag", company_slug: "z", company_name: "Z", title: "W", committed_at: null },
          ] as never,
          error: null,
        }),
    }),
    NOW,
  );
  // Loaded.
  assert.equal(result.ok, true);
  // Narrow the union.
  if (!result.ok) return;
  // Exactly the two ATS keys, built by the rule's own function.
  assert.deepEqual([...result.value.context.appliedAtsJobKeys].sort(), [atsJobKeyOf("greenhouse", "5150422"), atsJobKeyOf("lever", "abc-1")].sort());
  // The queued row is NOT in the fingerprint set; the missing-flag row IS.
  assert.deepEqual([...result.value.context.appliedFingerprints].sort(), ["fp-applied", "fp-noflag", "fp-noid"]);
});

// --- the failures, which are the point --------------------------------------------

// If the rules cannot be read there is nothing to enforce, and screening anyway would
// pass every job while looking like a successful screen. The loader must refuse.
test("a failed filter_rules query is reported, never treated as zero rules", async () => {
  const result = await loadScreenContext(
    queries({ filterRules: () => Promise.resolve({ rows: null, error: "connection reset" }) }),
    NOW,
  );
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.reason : "", /filter_rules/);
});

// The subtler one. A blocklist query that fails and is read as "nothing is blocked"
// disables company_blocklist silently — the rule still runs, still returns drop:false,
// and nothing anywhere says it stopped working.
test("a failed blocklist query is reported, never treated as nothing blocked", async () => {
  const result = await loadScreenContext(
    queries({ blockedCompanies: () => Promise.resolve({ rows: null, error: "permission denied" }) }),
    NOW,
  );
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.reason : "", /company_blocklist/);
});

// Same shape again for the history query, which backs already_applied (it also backed the weekly cap until 2026-11-10).
test("a failed history query is reported, never treated as no history", async () => {
  const result = await loadScreenContext(
    queries({ applicationHistory: () => Promise.resolve({ rows: null, error: "timeout" }) }),
    NOW,
  );
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.reason : "", /applications/);
});

// THE DISTINCTION THE WHOLE FILE IS ABOUT. A genuinely empty table is a legitimate,
// common state — a new user has applied to nothing — and must succeed with an empty
// context. Only an ERROR is a failure. Collapsing the two in either direction is the
// bug: treat errors as empty and rules stop being enforced; treat empty as an error and
// a new user's first scout run never produces anything.
test("genuinely empty tables succeed with an empty context", async () => {
  const result = await loadScreenContext(
    queries({
      blockedCompanies: () => Promise.resolve({ rows: [], error: null }),
      applicationHistory: () => Promise.resolve({ rows: [], error: null }),
    }),
    NOW,
  );
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.value.context.blockedCompanySlugs.size, 0);
  assert.equal(result.ok && result.value.context.appliedFingerprints.size, 0);
  // No history, so no twins either.
  assert.equal(result.ok && result.value.context.appliedCrossKeys.size, 0);
});

// The clock is injected rather than read inside, so the context's `now` is assertable (the trailing-week boundary it
// once fed went with the weekly cap, 2026-11-10). This pins that the loader uses the clock it was given.
test("the injected clock is the one the context carries", async () => {
  const result = await loadScreenContext(queries(), NOW);
  assert.equal(result.ok && result.value.context.now.toISOString(), "2026-09-17T12:00:00.000Z");
});

// --- stage-0 preferences -------------------------------------------------------------

// The tech gate reads `search_preferences`, so the loader has to carry them alongside
// the cascade's own context. Mapped to the gate's field names here so no caller has to
// remember that the column is snake_case and the interface is not.
test("search preferences are loaded and mapped for the tech gate", async () => {
  const result = await loadScreenContext(queries(), NOW);
  assert.equal(result.ok && result.value.preferences.titles[0], "engineer");
  assert.equal(result.ok && result.value.preferences.excludedKeywords[0], "sales");
});

// A user with no preferences row is a NORMAL state — the bootstrap that would create one
// currently rolls back for every user — and it must produce an open gate rather than a
// failure. An open gate passes everything and warns, which is the designed fail-open
// direction; treating it as an error would stop the scout running at all.
test("a missing preferences row yields an open gate rather than an error", async () => {
  const result = await loadScreenContext(queries({ searchPreferences: () => Promise.resolve({ rows: [], error: null }) }), NOW);
  assert.equal(result.ok, true);
  // workAuthorizedCountries null = never set: the work-auth gate is open too, never "nowhere".
  // remoteLocationPolicy 'any' = no stored policy: the fail-open reading.
  // spokenLanguages null = never set (2026-11-23): the language gate is open, never "speaks nothing".
  // graduationYear null = unknown (2026-11-23): the grad-year gate is open.
  // salaryBand null = no row (S20, 2026-11-24): the salary screen is open.
  assert.deepEqual(result.ok && result.value.preferences, { titles: [], keywords: [], excludedKeywords: [], workAuthorizedCountries: null, remoteLocationPolicy: "any", spokenLanguages: null, graduationYear: null, salaryBand: null });
});

// The salary band (S20, 2026-11-24) is carried as read; salary-screen.ts owns the shape checks, so the loader only
// has to deliver the three columns. Live min_salary arrives from PostgREST as the string "10000.00".
test("salary band: the three columns arrive as read", async () => {
  // Teja's live band.
  const loaded = await loadScreenContext(queries({ searchPreferences: () => Promise.resolve({ rows: [{ titles: [], keywords: [], excluded_keywords: [], min_salary: "10000.00", max_salary: "100000.00", salary_currency: "INR" }], error: null }) }), NOW);
  // Delivered untouched.
  assert.deepEqual(loaded.ok && loaded.value.preferences.salaryBand, { min_salary: "10000.00", max_salary: "100000.00", salary_currency: "INR" });
});

// The language list (2026-11-23) goes through the same shape check as the country list: a NULL element (Postgres
// text[] allows one) and blanks are dropped, and a list with nothing usable is null, so the gate opens.
test("spoken_languages: real entries survive, NULL and blank elements drop, nothing usable maps to null", async () => {
  // A row as Postgres could return it.
  const loaded = await loadScreenContext(queries({ searchPreferences: () => Promise.resolve({ rows: [{ titles: [], keywords: [], excluded_keywords: [], spoken_languages: ["English", null, " ", "Telugu"] as unknown as string[] }], error: null }) }), NOW);
  // The two real languages, in order.
  assert.deepEqual(loaded.ok && loaded.value.preferences.spokenLanguages, ["English", "Telugu"]);
  // Only junk: null, the open gate.
  const junk = await loadScreenContext(queries({ searchPreferences: () => Promise.resolve({ rows: [{ titles: [], keywords: [], excluded_keywords: [], spoken_languages: [null, ""] as unknown as string[] }], error: null }) }), NOW);
  // Never an empty list that would mean "speaks nothing".
  assert.equal(junk.ok && junk.value.preferences.spokenLanguages, null);
});

// graduation_year (2026-11-23) goes through the grad-year gate's shape check: a whole year is the answer, anything else
// (a string, 0) is null, so the gate opens rather than comparing against a junk year.
test("graduation_year: a whole year maps through; a string or 0 maps to null (gate open)", async () => {
  // The seeded value.
  const loaded = await loadScreenContext(queries({ searchPreferences: () => Promise.resolve({ rows: [{ titles: [], keywords: [], excluded_keywords: [], graduation_year: 2027 }], error: null }) }), NOW);
  // Carried as is.
  assert.equal(loaded.ok && loaded.value.preferences.graduationYear, 2027);
  // A string from a hand-edited fake, and 0 (Number("")): both unknown.
  for (const junk of ["2027", 0]) {
    // The same read with the junk value.
    const result = await loadScreenContext(queries({ searchPreferences: () => Promise.resolve({ rows: [{ titles: [], keywords: [], excluded_keywords: [], graduation_year: junk as unknown as number }], error: null }) }), NOW);
    // Null, never a year.
    assert.equal(result.ok && result.value.preferences.graduationYear, null);
  }
});

// An ERROR is still an error, even though an empty result is not. The same distinction
// the rest of this file turns on, applied to the fourth read.
test("a failed preferences query is reported rather than silently opening the gate", async () => {
  const result = await loadScreenContext(
    queries({ searchPreferences: () => Promise.resolve({ rows: null, error: "timeout" }) }),
    NOW,
  );
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.reason : "", /search_preferences/);
});

// Null array columns must not crash the mapper. Postgres defaults them to '{}', but a
// row written before those defaults existed can still carry nulls.
test("null array columns map to empty lists", async () => {
  const result = await loadScreenContext(
    queries({
      searchPreferences: () => Promise.resolve({ rows: [{ titles: null, keywords: null, excluded_keywords: null }], error: null }),
    }),
    NOW,
  );
  assert.deepEqual(result.ok && result.value.preferences.titles, []);
});

// --- stage-0b preference: work-authorised countries ---------------------------------

// Only a non-empty list of real strings is an answer. The column is nullable (null = never set),
// a row read before migration 20261024190000 has no key, and junk must never pass for a list.
for (const [name, stored, expected] of [
  // Teja's list.
  ["Teja's list", ["India", "Nepal", "Bhutan"], ["India", "Nepal", "Bhutan"]],
  // Blank and non-string entries are dropped, the rest trimmed.
  ["a list with junk entries", [" India ", "", 7, null], ["India"]],
  // Never set.
  ["null", null, null],
  // Key absent (row from before the migration).
  ["absent", undefined, null],
  // Empty is "never set", not "nowhere": one slip must not drop every on-site job.
  ["an empty list", [], null],
  // A string is not a list.
  ["a bare string", "India", null],
] as const) {
  // One named test per stored shape.
  test(`work_authorized_countries: ${name} maps to ${JSON.stringify(expected)}`, async () => {
    // A row carrying the stored value, everything else empty.
    const row = { titles: [], keywords: [], excluded_keywords: [], ...(stored === undefined ? {} : { work_authorized_countries: stored }) };
    // Loaded through the real mapper; the cast lets the junk cases reach it as junk would.
    const result = await loadScreenContext(
      queries({ searchPreferences: () => Promise.resolve({ rows: [row as never], error: null }) }),
      NOW,
    );
    // Mapped exactly.
    assert.deepEqual(result.ok && result.value.preferences.workAuthorizedCountries, expected);
  });
}

// --- stage-0b preference: remote location policy (Teja, 2026-11-04) -------------------

// Only the two literals are answers; anything else reads as 'any', the fail-open policy.
for (const [name, stored, expected] of [
  // The migration default.
  ["the default", "unlocked_or_authorized", "unlocked_or_authorized"],
  // The 10-24 reading, chosen in Settings.
  ["any", "any", "any"],
  // Key absent (a row read without the column).
  ["absent", undefined, "any"],
  // Null.
  ["null", null, "any"],
  // A near-miss spelling is not an answer.
  ["a typo", "unlocked", "any"],
  // A boolean is not an answer.
  ["a boolean", true, "any"],
] as const) {
  // One named test per stored shape.
  test(`remote_location_policy: ${name} maps to ${expected}`, async () => {
    // A row carrying the stored value, everything else empty.
    const row = { titles: [], keywords: [], excluded_keywords: [], ...(stored === undefined ? {} : { remote_location_policy: stored }) };
    // Loaded through the real mapper; the cast lets the junk cases reach it as junk would.
    const result = await loadScreenContext(
      queries({ searchPreferences: () => Promise.resolve({ rows: [row as never], error: null }) }),
      NOW,
    );
    // Mapped exactly.
    assert.equal(result.ok && result.value.preferences.remoteLocationPolicy, expected);
  });
}

// T12: the history row carries the job's company and title, and the loader turns each into the location-free twin key.
test("T12: application history yields the cross-source set from company and title", async () => {
  // One committed ATS application; location is deliberately not part of the row.
  const result = await loadScreenContext(
    queries({
      applicationHistory: () =>
        Promise.resolve({
          rows: [{ fingerprint: "fp-ats", company_slug: "acme", company_name: "Acme Inc", title: "Software Engineer (Backend)", committed_at: null }],
          error: null,
        }),
    }),
    NOW,
  );
  // A load failure would make the set check meaningless.
  assert.equal(result.ok, true);
  // Narrow the union; the assert above already guarantees it.
  if (!result.ok) return;
  // Exactly the one twin entry: the positive shape.
  assert.deepEqual([...result.value.context.appliedCrossKeys], [crossSourceKey("Acme Inc", "Software Engineer (Backend)")]);
  // The fingerprint set holds only the fingerprint: one name, one meaning.
  assert.deepEqual([...result.value.context.appliedFingerprints], ["fp-ats"]);
});

// The fail-open this guards: folding a missing part to "" builds the entry "|", which would match every other
// nameless row. A row with no company or no title contributes NOTHING; its fingerprint still covers it.
test("T12: a history row with no company or title adds no cross-source entry", async () => {
  // Each way a part can be missing: null name, null title, a name that folds to nothing, and both null.
  const result = await loadScreenContext(
    queries({
      applicationHistory: () =>
        Promise.resolve({
          rows: [
            { fingerprint: "fp-a", company_slug: "a", company_name: null, title: "Engineer", committed_at: null },
            { fingerprint: "fp-b", company_slug: "b", company_name: "Acme", title: null, committed_at: null },
            { fingerprint: "fp-c", company_slug: "c", company_name: "   ", title: "Engineer", committed_at: null },
            { fingerprint: "fp-d", company_slug: "d", company_name: null, title: null, committed_at: null },
          ],
          error: null,
        }),
    }),
    NOW,
  );
  // A load failure would make the empty set vacuous.
  assert.equal(result.ok, true);
  // Narrow the union.
  if (!result.ok) return;
  // Empty: neither "|" nor "|engineer" nor "acme|" got in.
  assert.deepEqual([...result.value.context.appliedCrossKeys], []);
  // Non-vacuous: all four rows DID load, their fingerprints are all there.
  assert.equal(result.value.context.appliedFingerprints.size, 4);
});

// Fix round 1: the aggregator set holds ONLY rows whose job was an aggregator copy (ats_provider 'other'), so two
// ATS postings can never meet through it. The all-rows set still holds both, for an incoming aggregator copy.
test("T12: only aggregator-copy history rows reach the aggregator cross-source set", async () => {
  // One ATS application and one aggregator-copy application, different titles so each is attributable.
  const result = await loadScreenContext(
    queries({
      applicationHistory: () =>
        Promise.resolve({
          rows: [
            { fingerprint: "fp-ats", company_slug: "acme", company_name: "Acme", title: "Backend", ats_provider: "greenhouse", committed_at: null },
            { fingerprint: "fp-feed", company_slug: "acme", company_name: "Acme", title: "Frontend", ats_provider: "other", committed_at: null },
          ],
          error: null,
        }),
    }),
    NOW,
  );
  // A load failure would make the set checks vacuous.
  assert.equal(result.ok, true);
  // Narrow the union.
  if (!result.ok) return;
  // The aggregator set: the feed row only.
  assert.deepEqual([...result.value.context.appliedAggregatorCrossKeys], [crossSourceKey("Acme", "Frontend")]);
  // The all-rows set: both, so an incoming aggregator copy of the ATS job is still caught.
  assert.equal(result.value.context.appliedCrossKeys.size, 2);
});
