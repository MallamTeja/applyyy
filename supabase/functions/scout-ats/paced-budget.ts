// THE SCAN'S PACED-BOARD BUDGET (drift #2, 2026-11-21).
//
// WHY IT EXISTS: the shared transport now waits 1 s between two requests in the Workday zone and in the iCIMS zone
// (_shared/http/request-pacer.ts, the worker's rule). A Scan reads up to 50 boards inside a 150 s wall clock
// (SCOUT_ATS_BUDGET_MS = 100 s of it is the handler's own deadline), and today's edge Scans already take 76-97 s. A
// Workday board can be 20 pages and an iCIMS board 60, so paced boards could push a Scan past the wall clock. This
// guard refuses to START a paced board whose paced requests cannot finish before the deadline's reserve: the board is
// reported "skipped" and left unpolled (last_polled_at untouched), so the oldest-first board order puts it first in the
// next Scan. Never a silent drop.
//
// The estimate is the worst the board can need: pages from its last posting count (a never-polled board's count is
// unknown, so UNKNOWN_BOARD_POSTINGS stands in), plus its robots.txt GET. Unpaced providers cost 0 and are never skipped here, so a
// Greenhouse/Lever/Ashby Scan behaves exactly as before.
//
// PURE: node --test runs it (index.ts runs Deno.serve on import).

// The gap each paced request waits, the same constant the transport uses.
import { PACED_REQUEST_GAP_MS } from "../_shared/http/request-pacer.ts";

// Postings per page for each PACED provider. Workday's list endpoint answers 20 per page (adapters/workday.ts:49,
// "limit 50 answers 400"); iCIMS reads one detail page per job after its sitemap (adapters/icims.ts:12). A provider
// absent here is unpaced.
const POSTINGS_PER_PAGE: Readonly<Record<string, number>> = { workday: 20, icims: 1 };

// The size assumed for a board whose last count is unknown (null or malformed): 400 postings, the OLD Workday read
// limit (20 pages of 20) before Workday got its own 100-page cap (2026-12-04). Assuming that cap instead costs
// 101 requests + the 15 s reserve = 116 s, over the 100 s SCOUT_ATS_BUDGET_MS, so all 12 live never-polled Workday
// boards (measured 12-04) would be skipped EVERY Scan and never get a count. iCIMS is unchanged: 401 pages is still
// clipped to its 60-page cap below. ponytail: an unknown board bigger than 400 may overrun the reserve once; its
// count is then known and the next Scan budgets it exactly.
const UNKNOWN_BOARD_POSTINGS = 400;

// What a started paced board must leave after its own requests: the feed pass and the run close (the scan's
// FEED_PROBE_MIN_REMAINING_MS, 15 s), so finishing one board can never starve the run's last writes.
export const PACED_BOARD_RESERVE_MS = 15_000;

// The most paced requests one board read can make: its pages plus one robots.txt GET; 0 for an unpaced provider.
export function pacedRequestEstimate(provider: string, lastJobCount: number | null, maxPages: number): number {
  // Postings per page, or undefined for an unpaced provider.
  const perPage = POSTINGS_PER_PAGE[provider];
  // Unpaced: no gap is ever waited.
  if (perPage === undefined) return 0;
  // A null (never polled) or malformed count is unknown: assume UNKNOWN_BOARD_POSTINGS, never zero or the full cap.
  const count = lastJobCount === null || !Number.isInteger(lastJobCount) || lastJobCount < 0 ? UNKNOWN_BOARD_POSTINGS : lastJobCount;
  // Pages that count needs.
  // iCIMS adds its sitemap page (perPage 1 = one page per job, after the listing).
  const pages = perPage === 1 ? count + 1 : Math.max(1, Math.ceil(count / perPage));
  // Capped at what one read may take, plus the robots.txt GET.
  return Math.min(pages, maxPages) + 1;
}

// Skip verdict for one board: null when it may start, else what it needs and what is left (for the summary line).
export function pacedBoardSkip(provider: string, lastJobCount: number | null, maxPages: number, remainingMs: number): { readonly needMs: number; readonly remainingMs: number } | null {
  // The paced requests this board may make.
  const requests = pacedRequestEstimate(provider, lastJobCount, maxPages);
  // Unpaced: never this guard's call.
  if (requests === 0) return null;
  // Each request's gap, plus the run's reserve.
  const needMs = requests * PACED_REQUEST_GAP_MS + PACED_BOARD_RESERVE_MS;
  // Fits: start it.
  if (remainingMs >= needMs) return null;
  // Does not fit: skipped, resumes next Scan.
  return { needMs, remainingMs };
}
