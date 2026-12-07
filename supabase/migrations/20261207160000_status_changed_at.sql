-- Owner 07/12: daily WhatsApp summary "today only" needs WHEN an order became Success / Return.
-- customer_purchases had no such timestamp (updated_at is not maintained), so a trigger stamps it on
-- every delivery_status change, whoever makes it (courier webhook, jnt-track-sync, Logistic buttons, edit).
alter table public.customer_purchases add column if not exists status_changed_at timestamptz;

create or replace function public.stamp_status_changed_at()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' or new.delivery_status is distinct from old.delivery_status then
    new.status_changed_at := now();
  end if;
  return new;
end $$;

drop trigger if exists trg_stamp_status_changed_at on public.customer_purchases;
create trigger trg_stamp_status_changed_at
  before insert or update of delivery_status on public.customer_purchases
  for each row execute function public.stamp_status_changed_at();
