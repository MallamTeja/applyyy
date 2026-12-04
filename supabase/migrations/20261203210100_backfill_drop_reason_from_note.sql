-- 20261203210100_backfill_drop_reason_from_note.sql — data fix: give every dropped_filter row with a NULL or blank
-- drop_reason the cause its own drop call stated.
--
-- WHY THIS EXISTS: before 20261203210000, advance_application_status never wrote drop_reason, so every human drop
-- left it NULL (588 rows on 2026-12-03 21:15 IST, all moved by 'human'). The cause was not lost: the same RPC call
-- wrote it into a 'note' event. That note and the trigger's 'status_change' event are inserted in ONE transaction,
-- and application_events.created_at defaults to now() (the transaction's start time), so the pair shares an EXACT
-- created_at. This file copies the cause from that note to the row. Measured 21:15 IST: all 588 rows have that
-- move and that paired note; 507 carry p_detail.reason, 60 p_detail.drop_reason, 21 only free text in p_detail.note.
--
-- SOURCE ORDER, per row, from the note paired with the row's LATEST move into dropped_filter (the drop that holds now):
--   1. detail.drop_reason, 2. detail.reason (each only a non-blank JSON string, the RPC's own rule),
--   3. 'human_note: ' || the note text cut to 200 chars (the 21 orchestrator calls that sent only {note}; 175 chars max),
--   4. 'human_unspecified' when the latest move had no usable note,
--   5. 'unspecified_no_move_event' when the row has no move event at all (born at dropped_filter on insert).
-- Rules 4 and 5 matched 0 rows at 21:15 IST. They exist so the CHECK that follows (20261203210200) can never fail on
-- a row this file skipped: every NULL row gets a value, and each label names exactly how little is known.
--
-- APPEND-ONLY HOLDS: this updates applications only and reads application_events. No event is changed or added.
-- An UPDATE that sets only drop_reason fires no status trigger (the guards are BEFORE UPDATE OF status;
-- guard_status_transition and log_status_change return early on an unchanged status). set_updated_at bumps each
-- row's updated_at, which is true: the row changed.
--
-- DEPLOY ORDER: AFTER 20261203210000 (from then on no new NULL can appear through the RPC), BEFORE 20261203210200.
-- The orchestrator runs it (a live write). Re-runnable: a second run finds no NULL rows, matches 0 and warns.

do $backfill$
declare
  -- Rows that need a cause, counted before the write.
  v_matched integer;
  -- Rows the UPDATE actually changed; must equal v_matched.
  v_written integer;
begin
  -- The NULL or blank rows, counted with the same predicate the UPDATE uses, so the two counts are comparable.
  select pg_catalog.count(*) into v_matched
    from public.applications a
   where a.status = 'dropped_filter'
     and pg_catalog.btrim(coalesce(a.drop_reason, '')) = '';

  -- One statement: each row's cause from its latest drop's paired note, with the labelled fallbacks.
  with targets as (
    -- The same predicate as the count above.
    select a.id
      from public.applications a
     where a.status = 'dropped_filter'
       and pg_catalog.btrim(coalesce(a.drop_reason, '')) = ''
  ), last_move as (
    -- The latest move INTO dropped_filter per row: the drop the row is in now (id breaks a same-instant tie).
    select distinct on (e.application_id) e.application_id, e.created_at
      from public.application_events e
      join targets t on t.id = e.application_id
     where e.event_type = 'status_change'
       and e.to_status = 'dropped_filter'
     order by e.application_id, e.created_at desc, e.id desc
  ), cause as (
    -- Every target row (left joins), so a row with no move or no note still gets its labelled fallback.
    select t.id,
           case
             -- 1. The explicit key, as a non-blank string.
             when pg_catalog.jsonb_typeof(n.detail->'drop_reason') = 'string'
                  and pg_catalog.btrim(n.detail->>'drop_reason') <> ''
               then pg_catalog.btrim(n.detail->>'drop_reason')
             -- 2. The general key, as a non-blank string.
             when pg_catalog.jsonb_typeof(n.detail->'reason') = 'string'
                  and pg_catalog.btrim(n.detail->>'reason') <> ''
               then pg_catalog.btrim(n.detail->>'reason')
             -- 3. Free text only: prefixed so a reader knows it is a note, not a code; cut so one note cannot bloat the row.
             when pg_catalog.jsonb_typeof(n.detail->'note') = 'string'
                  and pg_catalog.btrim(n.detail->>'note') <> ''
               then 'human_note: ' || pg_catalog.left(pg_catalog.btrim(n.detail->>'note'), 200)
             -- 4. A move exists but its note said nothing usable. Every such move was human (measured).
             when m.application_id is not null
               then 'human_unspecified'
             -- 5. No move event at all.
             else 'unspecified_no_move_event'
           end as reason
      from targets t
      left join last_move m on m.application_id = t.id
      -- The note written by the same RPC call: same row, same transaction time; the newest if there were several.
      left join lateral (
        select e2.detail
          from public.application_events e2
         where e2.application_id = m.application_id
           and e2.event_type = 'note'
           and e2.created_at = m.created_at
         order by e2.id desc
         limit 1
      ) n on true
  )
  update public.applications a
     -- The stated cause, never a guess.
     set drop_reason = c.reason
    from cause c
   where a.id = c.id
     -- Re-checked here, so a row that changed between the CTE and the write is not overwritten.
     and a.status = 'dropped_filter'
     and pg_catalog.btrim(coalesce(a.drop_reason, '')) = '';

  -- How many rows the UPDATE changed.
  get diagnostics v_written = row_count;

  -- Both counts in the migration output, for the orchestrator's report.
  raise notice 'backfill drop_reason: matched %, written %', v_matched, v_written;
  -- Nothing to do is not an error (a re-run, or the rows were fixed by hand), but it is worth seeing.
  if v_matched = 0 then
    raise warning 'backfill drop_reason: no dropped_filter row had a blank drop_reason; nothing written';
  -- A mismatch means a row changed mid-run; the CHECK migration will refuse to validate, which is the right stop.
  elsif v_written <> v_matched then
    raise warning 'backfill drop_reason: matched % but wrote %; re-run this file before 20261203210200', v_matched, v_written;
  end if;
end
$backfill$;
