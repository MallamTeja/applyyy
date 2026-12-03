// The adapter registry, and the ONE shared function that turns any adapter's output
// into a database row.
//
// WHY `toJobInsert` LIVES HERE AND NOT IN EACH ADAPTER — this is the load-bearing
// decision of the whole `ats/` directory. Constraint #12 wants three independent
// adapters, and independence is genuinely right for FIELD EXTRACTION: Greenhouse
// renaming a key must not break Lever. But independence is exactly wrong for
// FINGERPRINTING and FRESHNESS. If each adapter built its own fingerprint, three
// adapters would drift into three dedupe behaviours, and the same job found on
// Greenhouse and Lever would become two rows — which is the precise failure
// `UNIQUE(user_id, fingerprint)` exists to prevent.
//
// So the split is: what the boards disagree about is per-adapter; what the system
// must agree with itself about is here. An adapter is structurally incapable of
// producing a `JobInsert` — it returns a `ParsedPosting`, and only this module can
// finish the job.

// The shipped adapters.
import { ashbyAdapter } from "./ashby.ts";
import { greenhouseAdapter } from "./greenhouse.ts";
import { leverAdapter } from "./lever.ts";
// Workday satisfies the same contract but lives beside the aggregators in scout/adapters/;
// moving it here is a separate parcel, so it is imported in place. Discovery only, POST paging.
// SmartRecruiters is NOT imported: it is off (robots ruling 2026-11-01, see ADAPTERS below).
import { workdayAdapter } from "../scout/adapters/workday.ts";
// iCIMS lives beside Workday for the same reason (a careers-site board, discovery only). Text
// pages: a sitemap, then one JSON-LD detail page per job (2026-11-21, pending item 7).
import { icimsAdapter } from "../scout/adapters/icims.ts";
// The adapter contract.
import type { AtsAdapter, ParsedPosting } from "./types.ts";
// The identity verdict boardRefusal acts on. Type-only: the verdict is computed by the
// caller (evaluateBoardIdentity), so this module stays free of identity's logic.
import type { BoardIdentityVerdict } from "./identity.ts";
// The shared dedupe primitive. Async because it hashes.
import { jobFingerprint } from "../normalize/fingerprint.ts";
// The shared freshness policy, including the §13 cold-start guard.
import { extractPostedAt, type PostedAtContext } from "../normalize/posted-at.ts";
// Row shapes from the schema owner. Never redefined.
import type { AtsProvider, Json, JobInsert, JobSourceRef } from "../contracts/shared-types.ts";

// Every adapter this build knows about, keyed by the provider it submits to.
//
// PHASE 2 IS ONE LINE HERE. Adding Workable (or re-adding SmartRecruiters) means writing one file
// that satisfies `AtsAdapter` and adding one entry below — the Scout does not change,
// `toJobInsert` does not change, and no existing adapter is touched. That is the
// extensibility the interface was designed for, stated as a fact about this table
// rather than as an aspiration in a comment somewhere else.
const ADAPTERS: ReadonlyMap<AtsProvider, AtsAdapter> = new Map([
  // Greenhouse: `updated_at` only, so its dates can never be `exact`.
  ["greenhouse" as AtsProvider, greenhouseAdapter],
  // Lever: genuine `createdAt`, top-level array response.
  ["lever" as AtsProvider, leverAdapter],
  // Ashby: genuine publication date, and the only board exposing unlisted postings.
  ["ashby" as AtsProvider, ashbyAdapter],
  // SmartRecruiters is DELIBERATELY ABSENT (2026-11-06). Its robots.txt is Disallow: / and Teja
  // ruled it fully off on 2026-11-01. Taking it off the add-board forms (8299ca5) still left the
  // existing SR watchlist rows polled, because this entry stayed. Absent here, getAdapter returns
  // null and supportedProviders omits it, so neither scout selects an SR row. The adapter file
  // itself was deleted the same day (P2 #1); git history keeps it. Workable is written too but
  // stays unregistered until it has a parcel.
  // Workday: the first POST board (the list endpoint answers GET with 400), 20 postings
  // a page, total on page one only. Registered 2026-11-01 for the 17 tenants verified
  // that day (docs/harvest/2026-11-01-workday-coverage.md). Discovery only: applying
  // through Workday routes to a human.
  ["workday" as AtsProvider, workdayAdapter],
  // iCIMS: one tenant host per company, read as its sitemap then one detail page per job.
  // Registered 2026-11-21 for Atlassian APAC (robots allows the sitemap and job pages; each
  // tenant sets its own robots, and the shared gate refuses a disallowing one). Discovery only.
  ["icims" as AtsProvider, icimsAdapter],
]);

