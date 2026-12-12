// deno-lint-ignore-file no-explicit-any
// TikTok Shop persistence shared by tiktok-* edge functions (service-role client only).
//   tokens  → supabase_vault via tiktok_secret_put/get/delete (service_role only)
//   orders  → tiktok_orders (PII as AES-256-GCM ciphertext) + anonymised customer_purchases mirror
// Never log tokens, the PII key or decrypted PII.

import { ttsCall, ttsToken, mapOrder, buildMirror, parseFinance, type Finance } from "./tiktok-api.ts";
import { decryptPii, encryptPii } from "./tiktok-crypto.ts";
import { isTerminal, normStatus, purgeAfter } from "./tiktok-logic.ts";

export type Env = { appKey: string; appSecret: string; serviceId: string; piiKey: string };

export function ttsEnv(): Env {
  const env = {
    appKey: Deno.env.get("TIKTOK_APP_KEY") ?? "",
    appSecret: Deno.env.get("TIKTOK_APP_SECRET") ?? "",
    serviceId: Deno.env.get("TIKTOK_SERVICE_ID") ?? "",
    piiKey: Deno.env.get("TIKTOK_PII_KEY") ?? "",
  };
  if (!env.appKey || !env.appSecret) throw new Error("TikTok app key/secret not configured");
  return env;
}

export const tsToIso = (unix: unknown): string | null => (Number(unix) > 0 ? new Date(Number(unix) * 1000).toISOString() : null);
export const errText = (e: unknown) => String((e as any)?.message ?? e).slice(0, 200);

/** Write a token response onto the given shop rows (one vault secret pair per row). */
export async function saveTokens(admin: any, shops: any[], data: any): Promise<void> {
  const now = new Date().toISOString();
  for (const s of shops) {
    const acc = await admin.rpc("tiktok_secret_put", { p_id: s.access_token_secret_id ?? null, p_secret: data.access_token, p_description: `tiktok ${s.shop_id} access` });
    if (acc.error) throw new Error(`vault: ${acc.error.message}`);
    const ref = await admin.rpc("tiktok_secret_put", { p_id: s.refresh_token_secret_id ?? null, p_secret: data.refresh_token, p_description: `tiktok ${s.shop_id} refresh` });
    if (ref.error) throw new Error(`vault: ${ref.error.message}`);
    const { error } = await admin.from("tiktok_shops").update({
      access_token_secret_id: acc.data, refresh_token_secret_id: ref.data,
      access_expires_at: tsToIso(data.access_token_expire_in), refresh_expires_at: tsToIso(data.refresh_token_expire_in),
      granted_scopes: Array.isArray(data.granted_scopes) ? data.granted_scopes : null,
      open_id: data.open_id ?? s.open_id ?? null, seller_name: data.seller_name ?? s.seller_name ?? null,
      status: "active", status_reason: null, updated_at: now,
    }).eq("id", s.id);
    if (error) throw new Error(`save shop: ${error.message}`);
  }
}

/** Delete a shop's tokens from the vault and stop syncing (disconnect / deauthorization). Its orders'
 *  PII is scheduled for deletion after the return window, since nobody will fulfil them through us. */
export async function dropShopTokens(admin: any, shop: any, status: "needs_reauth" | "disconnected", reason: string): Promise<void> {
  for (const id of [shop.access_token_secret_id, shop.refresh_token_secret_id]) {
    if (id) await admin.rpc("tiktok_secret_delete", { p_id: id });
  }
  await admin.from("tiktok_shops").update({
    access_token_secret_id: null, refresh_token_secret_id: null, status, status_reason: reason, updated_at: new Date().toISOString(),
  }).eq("id", shop.id);
  await admin.from("tiktok_order_queue").delete().eq("shop_id", shop.shop_id);
  const { data: st } = await admin.from("tiktok_settings").select("return_window_days").eq("owner_user_id", shop.owner_user_id).maybeSingle();
  const until = new Date(Date.now() + (st?.return_window_days ?? 15) * 864e5).toISOString();
  await admin.from("tiktok_orders").update({ purge_after: until })
    .eq("shop_id", shop.shop_id).is("pii_purged_at", null).or(`purge_after.is.null,purge_after.gt.${until}`);
}

