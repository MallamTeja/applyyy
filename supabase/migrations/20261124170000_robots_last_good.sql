-- =============================================================================
-- 20261124170000_robots_last_good.sql: S16, Workday robots policy C
--
-- WHY THIS EXISTS. Teja's ruling (2026-11-24): "Keep the last good robots.txt per host for
-- 7 days and obey it; a host never read gets one slow retry per day." Workday hosts answer
-- robots.txt with a Cloudflare 429 and no Retry-After, so the robots gate
-- (packages/master-robots) reads "indeterminate" and refuses: 58 of 64 Workday boards were
-- deferred in one run, and their JD fetches with them. Reads do succeed sometimes (Deno 5/5,
-- Node 0/6 in the 11-24 probe), so one good read must be able to serve a week. The gate's
-- in-memory cache dies with each edge isolate and each worker run; this table is the copy
-- that survives them. The decision logic is NOT here: it is master-robots' checkRobots
-- (src/gate.ts resolveWithLastGood). This table only remembers.
--
-- NOT PER-USER, ON PURPOSE. A robots.txt is a public, per-origin fact: every user who reads
-- acme.wd1.myworkdayjobs.com is bound by the same file. Keying by user would multiply the
-- robots traffic the 429s are already punishing, and give two users two different answers
-- to one host's policy.
--
-- WHY WRITES NEED THE AGENT KEY. The stored body is OBEYED for up to 7 days. If any JWT
-- holder could write it, one call could plant "User-agent: *\nAllow: /" for a host whose
-- real file disallows us, and the cache would become a robots bypass. So both write
-- functions accept only a keyed machine agent (applyy_internal.agent_key_state() = 'valid',
-- or 'unconfigured' in the deliberate emergency mode, with a WARNING, exactly like
-- advance_application_status). A browser (no key) or a wrong key is refused with 42501.
-- Reads carry no such risk beyond what the host already publishes, so any authenticated
-- caller may read.
--
-- SERVER CLOCK FOR EVERY STAMP. fetched_at and last_failed_attempt_at are pg now(), never a
-- client value: a client clock (or a client lie) must not be able to make a copy look fresh.
--
-- SHAPE. robots_url must be exactly an origin plus /robots.txt (the key master-robots uses,
-- robotsUrlFor()). body and fetched_at are both set or both null: a body with no time cannot
-- be aged, a time with no body has nothing to obey. body is capped at 500 KiB (512000 bytes):
-- RFC 9309 lets parsers stop there, and the gate refuses to store more
-- (LAST_GOOD_MAX_BODY_BYTES in packages/master-robots/src/last-good.ts must stay equal).
--
-- RE-RUNNABLE: create table if not exists, create or replace function, idempotent
-- revoke/grant. Writes no rows. Deploy order: this migration FIRST, then the edge functions
-- and worker that call these RPCs (callers degrade to today's behaviour if the RPCs are
-- missing, because master-robots treats a store error as "no store").
-- WRITTEN, NOT APPLIED.
-- =============================================================================

-- The store: one row per robots.txt URL (= per origin).
create table if not exists applyy_internal.robots_last_good (
  -- The robots.txt URL, which is the origin. Shape-checked so a typo or a full page URL can
  -- never become a key that some other URL happens to match.
  robots_url text primary key check (robots_url ~ '^https?://[^/]+/robots\.txt$'),
  -- The raw body of the last good read, or null when the host was never read successfully.
  -- Capped at 500 KiB, the RFC 9309 parse limit.
  body text check (body is null or octet_length(body) <= 512000),
  -- When that body was read (server clock), or null with the body.
  fetched_at timestamptz,
  -- When the last read FAILED (429, 5xx, timeout), for the once-a-day retry backoff.
  last_failed_attempt_at timestamptz,
  -- Last write of any kind, for whoever has to answer "is this still being refreshed".
  updated_at timestamptz not null default now(),
  -- Both or neither: a good copy always knows its age.
  constraint robots_last_good_body_has_time check ((body is null) = (fetched_at is null))
);

