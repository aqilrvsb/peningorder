// deno-lint-ignore-file no-explicit-any
// BYOC ("Bring Your Courier") adapters: book with the tenant's OWN courier accounts instead of
// ParcelDaily. Shared by parceldaily-order / parceldaily-cancel (the only booking + cancel entry
// points), own-courier-test and courier-webhook. Built from the couriers' official docs:
//   Ninja Van  https://api-docs.ninjavan.co (OpenAPI)  — sandbox is ONLY api-sandbox.ninjavan.co/sg
//   Pos Laju   https://api-doc.pos.com.my (Postman)    — staging api-dev.pos.com.my
//   J&T        "blibli" API Olive Jardin books with (see jnt-legacy.ts) — production only
// Credentials live in public.own_courier_config (owner-only RLS); OAuth tokens are cached in
// public.own_courier_tokens (service role only). Callers pass a service-role Supabase client.

import { PDFDocument, StandardFonts, rgb } from "https://esm.sh/pdf-lib@1.17.1";
import {
  JNT_LEGACY_URL, jntLegacyCancelDetail, jntLegacyCheckDetail, jntLegacyForm, jntLegacyKeyCheck, jntLegacyLabelForm,
  jntLegacyOrderDetail, jntLegacyOrderId, parseJntLegacyCancel, parseJntLegacyOrder, resolveJntLegacyCreds, type JntLegacyCreds,
  jntBookingAllowed,
} from "./jnt-legacy.ts";

/** May this tenant book with this own courier now? Switched on + adapter live; J&T also needs a passed Test Connection. */
export function ownCourierLive(cfg: OwnCourierConfig | null): cfg is OwnCourierConfig {
  if (!cfg || !cfg.enabled || !OWN_COURIER_READY[cfg.courier]) return false;
  return cfg.courier !== "jnt" || jntBookingAllowed(cfg);
}

export type OwnCourier = "ninjavan" | "poslaju" | "jnt";
export const OWN_COURIERS: OwnCourier[] = ["ninjavan", "poslaju", "jnt"];

export interface OwnCourierConfig {
  id: string;
  owner_user_id: string;
  courier: OwnCourier;
  enabled: boolean;
  environment: "sandbox" | "production";
  client_id: string | null;
  client_secret: string | null;
  account_number: string | null;
  subscription_code: string | null;
  api_account: string | null;
  private_key: string | null;
  customer_code: string | null;
  password: string | null;
  webhook_token: string;
  last_test_ok?: boolean | null;       // last Test Connection (J&T books only after a pass, jntBookingAllowed)
  merchant_ref_prefix?: string | null; // Ninja Van "Bisnes Owner" commission tag, e.g. "BISNESOWNER-Lavella"
}

/** Couriers whose booking adapter is live. The settings UI marks the rest "Akan datang".
 *  J&T (owner 20/12, plug and play): live, but a client's J&T books only after its Test Connection passed. */
export const OWN_COURIER_READY: Record<OwnCourier, boolean> = { ninjavan: true, poslaju: true, jnt: true };

export class CourierError extends Error {
  constructor(message: string, public details?: unknown) {
    super(message);
  }
}

const clean = (v: unknown) => String(v ?? "").trim();

export async function loadOwnCourierConfig(service: any, ownerUserId: string, courier: OwnCourier): Promise<OwnCourierConfig | null> {
  const { data } = await service.from("own_courier_config").select("*")
    .eq("owner_user_id", ownerUserId).eq("courier", courier).maybeSingle();
  return (data as OwnCourierConfig) || null;
}

/** Tenant's provider: the owner's plan decides (plan 'byoc' → own couriers, never ParcelDaily). */
export async function providerOf(service: any, ownerUserId: string): Promise<"own" | "parceldaily"> {
  const { data } = await service.from("profiles").select("plan").eq("id", ownerUserId).maybeSingle();
  return data?.plan === "byoc" ? "own" : "parceldaily";
}

// ---------------------------------------------------------------- OAuth token cache
async function cachedToken(service: any, cfg: OwnCourierConfig): Promise<string | null> {
  const { data } = await service.from("own_courier_tokens").select("access_token, expires_at")
    .eq("owner_user_id", cfg.owner_user_id).eq("courier", cfg.courier).maybeSingle();
  if (data?.access_token && new Date(data.expires_at).getTime() > Date.now()) return data.access_token;
  return null;
}
async function storeToken(service: any, cfg: OwnCourierConfig, token: string, expiresInSec: number) {
  // Refresh 5 minutes early so a request never goes out with a token about to expire.
  const expiresAt = new Date(Date.now() + Math.max(60, expiresInSec - 300) * 1000).toISOString();
  await service.from("own_courier_tokens").upsert(
    { owner_user_id: cfg.owner_user_id, courier: cfg.courier, access_token: token, expires_at: expiresAt, updated_at: new Date().toISOString() },
    { onConflict: "owner_user_id,courier" },
  );
}
export async function dropToken(service: any, cfg: OwnCourierConfig) {
  await service.from("own_courier_tokens").delete().eq("owner_user_id", cfg.owner_user_id).eq("courier", cfg.courier);
}