// Look up the adapter for a watchlist row's provider.
//
// Returns null rather than throwing for a provider we have no adapter for. That is a
// real state, not a bug: `company_watchlist.ats_provider` is an enum that also
// contains `workable` (written, not yet registered) and `unknown`, so a row can
// legitimately name a board this build cannot poll. The Scout records it and moves on
// rather than crashing the poll and taking the other boards down with it.
export function getAdapter(provider: AtsProvider): AtsAdapter | null {
  return ADAPTERS.get(provider) ?? null;
}

// Which providers this build can actually poll. Used by the Scout to select watchlist
// rows, so a board it cannot handle is never claimed in the first place.
export function supportedProviders(): readonly AtsProvider[] {
  return [...ADAPTERS.keys()];
}

// --- reading a whole board ---------------------------------------------------------

// The most pages one board read may take. ponytail: 20 pages is 2,000 postings at SR's
// 100-per-page window, about 3x the biggest board polled today (Nagarro, 585 on
// 2026-10-24). A board past the cap FAILS rather than truncating; raise the cap, or
// stream pages into the batch writer, if a real board ever reaches it.
export const MAX_BOARD_PAGES = 20;

// One board read, all pages or nothing. A closed union for the same reason as
// `AtsParseResult`: a failed read is ordinary data the caller records, never a throw.
export type BoardPagesResult =
  // Every page fetched and parsed. `firstPayload` is kept because the identity guard
  // reads the provider's own payload, and one board is one company, so page one is
  // enough to answer for the rest.
  | {
      readonly ok: true;
      readonly firstPayload: unknown;
      readonly postings: readonly ParsedPosting[];
      readonly skipped: readonly string[];
    }
  // Some page failed to parse, the cursor stalled, or the cap was hit. Nothing from
  // any page is returned: a partial board would be stored as if it were the whole one,
  // and liveness would then read every missing posting as closed.
  | { readonly ok: false; readonly reason: string };

