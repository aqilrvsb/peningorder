// deno-lint-ignore-file no-explicit-any
// J&T Express Malaysia "blibli" API — the one Olive Jardin books with in production (owner
// 20/12/2026: "ikut mcm olivejardin"). Form POST, data_param = {"detail":[{...}]} and
// data_sign = base64(md5 HEX of data_param + signing key). The order detail's field order is
// Olive's (changing it changes the md5). No sandbox exists: every call is live.
//   createOrder  https://api.jtexpress.my/blibli/order/createOrder   (Olive, production)
//   cancelOrder  https://api.jtexpress.my/blibli/order/cancelOrder   (exists — answers like createOrder;
//                fields from J&T's official doc: username, api_key, orderid, remark)
//   label        ylstandard …/facelistAction!print.action            (Olive, production)
// Credentials (verified live 20/12/2026): the Signing Key ("key") is J&T's fixed one — the same
// for every account, kept in platform_secrets 'jnt_partner' {signing_key}; with it S02 disappears.
// Username + Customer Code come from each client's J&T IT. API Key: owner decision 20/12 = one
// fixed PeningOrder key for every client (platform_secrets 'jnt_partner' {api_key}); a client may
// still save its own (Olive's was username + "123"). A wrong set answers S03. Pure functions only (no
// imports with side effects) so node:test can load it.
import { md5Bytes } from "./jnt.ts";

export const JNT_LEGACY_URL = {
  order: "https://api.jtexpress.my/blibli/order/createOrder",
  cancel: "https://api.jtexpress.my/blibli/order/cancelOrder",
  label: "https://ylstandard.jtexpress.my/jandt_report_web/print/facelistAction!print.action",
};

export interface JntLegacyCreds { username: string; apiKey: string; signingKey: string; cuscode: string }
export interface JntLegacySender {
  name: string; phone: string; line1: string; line2: string; city: string; postcode: string; state: string; isDropoff: boolean;
}
export interface JntLegacyOrder {
  idSale: string; customerName: string; phone: string;
  address: string; postcode: string; city: string; state: string;
  isCOD: boolean; codAmount: number; description: string; weightKg: number;
}

const clean = (v: unknown) => String(v ?? "").trim();
const cut = (s: string, n: number) => String(s || "").slice(0, n);
const digits = (s: string) => String(s || "").replace(/\D/g, "");