-- Nobody reads or writes the table directly; the DEFINER functions below are its only door.
-- service_role included: no job holds a reason to bypass the agent-key check on writes.
revoke all on table applyy_internal.robots_last_good from public, anon, authenticated, service_role;

-- Defence in depth, as on applyy_internal.agent_key: if a later migration grants on this
-- table by mistake, RLS with no policies still returns zero rows to every non-owner role.
alter table applyy_internal.robots_last_good enable row level security;

-- Says why it exists where a reader of the table will look.
comment on table applyy_internal.robots_last_good is
  'Policy C (Teja 2026-11-24): last good robots.txt per origin, obeyed for 7 days by packages/master-robots when a live read fails; plus the last failed attempt for a once-a-day retry. Not per-user (robots is a public per-origin fact). Written only by keyed machine agents via public.robots_last_good_put_good / _mark_failed. See 20261124170000.';

-- READ. Zero or one row for the URL. Timestamps come back as epoch milliseconds (bigint),
-- so the TypeScript side checks a number instead of parsing a date string.
create or replace function public.robots_last_good_get(p_robots_url text)
-- A set, so "nothing stored" is an empty array rather than a row of nulls.
returns table (body text, fetched_at_ms bigint, last_failed_attempt_at_ms bigint)
-- One select, no branching.
language sql
-- Reads only.
stable
-- DEFINER, owned by postgres: the only way an `authenticated` caller can reach the table.
security definer
-- Empty search_path: every name below is schema-qualified (the classic DEFINER hijack).
set search_path = ''
as $$
  -- The stored copy and failure time for exactly this URL.
  select r.body,
         -- Epoch ms; null stays null.
         (pg_catalog.date_part('epoch', r.fetched_at) * 1000)::bigint,
         -- Same conversion for the failure stamp.
         (pg_catalog.date_part('epoch', r.last_failed_attempt_at) * 1000)::bigint
    from applyy_internal.robots_last_good r
   -- Primary-key lookup.
   where r.robots_url = p_robots_url;
$$;

-- Explicit, though the global default (20261009120000) already withholds PUBLIC execute.
revoke all on function public.robots_last_good_get(text) from public, anon;
-- The browser, the edge functions and the worker all sign in as `authenticated`.
grant execute on function public.robots_last_good_get(text) to authenticated;

-- WRITE: a good read. Replaces the copy, stamps it with the server clock, ends any backoff.
create or replace function public.robots_last_good_put_good(p_robots_url text, p_body text)
-- Nothing to return; failure is an exception.
returns void
-- plpgsql for the key check's branches.
language plpgsql
-- DEFINER: the caller holds no grant on the table.
security definer
-- Empty search_path: every name below is schema-qualified.
set search_path = ''
as $$
declare
  -- The caller's key state: 'valid', 'missing', 'invalid', 'unconfigured', 'unconfigured_locked'.
  v_key_state text;
begin
  -- Who is calling. Only a keyed machine agent may write a copy the gate will obey.
  v_key_state := applyy_internal.agent_key_state();
  -- Emergency mode (key table deliberately emptied AND flag on): allowed, visibly.
  if v_key_state = 'unconfigured' then
    -- Same warning shape as advance_application_status.
    raise warning 'robots_last_good_put_good: agent key not configured; write allowed under the emergency flag';
  -- Anything but a valid key (browser, wrong key, locked) is refused: a planted permissive
  -- robots.txt would be a robots bypass for a week.
  elsif v_key_state <> 'valid' then
    -- 42501, the same code every agent-key refusal in this schema uses.
    raise exception 'robots_last_good_put_good: refused, caller is not a keyed machine agent (%)', v_key_state
      using errcode = '42501';
  end if;
  -- A good read always has a body; null here is a caller bug, not "no copy".
  if p_body is null then
    -- 22004 null_value_not_allowed, so the caller sees what was wrong.
    raise exception 'robots_last_good_put_good: p_body is null' using errcode = '22004';
  end if;
  -- Insert or replace the copy for this origin.
  insert into applyy_internal.robots_last_good as r (robots_url, body, fetched_at, last_failed_attempt_at, updated_at)
  -- Server clock for both stamps; a success clears the failure.
  values (p_robots_url, p_body, pg_catalog.now(), null, pg_catalog.now())
  -- One row per origin.
  on conflict (robots_url) do update
     -- The newest good read wins.
     set body = excluded.body,
         -- Its server-side read time.
         fetched_at = excluded.fetched_at,
         -- A good read ends the backoff.
         last_failed_attempt_at = null,
         -- Any write moves this.
         updated_at = excluded.updated_at;
