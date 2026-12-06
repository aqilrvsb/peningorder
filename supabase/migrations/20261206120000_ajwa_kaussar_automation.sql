-- AJWA key-in + AL KAUSSAR sheet automation (2026-12-06).
-- Spec: docs/superpowers/specs/2026-12-06-ajwa-kaussar-automation-design.md

-- AJWA: Bizapp order # written by the ajwa-keyin edge function.
--   null          = not keyed by the robot
--   'LOCK:<run>'  = save in flight, or its result was unclear -> never retried automatically, owner decides
--   '<digits>'    = Bizapp order #
alter table public.customer_purchases
  add column if not exists bizapp_order_id text,
  add column if not exists bizapp_keyin jsonb; -- snapshot at key-in: {bundle_id, products, note, price, jenis, keyed_at}

comment on column public.customer_purchases.bizapp_order_id is
  'AJWA Bizapp order # from ajwa-keyin. LOCK:<run> = save in flight/unclear, never retried automatically.';

create index if not exists customer_purchases_bizapp_order_idx
  on public.customer_purchases (bizapp_order_id) where bizapp_order_id is not null;

-- One row per automation run (ajwa-keyin, kaussar-sheet-sync). Service role only.
create table if not exists public.ops_automation_log (
  id bigserial primary key,
  job text not null,
  dry boolean not null,
  summary jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.ops_automation_log enable row level security;
revoke all on public.ops_automation_log from anon, authenticated;
create index if not exists ops_automation_log_job_idx on public.ops_automation_log (job, created_at desc);
