# AI and LLM usage (Gemini)

_Rewritten 2026-12-03 against origin/main `515985a1`. Line numbers are on that commit._

## What it is

applyyy uses one LLM provider: **Google Gemini**, called over REST
(`generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`, or
`:streamGenerateContent?alt=sse` when streaming). No SDK. Every call goes through one
shared client:

| File | Job |
|---|---|
| `supabase/functions/_shared/gemini/client.ts` | `generateGeminiContent()` (`client.ts:998`): builds the request, resolves the model, runs the retry/failover loop `callGeminiWithFailover()` (`client.ts:403`), checks the answer is not empty, logs usage. |
| `supabase/functions/_shared/gemini/pool.ts` | `claimKey()` (`pool.ts:134`) / `reportResult()` (`pool.ts:178`): wrappers over the SQL key pool. Turns a key INDEX into a key VALUE read from the env. |
| `supabase/functions/_shared/gemini/failure-message.ts` | `describeGeminiFailure()` / `formatGeminiFailure()` (`failure-message.ts:56`, `:66`): one failure line for every caller, key-shaped strings and `key` URL params redacted, detail capped at `GEMINI_FAILURE_DETAIL_MAX` (`:29`). |
| `supabase/functions/_shared/agent/deadline.ts` | Per-call time budget for the batch agents (matcher, tailor): `DEFAULT_BUDGET_MS` (`:37`), `SAFETY_MARGIN_MS` (`:33`), `worstCaseCallMs()` (`:49`). |

Design rule: **the LLM proposes, deterministic code disposes.** Gemini never moves a status,
never writes an unreferenced fact into a resume, never decides what is a real job URL. Typed
code checks every answer before anything is stored.

## Who calls Gemini

Regenerate: `git grep -n "generateGeminiContent(" -- supabase/functions ':!*.test.ts'`

| Caller (call site) | What Gemini does | Output mode | Answer checked by | Triggered by |
|---|---|---|---|---|
| `matcher/index.ts:428` | Scores a `passed_filters` job against the master resume. Paced by `matcher/pacer.ts:22` (`MATCHER_MIN_CALL_GAP_MS`). | JSON schema | `_shared/match/scorer.ts`; unreadable answers via `matcher/fail-exit.ts` | `postscreen-drain.yml`, `run-one.yml`, `job-link-intake` |
| `tailor/index.ts:249` | Rewrites the master resume for one `scored` job. | JSON schema | `_shared/tailor/validator.ts`, `_shared/tailor/tailorer.ts` | `postscreen-drain.yml`, `run-one.yml`, `job-link-intake` |
| `cover-letter/index.ts:166` | Drafts a cover letter. | JSON schema | `cover-letter/parse-letter.ts` | `satellites.yml` |
| `_shared/follow-up/nudge.ts:40` (from `follow-up/index.ts`) | Drafts a follow-up nudge for an old `applied` row. | JSON schema | `nudge.ts` | `satellites.yml` |
| `interview-prep/index.ts:238` | Interview prep notes. | JSON schema | `_shared/interview-prep/` | `satellites.yml` |
| `referral/index.ts:437` | Referral outreach message. | JSON schema | `referral/parse-reply.ts` | `satellites.yml` |
| `scout-web/index.ts:67` | Finds ATS posting URLs with Google Search grounding (`tools: [{ google_search: {} }]`, `:64`). | Free text | `scout-web/core.ts` + `urls.ts`: every URL re-fetched from the live board | web Discovery page |
| `job-link-intake/index.ts:241` | Extracts job fields from a pasted job page (`timeoutMs: 20_000`, `maxRetries: 2`). | JSON schema | `job-link-intake/extract.ts` | dashboard "Add a job by link" |
| `resume-assist/index.ts:50` (options built in `assist.ts:2357`) | Resume chat: proposes and (server-side) applies edit ops. Streams. | JSON schema | `parseAssistOps()` in `assist.ts`; web `aiEdit.ts` refuses unknown op kinds | web review page |