// Read every page of one board through `fetchJson`, following the adapter's
// `nextPageUrl` until it says the last page has been read.
//
// THE TRANSPORT IS INJECTED, which is what lets node --test drive the whole loop with
// fixtures: scout-ats/index.ts calls Deno.serve on import and cannot be loaded by node.
// A fetch error (robots refusal, non-ok status) is NOT caught here; it propagates to
// the caller's catch, which already does the failed-board bookkeeping for it.
//
// `body`, when the transport receives one, means POST it as JSON; undefined means the
// plain GET every board used before Workday (2026-11-01). Both callers (scout-ats's
// poll-fetch.ts, the worker's board-pages.ts) implement that same rule, so the two
// scouts agree on how a page is requested as well as on what a complete board is.
//
// `format` (2026-11-21, iCIMS) tells the transport how to decode the page: the adapter's
// declared `payloadFormat`, "json" when it declares none. Both transports read it, so a text
// board decodes the same way in either scout. The parameter is still named for JSON
// because every board but iCIMS is one.
export async function collectBoardPages(
  adapter: AtsAdapter,
  boardToken: string,
  fetchJson: (url: string, body?: string, format?: "json" | "text") => Promise<unknown>,
  // The adapter's own cap when it declares one (iCIMS reads one page per job), else the
  // shared cap. A default that reads the earlier parameter, so callers pass nothing new.
  maxPages: number = adapter.maxPages ?? MAX_BOARD_PAGES,
): Promise<BoardPagesResult> {
  // Absent means JSON, so every pre-iCIMS adapter decodes exactly as before.
  const format = adapter.payloadFormat ?? "json";
  // The first page's URL comes from the same builder single-page adapters use.
  let url = adapter.buildRequestUrl(boardToken);
  // Accumulated across pages, in page order.
  const postings: ParsedPosting[] = [];
  const skipped: string[] = [];
  // Page one's raw payload, for the identity guard.
  let firstPayload: unknown = undefined;
  // Bounded by the cap, so a board that never says "last page" cannot spin.
  for (let page = 1; page <= maxPages; page += 1) {
    // A POST board's body for this page; GET boards have no builder and send none.
    const body = adapter.requestBody?.(boardToken, url);
    // A body the adapter cannot build fails the board BEFORE any request is sent.
    if (body === null) return { ok: false, reason: `page ${page}: request for this page could not be built` };
    // One request per page, through whatever transport the caller supplied.
    const payload = await fetchJson(url, body, format);
    // Remember the first page for the identity check.
    if (page === 1) firstPayload = payload;
    // Each page is parsed on its own, by the same pure parser as a single-page board.
    // The token is passed for adapters whose postings link relative to the board.
    const parsed = adapter.parse(payload, boardToken);
    // One bad page fails the board; name the page so the health page shows where.
    if (!parsed.ok) return { ok: false, reason: `page ${page}: ${parsed.reason}` };
    // Keep this page's results.
    postings.push(...parsed.postings);
    skipped.push(...parsed.skipped);
    // Ask the adapter for the next page. No method means a single-response board.
    // The current URL goes along for adapters whose cursor lives in it (Workday).
    const next = adapter.nextPageUrl?.(boardToken, payload, url) ?? null;
    // No next page: the board has been read in full.
    if (next === null) return { ok: true, firstPayload, postings, skipped };
    // A cursor that points back at this page would re-read it until the cap.
    if (next === url) return { ok: false, reason: `pagination cursor did not advance past page ${page}` };
    // Move on.
    url = next;
  }
  // Still more pages after the cap: fail rather than store a truncated board.
  return { ok: false, reason: `page cap of ${maxPages} reached before the last page` };
}

// True when a board that listed postings on its last successful poll now lists none.
//
// WHY THAT IS A FAILURE AND NOT "0 POSTINGS, HEALTHY": SmartRecruiters answers a
// NONEXISTENT token with 200 and `{"totalFound":0,"content":[]}`. That parses cleanly,
// and the identity guard reads an empty board as no_signal, so a retired or mistyped
// token would otherwise report a healthy, quiet board forever. A real company emptying
// its whole board between two polls is rare; a token going bad is the common cause.
// Applies to every provider: a board emptying overnight is worth a look anywhere.
export function boardWentEmpty(previousJobCount: number | null, currentJobCount: number): boolean {
  // Postings present now: not empty, whatever came before.
  if (currentJobCount > 0) return false;
  // Never polled successfully (null) or empty last time too: no change to report.
  return previousJobCount !== null && previousJobCount > 0;
}

// Why a board is refused BEFORE anything from its response is written. A closed union
// so a caller switches on `kind` for its own counters, and the warning travels with it.
export interface BoardRefusal {
  // identity_mismatch: the provider says this is a different company (wrong token, or
  // the 'tcs'→Thornbury case). went_empty: postings last poll, none now (a dead token).
  readonly kind: "identity_mismatch" | "went_empty";
  // The one diagnosis line both scouts log and report, naming what to fix.
  readonly warning: string;
}

// The single refuse-this-board decision shared by scout-ats and the cron CLI, so the two
// pollers cannot disagree about which board is failing. Null means "persist as normal".
// Both rules are §6 controls moved here intact, never relaxed: a no_signal identity is NOT
// a refusal (that would fail healthy lever/ashby boards), and only a non-zero baseline
// dropping to zero counts as emptied.
export function boardRefusal(
  // The caller's evaluateBoardIdentity verdict for this board's first page.
  identity: BoardIdentityVerdict,
  // The two watchlist fields the rules compare against.
  board: { readonly company_name: string; readonly last_poll_job_count: number | null },
  // Postings this poll found across every page.
  postingCount: number,
): BoardRefusal | null {
  // Identity first: a stranger's board is a mismatch even when it is also empty, and
  // that order is what the callers did before this was shared.
  if (identity.verdict === "mismatch") {
    // Both spellings, so the token or the row can be fixed without re-polling.
    return {
      kind: "identity_mismatch",
      warning: `Identity mismatch: board reports "${identity.reported}", watchlist says "${board.company_name}" — nothing persisted`,
    };
  }
  // Then emptiness, which the identity check cannot see (an empty board is no_signal).
  if (boardWentEmpty(board.last_poll_job_count, postingCount)) {
    // The baseline it was compared to, so the change is visible without a re-poll.
    return {
      kind: "went_empty",
      warning: `Board went empty: last poll stored ${board.last_poll_job_count}, this poll found 0 — check the token`,
    };
  }
  // Neither rule fired: the board is fine to persist.
  return null;
}

