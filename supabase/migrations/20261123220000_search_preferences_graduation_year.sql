-- -----------------------------------------------------------------------------
-- search_preferences.graduation_year: the year the user graduates, for the graduation-year gate.
--
-- WHY THIS EXISTS (Teja, 2026-11-23 21:45 IST, confirmed in the orch's window: "graduation-year rule OK, he graduates
-- 2027; NO CGPA rule at all"). Pending-tasks row S18. Quora's new-grad roles ask for "A 2025 or 2026 graduate" (live
-- jobs 7bbcc499, 07b20985); a 2027 graduate cannot apply. The stage-0d gate
-- supabase/functions/_shared/screen/grad-year-gate.ts drops such a JD as 'grad_year_mismatch'. It reads this column.
--
-- WHY A COLUMN SEEDED FROM THE MASTER, NOT A LIVE READ OF THE MASTER. The fact lives in master_profiles.profile
-- education[].end_display / end_date (v51: "2027", "2024"). Reading it at screen time needs "latest version" (order +
-- limit), which the shared pre-gate ConfigReader and the worker's SQL adapter do not support, and a fourth query in
-- every scout. The seed below DERIVES the year from the latest master (never a literal 2027). TRADE-OFF: a later
-- master edit to education does not follow; re-run the seed's update (with "where graduation_year is null" removed)
-- or set the column directly. The year changes at most once.
--
-- WHY NULLABLE WITH NO DEFAULT. null = unknown: the gate keeps everything and warns (CLAUDE.md section 6). A missing
-- answer must never read as a year.
-- -----------------------------------------------------------------------------

-- Re-runnable: a second apply is a no-op rather than an error. The CHECK keeps junk (0, 20270) out of the gate's input.
alter table public.search_preferences
  add column if not exists graduation_year smallint check (graduation_year between 1950 and 2100);

-- What the column means, kept on the column so a reader of the schema sees it.
comment on column public.search_preferences.graduation_year is
  'Year the user graduates (seeded from the latest master_profiles education end year). A JD restricting eligibility to graduation years that exclude it is dropped by the screener as grad_year_mismatch. null = unknown, gate open.';

-- THE SEED: per user, the LATEST year any education entry of their LATEST master ends in (a B.Tech ending 2027 outranks
-- a diploma ending 2024). end_date (ISO) first, else the first year printed in end_display. Only null rows are touched,
-- so a re-run never overwrites a value set since. auth.uid() is NULL in a migration, so user_id comes from the source
-- row (CLAUDE.md section 7). A user whose education yields no year stays null (gate open).
update public.search_preferences sp
   -- The derived year.
   set graduation_year = latest.year
  from (
    -- One row per user: their highest master version.
    select distinct on (mp.user_id)
           mp.user_id,
           -- The max end year across that version's education entries; a non-array education yields none.
           (select max(coalesce(substring(e ->> 'end_date' from '^((?:19|20)[0-9]{2})-'),
                                substring(e ->> 'end_display' from '((?:19|20)[0-9]{2})'))::int)
              from jsonb_array_elements(case when jsonb_typeof(mp.profile -> 'education') = 'array'
                                             then mp.profile -> 'education' else '[]'::jsonb end) e) as year
      from public.master_profiles mp
     -- Latest version first, so distinct on keeps it.
     order by mp.user_id, mp.version desc
  ) latest
 -- The same user, a year actually found, and only a row never set.
 where latest.user_id = sp.user_id
   and latest.year is not null
   and sp.graduation_year is null;