/** Refresh the seller's tokens (all shops sharing the same open_id). Marks needs_reauth on failure. */
export async function refreshSeller(admin: any, shop: any, env: Env): Promise<void> {
  const siblings = shop.open_id
    ? ((await admin.from("tiktok_shops").select("*").eq("open_id", shop.open_id).neq("status", "disconnected")).data ?? [shop])
    : [shop];
  try {
    const { data: rt } = await admin.rpc("tiktok_secret_get", { p_id: shop.refresh_token_secret_id });
    if (!rt) throw new Error("refresh token missing");
    const data = await ttsToken("refresh", env.appKey, env.appSecret, rt);
    await saveTokens(admin, siblings, data);
  } catch (e) {
    for (const s of siblings) {
      await admin.from("tiktok_shops").update({ status: "needs_reauth", status_reason: `refresh_failed: ${errText(e)}`, updated_at: new Date().toISOString() }).eq("id", s.id);
    }
    throw e;
  }
}

/** A usable access token for the shop (refreshed first when it expires within an hour). */
export async function accessTokenFor(admin: any, shop: any, env: Env): Promise<{ token: string; shop: any }> {
  if (shop.status !== "active") throw new Error(`shop ${shop.status}`);
  if (!shop.access_expires_at || Date.parse(shop.access_expires_at) - Date.now() < 36e5) {
    await refreshSeller(admin, shop, env);
    shop = (await admin.from("tiktok_shops").select("*").eq("id", shop.id).single()).data;
  }
  const { data: token } = await admin.rpc("tiktok_secret_get", { p_id: shop.access_token_secret_id });
  if (!token) throw new Error("access token missing");
  return { token, shop };
}

/** Per-tenant context the order upsert needs (loaded once per worker run per owner). */
export async function tenantCtx(admin: any, ownerUserId: string) {
  const [{ data: prof }, { data: st }, { data: bundles }] = await Promise.all([
    admin.from("profiles").select("idstaff").eq("id", ownerUserId).maybeSingle(),
    admin.from("tiktok_settings").select("return_window_days").eq("owner_user_id", ownerUserId).maybeSingle(),
    admin.from("logistic_bundles").select("sku, base_cost").eq("owner_user_id", ownerUserId),
  ]);
  const bundleCostBySku: Record<string, number> = {};
  for (const b of bundles ?? []) if (b?.sku) bundleCostBySku[String(b.sku)] = Number(b.base_cost) || 0;
  return { hqIdstaff: String(prof?.idstaff || "HQ"), windowDays: Number(st?.return_window_days) || 15, bundleCostBySku };
}

/** Per-order finance (202501 statement transactions): net, commission, affiliate, SST, fees.
 *  Any failure (no scope, not settled yet, core-function shop) = null; retried by the daily check. */
export async function orderFinance(env: Env, token: string, shop: any, orderId: string): Promise<Finance | null> {
  try {
    const d = await ttsCall({ appKey: env.appKey, appSecret: env.appSecret, accessToken: token, shopCipher: shop.shop_cipher,
      path: `/finance/202501/orders/${orderId}/statement_transactions` });
    return parseFinance(d);
  } catch {
    return null;
  }
}