**Not LLM callers:** `auditor` (deterministic detector in `_shared/audit/`), `screener`,
`normalizer`, `scout-ats`, `gmail-sync`, `skill-gap`. The worker and `apps/web` make no Gemini call.

## One call, step by step

```mermaid
flowchart TD
  A[generateGeminiContent] --> B{tools AND responseSchema?}
  B -- yes --> X[invalid_request, no key spent]
  B -- no --> C[resolve model: option, GEMINI_MODEL, GEMINI_DEFAULT_MODEL]
  C --> D[claim_gemini_key RPC: kill switch, daily budget, pick key]
  D -- null --> Y[all_keys_cooling / no_keys_configured]
  D -- index --> E[read GEMINI_API_KEY_NN from env]
  E --> F[pacer: min gap since last call in this isolate]
  F --> G[POST generateContent, per-attempt timeout]
  G --> H[write one gemini_usage row]
  H --> I{status}
  I -- 200 --> J{non-empty text part?}
  J -- yes --> OK[ok: report success]
  J -- no --> Z[empty_response, terminal]
  I -- 429 --> R1[cool key, retry on next key]
  I -- 401/403/400 API_KEY_INVALID --> R2[cool key 3600 s, retry]
  I -- 404 --> T1[model_not_found, terminal]
  I -- 0/500/502/503/504 --> R3[backoff; maybe switch model; retry]
  R1 --> D
  R2 --> D
  R3 --> D
```

Every retry **claims again** (`client.ts:594`). The claim is where the kill switch and the daily
budget are checked, so a retry loop cannot run past either.

## Model selection: `GEMINI_MODEL` and `GEMINI_FALLBACK_MODEL`

`resolveModel()` (`client.ts:760`) picks, in order: the caller's `options.model` (no production
caller sets it), the **`GEMINI_MODEL`** Supabase secret, then `GEMINI_DEFAULT_MODEL`
(`client.ts:755`). A blank secret counts as unset.

**The code default is not what runs live.** The live model is whatever the `GEMINI_MODEL` secret
holds. `supabase secrets list` shows only sha256 digests, so identify it by hashing candidate ids:

```bash
env -u SUPABASE_ACCESS_TOKEN supabase secrets list --project-ref xynqxekcqizwhtskzqrq
printf '%s' <model-id> | sha256sum     # compare with the GEMINI_MODEL / GEMINI_FALLBACK_MODEL digests
```

`resolveFallbackModel()` (`client.ts:774`) reads **`GEMINI_FALLBACK_MODEL`**. It has **no default**:
unset means "never switch". A fallback equal to the primary is treated as unset (`client.ts:419`).

### S30: switch and switch back (`515985a1`)

In the transient branch (`client.ts:600-617`):

- **On the primary**, only a **503** switches to the fallback. 500/502/504 and network errors do not:
  they are not "high demand".
- **On the fallback**, **any** transient failure (0/500/502/503/504) switches **back** to the primary.
- A switch can happen more than once per call. `maxRetries` bounds the loop.
- Each switch logs `[gemini] <model> failed with <status>; switching to <model> for the next attempt`.
- Only a move onto the fallback is reported to `onAttempt` as `reason: "fallback"`; going back is a
  plain `retry`.

Why (code comment, `client.ts:601-603`): live, the fallback answered 2 of 35 chat attempts while the
primary answered 123 of 179, so the old one-way switch spent every remaining attempt on the worse
model. Status: on main; deploy pending as of 2026-12-03.

Batch callers: a switch gets only the short base wait, not the overload wait (`client.ts:651`).
Interactive callers (`interactive: true`): a switch goes with no sleep (`client.ts:623`).

A 404 means the model id is retired or wrong. It returns `model_not_found`, tagged with the model
that 404'd (`client.ts:542-555`). Fix it with a secret change, not a deploy.

