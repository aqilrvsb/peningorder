-- TikTok Shop module (Option A) — ADDITIVE ONLY. Run once in the Supabase SQL Editor.
--
-- Policy basis: TikTok MY Buyer PII policy (25 Jun 2026) + masking rules (12 Oct 2026):
--   * buyer name / phone / address live ONLY in tiktok_orders.pii_ciphertext (AES-256-GCM,
--     key = Edge secret TIKTOK_PII_KEY, never in the DB), are revealed only to owner/logistic for
--     ACTIVE orders, and are NULLed by the purge cron after the order closes;
--   * TikTok tokens live in supabase_vault, reachable only through service_role functions;
--   * the anonymised mirror row in customer_purchases can never hold buyer PII (trigger below).
-- Flow + retention are documented in docs/tiktok/DATA_FLOW.md.

-- 1. Per-tenant feature flag + settings (a row with enabled = true turns the module on)
create table if not exists public.tiktok_settings (
  owner_user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  return_window_days int not null default 15 check (return_window_days between 1 and 90),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. OAuth state (single use, 10 min) — edge functions only
create table if not exists public.tiktok_oauth_states (
  state text primary key,
  owner_user_id uuid not null,
  created_by uuid not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- 3. Connected shops (tokens are vault ids, never the token itself)
create table if not exists public.tiktok_shops (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null,
  shop_id text not null unique,
  shop_cipher text not null,
  shop_name text,
  shop_code text,
  region text,
  seller_name text,
  open_id text,
  status text not null default 'active' check (status in ('active', 'needs_reauth', 'disconnected')),
  status_reason text,
  access_token_secret_id uuid,
  refresh_token_secret_id uuid,
  access_expires_at timestamptz,
  refresh_expires_at timestamptz,
  granted_scopes text[],
  backfill_done_at timestamptz,
  connected_by uuid,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tiktok_shops_owner_idx on public.tiktok_shops (owner_user_id);

-- 4. TikTok orders — fulfilment view. PII only as ciphertext; purge NULLs it.
create table if not exists public.tiktok_orders (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null,
  shop_id text not null,
  order_id text not null unique,
  status text not null,
  tts_create_time timestamptz,
  tts_update_time timestamptz,
  line_items jsonb not null default '[]'::jsonb,
  currency text,
  total_amount numeric,
  sub_total numeric,
  shipping_fee numeric,
  net_settlement numeric,
  -- finance 202501 statement transactions, signed as TikTok returns them (fees negative)
  fin_revenue numeric,
  fin_shipping_cost numeric,
  fin_fee_tax numeric,
  fin_commission numeric,
  fin_affiliate numeric,
  fin_sst numeric,
  fin_synced_at timestamptz,
  buyer_user_id text,
  recipient_state text,
  recipient_city text,
  shipping_provider text,
  tracking_number text,
  package_ids text[] not null default '{}',
  fulfillment_type text,
  shipping_type text,
  -- none = no address yet · masked = TikTok redacted it (TikTok shipping) · stored = ciphertext held · purged
  pii_state text not null default 'none' check (pii_state in ('none', 'masked', 'stored', 'purged')),
  -- what TikTok sent, as FLAGS ONLY (never values); kept after the purge:
  -- full = name+phone+address unmasked · partial · masked = all '*' or empty · pending = UNPAID/ON_HOLD
  buyer_data_status text check (buyer_data_status in ('full', 'partial', 'masked', 'pending')),
  buyer_fields_masked jsonb,                 -- {"name":true,"phone":true,"address":false}
  return_open boolean not null default false,
  return_status text,
  return_completed boolean not null default false,
  return_closed_at timestamptz,
  terminal_at timestamptz,
  purge_after timestamptz,
  pii_ciphertext text,
  pii_iv text,
  pii_purged_at timestamptz,
  cp_id uuid,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tiktok_orders_owner_time_idx on public.tiktok_orders (owner_user_id, tts_create_time desc);
create index if not exists tiktok_orders_purge_idx on public.tiktok_orders (purge_after)
  where pii_purged_at is null and purge_after is not null;

-- 5. Work queue: webhook enqueues order ids, the worker fetches detail in small batches
create table if not exists public.tiktok_order_queue (
  order_id text primary key,
  shop_id text not null,
  owner_user_id uuid not null,
  reason text,
  attempts int not null default 0,
  next_at timestamptz not null default now(),
  locked_until timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tiktok_order_queue_next_idx on public.tiktok_order_queue (next_at);

-- 6. RLS + column grants. Edge functions use service_role (bypasses RLS).
alter table public.tiktok_settings     enable row level security;
alter table public.tiktok_oauth_states enable row level security;   -- no policy: service_role only
alter table public.tiktok_shops        enable row level security;
alter table public.tiktok_orders       enable row level security;
alter table public.tiktok_order_queue  enable row level security;   -- no policy: service_role only

revoke all on public.tiktok_settings, public.tiktok_oauth_states, public.tiktok_shops,
              public.tiktok_orders, public.tiktok_order_queue from anon, authenticated;

drop policy if exists tiktok_settings_read on public.tiktok_settings;
create policy tiktok_settings_read on public.tiktok_settings for select to authenticated
  using (owner_user_id = public.tenant_owner());
grant select on public.tiktok_settings to authenticated;

drop policy if exists tiktok_shops_read on public.tiktok_shops;
create policy tiktok_shops_read on public.tiktok_shops for select to authenticated
  using (owner_user_id = public.tenant_owner()
         and (public.has_role(auth.uid(), 'client') or public.has_role(auth.uid(), 'logistic')));
-- no shop_cipher / vault ids / open_id to the browser
grant select (id, owner_user_id, shop_id, shop_name, shop_code, region, status, status_reason,
              access_expires_at, refresh_expires_at, backfill_done_at, connected_at, updated_at)
  on public.tiktok_shops to authenticated;

drop policy if exists tiktok_orders_read on public.tiktok_orders;
create policy tiktok_orders_read on public.tiktok_orders for select to authenticated
  using (owner_user_id = public.tenant_owner()
         and (public.has_role(auth.uid(), 'client') or public.has_role(auth.uid(), 'logistic')));
-- everything EXCEPT the ciphertext / iv
grant select (id, owner_user_id, shop_id, order_id, status, tts_create_time, tts_update_time, line_items,
              currency, total_amount, sub_total, shipping_fee, net_settlement,
              fin_revenue, fin_shipping_cost, fin_fee_tax, fin_commission, fin_affiliate, fin_sst, fin_synced_at,
              buyer_user_id, recipient_state, recipient_city, shipping_provider, tracking_number, package_ids,
              fulfillment_type, shipping_type, pii_state, buyer_data_status, buyer_fields_masked, return_open, return_status, return_completed, return_closed_at, terminal_at, purge_after,
              pii_purged_at, last_synced_at, created_at, updated_at)
  on public.tiktok_orders to authenticated;

-- 7. Vault wrappers — service_role only
create or replace function public.tiktok_secret_put(p_id uuid, p_secret text, p_description text)
returns uuid language plpgsql security definer set search_path = public, vault as $$
declare v_id uuid;
begin
  if p_id is not null and exists (select 1 from vault.secrets where id = p_id) then
    perform vault.update_secret(p_id, p_secret);
    return p_id;
  end if;
  select vault.create_secret(p_secret, null, p_description) into v_id;
  return v_id;
end $$;

create or replace function public.tiktok_secret_get(p_id uuid)
returns text language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where id = p_id
$$;

create or replace function public.tiktok_secret_delete(p_id uuid)
returns void language sql security definer set search_path = public, vault as $$
  delete from vault.secrets where id = p_id
$$;

revoke all on function public.tiktok_secret_put(uuid, text, text) from public, anon, authenticated;
revoke all on function public.tiktok_secret_get(uuid)             from public, anon, authenticated;
revoke all on function public.tiktok_secret_delete(uuid)          from public, anon, authenticated;
grant execute on function public.tiktok_secret_put(uuid, text, text) to service_role;
grant execute on function public.tiktok_secret_get(uuid)             to service_role;
grant execute on function public.tiktok_secret_delete(uuid)          to service_role;

-- 8. Anonymised mirror in customer_purchases (sales/finance reports only, credited to HQ)
alter table public.customer_purchases
  add column if not exists marketplace_order_id text,
  add column if not exists marketplace_buyer_id text,
  add column if not exists marketplace_net numeric;
create unique index if not exists customer_purchases_marketplace_order_uq
  on public.customer_purchases (marketplace_order_id) where marketplace_order_id is not null;

-- Hard guard: a marketplace (TikTok API) row can never carry buyer PII and never notifies.
create or replace function public.guard_marketplace_pii()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.marketplace_order_id is not null then
    new.name_customer     := null;
    new.phone_customer    := null;
    new.address_customer  := null;
    new.postcode_customer := null;
    new.skip_keyin_notify := true;
  end if;
  return new;
end $$;

drop trigger if exists trg_guard_marketplace_pii on public.customer_purchases;
create trigger trg_guard_marketplace_pii
  before insert or update on public.customer_purchases
  for each row execute function public.guard_marketplace_pii();

-- 9. Daily purge (pg_cron calls this; it is SQL-only so no edge function is involved):
--    * NULL the PII of orders past purge_after (terminal + no open return + window days)
--    * backstop: never keep buyer PII longer than 120 days, whatever the status
--    * incremental sync: re-check OUR OWN non-terminal orders that went quiet for 7+ days (≤200/day)
--    * drop expired OAuth states
create or replace function public.tiktok_purge_pii()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_purged int; v_backstop int; v_stale int; v_fin int; v_states int; v_out jsonb;
begin
  update public.tiktok_orders
     set pii_ciphertext = null, pii_iv = null, pii_purged_at = now(), pii_state = 'purged', updated_at = now()
   where pii_purged_at is null and purge_after is not null and purge_after <= now();
  get diagnostics v_purged = row_count;

  update public.tiktok_orders
     set pii_ciphertext = null, pii_iv = null, pii_purged_at = now(), pii_state = 'purged', updated_at = now()
   where pii_purged_at is null and pii_ciphertext is not null and created_at < now() - interval '120 days';
  get diagnostics v_backstop = row_count;

  insert into public.tiktok_order_queue (order_id, shop_id, owner_user_id, reason)
  select o.order_id, o.shop_id, o.owner_user_id, 'stale-check'
    from public.tiktok_orders o
    join public.tiktok_shops s on s.shop_id = o.shop_id and s.status = 'active'
   where o.status not in ('COMPLETED', 'CANCELLED')
     and coalesce(o.tts_update_time, o.updated_at) < now() - interval '7 days'
     and coalesce(o.last_synced_at, o.updated_at) < now() - interval '1 day'
   order by o.tts_update_time nulls first
   limit 200
  on conflict (order_id) do nothing;
  get diagnostics v_stale = row_count;

  -- finance retry: completed in the last 30 days but TikTok had not settled it yet (≤200/day)
  insert into public.tiktok_order_queue (order_id, shop_id, owner_user_id, reason)
  select o.order_id, o.shop_id, o.owner_user_id, 'finance'
    from public.tiktok_orders o
    join public.tiktok_shops s on s.shop_id = o.shop_id and s.status = 'active'
   where o.status = 'COMPLETED' and o.net_settlement is null
     and o.terminal_at > now() - interval '30 days'
     and coalesce(o.last_synced_at, o.updated_at) < now() - interval '1 day'
   order by o.terminal_at desc
   limit 200
  on conflict (order_id) do nothing;
  get diagnostics v_fin = row_count;

  delete from public.tiktok_oauth_states where expires_at < now() - interval '1 day';
  get diagnostics v_states = row_count;

  v_out := jsonb_build_object('purged', v_purged, 'backstop', v_backstop, 'stale_enqueued', v_stale, 'finance_enqueued', v_fin, 'states_deleted', v_states);
  insert into public.ops_automation_log (job, dry, summary) values ('tiktok-pii-purge', false, v_out);
  return v_out;
end $$;
revoke all on function public.tiktok_purge_pii() from public, anon, authenticated;
