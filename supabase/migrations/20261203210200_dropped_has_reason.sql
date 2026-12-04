-- 20261203210200_dropped_has_reason.sql — a dropped_filter row must say why: the table refuses status
-- 'dropped_filter' with a null or blank drop_reason.
--
-- WHY THIS EXISTS: 20261203210000 makes advance_application_status refuse a drop without a reason and write it to
-- the row. That closes ONE door. This CHECK closes every door: an insert (the scouts, the screener and the remote
-- feed insert rows directly at dropped_filter; 1,160 of 1,160 in the 3 days to 2026-12-03 carried a reason), a
-- direct UPDATE, a hand-run data fix, a future function, a re-created RPC that loses the guard. CLAUDE.md §6: make
-- the wrong answer unrepresentable. Mirrors applications_failed_has_reason (20261109211000) and
-- applications_blocked_has_reason.
--
-- ONE-WAY ON PURPOSE (no "drop_reason null unless dropped"): the matcher, its pre-gate, the auditor regate and the
-- screener write drop_reason in a payload UPDATE BEFORE their move, on a row that is not dropped yet. A two-way
-- CHECK would refuse that first write. failure_reason has the same shape for the same reason.
--
-- WHY BLANK TOO, AND WHY THE COALESCE: a CHECK passes when its predicate is NULL. For a dropped row with a null
-- reason, `btrim(drop_reason) <> ''` is null and `false or null` is null: PASS. coalesce makes it '' and so FALSE.
-- The RPC already refuses a whitespace-only reason, so the table agrees with it.
--
-- DEPLOY ORDER: AFTER the back-fill 20261203210100. Even NOT VALID checks every later UPDATE of an old violating row,
-- so adding it first would break any write to the 588 NULL rows. Pre-flight before `db push`:
--   select count(*) from public.applications
--    where status = 'dropped_filter' and pg_catalog.btrim(coalesce(drop_reason, '')) = '';   -- must be 0
-- Applied too early, VALIDATE fails and the whole file rolls back: safe, nothing half-applied.
--
-- WHY NOT VALID THEN VALIDATE: ADD ... NOT VALID enforces new writes without scanning; VALIDATE then checks the
-- rows already there. In one file both run in one transaction, so the split saves no lock time; it is kept because
-- the VALIDATE line is the explicit, separately-failing proof that the back-fill left zero violators.
--
-- RE-RUN: `add constraint` has no `if not exists`. Re-running fails on the existing name, the correct answer for an
-- applied migration.

-- New writes are checked from this statement on. coalesce turns a null reason into '' so null fails like blank.
alter table public.applications
  add constraint applications_dropped_has_reason
  check (status <> 'dropped_filter' or pg_catalog.btrim(coalesce(drop_reason, '')) <> '')
  not valid;

-- The rows already in the table are checked here. Any dropped row still missing a reason aborts the migration.
alter table public.applications
  validate constraint applications_dropped_has_reason;

-- The schema explains the rule to whoever reads it without this file.
comment on constraint applications_dropped_has_reason on public.applications is
  'A dropped_filter row must carry a non-blank drop_reason. advance_application_status writes it from p_detail.drop_reason or p_detail.reason (20261203210000); this CHECK covers every other writer. See migration 20261203210200.';
