-- P8 (peer 3, applyyy-6a, 2026-12-04): the 12-03 sent-mail spike. VERIFICATION ONLY, no writes.
-- Finding (measured live 2026-12-04 ~13:45 IST): NO compensating SQL is needed.
--   - The 74 email_events rows of 2026-12-03 = 35 of Teja's own sent replies (all unclassified;
--     14 linked to applications) + 14 mailer-daemon@googlemail.com bounces (empty subject and
--     snippet, unmatched) + 25 ordinary ATS/board mail.
--   - All-time, 51 rows are self-sent; every one is `unclassified`; no application_events row
--     references any of them; no tracker status move came from them.
--   - The only tracker moves in 12-02..12-04 are two applied→rejected from barclays.com rejections
--     (applications c21df26d, 09552222), both real.
-- application_events is append-only, and there is nothing to compensate, so this file only re-proves
-- the zero. Re-run before anyone writes a "fix": every count below must still be 0.
-- "Self-sent" = the parsed sender addr-spec is the job mailbox (bare or in angle brackets). It is NOT a
-- substring test: the regex anchors on the brackets / string edges, so "x-tejamallam00@gmail.com.evil"
-- does not count.

-- Q1. Self-sent rows with ANY verdict other than unclassified. Expect 0.
select count(*) as self_sent_classified
  from public.email_events e
 where lower(e.from_address) ~ '(^|<)\s*tejamallam00@gmail\.com\s*(>|$)'
   and e.classification <> 'unclassified';

-- Q2. application_events that cite a self-sent email (the tracker's done-marker / move note). Expect 0.
select count(*) as events_citing_self_sent
  from public.application_events ae
  join public.email_events e on e.id::text = ae.detail->>'email_event_id'
 where lower(e.from_address) ~ '(^|<)\s*tejamallam00@gmail\.com\s*(>|$)';

-- Q3. Same, for mail from googlemail.com (bounces) or any other gmail.com sender. Expect 0.
select count(*) as events_citing_gmail_or_bounce
  from public.application_events ae
  join public.email_events e on e.id::text = ae.detail->>'email_event_id'
 where lower(e.from_address) ~ '@(googlemail|gmail)\.com\s*>?\s*$';

-- Q4. Context, not a gate: the 12-03 breakdown (expect self 35, googlemail 14, rest 25).
select case when lower(from_address) ~ '(^|<)\s*tejamallam00@gmail\.com\s*(>|$)' then 'self'
            when lower(from_address) like '%@googlemail.com%' then 'googlemail'
            else 'other' end as sender, classification, count(*)
  from public.email_events
 where created_at >= '2026-12-03' and created_at < '2026-12-04'
 group by 1, 2 order by 1, 2;

-- Optional, NOT recommended: unlinking the 14 self-sent rows from their applications. They are Teja's
-- own replies in the right threads (useful history on the Emails page), they cannot move a status
-- (classification unclassified; and since P8 the replay skips owner-sent rows by sender), so leave them.
