-- TikTok Shop: finance dropped (owner 12/12 — the module records customers + orders only).
-- Redefines tiktok_purge_pii() without the daily finance re-enqueue. The fin_* / net_settlement columns of
-- tiktok_orders and customer_purchases.marketplace_net stay as unused nullable columns (additive only).
create or replace function public.tiktok_purge_pii()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_purged int; v_backstop int; v_stale int; v_states int; v_out jsonb;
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

  delete from public.tiktok_oauth_states where expires_at < now() - interval '1 day';
  get diagnostics v_states = row_count;

  v_out := jsonb_build_object('purged', v_purged, 'backstop', v_backstop, 'stale_enqueued', v_stale, 'states_deleted', v_states);
  insert into public.ops_automation_log (job, dry, summary) values ('tiktok-pii-purge', false, v_out);
  return v_out;
end $$;
revoke all on function public.tiktok_purge_pii() from public, anon, authenticated;
