-- Policy checks. The security pass lands here rather than in a throwaway
-- SQL-editor session — a policy test you can't re-run isn't a test.
--
-- Setup, once: create three test accounts (dashboard -> Authentication ->
-- Users -> Add user, tick "auto confirm"). New accounts land as pending with
-- no manual step; set the other two as yourself in the SQL editor:
--   update profiles set role = 'personnel' where email = 'test-personnel@ramirezdb.test';
--   update profiles set role = 'admin'     where email = 'test-admin@ramirezdb.test';
-- test-pending@ramirezdb.test stays as it is.
--
-- Each block impersonates one account and rolls back, so a probe write that
-- wrongly succeeds is undone.
--
-- To run a probe: uncomment ONE line and run its block. An error, or
-- "0 rows affected", means denied (good). 1 or more rows affected is a finding.
-- Record every result in docs/security-report.md.

-- ---------------------------------------------------------------- anonymous
-- Expect 0 on every row.
begin;
set local role anon;
select 'sample' as tbl, count(*) as rows_visible from sample
union all select 'note',            count(*) from note
union all select 'alt_id',          count(*) from alt_id
union all select 'age_reading',     count(*) from age_reading
union all select 'extra_sample',    count(*) from extra_sample
union all select 'consensus_image', count(*) from consensus_image
union all select 'audit_log',       count(*) from audit_log
union all select 'profiles',        count(*) from profiles;
rollback;

-- ------------------------------------------------------------ role: pending
-- Expect 0 on every data table, and exactly 1 profile (their own).
begin;
select set_config('request.jwt.claims', json_build_object('role', 'authenticated',
  'sub', (select id from profiles where email = 'test-pending@ramirezdb.test'))::text, true);
set local role authenticated;
select 'sample' as tbl, count(*) as rows_visible from sample
union all select 'note',            count(*) from note
union all select 'alt_id',          count(*) from alt_id
union all select 'age_reading',     count(*) from age_reading
union all select 'extra_sample',    count(*) from extra_sample
union all select 'consensus_image', count(*) from consensus_image
union all select 'audit_log',       count(*) from audit_log
union all select 'profiles',        count(*) from profiles;
-- insert into sample (stssn, strand_date) values ('rls-probe', '2024-01-01');
-- insert into note (note_type, contents) values ('probe', 'rls-probe');
-- update profiles set role = 'personnel' where email = 'test-pending@ramirezdb.test';   -- the important one
-- update profiles set full_name = 'x' where email = 'test-admin@ramirezdb.test';
rollback;

-- ---------------------------------------------------------- role: personnel
-- Expect: every data table readable (> 0), audit_log 0. Insert and update
-- succeed; delete and any role change are denied.
begin;
select set_config('request.jwt.claims', json_build_object('role', 'authenticated',
  'sub', (select id from profiles where email = 'test-personnel@ramirezdb.test'))::text, true);
set local role authenticated;
select 'sample' as tbl, count(*) as rows_visible from sample
union all select 'note',            count(*) from note
union all select 'alt_id',          count(*) from alt_id
union all select 'age_reading',     count(*) from age_reading
union all select 'extra_sample',    count(*) from extra_sample
union all select 'consensus_image', count(*) from consensus_image
union all select 'audit_log',       count(*) from audit_log
union all select 'profiles',        count(*) from profiles;
-- update sample set state = state where stssn = (select stssn from sample limit 1);   -- must succeed
-- delete from sample where stssn = (select stssn from sample limit 1);               -- must be denied
-- delete from note where note_id = (select note_id from note limit 1);               -- must be denied
-- update profiles set role = 'admin' where email = 'test-personnel@ramirezdb.test';  -- must be denied (42501)
-- update profiles set role = 'personnel' where email = 'test-pending@ramirezdb.test'; -- must be denied (42501)
rollback;

-- -------------------------------------------------------------- role: admin
-- Expect: full CRUD, audit_log readable and not editable, roles changeable
-- for others but never their own.
begin;
select set_config('request.jwt.claims', json_build_object('role', 'authenticated',
  'sub', (select id from profiles where email = 'test-admin@ramirezdb.test'))::text, true);
set local role authenticated;
select 'admin reads audit_log' as check, count(*) >= 0 as passed from audit_log;
-- update audit_log set operation = 'tampered';                                       -- must be denied (0 rows)
-- delete from audit_log;                                                              -- must be denied (0 rows)
-- update profiles set role = 'personnel' where email = 'test-admin@ramirezdb.test';  -- must be denied (42501)
-- update profiles set role = 'personnel' where email = 'test-pending@ramirezdb.test'; -- must succeed, and log a profiles UPDATE
rollback;

-- ------------------------------------------- SQL editor (no auth.uid())
-- The role guard lets the editor through, so the first admin can be set by
-- hand. The last-admin guard still applies. Run with one admin in the project.
begin;
-- update profiles set role = 'personnel' where role = 'admin';   -- must be denied: last admin
-- delete from profiles where role = 'admin';                     -- must be denied: last admin
rollback;