// ---------------------------------------------------------------- Ninja Van
export const ninjavanBase = (cfg: OwnCourierConfig) =>
  cfg.environment === "sandbox" ? "https://api-sandbox.ninjavan.co/sg" : "https://api.ninjavan.co/my";

async function ninjavanNewToken(cfg: OwnCourierConfig): Promise<{ token: string; expiresIn: number }> {
  if (!clean(cfg.client_id) || !clean(cfg.client_secret)) throw new CourierError("Client ID / Client Secret Ninja Van belum diisi.");
  const res = await fetch(`${ninjavanBase(cfg)}/2.0/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ client_id: clean(cfg.client_id), client_secret: clean(cfg.client_secret), grant_type: "client_credentials" }),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || !json?.access_token) {
    throw new CourierError(`Ninja Van login gagal (HTTP ${res.status}): ${json?.error?.message || json?.message || "semak Client ID / Secret dan Sandbox/Production."}`, json);
  }
  return { token: json.access_token, expiresIn: Number(json.expires_in) || 3600 };
}

export async function ninjavanToken(service: any, cfg: OwnCourierConfig, forceNew = false): Promise<string> {
  if (!forceNew) {
    const cached = await cachedToken(service, cfg);
    if (cached) return cached;
  }
  const { token, expiresIn } = await ninjavanNewToken(cfg);
  await storeToken(service, cfg, token, expiresIn);
  return token;
}

// ---------------------------------------------------------------- Pos Laju
export const poslajuBase = (cfg: OwnCourierConfig) =>
  cfg.environment === "sandbox" ? "https://api-dev.pos.com.my" : "https://posapi.pos.com.my";

async function poslajuNewToken(cfg: OwnCourierConfig): Promise<{ token: string; expiresIn: number }> {
  if (!clean(cfg.client_id) || !clean(cfg.client_secret)) throw new CourierError("Client ID / Client Secret Pos Laju belum diisi.");
  const body = new URLSearchParams({ client_id: clean(cfg.client_id), client_secret: clean(cfg.client_secret), grant_type: "client_credentials" });
  const res = await fetch(`${poslajuBase(cfg)}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: body.toString(),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || !json?.access_token) {
    throw new CourierError(`Pos Laju login gagal (HTTP ${res.status}): ${json?.error?.description || json?.error || json?.message || "semak Client ID / Secret dan Staging/Production."}`, json);
  }
  return { token: json.access_token, expiresIn: Number(json.expires_in) || 86400 };
}

export async function poslajuToken(service: any, cfg: OwnCourierConfig, forceNew = false): Promise<string> {
  if (!forceNew) {
    const cached = await cachedToken(service, cfg);
    if (cached) return cached;
  }
  const { token, expiresIn } = await poslajuNewToken(cfg);
  await storeToken(service, cfg, token, expiresIn);
  return token;
}

// ---------------------------------------------------------------- Booking (shared shape)
/** Where the parcel ships from — the tenant's Courier Settings (parceldaily_config sender_* + is_dropoff). */
export interface OwnSender {
  name: string; phone: string; email: string;
  line1: string; line2: string; city: string; postcode: string; state: string;
  isDropoff: boolean;
}
export interface OwnBookingInput {
  idSale: string;
  customerName: string; phone: string; email: string;
  address: string; postcode: string; city: string; state: string;
  isCOD: boolean; codAmount: number; contentValue: number;
  description: string; // delivery instructions / item description
  weightKg: number;
}
export interface OwnBookingResult {
  trackingNumber: string;
  /** Stored in customer_purchases.pd_order_id so cancel/print know it is an own-courier booking. */
  orderRef: string;
  waybillUrl: string | null;
}

/**
 * pd_order_id format for own-courier bookings: "own:<courier>:<tracking>", or for a "2 Tracking"
 * bundle (two boxes) "own:<courier>:<box 1>,<box 2>". Box 1 carries the full COD and stays in
 * tracking_number; a DB trigger copies box 2 into tracking_number_2.
 */
