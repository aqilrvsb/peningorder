// TikTok order lifecycle rules (pure, unit-tested). Statuses per Get Order Detail 202507:
// UNPAID, ON_HOLD, AWAITING_SHIPMENT, PARTIALLY_SHIPPING, AWAITING_COLLECTION, IN_TRANSIT,
// DELIVERED, COMPLETED, CANCELLED (the type-1 webhook spells the last one "CANCEL").

const DAY_MS = 864e5;

export function normStatus(s: string | null | undefined): string {
  const u = String(s ?? "").trim().toUpperCase();
  return u === "CANCEL" ? "CANCELLED" : u;
}

const SHIPPED = new Set(["AWAITING_SHIPMENT", "PARTIALLY_SHIPPING", "AWAITING_COLLECTION", "IN_TRANSIT"]);
const ACTIVE = new Set([...SHIPPED, "DELIVERED"]);
export const TERMINAL = new Set(["COMPLETED", "CANCELLED"]);

export const isTerminal = (s: string) => TERMINAL.has(normStatus(s));

/** delivery_status for the anonymised customer_purchases mirror. null = not a sale yet (no row).
 *  Never "Pending": a Pending row would show in Logistic Order and could be booked with a courier. */
export function mirrorStatus(status: string, returnCompleted: boolean): string | null {
  const s = normStatus(status);
  if (s === "CANCELLED") return "Rejected";
  if (returnCompleted && (s === "DELIVERED" || s === "COMPLETED")) return "Return";
  if (s === "DELIVERED" || s === "COMPLETED") return "Success";
  if (SHIPPED.has(s)) return "Shipped";
  return null;
}

/** When the buyer PII may be deleted: terminal status, no open return/after-sale case, then N days
 *  after the later of the terminal update and the return closing. null = keep for now. */
export function purgeAfter(o: {
  status: string; terminalAt: Date | null; returnOpen: boolean; returnClosedAt?: Date | null; windowDays: number;
}): Date | null {
  if (!isTerminal(o.status) || o.returnOpen || !o.terminalAt) return null;
  const base = Math.max(o.terminalAt.getTime(), o.returnClosedAt?.getTime() ?? 0);
  return new Date(base + o.windowDays * DAY_MS);
}

export function isPurgeDue(row: { purge_after: string | null; pii_purged_at: string | null }, now: Date): boolean {
  return !row.pii_purged_at && !!row.purge_after && Date.parse(row.purge_after) <= now.getTime();
}

/** "Lihat alamat" is allowed only while the order still needs fulfilment and the PII still exists. */
export function canReveal(o: { status: string; pii_purged_at: string | null; has_pii: boolean }): boolean {
  return o.has_pii && !o.pii_purged_at && ACTIVE.has(normStatus(o.status));
}

const PII_KEY = /(recipient|address|phone|mobile|email|name|buyer|receiver|contact)/i;
const KEEP_KEY = /^(buyer_user_id|user_id|shop_id|order_id|package_id|return_id|cancel_id)$/i;

/** Copy of a webhook/API payload safe for webhook_logs: buyer fields at any depth become "[redacted]". */
export function redactPayload(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redactPayload);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = PII_KEY.test(k) && !KEEP_KEY.test(k) ? "[redacted]" : redactPayload(val);
    }
    return out;
  }
  return v;
}

/** Type-12 RETURN_STATUS_CHANGE → is the after-sale case still open, and did it end in a refund?
 *  Unknown statuses count as OPEN (keeps the PII until the case is clearly closed). */
export function returnEvent(returnStatus: string, returnType: string): { open: boolean; completed: boolean } {
  const s = String(returnStatus ?? "").toUpperCase();
  const t = String(returnType ?? "").toUpperCase();
  if (/COMPLETE$/.test(s)) return { open: false, completed: t === "REFUND" || t === "RETURN_AND_REFUND" };
  if (/_CANCEL$/.test(s) || /REQUEST_REJECT$/.test(s)) return { open: false, completed: false };
  return { open: true, completed: false };
}

/** Test shops are synced into Customer TikTok but never mirrored into the tenant's sales reports:
 *  any TikTok sandbox shop (name starts with "SANDBOX_"), plus an exact shop id / exact name from the
 *  config (platform_secrets key "tiktok_test_shops" = {shop_ids:[], names:[]}). */
export function isTestShop(
  shop: { shop_id: string; shop_name: string | null },
  cfg: { shop_ids?: string[]; names?: string[] } | null | undefined,
): boolean {
  const n = String(shop.shop_name || "").trim().toLowerCase();
  if (n.startsWith("sandbox_")) return true;
  if (!cfg) return false;
  if ((cfg.shop_ids || []).map(String).includes(String(shop.shop_id))) return true;
  return !!n && (cfg.names || []).some((x) => String(x).trim().toLowerCase() === n);
}

// ------------------------------------------------------------------ buyer data in the list view
// Encrypted blob layout: real values under name / phone / full_address / address_detail / postal_code,
// TikTok's masked strings (display only, never treated as PII) under m_name / m_phone / m_address.
const REAL_FOR: Record<"name" | "phone" | "address", string[]> = {
  name: ["name"], phone: ["phone"], address: ["full_address", "address_detail"],
};

/** Merge a fresh sync into the stored blob: real values merge over the stored copy and are never
 *  replaced by masked ones; a masked display string is kept only for a field with no real value. */
export function mergePiiBlob(
  prev: Record<string, string> | null,
  pii: Record<string, string> | null,
  maskedDisplay: { name?: string; phone?: string; address?: string },
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(prev ?? {})) if (!k.startsWith("m_") && v) out[k] = v;
  for (const [k, v] of Object.entries(pii ?? {})) if (v) out[k] = v;
  for (const f of ["name", "phone", "address"] as const) {
    if (REAL_FOR[f].some((k) => out[k])) continue;
    const m = maskedDisplay[f] ?? prev?.[`m_${f}`];
    if (m) out[`m_${f}`] = m;
  }
  return out;
}

export type FieldView = { value: string | null; masked: boolean; hidden: boolean };
export type PiiView = {
  order_id: string; state: "pending" | "purged" | "ok"; revealed: boolean;
  fields?: { name: FieldView; phone: FieldView; address: FieldView };
};

/** What the Customer TikTok list may show for one order. Real values only while the order is active
 *  (or has an open return); masked strings may always be shown; nothing while pending or after the purge. */
export function piiView(
  o: { order_id: string; status: string; pii_purged_at: string | null; return_open: boolean },
  blob: Record<string, string> | null,
): PiiView {
  if (o.pii_purged_at) return { order_id: o.order_id, state: "purged", revealed: false };
  const st = normStatus(o.status);
  if (st === "UNPAID" || st === "ON_HOLD") return { order_id: o.order_id, state: "pending", revealed: false };
  const revealable = ACTIVE.has(st) || !!o.return_open;
  let revealed = false;
  const field = (f: "name" | "phone" | "address"): FieldView => {
    const real = REAL_FOR[f].map((k) => blob?.[k]).find(Boolean) ?? null;
    if (real) {
      if (!revealable) return { value: null, masked: false, hidden: true };
      revealed = true;
      return { value: real, masked: false, hidden: false };
    }
    const m = blob?.[`m_${f}`] ?? null;
    return m ? { value: m, masked: true, hidden: false } : { value: null, masked: false, hidden: false };
  };
  const fields = { name: field("name"), phone: field("phone"), address: field("address") };
  return { order_id: o.order_id, state: "ok", revealed, fields };
}