## Key pool (by name)

- **Values:** Supabase secrets `GEMINI_API_KEY_01` ... `GEMINI_API_KEY_NN`, prefix
  `KEY_ENV_PREFIX` (`pool.ts:40`), zero-padded (`pool.ts:113`). `discoverConfiguredKeyIndices()`
  scans 1 to `MAX_KEY_INDEX` (`pool.ts:46`, `:86`), so adding a key needs no code change.
- **Transport:** the key goes in the `x-goog-api-key` header (`client.ts:1110`), never the URL.
- **State:** table `public.gemini_key_state`, one row per user per key (`enabled`,
  `cooldown_until`, `used_in_cycle`, `requests_today`, `consecutive_failures`, `last_error`, ...).
- **Claim:** `public.claim_gemini_key()`, current body in
  `supabase/migrations/20260912001500_gemini_key_pool_cycle_randomization.sql`:
  1. `system_settings.system_enabled` false or missing returns NULL (the **kill switch**).
  2. `gemini_daily_call_budget` reached by `gemini_calls_today` (Pacific day,
     `gemini_budget_date`) returns NULL.
  3. Picks an enabled, not-cooling key not yet used in this cycle (key 1 first, rest random). A
     full cycle resets.
  4. Bumps the counters and returns the key index.
- **Report:** `public.report_gemini_result(key_index, success, retry_after_seconds, error)` after
  every attempt. Success clears the streak; a cooldown is set only when a seconds value is passed.
- **Two NULLs:** `claimKey()` counts the pool on a NULL claim to tell `all_keys_cooling` (normal,
  self-healing) from `no_keys_configured` (needs a human) (`pool.ts:162-169`).
- **Disabled keys:** dead keys are disabled per user (`enabled = false`); new signups are seeded by
  `applyy_internal.seed_user_defaults` (migration `20261009150000_seed_only_live_gemini_keys.sql`).
  The next dead key needs an UPDATE for existing users and a change to that seed.

Check the live pool (read-only):

```sql
select key_index, enabled, cooldown_until, requests_today, consecutive_failures, last_error
from gemini_key_state order by user_id, key_index;
```

## Retry, backoff and timeouts

| Setting | Default | Where |
|---|---|---|
| Retries | 3 (4 attempts), one budget shared by 429s, key rejections and transient errors | `client.ts:407` |
| Per-attempt timeout | 25 000 ms (`AbortSignal.timeout`) | `client.ts:1009` |
| Short backoff | 1 s / 3 s / 7 s, +0-25 % jitter | `BACKOFF_BASE_MS`, `client.ts:264` |
| Overload backoff | Retry-After, else 4 / 16 / 48 s ceilings, capped by the caller's time budget | `OVERLOAD_BACKOFF_MS`, `client.ts:271` |
| Interactive gaps | 500 ms each, 1500 ms total per call | `client.ts:211`, `:213` |
| Rejected-key cooldown | 3600 s, no sleep | `KEY_REJECTED_COOLDOWN_S`, `client.ts:219` |
| 429 without retry_after | 60 s pause on the 3rd consecutive failure | `RATE_LIMIT_PAUSE_AFTER` / `RATE_LIMIT_PAUSE_SECONDS`, `pool.ts:220`, `:225` |

Callers shrink the worst case so a run ends before the Edge Function wall clock:

- `matcher`, `tailor`: `deadline.ts` plans `timeoutMs` / `maxRetries` per row from the time left
  in the budget, minus the safety margin. `deadline.test.ts` reads `client.ts` and fails if the
  copied backoff table drifts.
- `job-link-intake`: `timeoutMs: 20_000`, `maxRetries: 2` (`job-link-intake/index.ts:241`).
- `resume-assist`: `timeoutMs: 15_000`, `firstChunkTimeoutMs: 8_000`, `maxRetries: 2`,
  `interactive: true`, plus `maxOutputTokens` and `thinkingLevel` caps (`assist.ts:2357-2373`).

