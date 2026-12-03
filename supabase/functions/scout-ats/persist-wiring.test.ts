// scout-ats persists jobs through the ONE shared persist loop (D5, 2026-11-23).
//
// WHY A SOURCE-SHAPE TEST: index.ts runs Deno.serve on import, so node --test cannot call its
// handler (the workday-wiring.test.ts pattern). The loop's BEHAVIOUR is unit-tested where it lives
// (worker/test/persist-jobs.test.ts drives _shared/scout/persist-jobs.ts through the worker's
// re-export). What only this file can check is that the edge scout CALLS that loop instead of
// carrying its own copy again: the copy is how D5 started (two hand-written loops, drifting).

// The node:test runner, matching every other suite in supabase/functions.
import { describe, it } from "node:test";
// Strict, so a missing match fails loudly.
import assert from "node:assert/strict";
// The handler's source, read as text.
import { readFileSync } from "node:fs";

// index.ts beside this file, read once for every assertion below.
const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");

describe("scout-ats: shared persist loop wiring (D5)", () => {
  it("imports persistJobBatch from the shared scout module", () => {
    // The one module both scouts write jobs through; a local import path would be a second copy.
    assert.match(source, /import \{[^}]*persistJobBatch[^}]*\} from "\.\.\/_shared\/scout\/persist-jobs\.ts"/);
  });

  it("calls it for each batch", () => {
    // The call itself: an import alone could sit unused beside a revived inline loop.
    assert.match(source, /await persistJobBatch\(/);
  });

  it("writes the watchlist success record through the shared watchlistPollUpdate", () => {
    // Imported from the same shared module as the loop, so the one rule that resets consecutive_failures
    // is written once for both scouts.
    assert.match(source, /import \{[^}]*watchlistPollUpdate[^}]*\} from "\.\.\/_shared\/scout\/persist-jobs\.ts"/);
    // Used as the update payload. Errors are passed as [] because a failed write already threw to the catch.
    assert.match(source, /\.update\(watchlistPollUpdate\(board, \[\], parseResult\.postings\.length, now\)\)/);
  });

  it("no longer writes jobs rows itself", () => {
    // The inline loop's signature write. The shared loop owns every jobs upsert now; a jobs upsert
    // back in index.ts means the copy returned and the two can drift again.
    assert.doesNotMatch(source, /\.from\("jobs"\)\s*\.upsert\(/);
  });
});