-- ------------------------------------------------- RLS enabled on everything
-- Any row with rls_enabled = false is a critical finding.
select relname as table_name, relrowsecurity as rls_enabled
from pg_class
where relnamespace = 'public'::regnamespace and relkind = 'r'
order by relrowsecurity, relname;

-- ------------------------------------------------------- CSV import (0008)
-- import_samples is security invoker, so the insert policies decide.
-- pending: expect 42501 (RLS on the batch note), even with dry_run true.
begin;
select set_config('request.jwt.claims', json_build_object('role', 'authenticated',
  'sub', (select id from profiles where email = 'test-pending@ramirezdb.test'))::text, true);
set local role authenticated;
select import_samples('[{"stssn": "rls-probe"}]'::jsonb, true);
rollback;

-- personnel: expect ok true, committed false (dry run), added 1; then a real
-- import whose audit rows carry the batch id. Rolled back either way.
begin;
select set_config('request.jwt.claims', json_build_object('role', 'authenticated',
  'sub', (select id from profiles where email = 'test-personnel@ramirezdb.test'))::text, true);
set local role authenticated;
select import_samples('[{"_row": 2, "stssn": "rls-probe", "species": "CC"}]'::jsonb, true);
-- select import_samples('[{"_row": 2, "stssn": "rls-probe"}]'::jsonb, false);                -- committed true, batch N
-- select operation, related_stssn, change_note from audit_log where related_stssn = 'rls-probe'; -- (admin only)
rollback;

-- ------------------------------------------------ image bucket (0009)
-- Storage policies are separate from table RLS. Run once per test account,
-- swapping the email. Expect:
--   pending:   upload denied (42501), 0 objects visible
--   personnel: upload allowed, objects visible, update 0 rows
--   admin:     upload allowed, objects visible, update 0 rows
-- Deletes can't be probed here: Supabase blocks direct SQL deletes on
-- storage.objects. Check them on the page (admin: Delete under an image works;
-- personnel: no Delete button, and the Storage API refuses).
begin;
select set_config('request.jwt.claims', json_build_object('role', 'authenticated',
  'sub', (select id from profiles where email = 'test-personnel@ramirezdb.test'))::text, true);
set local role authenticated;
insert into storage.objects (bucket_id, name, owner_id)
  values ('consensus-images', 'rls-probe/probe.jpg', auth.uid()::text);
select count(*) as objects_visible from storage.objects where bucket_id = 'consensus-images';
update storage.objects set metadata = '{}' where bucket_id = 'consensus-images';  -- expect 0 rows
rollback;

-- Deleting a sample that has child rows must fail with 23503 (restrict FKs),
-- for admins too. Run as test-admin.
begin;
select set_config('request.jwt.claims', json_build_object('role', 'authenticated',
  'sub', (select id from profiles where email = 'test-admin@ramirezdb.test'))::text, true);
set local role authenticated;
-- delete from sample where stssn = (select stssn from alt_id limit 1);   -- must fail: 23503
rollback;

-- ------------------------------------------------ 0010 / 0011 (Days 6–8)
-- anon: the list view is refused (42501); public_stats() answers; no other
-- function in public is executable.
begin;
set local role anon;
-- select count(*) from sample_search;                         -- must fail: 42501
select public_stats() ->> 'total' as public_total;             -- expect the sample count
rollback;

select p.proname
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute');
-- expect exactly one row: public_stats

-- Every security definer function in public has a pinned search_path.
select p.proname
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.prosecdef and p.proconfig is null;
-- expect no rows

-- pending: sample_search 0 rows; child imports refused, dry run included.
begin;
select set_config('request.jwt.claims', json_build_object('role', 'authenticated',
  'sub', (select id from profiles where email = 'test-pending@ramirezdb.test'))::text, true);
set local role authenticated;
select count(*) as search_rows from sample_search;             -- expect 0
-- select import_age_readings('[{"stssn":"x","rings":1,"annulus":1}]');   -- must fail: 42501
-- select import_extra_samples('[{"stssn":"x","sample_type":"t","location":"l"}]'); -- must fail: 42501
rollback;

-- personnel: an unknown STSSN, an alternate ID and an existing extra sample
-- are each reported per row; nothing is written.
begin;
select set_config('request.jwt.claims', json_build_object('role', 'authenticated',
  'sub', (select id from profiles where email = 'test-personnel@ramirezdb.test'))::text, true);
set local role authenticated;
select import_age_readings(jsonb_build_array(
  jsonb_build_object('_row', 2, 'stssn', 'ZZNOPE20990101-01', 'rings', 1, 'annulus', 1),
  jsonb_build_object('_row', 3, 'stssn', (select other_id from alt_id where other_id <> stssn limit 1), 'rings', 1, 'annulus', 1)
)) -> 'errors';                                                -- expect 2 errors
select import_extra_samples(jsonb_build_array(
  (select jsonb_build_object('_row', 2, 'stssn', stssn, 'sample_type', sample_type, 'location', location)
     from extra_sample limit 1)
)) -> 'errors';                                                -- expect "already recorded"
rollback;
