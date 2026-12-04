-- 20261203210000_drop_reason_required_on_drop.sql
--
-- WHY THIS EXISTS: a human move to dropped_filter left applications.drop_reason NULL. advance_application_status
-- never wrote the column; p_detail reached only the separate 'note' event. On 2026-12-03 21:15 IST, 588 of the
-- dropped_filter rows had a NULL drop_reason, every one moved by 'human' (web Reject, approval-queue Reject, hand-run
-- orchestrator SQL), although every one of those calls DID send a reason (507 in p_detail.reason, 60 in
-- p_detail.drop_reason, 21 only as free text in p_detail.note). Machine writers avoided the gap only because each
-- writes drop_reason itself in a payload UPDATE before its move (matcher write-score.ts, matcher/tech-pregate.ts,
-- auditor/index.ts regate, _shared/screen/persist-verdict.ts). Same defect, same fix, as failure_reason in
-- 20261109180000: the RPC that moves the row writes the cause in the same statement.
--
-- WHAT CHANGES, three things in advance_application_status:
--   1. A move to dropped_filter must name its cause: a non-blank STRING in p_detail.drop_reason, else in
--      p_detail.reason. Otherwise 22023, before the row lock. The two keys are what callers send today, in that
--      precedence (the web's reject_closed sends both with the same value). A number, object or blank string does
--      not count: CLAUDE.md §6, validate the shape, never let `->>` turn `{}` or `0` into a reason.
--   2. The UPDATE writes that cause to drop_reason in the SAME statement as the status.
--   3. Every move to a NON-dropped status clears drop_reason (like failure_reason, 20261109233000), so after any
--      RPC move the column is non-null exactly when the row is dropped. A row brought back (Undo on the Discovered
--      page, job-link-intake revive, the human dropped_filter -> passed_filters edge) no longer carries a cause
--      that stopped being true. HISTORY IS NOT LOST: applyy_internal.log_status_change snapshots drop_reason into
--      every status_change event, and the note event below keeps p_detail.
--
-- A REPEATED DROP (dropped_filter -> dropped_filter, a same-status no-op for the guard) still needs a reason and
-- writes it: the newest stated cause wins, as failure_reason does on failed -> failed. A retried click sends the
-- same reason, so it changes nothing.
--
-- PRE-WRITERS ARE UNAFFECTED: the matcher, its pre-gate, the auditor regate and the screener write drop_reason in a
-- payload UPDATE first, then move with p_detail.reason equal to that same code, so this statement writes the value
-- the column already holds. The trigger guard_auditor_queue_drop_reason (BEFORE UPDATE OF status, 20261121110000 and
-- later) reads NEW.drop_reason; this UPDATE sets it to the auditor's own code, so the trigger sees what it saw before.
--
-- CALLERS CHECKED (export of dcd33a46, 2026-12-03 21:10 IST), every path that can reach dropped_filter (edges:
-- deduped {screener,human}, passed_filters {matcher,human}, scored {human}, awaiting_approval {human,auditor},
-- blocked_needs_human {human}):
--   matcher/index.ts (threshold drop: reason), matcher/tech-pregate.ts (reason; jd-refetch uses it too),
--   auditor/index.ts regate (reason), _shared/screen/persist-verdict.ts (reason), ApprovalQueuePage.tsx reject
--   (drop_reason), its two refused-row rejects and its posting-gone reject (reason), rejectJob.ts (reason, and
--   drop_reason from the same web release), features/health/advanceRecovery.ts (NO reason before the same web
--   release: it sends {source, from}; that release adds reason 'human_abandoned').
--   No DB function moves a row to dropped_filter (pg_proc search, 21:08 IST).
--
-- HAND-RUN SQL MUST SEND p_detail.reason (or drop_reason). A call that carries only {note} is now refused with
-- 22023. That refusal is the point: 21 of the 588 NULL rows came from such calls.
--
-- DEPLOY ORDER: the web release (advanceRecovery.ts + rejectJob.ts) is live on Vercel FIRST; then this migration;
-- then 20261203210100 (back-fill); then 20261203210200 (CHECK). The CHECK must come after the back-fill: a NOT VALID
-- constraint still checks every later UPDATE of an old violating row.
--
-- RE-CREATED FROM THE LIVE DEFINITION: the body below is 20261109233000's function, verified byte-identical to live
-- prosrc on 2026-12-03 21:05 IST (md5 6593fc8e0c228f263d30a7aa04de90c9), with only the three NEW-DROPREASON parts
-- added. The agent-key check, the updated_at CAS and the applying gate are carried over verbatim. CREATE OR REPLACE
-- with the identical signature keeps the grants and creates no second overload. Re-runnable.

CREATE OR REPLACE FUNCTION public.advance_application_status(p_application_id uuid, p_to_status application_status, p_agent agent_name, p_detail jsonb DEFAULT '{}'::jsonb, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS applications
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  -- Unchanged: the moved row, returned to the caller.
  v_row public.applications;
  -- Unchanged (from 200000): the status as it stands once this transaction holds the row lock.
  v_current public.application_status;
  -- Unchanged (from 220000): the validated reason. Stays null for every target except blocked_needs_human.
  v_block_reason public.block_reason;
  -- NEW-1008: updated_at read under the same lock, so the comparison cannot race.
  v_updated_at timestamptz;
  -- NEW-AGENTKEY: whether this request proved it is a machine agent (see the helper).
  v_key_state text;
  -- NEW-DROPREASON (20261203210000): the validated cause of a move to dropped_filter. Stays null for every other target.
  v_drop_reason text;
begin
  -- Declare who is acting. The third argument `true` scopes this to the current
  -- TRANSACTION, so it cannot leak into the next statement on a pooled connection —
  -- which, with PgBouncer in front of Supabase, is not a theoretical concern.
  perform pg_catalog.set_config('applyy.acting_agent', p_agent::text, true);

  -- NEW-AGENTKEY — WHO MAY CLAIM A MACHINE AGENT. Every caller signs in as the same user,
  -- so the JWT cannot tell the browser from the auditor. The agent key header can: machine
  -- clients send it, the browser bundle never contains it. Checked FIRST, before any row
  -- is read or locked, so a refused claim costs nothing and touches nothing.
  -- 'human' needs no key: it is the one identity the browser legitimately holds.
  if p_agent <> 'human' then
    -- One call; the helper is SECURITY DEFINER because only it may read the stored hash.
    v_key_state := applyy_internal.agent_key_state();
    -- No hash stored yet: enforcement is OFF, exactly today's behaviour. This is what
    -- makes every deploy order safe; the warning keeps the gap visible in the logs.
    if v_key_state = 'unconfigured' then
      -- WARNING, not exception: the system must keep working until the hash is seeded.
      raise warning 'agent key not configured: % claimed without proof (enforcement off until applyy_internal.agent_key is seeded)', p_agent;
    -- Configured, and this request did not carry the matching key: refuse the claim.
    elsif v_key_state <> 'valid' then
      -- 42501 insufficient_privilege, the same code the guard uses for a wrong agent, so
      -- callers already treat it as "not allowed", never as retryable.
      raise exception 'agent % requires a valid x-applyy-agent-key header (%); a browser session may only act as human', p_agent, v_key_state
        using errcode = '42501';
    end if;
  end if;

  -- Unchanged (220000) — VALIDATE THE REASON BEFORE TOUCHING THE ROW. This runs before the
  -- lock on purpose, so bad input fails fast and never holds a row lock.
  -- Only the park needs a reason. Other targets ignore p_detail.block_reason.
  if p_to_status = 'blocked_needs_human' then
    -- Missing key, JSON null and empty string all mean "no reason given". Refuse
    -- them here so they never reach the cast. An empty string would also fail the
    -- cast, but this message is clearer.
    if coalesce(p_detail->>'block_reason', '') = '' then
      -- 22023 invalid_parameter_value: the caller's input is wrong, so a retry with
      -- the same input fails the same way. The message lists the allowed values so
      -- the caller can fix it without opening the enums migration.
      raise exception 'p_detail.block_reason is required when moving to blocked_needs_human; allowed: %',
        pg_catalog.array_to_string(pg_catalog.enum_range(null::public.block_reason)::text[], ', ')
        using errcode = '22023';
    end if;

    -- Check the value with the enum cast itself. That way the allowed set has one
    -- source (enums.sql), not a second copy in this function that could drift.
    begin
      -- Postgres raises 22P02 if the text is not an enum member.
      v_block_reason := (p_detail->>'block_reason')::public.block_reason;
    exception
      -- Catch only that error, so anything unexpected still surfaces as itself.
      when invalid_text_representation then
        -- Re-raise as 22023 with the bad value and the allowed list. The raw 22P02
        -- message ("invalid input value for enum") does not list the allowed values.
        raise exception 'p_detail.block_reason % is not a block_reason; allowed: %',
          pg_catalog.quote_literal(p_detail->>'block_reason'),
          pg_catalog.array_to_string(pg_catalog.enum_range(null::public.block_reason)::text[], ', ')
          using errcode = '22023';
    end;
  end if;

  -- NEW-FAILREASON (2026-11-09) — A FAILED ROW MUST SAY WHY. Before this, the reason lived only in the note event
  -- written below, and applications.failure_reason was set only by writers that did a separate UPDATE first: 37 of
  -- 91 failed rows had it null on 2026-11-09 (the auditor and every human/SQL move never wrote it). Validated before
  -- the lock, like block_reason, so bad input fails fast and holds nothing. The key is `reason`: every agent and
  -- human →failed move in history sent exactly that key (matcher 397/397, tailor 45/45, auditor 1/1, human 16/19;
  -- the 3 others came from the health page, fixed in the same commit as this migration).
  if p_to_status = 'failed' and coalesce(pg_catalog.btrim(p_detail->>'reason'), '') = '' then
    -- 22023 invalid_parameter_value, the code block_reason uses: the caller's input is wrong, a retry fails the same way.
    raise exception 'p_detail.reason is required when moving to failed (it becomes applications.failure_reason)'
      using errcode = '22023';
  end if;

  -- NEW-DROPREASON (20261203210000) — A DROPPED ROW MUST SAY WHY. Before this, a human drop's cause reached only the
  -- note event and the row read NULL (588 rows on 2026-12-03). Validated before the lock, like failure_reason, so bad
  -- input fails fast and holds nothing.
  if p_to_status = 'dropped_filter' then
    -- drop_reason first (the web's explicit key), then reason (what every agent and the orchestrator send). Each
    -- counts only as a JSON STRING that is not blank: `->>` would turn a number or an object into text, and a
    -- null-check alone passes '' (CLAUDE.md §6). The trimmed text is what lands on the row.
    v_drop_reason := coalesce(
      -- The explicit column name, when the caller used it.
      case when pg_catalog.jsonb_typeof(p_detail->'drop_reason') = 'string'
           then nullif(pg_catalog.btrim(p_detail->>'drop_reason'), '') end,
      -- The general key, which the matcher, auditor, screener and hand-run SQL use.
      case when pg_catalog.jsonb_typeof(p_detail->'reason') = 'string'
           then nullif(pg_catalog.btrim(p_detail->>'reason'), '') end
    );
    -- Neither key held a usable string (a null p_detail lands here too, as every jsonb_typeof is then null).
    if v_drop_reason is null then
      -- 22023 invalid_parameter_value, as for failed and blocked_needs_human: a retry with the same input fails the same way.
      raise exception 'p_detail.drop_reason or p_detail.reason (a non-blank string) is required when moving to dropped_filter (it becomes applications.drop_reason)'
        using errcode = '22023';
    end if;
  end if;

  -- THE DOUBLE-SUBMIT GATE (unchanged from 200000). The guard trigger returns early when status is
  -- unchanged (status_transition_guard.sql:200), so applying -> applying passes
  -- it. Two runners racing approved -> applying would both "succeed" and both
  -- submit, violating constraint #7. FOR UPDATE serialises them: the second waits
  -- for the first to commit, then re-reads and sees `applying`.
  -- Not found (or not ours) leaves v_current null and falls through to the
  -- existing P0002 below, so that error is unchanged.
  -- NEW-1008: updated_at is read in the same locked SELECT, so nothing can change the
  -- row between this read and the UPDATE below.
  select a.status, a.updated_at
    into v_current, v_updated_at
    from public.applications a
   where a.id = p_application_id
     for update;

  -- NEW-1008 — THE STALE-READ GATE. Only when the caller asked for it, and only for a
  -- row that exists: a missing row must still raise P0002 below, not a misleading
  -- conflict. It sits before the applying gate but skips applying -> applying, so a
  -- second submitter still gets the more specific 55000. Exact equality, because both sides
  -- are the same timestamptz value round-tripped through PostgREST at microsecond
  -- precision.
  if p_expected_updated_at is not null
     and v_current is not null
     and v_updated_at is distinct from p_expected_updated_at
     and not (v_current = 'applying' and p_to_status = 'applying') then
    -- PT409: PostgREST maps a PTxxx SQLSTATE to that HTTP status, so the browser sees
    -- 409 Conflict with this message, and it is distinct from every code this function
    -- already raises (22023, 55000, P0002, and the guard's 42501). A retry with the
    -- same stamp fails the same way; the caller must re-read and re-decide.
    raise exception 'application % changed since it was read (expected updated_at %, now %); re-read before moving it',
      p_application_id, p_expected_updated_at, v_updated_at
      using errcode = 'PT409';
  end if;

  -- Only `applying` is refused. Every other same-status call stays a no-op, so
  -- idempotent callers that re-assert a status they already hold do not break.
  -- `applying` is the one status where "already there" means someone else may
  -- be submitting right now.
  if v_current = 'applying' and p_to_status = 'applying' then
    -- 55000 object_not_in_prerequisite_state: a retry will fail the same way,
    -- which is correct — the caller must NOT submit.
    raise exception 'application % is already applying; refusing a second submit (constraint #7)', p_application_id
      using errcode = '55000';
  end if;

  update public.applications a
     set status = p_to_status,
         -- Release the lease in the same statement that moves the row. Two statements
         -- could be interrupted between them; one cannot.
         claimed_at = null,
         claimed_by = null,
         claim_expires_at = null,
         -- Unchanged (220000): set the reason in the SAME statement as the status, which is
         -- what applications_blocked_has_reason requires (CHECKs run per row, per
         -- statement). If it were set in a second statement, the first one would
         -- already have failed.
         -- When LEAVING blocked_needs_human (or on any other move) the old reason is
         -- KEPT, not cleared. The CHECK is one-way on purpose (core_tables.sql:394-398):
         -- "a resolved row KEEPS its block_reason" so the health page can show what
         -- the row needed a human for. No other constraint requires null here.
         block_reason = case
           when p_to_status = 'blocked_needs_human' then v_block_reason
           else a.block_reason
         end,
         -- Unchanged (220000): the full p_detail becomes the row's block context (screenshot
         -- path, unanswered questions, question_key), so the dashboard can read it
         -- from the row without searching application_events. Kept on exit for the
         -- same history reason as block_reason.
         block_detail = case
           when p_to_status = 'blocked_needs_human' then p_detail
           else a.block_detail
         end,
         -- NEW-FAILREASON: the cause lands on the row in the SAME statement as the status, so no reader ever sees a
         -- failed row without one.
         -- NEW-CLEARREASON (20261109233000): every move to a NON-failed status clears it, in this same statement. A
         -- re-run row used to keep its last failure (213 stale rows on 2026-11-09, e.g. a dropped_filter row reading
         -- tailor_validation_failed), and no reader uses it outside failed. The history keeps it: the ->failed move's
         -- note event below holds p_detail.reason. Writers that set failure_reason BEFORE a ->failed move (tailor
         -- persist, matcher fail-exit, screener persist-verdict) are unaffected: their move targets failed.
         failure_reason = case
           when p_to_status = 'failed' then p_detail->>'reason'
           else null
         end,
         -- NEW-DROPREASON (20261203210000): the cause lands on the row in the SAME statement as the status, so no reader
         -- (and no CHECK, 20261203210200) ever sees a dropped row without one. Every move to another status clears it,
         -- like failure_reason: a row brought back is no longer dropped. log_status_change keeps the old value in history.
         drop_reason = case
           when p_to_status = 'dropped_filter' then v_drop_reason
           else null
         end
   where a.id = p_application_id
  returning a.* into v_row;

  -- RLS makes another user's row invisible rather than forbidden, so "not found" is
  -- the same answer for "no such row" and "not yours". Both are equally not-your-row.
  if v_row.id is null then
    raise exception 'application % not found (or not yours)', p_application_id
      using errcode = 'P0002';
  end if;

  -- Extra context rides on its own event rather than being crammed into the
  -- status_change row the trigger writes, so the two are separable when reading back.
  -- Unchanged, so the event log still records each park even though the row now
  -- carries the same detail. The row holds only the latest block; the log keeps every one.
  if p_detail is not null and p_detail <> '{}'::jsonb then
    insert into public.application_events (user_id, application_id, event_type, agent, detail)
    values (v_row.user_id, v_row.id, 'note', p_agent, p_detail);
  end if;

  -- Unchanged.
  return v_row;
end;
$function$;