-- -----------------------------------------------------------------------------
-- THE QUEUE SWEEP MAY DROP FOR grad_year_mismatch TOO (2026-11-23, same ruling).
-- WHY: the auditor's queue re-gate (auditor/regate-queue.ts) drops an awaiting_approval row that fails a gate Teja ruled
-- removes it. guard_auditor_queue_drop_reason() (20261111220000, widened by 20261121110000, 20261121203000 and
-- 20261123210000) refuses any other drop_reason from the auditor with 42501. Body copied from 20261123210000; only the
-- closed list and its message change. experience_ceiling stays OUT (reported only, ruling A).
-- ALSO degree_mismatch AND salary_below_min (2026-11-24, added before this migration was ever applied): pending-tasks
-- S25 ("Master's/PhD required" drops; S35 HackerRank cac40516) and S20 (stated pay below the band's minimum drops) are
-- new gates the same sweep asks (auditor/regate-queue.ts). Without them here the sweep's drop of such a row is refused
-- 42501. Added to THIS unapplied migration rather than a new one so one statement holds the whole closed list.
-- AND salary_above_max (Teja, 2026-11-24 19:06 IST, peer rules 2026-11-24-1855 §Teja rulings item 4, still before any
-- apply): the band is 5-50 LPA per year and a posting ABOVE 50 LPA drops too, under its own code.
-- DEPLOY ORDER: this migration BEFORE the auditor that writes grad_year_mismatch, and before any loader that selects
-- graduation_year (the select fails 42703 without the column).
-- Re-runnable: update by key, then create or replace (the trigger from 20261121110000 calls the function by name).
-- -----------------------------------------------------------------------------

-- The edge note names every reason the auditor may use here.
update public.application_status_transitions
   -- Same agents as before (human + auditor); only the note changes.
   set note = 'Human declined (drop_reason carries why; a human is the last filter in the cascade). '
           || 'Since 2026-11-11 the auditor may also take it, ONLY with drop_reason work_auth, (since 2026-11-21) '
           || 'already_applied, (since 2026-11-21, Teja 20:12) title_seniority, (since 2026-11-23) language_required '
           || ', grad_year_mismatch, (since 2026-11-24) degree_mismatch, salary_below_min or salary_above_max (guard_auditor_queue_drop_reason).'
 -- Exactly the one edge.
 where from_status = 'awaiting_approval' and to_status = 'dropped_filter';

-- The guard, with grad_year_mismatch, degree_mismatch, salary_below_min and salary_above_max added to the closed list.
create or replace function public.guard_auditor_queue_drop_reason()
  -- A trigger function.
  returns trigger
  -- Plain SQL-level checks, no privileges needed beyond the row.
  language plpgsql
  -- Fixed search_path, so no caller can shadow a name.
  set search_path = ''
as $$
begin
  -- Only the auditor's move off the approval queue is narrowed; every other move passes through untouched.
  if old.status = 'awaiting_approval'
     and new.status = 'dropped_filter'
     and pg_catalog.current_setting('applyy.acting_agent', true) = 'auditor'
     -- The closed list; a null reason is refused too (coalesce to '').
     and coalesce(new.drop_reason, '') not in ('work_auth', 'already_applied', 'title_seniority', 'language_required', 'grad_year_mismatch', 'degree_mismatch', 'salary_below_min', 'salary_above_max') then
    -- 42501, the code the transition guard uses for a wrong agent, so callers treat it as "not allowed".
    raise exception 'the auditor may drop an awaiting_approval row only for work_auth, already_applied, title_seniority, language_required, grad_year_mismatch, degree_mismatch, salary_below_min or salary_above_max (drop_reason %)', coalesce(new.drop_reason, 'null')
      using errcode = '42501';
  end if;
  -- Allowed.
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- THE SALARY BAND IS PER YEAR: min 5 LPA, max 50 LPA, INR (Teja, 2026-11-24 19:06 IST, peer rules 2026-11-24-1855
-- §Teja rulings item 4; a job with no salary stated still passes).
-- WHY IN THIS MIGRATION: from this release on, _shared/screen/salary-screen.ts reads search_preferences min_salary /
-- max_salary as PER YEAR (BAND_PERIOD = "year"). The live row still holds 10,000 / 100,000 INR, set when the band was
-- read as monthly. Read per year, its max (1 lakh) would drop almost every INR posting as salary_above_max. This
-- migration is pushed before any function that ships the new screen, so the band moves first and no deploy order can
-- expose the old numbers to the new reading.
-- GUARDED: only a row still holding exactly the old values moves, so a band Teja set by hand in Settings since is left
-- alone. auth.uid() is NULL here; the WHERE names the values, not a user (CLAUDE.md section 7).
-- Re-runnable: a second apply matches no row and says so with a WARNING (never an exception: "nothing matched" is not
-- a failure on a re-run). Both counts are reported.
-- -----------------------------------------------------------------------------
do $$
declare
  -- Rows holding the old monthly-era band before the update.
  matched integer;
  -- Rows the update wrote.
  written integer;
begin
  -- Count first, so the report separates "nothing matched" from "matched but not written".
  select count(*) into matched
    from public.search_preferences
   where salary_currency = 'INR' and min_salary = 10000 and max_salary = 100000;
  -- The ruled band, in rupees per year.
  update public.search_preferences
     set min_salary = 500000,
         max_salary = 5000000
   -- Exactly the old values, nothing else.
   where salary_currency = 'INR' and min_salary = 10000 and max_salary = 100000;
  -- How many the update wrote.
  get diagnostics written = row_count;
  -- Nothing matched: a re-run, or a band already changed by hand. Not an error.
  if matched = 0 then
    raise warning 'salary band: no search_preferences row held the old 10000/100000 INR band; nothing moved (matched 0, written %)', written;
  else
    -- The normal first apply on the live project: 1 row.
    raise notice 'salary band: matched %, written % (now 500000-5000000 INR per year)', matched, written;
  end if;
end;
$$;
