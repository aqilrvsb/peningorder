-- jnt-track-sync every minute (owner 07/12, Susu Ajwa design): own scheduling columns, separate from
-- tracking_last_checked_at (reconcile-tracking stamps that for every Shipped order, ParcelDaily only).
alter table public.customer_purchases add column if not exists jnt_ok_at timestamptz;   -- last successful tracking.my read
alter table public.customer_purchases add column if not exists jnt_try_at timestamptz;  -- last attempt (success or not)
comment on column public.customer_purchases.jnt_ok_at is 'jnt-track-sync: last successful tracking.my read (AJWA J&T)';
comment on column public.customer_purchases.jnt_try_at is 'jnt-track-sync: last attempt, used to space retries of a failing parcel';
-- Run state: backoff cooldown + a lease so minutely runs never overlap.
insert into public.platform_secrets (key, value) values ('jnt_track_state', '{"step":0}'::jsonb)
on conflict (key) do nothing;