export const ownRef = (courier: OwnCourier, tracking: string | string[]) =>
  `own:${courier}:${Array.isArray(tracking) ? tracking.join(",") : tracking}`;
export function parseOwnRef(ref?: string | null): { courier: OwnCourier; tracking: string; trackings: string[] } | null {
  const m = /^own:(ninjavan|poslaju|jnt):(.+)$/.exec(String(ref || ""));
  if (!m) return null;
  const trackings = m[2].split(",").map((t) => t.trim()).filter(Boolean);
  return trackings.length ? { courier: m[1] as OwnCourier, tracking: trackings[0], trackings } : null;
}

/** Malaysian phone → +60… (couriers want the international form). */
export const intlPhoneMY = (raw: string): string => {
  const d = String(raw || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("60")) return `+${d}`;
  if (d.startsWith("0")) return `+6${d}`;
  return `+60${d}`;
};
/** Today (+offset days) in Malaysia time, yyyy-MM-dd. */
const myDate = (offsetDays = 0) =>
  new Date(Date.now() + 8 * 3600 * 1000 + offsetDays * 86400 * 1000).toISOString().slice(0, 10);
/** 9-char unique id (Ninja Van requested_tracking_number limit: 1–9 alphanumeric, no prefix). */
const shortId = () => (Date.now().toString(36).slice(-6) + Math.random().toString(36).slice(2, 5)).toUpperCase();
const cut = (s: string, n: number) => String(s || "").slice(0, n);

/** Store a label PDF in the public courier-waybills bucket (unguessable path) and return its URL. */
export async function storeWaybillPdf(service: any, ownerId: string, courier: OwnCourier, tracking: string, pdf: Uint8Array): Promise<string> {
  const path = `${ownerId}/${courier}/${tracking}-${crypto.randomUUID().slice(0, 12)}.pdf`;
  const { error } = await service.storage.from("courier-waybills").upload(path, pdf, { contentType: "application/pdf", upsert: true });
  if (error) throw new CourierError(`Gagal simpan waybill: ${error.message}`);
  return service.storage.from("courier-waybills").getPublicUrl(path).data.publicUrl as string;
}

const isPdf = (b: Uint8Array) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46; // %PDF

// ---------------------------------------------------------------- Ninja Van booking
const nvErr = (j: any, status: number) =>
  j?.error?.message || j?.message || (Array.isArray(j?.error?.details) ? j.error.details.map((d: any) => d.message || d.reason).join("; ") : "") || `HTTP ${status}`;

