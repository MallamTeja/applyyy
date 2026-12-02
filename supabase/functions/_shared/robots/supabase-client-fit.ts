// COMPILE-TIME PROOF that a real supabase-js client fits RobotsRpcClient, the structural
// seam makeLastGoodStore takes. Kept out of last-good-store.ts because the worker imports
// that file by relative path and its tsc cannot resolve the bare "@supabase/supabase-js"
// from supabase/functions/. This file is read only by `deno check` (via the import map in
// supabase/functions/deno.json); nothing imports it at runtime.
//
// If a supabase-js bump changes rpc's shape, `deno check` fails HERE instead of the edge
// wiring (setRobotsLastGoodStore(makeLastGoodStore(db))) failing at runtime.
import type { SupabaseClient } from "@supabase/supabase-js";
// The seam being proven.
import type { RobotsRpcClient } from "./last-good-store.ts";

// The assignment is the assertion: it compiles only if SupabaseClient is a RobotsRpcClient.
export const supabaseClientFitsRobotsRpc = (client: SupabaseClient): RobotsRpcClient => client;
