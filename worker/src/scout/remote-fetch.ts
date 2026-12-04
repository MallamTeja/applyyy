// The remote scout's feed GET, behind the robots.txt gate (T2, 2026-12-03).
//
// cli/scout-remote.ts used a plain fetch for the three feeds, so robots.txt was never asked
// (Teja, 2026-11-01: scouts honor robots). This file routes that GET through the SAME gate the
// ATS scout uses (board-pages.ts robotsGatedGet): one parser, one token, one policy, no fork.
// It lives here, not in the CLI, because the CLI runs main() on import and cannot be tested.
//
// Why the 'scouting' policy fits: each feed URL is a public job-LIST API, the board-read class the
// policy names, never a posting or apply page. So a 401 robots.txt reads as "no rules" here too, while
// a 403, a published Disallow, a soft-200 HTML page or an unreachable robots.txt still refuse.
//
// Two behaviour changes versus the old plain fetch, both inherited from board-pages.ts on purpose:
// - GET timeout 60 s -> 15 s (BOARD_PAGE_TIMEOUT_MS). Safe margin: the three feeds measured
//   0.4-0.8 s and 0.86-2.3 MB on 2026-12-04. A feed that slows past 15 s now fails by name.
// - User-Agent `applyy-remote-scout/1.0` -> `applyy-scout/1.0 (+github)`. robots.txt is matched
//   against this token, so the feeds now see the same identity the ATS scout already uses.

// The ATS scout's robots-gated GET: refuses (throws) unless robots.txt explicitly allows the URL.
import { robotsGatedGet } from './board-pages.ts';
// Types only, so tests can inject a fresh verdict cache and pacer without sharing run state.
import type { RobotsCache } from '../../../packages/master-robots/src/index.ts';
// Type only, for the same reason.
import type { RequestPacer } from '../../../supabase/functions/_shared/http/request-pacer.ts';

// GETs one feed's JSON, robots first. THROWS on a robots refusal (RobotsDisallowedError, or its
// RobotsUnavailableError subclass for a robots 429/5xx), on a non-2xx and on bad JSON, so remote-run
// names the feed as failed instead of reading a refusal or an error page as "no jobs" (§6).
export async function fetchFeedJson(
  // The feed URL (REMOTE_FEED_URLS in remote-feeds.ts).
  url: string,
  // The HTTP seam, real fetch in production; tests script robots.txt and the feed through it.
  fetchImpl: typeof fetch = fetch,
  // The verdict cache; undefined keeps board-pages' run-wide cache (one robots.txt GET per origin).
  robotsCache?: RobotsCache,
  // The pacer; undefined keeps board-pages' run pacer (these hosts are outside its slow zones).
  pacer?: RequestPacer,
): Promise<unknown> {
  // The gate, then the GET: a refusal throws here and the feed host is never contacted.
  // ponytail: no policy C (last-good store) here; a robots fetch error refuses the feed for this run
  // (fail closed). Wire setRobotsLastGoodStore in cli/scout-remote.ts if daily feed refusals show up.
  const res = await robotsGatedGet(url, fetchImpl, robotsCache, pacer);
  // A non-2xx is a failed feed, by status, as the plain fetch did before.
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // Unparseable JSON throws too, which is the same "failed feed".
  return res.json();
}