**Streaming:** a caller that passes `onText` gets `:streamGenerateContent?alt=sse`
(`client.ts:1096`) and the accumulated text of candidate 0 as chunks arrive. `firstChunkTimeoutMs`
cuts an attempt that sends no bytes in time (`client.ts:1099`, `:1114`). Only `resume-assist` streams.

**Outcome reasons** (`client.ts:119-142`): `all_keys_cooling`, `no_keys_configured`,
`key_env_missing`, `claim_failed`, `rate_limited_all_retries_exhausted`, `model_not_found`,
`invalid_request`, `upstream_unavailable`, `empty_response`, `http_error`.

## 503 per model vs 429 per minute

- **503 "high demand" is per MODEL**, not per key. A controlled probe (2026-10-06, same key, same
  body) showed a lighter model answering the identical request (`client.ts:161-163`). Rotating keys
  does not help; switching model does. That is what `GEMINI_FALLBACK_MODEL` is for.
- **429 on every key is usually the RPM window**, not the daily quota (2026-11-01). Probe one row
  before declaring the day lost. The free tier allows roughly 15 RPM per model.
- Pacing: `defaultGeminiPacer` keeps 500 ms between calls **per isolate** (`client.ts:96`);
  the matcher uses its own 5 s pacer (`matcher/pacer.ts:22`); `postscreen-drain.yml` pauses 45 s
  after each page and longer after a page with errors (`postscreen-drain.yml:80`, `:206`).

## Output validation

The client checks only transport shape: a 200 must carry a non-empty text part, else
`empty_response` (`client.ts:1205`). Each caller validates its own answer:

- **JSON mode:** `responseSchema` adds `responseMimeType: "application/json"` (`client.ts:1038`).
  The schema is a request, not a guarantee, so callers still parse and shape-check.
- **Grounding and JSON never mix:** `tools` + `responseSchema` returns `invalid_request` before a
  key is claimed (`client.ts:1017-1022`).
- **Fabrication cannot be expressed:** every tailored bullet carries a `ref` to a master node, and
  the validator resolves every ref and number against the pinned master.
- `thinkingLevel` is a closed union `low | medium | high`; `"minimal"` is left out because the
  code-default model answers it with a 400 (`client.ts:822-824`).

## Usage logging

`public.gemini_usage` (migration `20261104200000_gemini_usage_log.sql`): one row per **attempt**,
written by `recordUsage()` (`client.ts:347`) before the outcome is branched on. Stores agent
(from `Deno.mainModule`), key index, model, outcome and token counts (NULL when Google sent none).
A failed or slow (> 1000 ms, `client.ts:307`) write is dropped with a `[gemini-usage]` warning; the
Gemini answer still goes through. Queries: `docs/tooling/2026-11-02-gemini-usage.md`.

```sql
select agent, model, outcome, count(*) from gemini_usage
where created_at > now() - interval '1 day' group by 1,2,3 order by 4 desc;
```

## Edge cases and failure modes

