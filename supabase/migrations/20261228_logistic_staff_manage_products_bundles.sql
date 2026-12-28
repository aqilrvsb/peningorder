-- Logistic staff manage the tenant's products and bundles
-- (owner 2026-12-28: "logistik must act like HQ for role logistic").
--
-- Before: INSERT / UPDATE / DELETE on products and logistic_bundles were allowed only when
-- owner_user_id = auth.uid(), and owner_user_id defaulted to auth.uid(). So a logistic staff's
-- new bundle was stored under the STAFF's id: the tenant's SELECT policy (owner_user_id =
-- tenant_owner()) hid it from everyone, the staff included, and an edit to one of the owner's
-- rows silently changed nothing.
--
-- Now: every row belongs to the tenant owner. The owner and their logistic staff may write;
-- marketers may not. HR is already blocked by the restrictive hr_staff_blocked policy.
-- For an owner tenant_owner() = auth.uid(), so nothing changes for them.
-- ALTER POLICY keeps each policy's roles and command.

alter table public.logistic_bundles alter column owner_user_id set default public.tenant_owner();
alter table public.products         alter column owner_user_id set default public.tenant_owner();

alter policy tenant_insert on public.logistic_bundles
  with check (owner_user_id = public.tenant_owner() and not public.is_marketer_staff());
alter policy tenant_update on public.logistic_bundles
  using (owner_user_id = public.tenant_owner() and not public.is_marketer_staff())
  with check (owner_user_id = public.tenant_owner() and not public.is_marketer_staff());
alter policy tenant_delete on public.logistic_bundles
  using (owner_user_id = public.tenant_owner() and not public.is_marketer_staff());

alter policy tenant_insert on public.products
  with check (owner_user_id = public.tenant_owner() and not public.is_marketer_staff());
alter policy tenant_update on public.products
  using (owner_user_id = public.tenant_owner() and not public.is_marketer_staff())
  with check (owner_user_id = public.tenant_owner() and not public.is_marketer_staff());
alter policy tenant_delete on public.products
  using (owner_user_id = public.tenant_owner() and not public.is_marketer_staff());
