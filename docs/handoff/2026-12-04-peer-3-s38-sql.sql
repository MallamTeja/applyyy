-- S38 follow-up SQL (peer 3, applyyy-6a, 2026-12-04). RUN ONLY AFTER TEJA SAYS YES, by the orch.
-- Why: the S38 classifier fix is not retroactive. replay.ts re-drives the STORED verdict and never
-- re-classifies, so 3 rejections the old classifier missed stay unclassified, and one application
-- (Salesforce MTS, f68ad292) still reads `failed` although its 2026-11-14 email proves it was submitted
-- and then rejected.
-- Order matters: run A, check it, then run B. If B ran first, the next intake's replay would see a
-- stored `rejection` for f68ad292 while the app is `failed`, try the illegal tracker failed→rejected
-- move, and retry it every hour.
-- Pre-check values were measured live 2026-12-04 ~13:45 IST. If any differs, STOP and re-measure.

-- ===================================================================== PRE-CHECKS
-- P1. Expect exactly 1 row: status = failed, updated_at = 2026-11-16 18:20:29.24056+00.
select id, status, updated_at from public.applications
 where id = 'f68ad292-475d-4e50-b1b3-412d74331157';

-- P2. Expect 3 rows, each classification = unclassified, confidence 0.300, linked to the apps
--     f68ad292 / deb22b47 / edb9c807 (the last two are already `rejected` by a human on 12-02).
select id, classification, classification_confidence, matched_application_id
  from public.email_events
 where id in ('54bc8182-08d4-4bcd-9e6f-5397c24fdde9',
              '1f034ce1-d195-4f3d-abe7-85f4b8dae911',
              '9ccf176a-d075-40a6-afa3-bcc61c028eed');

-- P3. The only legal path from failed to rejected (failed→rejected is not an edge). Expect these
--     three rows to exist, each with human in allowed_agents.
select from_status, to_status, allowed_agents from public.application_status_transitions
 where (from_status, to_status) in (('failed','needs_verification'),
                                    ('needs_verification','applied'),
                                    ('applied','rejected'));

-- P4. Baseline event count for the app (43 at measure time); A adds status_change + note events.
select count(*) from public.application_events
 where application_id = 'f68ad292-475d-4e50-b1b3-412d74331157';

-- ===================================================================== A. Salesforce f68ad292 → rejected
-- Three human moves along the only legal path. Each p_detail says why (the email evidence).
-- Step 1 carries the measured updated_at as a compare-and-set: if anyone touched the row since
-- the pre-check, the RPC refuses instead of overwriting their change.
select public.advance_application_status(
  'f68ad292-475d-4e50-b1b3-412d74331157', 'needs_verification', 'human',
  '{"note":"S38: Workday email 54bc8182 (2026-11-14) shows this application was submitted and then rejected; failed was set before that email was read"}'::jsonb,
  '2026-11-16 18:20:29.24056+00'::timestamptz);
-- Step 2: the rejection email is proof the submit landed, so `applied` is the true intermediate state.
select public.advance_application_status(
  'f68ad292-475d-4e50-b1b3-412d74331157', 'applied', 'human',
  '{"note":"S38: submission confirmed by rejection email 54bc8182"}'::jsonb);
-- Step 3: the outcome. email_event_id is the replay's done-marker, so the tracker never re-drives it.
select public.advance_application_status(
  'f68ad292-475d-4e50-b1b3-412d74331157', 'rejected', 'human',
  '{"note":"S38: rejection email missed by the pre-S38 classifier","email_event_id":"54bc8182-08d4-4bcd-9e6f-5397c24fdde9","classification":"rejection"}'::jsonb);

-- A-CHECK. Expect status = rejected; the event count = P4 + (3 or more: one status_change per move,
-- plus any note events the RPC writes).
select id, status, updated_at from public.applications
 where id = 'f68ad292-475d-4e50-b1b3-412d74331157';
select count(*) from public.application_events
 where application_id = 'f68ad292-475d-4e50-b1b3-412d74331157';

-- ===================================================================== B. Re-label the 3 stored verdicts
-- Why: the Emails page shows them as unclassified; the new classifier gives rejection 0.9+ (live
-- replay, 2026-12-04). email_events is NOT append-only (application_events is). The guard on the
-- old value makes a re-run a no-op.
update public.email_events
   set classification = 'rejection', classification_confidence = 0.900
 where id in ('54bc8182-08d4-4bcd-9e6f-5397c24fdde9',
              '1f034ce1-d195-4f3d-abe7-85f4b8dae911',
              '9ccf176a-d075-40a6-afa3-bcc61c028eed')
   and classification = 'unclassified';
-- Expect: UPDATE 3 on the first run, 0 on a re-run.

-- B-CHECK. Expect 3 rows of rejection / 0.900.
select id, classification, classification_confidence from public.email_events
 where id in ('54bc8182-08d4-4bcd-9e6f-5397c24fdde9',
              '1f034ce1-d195-4f3d-abe7-85f4b8dae911',
              '9ccf176a-d075-40a6-afa3-bcc61c028eed');

-- ===================================================================== D (optional). Mis-link
-- Teja's own reply e4256aea about the Salesforce MTS rejection is linked to 9705455b (Systems
-- Engineering Associate); that thread belongs to f68ad292. Low value; the guard makes it a no-op if
-- already fixed. Expect UPDATE 1.
update public.email_events
   set matched_application_id = 'f68ad292-475d-4e50-b1b3-412d74331157'
 where id = 'e4256aea-4dd9-4a1f-aa96-e22798ac954c'
   and matched_application_id = '9705455b-d9c7-4210-919e-b50fdd448a83';