/** Store one Get Order Detail result: tiktok_orders (PII encrypted) + the anonymised mirror. */
export async function upsertOrder(admin: any, shop: any, detail: any, ctx: {
  env: Env; hqIdstaff: string; windowDays: number; bundleCostBySku: Record<string, number>; finance?: Finance | null;
}): Promise<{ order_id: string; status: string; mirrored: boolean }> {
  const { row, pii, masked, buyer } = mapOrder(detail);
  const fin = ctx.finance ?? null;
  if (!row.order_id) throw new Error("order without id");
  const { data: prev } = await admin.from("tiktok_orders")
    .select("pii_purged_at, pii_ciphertext, pii_iv, pii_state, terminal_at, return_open, return_completed, return_closed_at, net_settlement, cp_id")
    .eq("order_id", row.order_id).maybeSingle();
  const now = new Date().toISOString();
  const terminalAt = isTerminal(row.status) ? (prev?.terminal_at ?? row.tts_update_time ?? now) : null;
  const pa = purgeAfter({
    status: row.status, terminalAt: terminalAt ? new Date(terminalAt) : null, returnOpen: !!prev?.return_open,
    returnClosedAt: prev?.return_closed_at ? new Date(prev.return_closed_at) : null, windowDays: ctx.windowDays,
  });
  const rec: Record<string, unknown> = {
    ...row, owner_user_id: shop.owner_user_id, shop_id: shop.shop_id, terminal_at: terminalAt,
    purge_after: pa ? pa.toISOString() : null, last_synced_at: now, updated_at: now,
    // flags only (which fields TikTok masked), never values — kept after the PII purge
    buyer_data_status: buyer.status, buyer_fields_masked: buyer.fields,
  };
  if (fin) {
    Object.assign(rec, {
      net_settlement: fin.net, fin_revenue: fin.revenue, fin_shipping_cost: fin.shipping_cost, fin_fee_tax: fin.fee_tax,
      fin_commission: fin.commission, fin_affiliate: fin.affiliate, fin_sst: fin.sst, fin_synced_at: now,
    });
  }
  if (prev?.pii_purged_at) {
    rec.pii_state = "purged"; // never store again after the purge
  } else if (pii) {
    if (!ctx.env.piiKey) throw new Error("TIKTOK_PII_KEY not configured — refusing to store buyer data");
    // A partly masked refresh must not wipe real values we already hold: merge over the stored copy.
    let merged = pii;
    if (prev?.pii_ciphertext && prev?.pii_iv) {
      try { merged = { ...(await decryptPii(prev.pii_ciphertext, prev.pii_iv, ctx.env.piiKey, row.order_id)), ...pii }; } catch { /* keep new */ }
    }
    const enc = await encryptPii(merged, ctx.env.piiKey, row.order_id);
    rec.pii_ciphertext = enc.ciphertext;
    rec.pii_iv = enc.iv;
    rec.pii_state = "stored";
  } else if (!prev?.pii_ciphertext) {
    rec.pii_state = masked ? "masked" : "none";
  }
  const { error } = await admin.from("tiktok_orders").upsert(rec, { onConflict: "order_id" });
  if (error) throw new Error(`save order: ${error.message}`);

  const mirror = buildMirror(row, {
    ownerUserId: shop.owner_user_id, hqIdstaff: ctx.hqIdstaff, bundleCostBySku: ctx.bundleCostBySku,
    returnCompleted: !!prev?.return_completed, returnClosedAt: prev?.return_closed_at ?? null,
    netSettlement: fin?.net ?? prev?.net_settlement ?? null,
  });
  let cpId: string | null = prev?.cp_id ?? null;
  if (mirror) {
    const { data: ex } = await admin.from("customer_purchases").select("id").eq("marketplace_order_id", row.order_id).maybeSingle();
    if (ex) {
      const upd: Record<string, unknown> = {
        delivery_status: mirror.delivery_status, date_payment: mirror.date_payment, date_return: mirror.date_return,
        total_sale: mirror.total_sale, unit: mirror.unit, cost_baseproduct: mirror.cost_baseproduct,
        city_customer: mirror.city_customer, state_customer: mirror.state_customer, updated_at: now,
      };
      if (mirror.marketplace_net != null) upd.marketplace_net = mirror.marketplace_net;
      const u = await admin.from("customer_purchases").update(upd).eq("id", ex.id);
      if (u.error) throw new Error(`mirror update: ${u.error.message}`);
      cpId = ex.id;
    } else {
      const ins = await admin.from("customer_purchases").insert(mirror).select("id").single();
      if (ins.error) throw new Error(`mirror insert: ${ins.error.message}`);
      cpId = ins.data.id;
    }
    if (cpId !== prev?.cp_id) await admin.from("tiktok_orders").update({ cp_id: cpId }).eq("order_id", row.order_id);
  }
  return { order_id: row.order_id, status: normStatus(row.status), mirrored: !!mirror };
}

/** Put order ids on the work queue (idempotent; a repeat just brings next_at forward). */
export async function enqueue(admin: any, shop: { shop_id: string; owner_user_id: string }, orderIds: string[], reason: string): Promise<number> {
  const ids = [...new Set(orderIds.map(String).filter(Boolean))];
  if (!ids.length) return 0;
  const now = new Date().toISOString();
  const rows = ids.map((order_id) => ({ order_id, shop_id: shop.shop_id, owner_user_id: shop.owner_user_id, reason, next_at: now, attempts: 0, last_error: null, updated_at: now }));
  const { error } = await admin.from("tiktok_order_queue").upsert(rows, { onConflict: "order_id" });
  if (error) throw new Error(`enqueue: ${error.message}`);
  return ids.length;
}
