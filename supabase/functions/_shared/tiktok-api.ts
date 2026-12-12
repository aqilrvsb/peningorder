// deno-lint-ignore-file no-explicit-any
// TikTok Shop Open API helpers (verified 2026-12-12 against partner.tiktokshop.com/docv2):
//   sign-your-api-request · tts-webhooks-overview · authorization-overview-202407 ·
//   get-authorized-shops-202309 · get-order-detail-202507 · get-order-list-202309 ·
//   fulfillment 202309 shipping_documents · finance 202501 statement_transactions.
// Secrets (app key/secret, tokens) are passed in by the caller and NEVER logged or returned.

import { mirrorStatus, normStatus } from "./tiktok-logic.ts";

export const API_BASE = "https://open-api.tiktokglobalshop.com";
export const AUTH_BASE = "https://auth.tiktok-shops.com";
export const AUTHORIZE_BASE = "https://services.tiktokshop.com/open/authorize";

// ---------------------------------------------------------------- signing
/** secret + path + sorted(key+value, minus sign/access_token) + body + secret */
export function stringToSign(path: string, query: Record<string, string>, body: string, secret: string): string {
  const params = Object.keys(query)
    .filter((k) => k !== "sign" && k !== "access_token")
    .sort()
    .map((k) => `${k}${query[k]}`)
    .join("");
  return `${secret}${path}${params}${body}${secret}`;
}

