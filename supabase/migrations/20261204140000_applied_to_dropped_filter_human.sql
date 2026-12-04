-- WHY THIS MIGRATION EXISTS (2026-12-04).
--
-- Junk rows sit at `applied`. They were created by pasting a Gmail link (Emails page, Add to Applied):
-- duplicates of real applications, and mail that was never an application at all (a survey). Live
-- 2026-12-04: the only exits from `applied` were employer_screening, oa_pending, interview and rejected,
-- all {tracker, human}. Moving junk to `rejected` would fake the rejection stats: an employer
-- outcome that never happened, recorded forever in append-only application_events.
--
-- This adds ONE edge, applied -> dropped_filter, HUMAN-ONLY. It is Teja's cleanup: "this row was
-- never a real application". No agent may take it, the tracker least of all. A machine must never
-- un-apply a submitted application on its own reading of an email or a page; only a human knows
-- the row is junk. The BEFORE UPDATE transition guard refuses every actor not in allowed_agents (42501).
--
-- The move itself is advance_application_status(id, 'dropped_filter', 'human', detail, expected_updated_at),
-- never a direct UPDATE, so application_events records who dropped it and why. Since migration
-- 20261203210000 a move to dropped_filter must carry a non-blank p_detail.drop_reason or p_detail.reason
-- (else 22023), and CHECK applications_dropped_has_reason keeps applications.drop_reason filled.
-- So every junk drop names its cause (e.g. 'duplicate of <id>', 'survey, not an application').
--
-- KNOWN SIDE EFFECTS (checked 2026-12-04): applied_at stays stamped (the guard only sets it on
-- reaching applied, never clears it); the row leaves the screener's committed set (status-filtered);
-- after the grace window public.tombstone_dropped_jobs may purge the job's JD text (slim row kept).
--
-- Re-runnable: the primary key is (from_status, to_status), so a second run is a no-op.
-- Written in the tuple shape packages/shared-types/test/enum-parity.test.ts parses. The TS mirror
-- (packages/shared-types/src/status-flow.ts STATUS_TRANSITIONS) must carry the same edge, note included,
-- or the status-graph parity test goes red.
--
-- ROLLBACK (only while no row has taken the edge; a dropped junk row stays dropped either way):
-- delete from public.application_status_transitions where from_status = 'applied' and to_status = 'dropped_filter';

-- The one new edge, human-only.
insert into public.application_status_transitions (from_status, to_status, allowed_agents, note) values
  -- A junk applied row (a pasted duplicate or a non-application email): the human drops it without faking a rejection.
  ('applied', 'dropped_filter', array['human']::public.agent_name[], 'Human cleanup: never a real application (duplicate or not an application); drop_reason says which.')
-- Already present (a re-run): leave it as it is.
on conflict (from_status, to_status) do nothing;