| Case | What the code does | Where |
|---|---|---|
| Malformed / non-JSON 200 body | Executor returns status 200 + `invalid JSON body`; loop returns terminal `http_error`, no key blamed, no retry. | `client.ts:1138`, `:674-683` |
| 200 with no usable text (safety block) | Terminal `empty_response`, key not blamed; detail can name `promptFeedback.blockReason`. | `client.ts:1205`, `:962` |
| JSON that parses but has the wrong shape | Not handled in the client. Each caller's parser rejects it (e.g. matcher strike via `matcher/fail-exit.ts`). | `client.ts` checks only text presence |
| Timeout | `AbortSignal.timeout` fires; status 0 with `timeout after <ms>ms`; treated as transient: retried on the next key, logged as `timeout` in `gemini_usage`. | `client.ts:1161-1167`, `:336`, `:583` |
| Streaming answer silent too long | `firstChunkTimeoutMs` aborts the attempt; transient retry. | `client.ts:1099`, `:1114` |
| 403 / 401 key denied | Key cooled `KEY_REJECTED_COOLDOWN_S`, no sleep, rotate. Same for a 400 whose `details[].reason` is exactly `API_KEY_INVALID`. | `client.ts:566-574`, `:240-250` |
| Any other 400 (malformed request) | Terminal `http_error`, recorded against the key, no rotation. | `client.ts:689-715` |
| 429 RPM / quota | Cool the key by Retry-After (header, HTTP date, or `RetryInfo.retryDelay`); without one, a 60 s pause once the key's streak reaches 3; rotate. Last failure a 429 => `rate_limited_all_retries_exhausted`. | `client.ts:505-533`, `pool.ts:233-251`, `:259-302`, `client.ts:741` |
| 503 model overload | No key cooldown (model, not key). Switch to fallback if set; batch: budget-capped overload backoff; interactive: no sleep on switch. Last failure transient => `upstream_unavailable`. | `client.ts:583-668`, `:733` |
| Fallback fails too (switch back, S30) | Any transient failure on the fallback switches back to the primary; can alternate until `maxRetries` runs out. | `client.ts:604-617` |
| Fallback not configured | No switch; retries stay on the primary. | `client.ts:419-422`, `:774-781` |
| All keys exhausted / cooling | `claim_gemini_key()` returns NULL; `claimKey()` counts rows to return `all_keys_cooling` or `no_keys_configured`; loop exits at once with that reason. | `pool.ts:162-169`, `client.ts:447-464` |
| Kill switch off / daily budget spent | Same NULL claim, so the same `all_keys_cooling` reason. Not distinguished from cooling keys in the outcome. | migration `20260912001500`, claim body |
| Key index claimed but secret missing | `key_env_missing` with the index. | `pool.ts:151` |
| Pool RPC error | `claim_failed` with the DB message. | `pool.ts:142` |
| Retired / wrong model id | Terminal `model_not_found`, no key blamed, tagged with the model. | `client.ts:542-555` |
| `gemini_usage` write fails or hangs | Warn and continue; answer kept. | `client.ts:381-399` |
| Concurrent isolates bursting | Not handled: the pacer is per isolate (`client.ts:96`); only workflow gaps and Google's 429s protect the RPM window. | `client.ts:57-93` |

## Rules and guardrails

- Every Gemini call goes through `generateGeminiContent()`. No caller builds its own fetch or names a model.
- Kill switch and budget live in SQL (`claim_gemini_key()`), so a caller that forgets them still gets no key.
- The key never appears in a URL or log. Header only; failure text is redacted.
- Never combine grounding and a response schema.
- A 200 is not an answer: empty or blocked answers are failures.
- No hard-coded quota number. Google changes limits without notice.
- Deploy order for a new `gemini_usage` column: migration first, then the functions.
- Re-measure the live model, key pool and quota windows before acting on a stored fact.

## Known gaps

- `pool.ts:11` and `:18` still say the claim is least-recently-used. The live SQL since
  `20260912001500` is "key 1 first, then random without replacement per cycle".
- Same-key retry is not possible: a 503 is per model, but each retry claims a new key (deliberate,
  for budget and kill switch), spending a `requests_today` each time.
- No scheduled reader of `gemini_usage`; no token cost alarm.
- Open question: should `GEMINI_DEFAULT_MODEL` match the live `GEMINI_MODEL` secret, so a deleted
  secret does not silently change the model (and its `thinkingLevel` support)?

## Related docs

- [CI and workflows](../ops/ci-and-workflows.md)
- [Deploy and release](deploy-and-release.md)
- [Security model](security-model.md)
- [Gemini usage log queries](../tooling/2026-11-02-gemini-usage.md)