async function nvFetch(service: any, cfg: OwnCourierConfig, path: string, init: RequestInit): Promise<Response> {
  const go = async (token: string) =>
    fetch(`${ninjavanBase(cfg)}${path}`, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
  let res = await go(await ninjavanToken(service, cfg));
  if (res.status === 401) res = await go(await ninjavanToken(service, cfg, true)); // token revoked/expired early
  return res;
}

export async function ninjavanWaybillPdf(service: any, cfg: OwnCourierConfig, tracking: string): Promise<Uint8Array> {
  // Documented params first (tid + hide_shipper_details), then the params DFR / Olive Jardin
  // ran in production (tids + h=0) — whichever returns a real PDF.
  const t = encodeURIComponent(tracking);
  let status = 0;
  for (const qs of [`tid=${t}&hide_shipper_details=false`, `tids=${t}&h=0`]) {
    const res = await nvFetch(service, cfg, `/2.0/reports/waybill?${qs}`, { method: "GET", headers: { Accept: "application/pdf" } });
    const bytes = new Uint8Array(await res.arrayBuffer());
    status = res.status;
    if (res.ok && isPdf(bytes)) return bytes;
  }
  throw new CourierError(`Ninja Van waybill belum tersedia (HTTP ${status}).`);
}

export async function ninjavanBook(service: any, cfg: OwnCourierConfig, s: OwnSender, o: OwnBookingInput): Promise<OwnBookingResult> {
  const tz = "Asia/Kuala_Lumpur";
  const addr = (line1: string, line2: string, postcode: string, city: string, state: string) => ({
    address1: cut(line1, 100), address2: cut(line2, 100), country: "MY", postcode: String(postcode || "").trim(), city, state,
  });
  const full = String(o.address || "").trim();
  const parcel_job: Record<string, unknown> = {
    is_pickup_required: !s.isDropoff,
    delivery_start_date: myDate(1),
    delivery_timeslot: { start_time: "09:00", end_time: "22:00", timezone: tz },
    delivery_instructions: cut(o.description, 250),
    dimensions: { weight: Math.max(0.1, Number(o.weightKg) || 0.5) },
  };
  if (!s.isDropoff) {
    Object.assign(parcel_job, {
      pickup_service_type: "Scheduled",
      pickup_service_level: "Standard",
      pickup_date: myDate(0),
      pickup_timeslot: { start_time: "09:00", end_time: "18:00", timezone: tz },
    });
  }
  if (o.isCOD && o.codAmount > 0) {
    parcel_job.cash_on_delivery = Number(o.codAmount.toFixed(2));
    parcel_job.cash_on_delivery_currency = "MYR";
  }
  const body = {
    service_type: "Parcel",
    service_level: "Standard",
    requested_tracking_number: shortId(),
    // Owner's Ninja Van "Bisnes Owner" commission tag: per-client prefix + ID Sale, the format DFR /
    // Olive Jardin book with ("BISNESOWNER-DFR" + ID Sale). Set per client in
    // own_courier_config.merchant_ref_prefix (e.g. "BISNESOWNER-Lavella"); empty = "BISNESOWNER-".
    reference: { merchant_order_number: cut(`${clean(cfg.merchant_ref_prefix) || "BISNESOWNER-"}${o.idSale || shortId()}`, 60) },
    from: { name: s.name, phone_number: intlPhoneMY(s.phone), email: s.email, address: addr(s.line1, s.line2, s.postcode, s.city, s.state) },
    to: {
      name: o.customerName, phone_number: intlPhoneMY(o.phone), email: o.email,
      address: addr(full.slice(0, 100), full.slice(100, 200), o.postcode, o.city, o.state),
    },
    parcel_job,
  };
  const res = await nvFetch(service, cfg, "/4.2/orders", {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body),
  });
  const json: any = await res.json().catch(() => ({}));
  const tracking = json?.tracking_number;
  if (!res.ok || !tracking) throw new CourierError(`Ninja Van: ${nvErr(json, res.status)}`, json);

  // Label right away so print/merge work like ParcelDaily. If Ninja Van isn't ready yet, print fetches it later.
  let waybillUrl: string | null = null;
  try {
    waybillUrl = await storeWaybillPdf(service, cfg.owner_user_id, "ninjavan", tracking, await ninjavanWaybillPdf(service, cfg, tracking));
  } catch (_) { /* backfilled on print */ }
  return { trackingNumber: tracking, orderRef: ownRef("ninjavan", tracking), waybillUrl };
}

export async function ninjavanCancel(service: any, cfg: OwnCourierConfig, tracking: string): Promise<void> {
  const res = await nvFetch(service, cfg, `/2.2/orders/${encodeURIComponent(tracking)}`, { method: "DELETE", headers: { Accept: "application/json" } });
  if (res.ok) return;
  const json: any = await res.json().catch(() => ({}));
  const msg = String(json?.error?.message || json?.message || json?.description || "");
  if (/already.*cancel/i.test(msg) || json?.description === "ORDER_ALREADY_CANCELLED") return;
  throw new CourierError(`Ninja Van cancel: ${msg || `HTTP ${res.status}`} (hanya order "Pending Pickup" boleh dibatalkan).`, json);
}

// ---------------------------------------------------------------- Pos Laju booking
// Order API v2.1 (api-doc.pos.com.my). Same field set DFR booked with in production; address
// lines follow the v2.3 limits (address1 5–80, address2/3 ≤ 80, area ≤ 20).
const posErr = (j: any, status: number) => {
  if (Array.isArray(j?.reason) && j.reason.length) return j.reason.join("; ");
  return j?.error?.description || j?.error?.code || (typeof j?.error === "string" ? j.error : "") ||
    (j?.message && j.message !== "error" ? j.message : "") || `HTTP ${status}`;
};