// The watchlist update for ANY failed poll: refused, unreadable, or thrown. Exactly two
// fields, on purpose: no poll_count bump, no consecutive_failures reset, and no
// last_poll_job_count, which must keep its non-zero baseline after an emptied board.
// Only a SUCCESSFUL poll may write those (worker/src/scout/persist-jobs.ts).
export function failureMark(
  // Only the counter is read; `|| 0` tolerates a null count on an old row.
  board: { readonly consecutive_failures: number | null },
  // The run clock, shared with every other write in the poll.
  now: Date,
): { consecutive_failures: number; last_polled_at: string } {
  // One more consecutive failure (the counter the health page reads), and a fresh stamp
  // so a failing board rotates behind the others instead of hogging the front.
  return { consecutive_failures: (board.consecutive_failures || 0) + 1, last_polled_at: now.toISOString() };
}

// Everything `toJobInsert` needs that a posting cannot know about itself.
export interface JobInsertContext {
  // The employer name, from the WATCHLIST ROW rather than from the posting.
  //
  // WHY NOT FROM THE POSTING: Greenhouse's board response does not reliably carry the
  // company name at all — the board token IS the company. Taking it from the watchlist
  // means one authoritative spelling per employer, which is also what makes the
  // fingerprint stable: if the name came from the posting, a board that started
  // writing "Zomato Ltd" instead of "Zomato" would re-fingerprint its entire catalogue
  // overnight and every job would look new.
  readonly companyName: string;
  // The normalised slug the blocklist joins on (weekly cap removed 2026-11-10). Also
  // from the watchlist row, for the same stability reason.
  readonly companySlug: string;
  // The scout run's clock, injected rather than read, so "3 days ago" is testable.
  readonly now: Date;
  // When our system first observed this posting. For a new posting this is `now`.
  readonly firstSeenAt: Date;
  // THE COLD-START FLAG (§13). True on a board's very first poll, when `first_seen_at`
  // lies because the entire back catalogue arrives looking brand new. Read from
  // `company_watchlist.first_seen_at_is_trustworthy`, which is a GENERATED column
  // (`poll_count >= 1`) precisely so no caller has to remember to work it out.
  readonly isFirstPollOfBoard: boolean;
}

