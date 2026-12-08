-- 0013 — fix "infinite recursion detected in policy for relation profiles".
--
-- 0007's profiles_update_self checked `role = (select role from profiles …)`,
-- a query on profiles inside a policy on profiles. Postgres refuses that, so
-- every update of profiles through the API failed, including an admin
-- changing someone's role on the Admin page.
--
-- The role check isn't needed in the policy: the profiles_role_guard trigger
-- (0006) already refuses any role change by a non-admin, and any change to
-- your own role, admins included.

drop policy if exists profiles_update_self on profiles;
create policy profiles_update_self on profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));