async function hmacHex(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function signRequest(path: string, query: Record<string, string>, body: string, secret: string): Promise<string> {
  return hmacHex(secret, stringToSign(path, query, body, secret));
}

/** Webhook: Authorization header = hex HMAC-SHA256(app_key + raw body, app_secret). Constant-time compare. */
export async function verifyWebhookSignature(appKey: string, appSecret: string, rawBody: string, header: string | null): Promise<boolean> {
  const given = String(header ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const want = await hmacHex(appSecret, appKey + rawBody);
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

export function authorizeUrl(serviceId: string, state: string): string {
  const u = new URL(AUTHORIZE_BASE);
  u.searchParams.set("service_id", serviceId);
  u.searchParams.set("state", state);
  return u.toString();
}

// ---------------------------------------------------------------- HTTP
export class TtsError extends Error {
  code: number;
  httpStatus: number;
  constructor(code: number, message: string, httpStatus = 0) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
  }
  get rateLimited() { return this.httpStatus === 429 || this.code === 36009002; }
  get tokenExpired() { return this.code === 105002; }
}

/** Signed Open API call. shopCipher is omitted for /authorization/* and /seller/* (docs: common-parameters). */
export async function ttsCall(o: {
  appKey: string; appSecret: string; accessToken: string; path: string;
  method?: "GET" | "POST"; query?: Record<string, string>; body?: unknown; shopCipher?: string | null;
}): Promise<any> {
  const query: Record<string, string> = { ...(o.query ?? {}), app_key: o.appKey, timestamp: String(Math.floor(Date.now() / 1000)) };
  if (o.shopCipher && !/^\/(authorization|seller)\//.test(o.path)) query.shop_cipher = o.shopCipher;
  const body = o.body === undefined ? "" : JSON.stringify(o.body);
  query.sign = await signRequest(o.path, query, body, o.appSecret);
  const url = `${API_BASE}${o.path}?${new URLSearchParams(query)}`;
  const res = await fetch(url, {
    method: o.method ?? (body ? "POST" : "GET"),
    headers: { "content-type": "application/json", "x-tts-access-token": o.accessToken },
    body: body || undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j?.code !== 0) throw new TtsError(Number(j?.code ?? -1), String(j?.message ?? `HTTP ${res.status}`), res.status);
  return j.data;
}

/** Token get / refresh (auth host, app_secret in the query by design — never log the URL). */
export async function ttsToken(kind: "get" | "refresh", appKey: string, appSecret: string, codeOrRefresh: string): Promise<any> {
  const q = new URLSearchParams(kind === "get"
    ? { app_key: appKey, app_secret: appSecret, auth_code: codeOrRefresh, grant_type: "authorized_code" }
    : { app_key: appKey, app_secret: appSecret, refresh_token: codeOrRefresh, grant_type: "refresh_token" });
  const res = await fetch(`${AUTH_BASE}/api/v2/token/${kind}?${q}`);
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j?.code !== 0 || !j?.data?.access_token) {
    throw new TtsError(Number(j?.code ?? -1), String(j?.message ?? `HTTP ${res.status}`), res.status);
  }
  return j.data; // access_token, access_token_expire_in (unix ts), refresh_token, refresh_token_expire_in, open_id, seller_name, granted_scopes
}

// ---------------------------------------------------------------- mapping
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const iso = (sec: unknown): string | null => (num(sec) ? new Date(Number(sec) * 1000).toISOString() : null);
/** Calendar date in Malaysia (UTC+8) of an ISO instant. */
export const dateMyt = (isoTime: string | null): string | null =>
  isoTime ? new Date(Date.parse(isoTime) + 8 * 36e5).toISOString().slice(0, 10) : null;

export type LineItem = { sku_id: string; seller_sku: string; product_name: string; sku_name: string; qty: number; unit_price: number | null; package_id: string | null };
export type OrderRow = {
  order_id: string; status: string; tts_create_time: string | null; tts_update_time: string | null;
  line_items: LineItem[]; currency: string | null; total_amount: number | null; sub_total: number | null; shipping_fee: number | null;
  buyer_user_id: string | null; recipient_state: string | null; recipient_city: string | null;
  shipping_provider: string | null; tracking_number: string | null; package_ids: string[];
  fulfillment_type: string | null; shipping_type: string | null;
};

export type BuyerStatus = "full" | "partial" | "masked" | "pending";
export type BuyerData = { status: BuyerStatus; fields: { name: boolean; phone: boolean; address: boolean } };

/** How much buyer data TikTok sent for this order. Flags only (true = masked with "*" or empty),
 *  never the values. UNPAID / ON_HOLD orders carry no address yet, so they are "pending". */
export function buyerData(status: unknown, ra: any): BuyerData {
  const hidden = (v: unknown) => { const s = String(v ?? "").trim(); return !s || s.includes("*"); };
  const fields = {
    name: hidden(ra?.name),
    phone: hidden(ra?.phone_number),
    address: hidden(String(ra?.full_address ?? "").trim() ? ra.full_address : ra?.address_detail),
  };
  const st = normStatus(status == null ? null : String(status));
  if (st === "UNPAID" || st === "ON_HOLD") return { status: "pending", fields };
  const n = Object.values(fields).filter(Boolean).length;
  return { status: n === 0 ? "full" : n === 3 ? "masked" : "partial", fields };
}

export type Finance = {
  net: number; revenue: number | null; shipping_cost: number | null; fee_tax: number | null;
  commission: number; affiliate: number; sst: number;
};

/** Get Transactions by Order 202501 → per-order money, signed as TikTok returns them (fees negative).
 *  null = not settled yet (retried later). */
export function parseFinance(d: any): Finance | null {
  const net = num(d?.settlement_amount);
  if (net == null) return null;
  let commission = 0, affiliate = 0, sst = 0;
  for (const t of Array.isArray(d?.sku_transactions) ? d.sku_transactions : []) {
    const fee = t?.fee_tax_breakdown?.fee ?? {};
    commission += num(fee.platform_commission_amount) ?? 0;
    affiliate += (num(fee.affiliate_commission_amount) ?? 0) + (num(fee.affiliate_partner_commission_amount) ?? 0) +
      (num(fee.affiliate_ads_commission_amount) ?? 0);
    sst += num(t?.fee_tax_breakdown?.tax?.sst_amount) ?? 0;
  }
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return {
    net, revenue: num(d?.revenue_amount), shipping_cost: num(d?.shipping_cost_amount),
    fee_tax: num(d?.fee_and_tax_amount) ?? num(d?.fee_tax_amount),
    commission: r2(commission), affiliate: r2(affiliate), sst: r2(sst),
  };
}

/** Get Order Detail (202507) → the stored row + the PII to encrypt. No line_items quantity in the
 *  schema: each line item is one unit, so identical SKUs are grouped and counted. */
export function mapOrder(d: any): { row: OrderRow; pii: Record<string, string> | null; masked: boolean; buyer: BuyerData } {
  const items: LineItem[] = [];
  const byKey = new Map<string, LineItem>();
  for (const li of Array.isArray(d?.line_items) ? d.line_items : []) {
    const key = `${li?.sku_id ?? ""}|${li?.seller_sku ?? ""}`;
    const hit = byKey.get(key);
    if (hit) { hit.qty += 1; continue; }
    const it: LineItem = {
      sku_id: String(li?.sku_id ?? ""), seller_sku: String(li?.seller_sku ?? ""),
      product_name: String(li?.product_name ?? ""), sku_name: String(li?.sku_name ?? ""),
      qty: 1, unit_price: num(li?.sale_price), package_id: li?.package_id ? String(li.package_id) : null,
    };
    byKey.set(key, it);
    items.push(it);
  }
  const lis: any[] = Array.isArray(d?.line_items) ? d.line_items : [];
  const ra = d?.recipient_address ?? {};
  const districts: any[] = Array.isArray(ra?.district_info) ? ra.district_info : [];
  const level = (lv: string, name: RegExp) =>
    districts.find((x) => x?.address_level === lv)?.address_name ??
    districts.find((x) => name.test(String(x?.address_level_name ?? "")))?.address_name ?? null;
  const pkgs = new Set<string>();
  for (const p of Array.isArray(d?.packages) ? d.packages : []) if (p?.id) pkgs.add(String(p.id));
  for (const li of lis) if (li?.package_id) pkgs.add(String(li.package_id));

  const row: OrderRow = {
    order_id: String(d?.id ?? ""),
    status: normStatus(d?.status),
    tts_create_time: iso(d?.create_time),
    tts_update_time: iso(d?.update_time),
    line_items: items,
    currency: d?.payment?.currency ?? null,
    total_amount: num(d?.payment?.total_amount),
    sub_total: num(d?.payment?.sub_total),
    shipping_fee: num(d?.payment?.shipping_fee),
    buyer_user_id: d?.user_id ? String(d.user_id) : null,
    recipient_state: level("L1", /state|province/i),
    recipient_city: level("L2", /city|district/i),
    shipping_provider: d?.shipping_provider ?? lis.find((li) => li?.shipping_provider_name)?.shipping_provider_name ?? null,
    tracking_number: d?.tracking_number || lis.find((li) => li?.tracking_number)?.tracking_number || null,
    package_ids: [...pkgs],
    fulfillment_type: d?.fulfillment_type ? String(d.fulfillment_type) : null,
    shipping_type: d?.shipping_type ? String(d.shipping_type) : null,
  };

  // Recipient Information Redaction (Order API overview): TikTok masks name/phone/address with "*"
  // for FULFILLMENT_BY_TIKTOK and for seller-fulfilled orders on TikTok shipping. A masked value is
  // never stored as PII (and never overwrites a stored real value — see upsertOrder).
  const pii: Record<string, string> = {};
  let masked = false;
  const put = (k: string, v: unknown) => {
    const s = String(v ?? "").trim();
    if (!s) return;
    if (s.includes("*")) { masked = true; return; }
    pii[k] = s;
  };
  put("name", ra?.name);
  put("phone", ra?.phone_number);
  put("full_address", ra?.full_address);
  put("address_detail", ra?.address_detail);
  put("postal_code", ra?.postal_code);
  const hasPii = !!(pii.name || pii.phone || pii.full_address);
  return { row, pii: hasPii ? pii : null, masked, buyer: buyerData(d?.status, ra) };
}

/** Anonymised customer_purchases row (sales/finance reports only, credited to HQ). Never Pending,
 *  never a bundle link (so no courier booking and no AJWA/KAUSSAR automation can pick it up),
 *  never PII (the DB trigger guard_marketplace_pii enforces the same). null = not a sale yet. */
export function buildMirror(row: OrderRow, ctx: {
  ownerUserId: string; hqIdstaff: string; bundleCostBySku: Record<string, number>; returnCompleted: boolean;
  netSettlement: number | null; returnClosedAt?: string | null;
}): Record<string, unknown> | null {
  const status = mirrorStatus(row.status, ctx.returnCompleted);
  if (!status) return null;
  const cost: Record<string, number> = {};
  for (const [k, v] of Object.entries(ctx.bundleCostBySku)) cost[k.trim().toUpperCase()] = Number(v) || 0;
  const unit = row.line_items.reduce((a, li) => a + li.qty, 0);
  const costBase = row.line_items.reduce((a, li) => a + (cost[li.seller_sku.trim().toUpperCase()] ?? 0) * li.qty, 0);
  const completed = status === "Success" && normStatus(row.status) === "COMPLETED";
  return {
    id_sale: `TT-${row.order_id}`,
    owner_user_id: ctx.ownerUserId,
    marketer_id_staff: ctx.hqIdstaff,
    date_order: dateMyt(row.tts_create_time),
    jenis_platform: "Tiktok",
    kurier: "Tiktok",
    // TikTok pays the seller on settlement, so treat it like COD: collected only once completed.
    type_payment: "COD",
    date_payment: completed ? dateMyt(row.tts_update_time) : null,
    date_return: status === "Return" ? dateMyt(ctx.returnClosedAt ?? row.tts_update_time) : null,
    delivery_status: status,
    total_sale: row.sub_total ?? row.total_amount ?? 0,
    unit: Math.max(unit, 1),
    cost_baseproduct: Math.round(costBase * 100) / 100,
    cost_postage: 0,
    city_customer: row.recipient_city,
    state_customer: row.recipient_state,
    marketplace_order_id: row.order_id,
    marketplace_buyer_id: row.buyer_user_id,
    marketplace_net: ctx.netSettlement,
    skip_keyin_notify: true,
    name_customer: null, phone_customer: null, address_customer: null, postcode_customer: null,
    bundle_id: null, nota_staff: null, tracking_number: null, seo: null, seos: null,
  };
}