// Turn one parsed posting into a row ready for insert.
//
// Async because fingerprinting hashes. Everything else here is pure.
export async function toJobInsert(
  posting: ParsedPosting,
  adapter: AtsAdapter,
  context: JobInsertContext,
): Promise<JobInsert> {
  // THE SHARED FINGERPRINT. Company and title always; location when the board gave
  // one. NOTE WHAT IS ABSENT: `atsJobId`. Req ids are per-board, so including one
  // would give the same job three different fingerprints and defeat the cross-source
  // dedupe this function exists to guarantee. `JobIdentity` carries a `reqId` field
  // ONLY to document that it is deliberately ignored.
  const fingerprint = await jobFingerprint({
    company: context.companyName,
    title: posting.title,
    // `?? undefined` rather than passing null: the identity type uses optional
    // properties, and `exactOptionalPropertyTypes` makes those two different things.
    location: posting.locationRaw ?? undefined,
  });

  // THE SHARED FRESHNESS POLICY. The adapter chose the union member; this decides what
  // confidence that earns, applies the cold-start guard, and falls back to
  // `first_seen_at` when the board gave nothing usable.
  const freshnessContext: PostedAtContext = {
    now: context.now,
    firstSeenAt: context.firstSeenAt,
    isFirstPollOfBoard: context.isFirstPollOfBoard,
  };
  // Date and confidence, always as a pair — a date without its confidence is worthless
  // here, which is why the extractor refuses to return one alone.
  const { postedAt, postedAtSource } = extractPostedAt(posting.postedAtInput, freshnessContext);

  // The per-source sighting record. An array of these is what powers the reposted-job
  // signal: a gap between `last_seen_at` and today on a board we trust means the
  // posting vanished, and its return is a STRONGER hiring signal than a fresh posting.
  const sourceRef: JobSourceRef = {
    // Which board this sighting came from.
    provider: adapter.discoverySource,
    // The URL as that source gave it. UNTRUSTED.
    url: posting.applyUrl,
    // That board's own id, which IS meaningful per-source even though it is excluded
    // from the fingerprint.
    ats_job_id: posting.atsJobId,
    // First and last sighting on THIS source. Equal on a first sighting; the Normalizer
    // advances `last_seen_at` on subsequent polls.
    first_seen_at: context.firstSeenAt.toISOString(),
    last_seen_at: context.now.toISOString(),
    metadata: {
      tier: 1,
      type: "career_page",
      ats_provider: adapter.provider,
    },
  };

  // The row.
  return {
    // The dedupe key. `user_id` is deliberately absent — the column defaults to
    // `auth.uid()`, so the signed-in session decides the owner and a caller cannot
    // nominate someone else's account.
    fingerprint,
    // UNTRUSTED, straight from the board.
    title: posting.title,
    // Authoritative spelling, from the watchlist.
    company_name: context.companyName,
    // What the blocklist joins on (the weekly cap was removed 2026-11-10).
    company_slug: context.companySlug,
    // UNTRUSTED, kept verbatim so a parse bug is diagnosable against what arrived.
    location_raw: posting.locationRaw,
    // Parsed locations are left EMPTY here on purpose. Splitting "Bengaluru, India"
    // into allowlist-matchable tokens is the Normalizer's job, not the Scout's — it
    // needs the user's allowlist to know which distinctions matter, and duplicating
    // that logic per adapter is exactly the drift this module exists to prevent.
    locations: [],
    // Onsite / hybrid / remote, from structure where the board offered it.
    work_arrangement: posting.workArrangement,
    // Internship / full-time / unknown.
    employment_type: posting.employmentType,
    // UNTRUSTED AND THE HIGHEST-RISK VALUE IN THE SYSTEM. Stored inert; fenced before
    // it ever reaches Gemini (constraints #9, #17).
    description_raw: posting.descriptionRaw,
    // THE CANONICAL SUBMIT TARGET, decided once, here.
    apply_url: posting.applyUrl,
    // Which Playwright adapter submits it. Distinct from `discovered_via` below —
    // a Greenhouse job is routinely discovered through an aggregator, and conflating
    // the two would make "which adapter submits this?" unanswerable.
    ats_provider: adapter.provider,
    // The board's own id.
    ats_job_id: posting.atsJobId,
    // Where it was found. One entry now; the Normalizer merges more as other sources
    // report the same fingerprint.
    discovered_via: [adapter.discoverySource],
    // Per-source detail behind that array.
    source_refs: [sourceRef],
    // NOT NULL by schema: absence is carried by the confidence below, never by a null
    // date, so no consumer has to handle two representations of "we don't know".
    posted_at: postedAt,
    // How much to believe it. `unknown` here has EXACTLY ONE CAUSE — the cold-start
    // guard — and NEVER means a parse failure; every degraded input resolved to
    // `derived` inside the extractor. A reader who assumes otherwise writes the wrong
    // filter, which is why it is restated at the point of write.
    posted_at_source: postedAtSource,
    // The board's raw JSON, so a parser bug can be re-run over history without
    // re-polling a board that may have moved on. UNTRUSTED.
    //
    // Cast to `Json` rather than to `JobInsert["raw_payload"]`: the column is an
    // OPTIONAL property, so indexing its type under `exactOptionalPropertyTypes`
    // yields `Json | null | undefined`, and assigning a possibly-undefined value to a
    // property we are explicitly setting is exactly what that flag exists to reject.
    // The value itself is genuinely JSON — it was `JSON.parse`d out of the response.
    raw_payload: posting.rawPayload as Json,
  };
}