async function posFetch(service: any, cfg: OwnCourierConfig, path: string, body: unknown): Promise<{ res: Response; json: any }> {
  const go = async (token: string) => fetch(`${poslajuBase(cfg)}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  let res = await go(await poslajuToken(service, cfg));
  if (res.status === 401) res = await go(await poslajuToken(service, cfg, true)); // token re-issued early
  const json: any = await res.json().catch(() => ({}));
  return { res, json };
}

/** Split a long address over Pos's 80-char lines. */
const posLines = (full: string) => {
  const s = String(full || "").replace(/\s+/g, " ").trim();
  return [s.slice(0, 80), s.slice(80, 160), s.slice(160, 240)];
};

export async function poslajuBook(service: any, cfg: OwnCourierConfig, s: OwnSender, o: OwnBookingInput): Promise<OwnBookingResult> {
  if (!clean(cfg.account_number) || !clean(cfg.subscription_code)) {
    throw new CourierError("Account Number / Subscription Code Pos Laju belum diisi.");
  }
  const [r1, r2, r3] = posLines(o.address);
  const desc = cut(o.description || "Parcel", 100);
  const body: Record<string, unknown> = {
    account_number: clean(cfg.account_number),
    product_code: "80000000", // Pos Laju domestic
    item_type: "2",           // Parcel
    parcel: "domestic",
    webhook: true,
    service_level: "Standard",
    subscription_code: clean(cfg.subscription_code),
    platform: "API",
    mps: false,
    reference: {
      // 5–50 chars, unique per merchant: a re-book of the same ID Sale needs a new one.
      merchant_order_number: cut(`${o.idSale || "PO"}-${shortId().slice(-5)}`, 50),
      merchant_reference_number: cut(o.idSale || "", 50),
    },
    // Pickup date left out on purpose: Pos assigns the next valid slot from the submission time.
    pickup: s.isDropoff ? { required: false } : { required: true, timeslot: { start_time: "09:00", end_time: "18:00" } },
    sender: {
      display_address: "",
      hide_sender_address: false,
      name: cut(s.name, 100),
      phone_number: intlPhoneMY(s.phone),
      email: s.email,
      address: {
        address1: cut(s.line1, 80), address2: cut(s.line2, 80), area: cut(s.city, 20),
        city: cut(s.city, 35), state: cut(s.state, 50), country: "MY", postcode: String(s.postcode || "").trim(),
      },
    },
    receiver: {
      name: cut(o.customerName, 100),
      phone_number: intlPhoneMY(o.phone),
      email: o.email,
      address: {
        address1: r1, address2: r2, address3: r3, area: cut(o.city, 20),
        city: cut(o.city, 35), state: cut(o.state, 50), country: "MY", postcode: String(o.postcode || "").trim(),
      },
    },
    parcel_details: [{
      weight: Math.min(30, Math.max(0.01, Number(o.weightKg) || 0.5)),
      length: 0.65, width: 0.5, height: 0.75, // DFR production values (domestic dimensions are optional)
      item_count: 1,
      parcel_notes: cut(o.description, 200),
      details: [{ item_description: desc.length >= 3 ? desc : "Parcel", quantity: 1, hscode: "", value: Number(o.contentValue.toFixed(2)) }],
    }],
  };
  if (o.isCOD && o.codAmount > 0) body.added_services = [{ added_code: "COD", amount: o.codAmount.toFixed(2) }];

  const { res, json } = await posFetch(service, cfg, "/api/order/v2.1/create", body);
  const tracking = json?.data?.tracking_no;
  if (!res.ok || !tracking) throw new CourierError(`Pos Laju: ${posErr(json, res.status)}`, json);

  // Pos returns a public label URL. Keep our own copy (stays valid), else use Pos's link.
  const posPdf: string | null = json?.data?.consignment?.pdf || null;
  let waybillUrl: string | null = posPdf;
  if (posPdf) {
    try {
      const r = await fetch(posPdf);
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (r.ok && isPdf(bytes)) waybillUrl = await storeWaybillPdf(service, cfg.owner_user_id, "poslaju", tracking, bytes);
    } catch (_) { /* Pos link is still usable */ }
  }
  return { trackingNumber: tracking, orderRef: ownRef("poslaju", tracking), waybillUrl };
}

export async function poslajuCancel(service: any, cfg: OwnCourierConfig, tracking: string): Promise<void> {
  const { res, json } = await posFetch(service, cfg, "/api/order/v2.1/cancel", {
    tracking_number: tracking, account_number: clean(cfg.account_number),
  });
  if (res.ok && json?.message !== "error") return;
  const msg = posErr(json, res.status);
  if (/already\s+cancel/i.test(msg)) return;
  throw new CourierError(`Pos Laju cancel: ${msg} (hanya order sebelum pickup boleh dibatalkan).`, json);
}

// ---------------------------------------------------------------- J&T booking (blibli API, as Olive)
// No sandbox and no webhook. The client saves Username + Customer Code (from J&T's IT); API Key and
// Signing Key fall back to the fixed ones in platform_secrets 'jnt_partner' {api_key, signing_key}
// (owner decision 20/12) unless the client saved its own. Cancel needs the orderid sent at booking: each booking is
// logged in ops_automation_log (job 'jnt-booking', service role only) and read back on cancel.
const JNT_BOOKING_JOB = "jnt-booking";

async function jntCreds(service: any, cfg: OwnCourierConfig): Promise<JntLegacyCreds> {
  const { data } = await service.from("platform_secrets").select("value").eq("key", "jnt_partner").maybeSingle();
  try {
    return resolveJntLegacyCreds(cfg, data?.value || null);
  } catch (e) {
    throw new CourierError(String((e as Error).message || e));
  }
}

async function jntPost(url: string, body: string): Promise<any> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new CourierError(`J&T: jawapan tidak sah (HTTP ${res.status}) ${text.slice(0, 80)}`);
  }
}

export async function jntWaybillPdf(service: any, cfg: OwnCourierConfig, awb: string): Promise<Uint8Array> {
  const c = await jntCreds(service, cfg);
  const res = await fetch(JNT_LEGACY_URL.label, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: jntLegacyLabelForm(c, awb),
  });
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (res.ok && isPdf(bytes)) return bytes;
  throw new CourierError(`J&T waybill belum tersedia: ${new TextDecoder().decode(bytes.slice(0, 80)) || `HTTP ${res.status}`}`);
}

export async function jntBook(service: any, cfg: OwnCourierConfig, s: OwnSender, o: OwnBookingInput): Promise<OwnBookingResult> {
  const c = await jntCreds(service, cfg);
  const orderid = jntLegacyOrderId(o.idSale);
  const { body } = jntLegacyForm(jntLegacyOrderDetail(c, s, o, orderid), c.signingKey);
  const json = await jntPost(JNT_LEGACY_URL.order, body);
  const r = parseJntLegacyOrder(json);
  if (!r.ok) throw new CourierError(`J&T: ${r.reason}`, json);
  const { error: logErr } = await service.from("ops_automation_log").insert({
    job: JNT_BOOKING_JOB, dry: false,
    summary: { owner: cfg.owner_user_id, awb: r.awb, orderid, id_sale: o.idSale },
  });
  if (logErr) console.error("jnt-booking log failed (cancel will need J&T portal):", logErr.message);

  let waybillUrl: string | null = null;
  try {
    waybillUrl = await storeWaybillPdf(service, cfg.owner_user_id, "jnt", r.awb, await jntWaybillPdf(service, cfg, r.awb));
  } catch (_) { /* backfilled on print */ }
  return { trackingNumber: r.awb, orderRef: ownRef("jnt", r.awb), waybillUrl };
}

export async function jntCancel(service: any, cfg: OwnCourierConfig, tracking: string): Promise<void> {
  const { data: rows } = await service.from("ops_automation_log").select("summary")
    .eq("job", JNT_BOOKING_JOB).eq("summary->>owner", cfg.owner_user_id).eq("summary->>awb", tracking)
    .order("created_at", { ascending: false }).limit(1);
  const orderid = String(rows?.[0]?.summary?.orderid || "");
  if (!orderid) throw new CourierError(`J&T ${tracking}: rekod tempahan tiada — batalkan di portal J&T.`);
  const c = await jntCreds(service, cfg);
  const { body } = jntLegacyForm(jntLegacyCancelDetail(c, orderid, "Dibatalkan di PeningOrder"), c.signingKey);
  const json = await jntPost(JNT_LEGACY_URL.cancel, body);
  const r = parseJntLegacyCancel(json);
  if (r.ok) return;
  throw new CourierError(`J&T cancel: ${r.reason} (hanya order sebelum pickup boleh dibatalkan).`, json);
}

// ---------------------------------------------------------------- Dispatch (by courier)
export async function ownBook(service: any, cfg: OwnCourierConfig, s: OwnSender, o: OwnBookingInput): Promise<OwnBookingResult> {
  if (cfg.courier === "ninjavan") return ninjavanBook(service, cfg, s, o);
  if (cfg.courier === "poslaju") return poslajuBook(service, cfg, s, o);
  if (cfg.courier === "jnt") return jntBook(service, cfg, s, o);
  throw new CourierError(`Kurier ${cfg.courier} belum disokong untuk tempahan.`);
}

/**
 * "2 Tracking" bundle: one order shipped as two boxes, each booked separately. The weight is split
 * in half; box 1 carries the FULL COD (so the courier's remittance has one line per order and
 * Collection works unchanged), box 2 has no COD and tells the rider to deliver it with box 1.
 * If box 2 can't be booked, box 1 is cancelled again so the order never ships half-booked.
 */
export async function ownBookTwoBoxes(service: any, cfg: OwnCourierConfig, s: OwnSender, o: OwnBookingInput): Promise<OwnBookingResult & { trackings: string[] }> {
  const half = Math.max(0.1, Math.round(((Number(o.weightKg) || 0.5) / 2) * 100) / 100);
  const r1 = await ownBook(service, cfg, s, { ...o, weightKg: half, description: `KOTAK 1/2 (COD) - ${o.description}` });
  let r2: OwnBookingResult;
  try {
    r2 = await ownBook(service, cfg, s, {
      ...o, weightKg: half, isCOD: false, codAmount: 0,
      description: `KOTAK 2/2 - hantar bersama ${r1.trackingNumber} (COD) - ${o.description}`,
    });
  } catch (e) {
    try { await ownCancel(service, cfg, r1.trackingNumber); } catch (_) { /* reported below */ }
    const msg = e instanceof CourierError ? e.message : String((e as Error)?.message || e);
    throw new CourierError(`Kotak 2 gagal ditempah, jadi kotak 1 (${r1.trackingNumber}) dibatalkan semula. ${msg}`, e instanceof CourierError ? e.details : undefined);
  }
  const trackings = [r1.trackingNumber, r2.trackingNumber];
  let waybillUrl: string | null = null;
  try { waybillUrl = await ownWaybillUrlFor(service, cfg, trackings, o.idSale); } catch (_) { /* merged on print */ }
  return { trackingNumber: r1.trackingNumber, orderRef: ownRef(cfg.courier, trackings), waybillUrl, trackings };
}
export async function ownCancel(service: any, cfg: OwnCourierConfig, tracking: string): Promise<void> {
  if (cfg.courier === "ninjavan") return ninjavanCancel(service, cfg, tracking);
  if (cfg.courier === "poslaju") return poslajuCancel(service, cfg, tracking);
  if (cfg.courier === "jnt") return jntCancel(service, cfg, tracking);
  throw new CourierError(`Batal ${cfg.courier} belum disokong.`);
}
/**
 * Label for an existing booking (print-time backfill): the copy saved at booking if there is one
 * (callers like WooCommerce / Integration don't keep the link), else fetched from the courier.
 */
export async function ownWaybillUrl(service: any, cfg: OwnCourierConfig, tracking: string): Promise<string> {
  const folder = `${cfg.owner_user_id}/${cfg.courier}`;
  const { data: saved } = await service.storage.from("courier-waybills")
    .list(folder, { search: `${tracking}-`, limit: 1, sortBy: { column: "created_at", order: "desc" } });
  if (saved?.length && saved[0]?.name) {
    return service.storage.from("courier-waybills").getPublicUrl(`${folder}/${saved[0].name}`).data.publicUrl as string;
  }
  if (cfg.courier === "ninjavan") {
    return storeWaybillPdf(service, cfg.owner_user_id, "ninjavan", tracking, await ninjavanWaybillPdf(service, cfg, tracking));
  }
  if (cfg.courier === "jnt") {
    return storeWaybillPdf(service, cfg.owner_user_id, "jnt", tracking, await jntWaybillPdf(service, cfg, tracking));
  }
  // Pos Laju only hands out the label at booking; there is no label endpoint to re-fetch.
  throw new CourierError(`Waybill ${cfg.courier} tidak dapat dimuat semula.`);
}

/** One label's bytes: the copy saved at booking if there is one, else fetched from the courier. */
async function ownLabelBytes(service: any, cfg: OwnCourierConfig, tracking: string): Promise<Uint8Array> {
  const url = await ownWaybillUrl(service, cfg, tracking);
  const res = await fetch(url);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!res.ok || !isPdf(bytes)) throw new CourierError(`Waybill ${tracking} belum tersedia.`);
  return bytes;
}

/**
 * Stamp "KOTAK i / N" big on each box's label and join them into one PDF, so Logistic prints both
 * labels in one go and can't miss the second box. Ninja Van's A6 label leaves its bottom third
 * empty — the stamp sits there, clear of the barcode, QR and address.
 */
async function mergeBoxLabels(labels: Uint8Array[], trackings: string[], idSale = ""): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  const font = await out.embedFont(StandardFonts.Helvetica);
  const n = labels.length;
  const black = rgb(0, 0, 0);
  for (let i = 0; i < n; i++) {
    const src = await PDFDocument.load(labels[i]);
    const pages = await out.copyPages(src, src.getPageIndices());
    for (const page of pages) {
      out.addPage(page);
      const { width } = page.getSize();
      const boxW = Math.min(width - 32, 264);
      const x = (width - boxW) / 2, y = 12, h = idSale ? 84 : 62;
      page.drawRectangle({ x, y, width: boxW, height: h, color: rgb(1, 1, 1), borderColor: black, borderWidth: 2.5 });
      page.drawText(`KOTAK ${i + 1} / ${n}`, { x: x + 10, y: y + h - 32, size: 26, font: bold, color: black });
      // The order ID lets Logistic sort many boxes of the same package and pair box 1 with box 2.
      if (idSale) {
        const order = `ORDER: ${idSale}`;
        const size = Math.min(16, ((boxW - 20) / bold.widthOfTextAtSize(order, 16)) * 16);
        page.drawText(order, { x: x + 10, y: y + 26, size, font: bold, color: black });
      }
      const note = i === 0
        ? `${n} kotak untuk 1 order - COD penuh pada kotak ini`
        : `Hantar bersama ${trackings[0]} (kotak 1, COD)`;
      page.drawText(note, { x: x + 10, y: y + 10, size: 8.5, font, color: black });
    }
  }
  return await out.save();
}

/**
 * Label link for a booking. One tracking → its label. Several (a "2 Tracking" bundle) → one PDF
 * with every box's label, each stamped "KOTAK i / N" (saved once, reused on later prints).
 */
export async function ownWaybillUrlFor(service: any, cfg: OwnCourierConfig, trackings: string[], idSale = ""): Promise<string> {
  if (trackings.length <= 1) return ownWaybillUrl(service, cfg, trackings[0]);
  // "<t1>_<t2>_KOTAK-…pdf": never matches a single label's "<tracking>-" lookup.
  const key = `${trackings.join("_")}_KOTAK`;
  const folder = `${cfg.owner_user_id}/${cfg.courier}`;
  const { data: saved } = await service.storage.from("courier-waybills")
    .list(folder, { search: `${key}-`, limit: 1, sortBy: { column: "created_at", order: "desc" } });
  if (saved?.length && saved[0]?.name) {
    return service.storage.from("courier-waybills").getPublicUrl(`${folder}/${saved[0].name}`).data.publicUrl as string;
  }
  const labels: Uint8Array[] = [];
  for (const t of trackings) labels.push(await ownLabelBytes(service, cfg, t));
  return storeWaybillPdf(service, cfg.owner_user_id, cfg.courier, key, await mergeBoxLabels(labels, trackings, clean(idSale)));
}

// ---------------------------------------------------------------- Test connection
/** Proves the credentials work without creating a shipment (OAuth login only). */
export async function testConnection(service: any, cfg: OwnCourierConfig): Promise<string> {
  if (cfg.courier === "ninjavan") {
    await ninjavanToken(service, cfg, true);
    return `Berjaya login Ninja Van (${cfg.environment === "sandbox" ? "Sandbox" : "Production"}).`;
  }
  if (cfg.courier === "poslaju") {
    if (!clean(cfg.account_number)) throw new CourierError("Account Number Pos Laju belum diisi.");
    if (!clean(cfg.subscription_code)) throw new CourierError("Subscription Code Pos Laju belum diisi.");
    await poslajuToken(service, cfg, true);
    return `Berjaya login Pos Laju (${cfg.environment === "sandbox" ? "Staging" : "Production"}).`;
  }
  if (cfg.courier === "jnt") {
    // J&T has no login call: send a complete order weighing 500 kg. J&T checks signature (S02)
    // and account (S03) first, then refuses the weight — nothing is booked. Should J&T ever book
    // it anyway, it is cancelled straight away.
    const c = await jntCreds(service, cfg);
    const orderid = `CHK-${shortId()}`;
    const { body } = jntLegacyForm(jntLegacyCheckDetail(c, orderid), c.signingKey);
    const check = jntLegacyKeyCheck(await jntPost(JNT_LEGACY_URL.order, body));
    if (check.awb) {
      const { body: cancelBody } = jntLegacyForm(jntLegacyCancelDetail(c, orderid, "Test Connection"), c.signingKey);
      const cancelled = parseJntLegacyCancel(await jntPost(JNT_LEGACY_URL.cancel, cancelBody).catch(() => null));
      if (!cancelled.ok) console.error("jnt test booking not cancelled:", check.awb, cancelled.reason);
    }
    if (!check.accepted) throw new CourierError(`J&T: ${check.reason}`);
    return "Akaun J&T diterima (Username, API Key & Customer Code betul). Ujian tanpa tempahan.";
  }
  throw new CourierError(`Kurier ${cfg.courier} belum disokong.`);
}