end;
$$;

-- Not for anon or PUBLIC.
revoke all on function public.robots_last_good_put_good(text, text) from public, anon;
-- Reachable by `authenticated`; the key check inside decides who may actually write.
grant execute on function public.robots_last_good_put_good(text, text) to authenticated;

-- WRITE: a failed read (429, 5xx, timeout). Starts the 24 h backoff; keeps any good copy.
create or replace function public.robots_last_good_mark_failed(p_robots_url text)
-- Nothing to return; failure is an exception.
returns void
-- plpgsql for the key check's branches.
language plpgsql
-- DEFINER: the caller holds no grant on the table.
security definer
-- Empty search_path: every name below is schema-qualified.
set search_path = ''
as $$
declare
  -- The caller's key state, as in put_good.
  v_key_state text;
begin
  -- Same gate as put_good: a planted failure stamp could suppress a host's re-read for a day.
  v_key_state := applyy_internal.agent_key_state();
  -- Emergency mode: allowed, visibly.
  if v_key_state = 'unconfigured' then
    -- Same warning shape as put_good.
    raise warning 'robots_last_good_mark_failed: agent key not configured; write allowed under the emergency flag';
  -- Anything but a valid key is refused.
  elsif v_key_state <> 'valid' then
    -- 42501, as everywhere else.
    raise exception 'robots_last_good_mark_failed: refused, caller is not a keyed machine agent (%)', v_key_state
      using errcode = '42501';
  end if;
  -- A never-read host gets a row with no body, only the failure stamp.
  insert into applyy_internal.robots_last_good as r (robots_url, body, fetched_at, last_failed_attempt_at, updated_at)
  -- Server clock.
  values (p_robots_url, null, null, pg_catalog.now(), pg_catalog.now())
  -- An existing row keeps its body and fetched_at; only the failure stamp moves.
  on conflict (robots_url) do update
     -- The newest failure.
     set last_failed_attempt_at = excluded.last_failed_attempt_at,
         -- Any write moves this.
         updated_at = excluded.updated_at;
end;
$$;

-- Not for anon or PUBLIC.
revoke all on function public.robots_last_good_mark_failed(text) from public, anon;
-- Reachable by `authenticated`; the key check inside decides who may actually write.
grant execute on function public.robots_last_good_mark_failed(text) to authenticated;

-- =============================================================================
-- VERIFICATION, for the orchestrator after `db push` (expected results on the right).
-- Read-only:
--   select has_table_privilege('authenticated', 'applyy_internal.robots_last_good', 'select'); -- false
--   select p.oid::regprocedure, has_function_privilege('anon', p.oid, 'execute'),
--          has_function_privilege('authenticated', p.oid, 'execute'), p.prosecdef
--     from pg_proc p where p.proname like 'robots_last_good_%';     -- 3 rows: false, true, true
--   select position('agent_key_state' in prosrc) > 0 from pg_proc
--    where proname in ('robots_last_good_put_good', 'robots_last_good_mark_failed'); -- true, true
--   select * from public.robots_last_good_get('https://example.com/robots.txt');  -- 0 rows
-- As the owner with no request headers, agent_key_state() is 'missing', so a put_good call
-- from SQL raises 42501: that IS the refusal working (rolled back; still a live-write attempt,
-- so it is the orchestrator's call):
--   begin; select public.robots_last_good_put_good('https://example.com/robots.txt', 'User-agent: *'); rollback;
-- =============================================================================
