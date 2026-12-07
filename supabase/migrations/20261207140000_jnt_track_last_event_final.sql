-- jnt-track-sync (Susu Ajwa 07/12): stuck-parcel report + reading a Return until J&T's final event.
alter table public.customer_purchases add column if not exists jnt_last_ev_at timestamptz; -- newest J&T event seen
alter table public.customer_purchases add column if not exists jnt_final text;             -- 'Returned' | 'Delivered' once a Return reached it
comment on column public.customer_purchases.jnt_last_ev_at is 'jnt-track-sync: newest J&T event time (no new event for days = stuck parcel)';
comment on column public.customer_purchases.jnt_final is 'jnt-track-sync: final J&T event of a Return (Returned = back at sender; Delivered = flagged to owner)';