/** data_sign: base64 of the 32-char md5 hex of (data_param + key) — PHP base64_encode(md5(...)). */
export function jntLegacySign(dataParam: string, key: string): string {
  const hex = Array.from(md5Bytes(dataParam + key)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return btoa(hex);
}

/**
 * own_courier_config columns for J&T: api_account = Username, customer_code = Customer Code,
 * password = API Key, private_key = Signing Key (the last two optional: partner key fills them).
 */
export function resolveJntLegacyCreds(
  cfg: { api_account?: string | null; customer_code?: string | null; password?: string | null; private_key?: string | null },
  partner?: { api_key?: string | null; signing_key?: string | null } | null,
): JntLegacyCreds {
  const c: JntLegacyCreds = {
    username: clean(cfg.api_account),
    cuscode: clean(cfg.customer_code),
    apiKey: clean(cfg.password) || clean(partner?.api_key),
    signingKey: clean(cfg.private_key) || clean(partner?.signing_key),
  };
  const missing = [
    !c.username && "Username", !c.cuscode && "Customer Code", !c.apiKey && "API Key", !c.signingKey && "Signing Key",
  ].filter(Boolean);
  if (missing.length) throw new Error(`Maklumat J&T belum lengkap: ${missing.join(", ")}.`);
  return c;
}

/** Address parts joined once each: city/state are added only when the address doesn't have them. */
const joinAddr = (...parts: string[]) => {
  let out = "";
  for (const p of parts.map(clean).filter(Boolean)) {
    if (out && out.toLowerCase().includes(p.toLowerCase())) continue;
    out = out ? `${out}, ${p}` : p;
  }
  return cut(out, 200);
};

/** J&T orderid: ID Sale + "-" + time/random suffix (a re-book after Edit needs a new one), max 20. */
export function jntLegacyOrderId(idSale: string, now: Date = new Date()): string {
  const base = cut(clean(idSale).replace(/[^A-Za-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "PO", 12);
  const t = Math.floor(now.getTime() / 1000).toString(36).toUpperCase().slice(-5);
  const r = Math.random().toString(36).slice(2, 4).toUpperCase().padEnd(2, "0");
  return `${base}-${t}${r}`;
}

/** One createOrder detail, keys in Olive's exact order (COD inserts `cod` right after weight). */
export function jntLegacyOrderDetail(c: JntLegacyCreds, s: JntLegacySender, o: JntLegacyOrder, orderid: string): Record<string, unknown> {
  const cod = o.isCOD && Number(o.codAmount) > 0 ? Math.round(Number(o.codAmount)) : 0;
  const desc = clean(o.description) || "Parcel";
  return {
    username: c.username,
    api_key: c.apiKey,
    orderid,
    shipper_name: clean(s.name),
    shipper_addr: joinAddr(s.line1, s.line2, s.city, s.state),
    shipper_contact: clean(s.name),
    shipper_phone: digits(s.phone),
    sender_zip: clean(s.postcode),
    receiver_name: clean(o.customerName),
    receiver_addr: joinAddr(o.address, o.city, o.state),
    receiver_zip: clean(o.postcode),
    receiver_phone: digits(o.phone),
    qty: 1,
    weight: Math.max(0.01, Math.round((Number(o.weightKg) || 0.5) * 100) / 100),
    ...(cod ? { cod } : {}),
    servicetype: s.isDropoff ? "6" : "1", // 6 = drop off at J&T (Olive), 1 = pickup
    item_name: cut(desc, 50),
    goodsdesc: cod ? `COD AMOUNT${cod}` : cut(desc, 40),
    goodsType: "PARCEL",
    payType: "PP_PM",
    cuscode: c.cuscode,
  };
}

/** Form body for createOrder / cancelOrder. */
export function jntLegacyForm(detail: Record<string, unknown>, signingKey: string): { dataParam: string; body: string } {
  const dataParam = JSON.stringify({ detail: [detail] });
  return { dataParam, body: new URLSearchParams({ data_param: dataParam, data_sign: jntLegacySign(dataParam, signingKey) }).toString() };
}

// Codes seen live (20/12/2026): S02 with any wrong signing key; S03 "非法的客户公司编号" when
// username / api_key / cuscode don't match an API account; S14 cancel of an unknown orderid;
// S40 an order missing its parcel fields.
const REASONS: Record<string, string> = {
  S01: "S01 — format permintaan ditolak J&T.",
  S02: "S02 — tandatangan ditolak J&T (Signing Key salah).",
  S03: "S03 — J&T tak kenal akaun ini (Username / API Key / Customer Code salah, atau akaun belum dibuka untuk API).",
  S14: "S14 — order tidak dijumpai di J&T.",
  S40: "S40 — maklumat order tidak lengkap / tidak sah.",
};
const explain = (reason: string) => REASONS[reason.toUpperCase()] || reason;
const firstItem = (json: any) => {
  const ri = json?.responseitems;
  return Array.isArray(ri) ? ri[0] : (ri && typeof ri === "object" ? ri : null);
};
const reasonOf = (json: any) =>
  clean(json?.details?.[0]?.reason) || clean(firstItem(json)?.reason) || clean(json?.message) || clean(json?.msg);

/** createOrder reply → AWB, or the reason in words. Success = details[0].awb_no (Olive). */
export function parseJntLegacyOrder(json: any): { ok: true; awb: string } | { ok: false; reason: string } {
  const awb = clean(json?.details?.[0]?.awb_no);
  if (awb) return { ok: true, awb };
  const item = firstItem(json);
  if (item && item.success !== false && clean(item.mailno)) return { ok: true, awb: clean(item.mailno) };
  const reason = reasonOf(json);
  return { ok: false, reason: reason ? explain(reason) : "Tiada jawapan sah dari J&T." };
}

/** cancelOrder detail (J&T official doc fields). Remark max 30. */
export function jntLegacyCancelDetail(c: JntLegacyCreds, orderid: string, remark: string): Record<string, unknown> {
  return { username: c.username, api_key: c.apiKey, orderid, remark: cut(clean(remark) || "Cancel", 30) };
}

export function parseJntLegacyCancel(json: any): { ok: true } | { ok: false; reason: string } {
  const d = json?.details?.[0];
  if (d && /^(success|ok|sukses)$/i.test(clean(d.status))) return { ok: true };
  const item = firstItem(json);
  if (item && item.success === true) return { ok: true };
  const reason = reasonOf(json);
  if (/already\s*(been\s*)?cancel/i.test(reason)) return { ok: true };
  return { ok: false, reason: reason ? explain(reason) : "Tiada jawapan sah dari J&T." };
}

/**
 * Test Connection without booking: a complete order weighing 500 kg (J&T's limit is far lower).
 * J&T checks the signature (S02) and the account (S03) before the parcel fields, so S02/S03 =
 * keys wrong and any other reason = keys accepted. Fake parcel data only.
 */
export function jntLegacyCheckDetail(c: JntLegacyCreds, orderid: string): Record<string, unknown> {
  return {
    username: c.username, api_key: c.apiKey, orderid,
    shipper_name: "Ujian PeningOrder", shipper_addr: "No 1 Jalan Ujian, Shah Alam, Selangor", shipper_contact: "Ujian PeningOrder",
    shipper_phone: "60123456789", sender_zip: "40000",
    receiver_name: "Ujian Sambungan", receiver_addr: "No 9 Jalan Ujian, Kuala Lumpur", receiver_zip: "50000", receiver_phone: "60198765432",
    qty: 1, weight: 500, servicetype: "6", item_name: "UJIAN SAMBUNGAN", goodsdesc: "UJIAN SAMBUNGAN",
    goodsType: "PARCEL", payType: "PP_PM", cuscode: c.cuscode,
  };
}

/** Reads the Test Connection reply. `awb` set = J&T booked it anyway: the caller must cancel it. */
export function jntLegacyKeyCheck(json: any): { accepted: boolean; reason: string; awb: string } {
  if (!json || typeof json !== "object") return { accepted: false, reason: "Tiada jawapan sah dari J&T.", awb: "" };
  const awb = clean(json?.details?.[0]?.awb_no);
  if (awb) return { accepted: true, reason: "", awb };
  const reason = reasonOf(json);
  if (/^S0?[123]$/i.test(reason)) return { accepted: false, reason: explain(reason), awb: "" };
  return { accepted: true, reason, awb: "" };
}

/** Label print form (Olive): account = Username, password = API Key, customercode. Returns a PDF. */
export function jntLegacyLabelForm(c: JntLegacyCreds, awb: string): string {
  return new URLSearchParams({
    logistics_interface: JSON.stringify({
      billcode: awb, account: c.username, password: c.apiKey, customercode: c.cuscode, Airwaybill: "COD watermark",
    }),
    msg_type: "1",
    data_digest: awb,
  }).toString();
}

// Plug and play (owner 20/12): J&T has no sandbox, so a client's J&T books only once its own keys passed
// Test Connection (own_courier_config.last_test_ok, cleared by the form whenever a key changes).
export function jntBookingAllowed(cfg: { enabled?: boolean | null; last_test_ok?: boolean | null } | null | undefined): boolean {
  return !!cfg && cfg.enabled === true && cfg.last_test_ok === true;
}
