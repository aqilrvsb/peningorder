// ParcelDaily duplicate-booking guard — pure decisions (2026-12-06).
// Why: a booking was only saved by the browser AFTER parceldaily-order returned. When ParcelDaily was
// slow (pay 504 after 60 s) or the response was lost, the paid booking was never saved, the user tried
// again and a second (third…) booking was paid — credit gone. Every ParcelDaily booking is now written
// to a ledger (ops_automation_log job "pd-booking") before it is created; parceldaily-order refuses /
// reuses / cancels based on it, and pd-orphan-sweep cancels any paid booking no order ever saved.

export const IN_FLIGHT_MS = 5 * 60_000; // a booking run (quote + create + pay with one retry) ends well within this
export const LEDGER_JOB = "pd-booking";

export type LedgerSummary = {
  owner?: string; idSale?: string; fp?: string; courier?: string; price?: number | null;
  orderId?: string; connote?: string | null; done?: boolean; error?: string; reused?: string; skipped?: string;
  cancelledAt?: string; resolved?: string; resolvedAt?: string; via?: string;
};
export type LedgerEntry = { id: number; created_at: string; summary: LedgerSummary };
export type PdStatus = { orderId?: string; status?: string; consign_no?: string | null };
export type Candidate = { id: number; orderId: string; connote: string | null; fp: string };

const DEAD = /cancel|refund/i;

// FNV-1a 32-bit: the ledger only needs "same parcel details or not" — no customer data stored in clear.
const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
};
const localPhone = (v: unknown) => { const d = String(v ?? "").replace(/\D/g, ""); return d.startsWith("60") ? d.slice(2) : d.startsWith("0") ? d.slice(1) : d; };

export function bookingFingerprint(o: { courier?: unknown; phone?: unknown; postcode?: unknown; address?: unknown; price?: unknown; paymentMethod?: unknown }): string {
  const parts = [
    String(o.courier ?? "").trim().toLowerCase(),
    localPhone(o.phone),
    String(o.postcode ?? "").replace(/\D/g, ""),
    String(o.address ?? "").toLowerCase().replace(/[^a-z0-9]/g, ""),
    (Number(o.price) || 0).toFixed(2),
    String(o.paymentMethod ?? "").trim().toUpperCase() === "COD" ? "cod" : "paid",
  ];
  return fnv(parts.join("|")) + fnv(parts.reverse().join("|"));
}

// The order already has a booking (not cancelled) → never book again; hand back what it has.
// A different customer phone on the same ID Sale (fallback ids can repeat) = conflict, never hand it over.
export function rowGuard(
  row: { tracking_number?: string | null; pd_order_id?: string | null; delivery_status?: string | null; phone_customer?: string | null } | null,
  phone?: unknown,
): { orderId: string; trackingNumber: string } | { conflict: true } | null {
  const t = String(row?.tracking_number ?? "").trim();
  if (!row || !t || row.delivery_status === "Cancelled") return null;
  const a = localPhone(row.phone_customer), b = localPhone(phone);
  if (a && b && a !== b) return { conflict: true };
  return { orderId: String(row.pd_order_id || "").trim() || t, trackingNumber: t };
}

// Insert-then-check: every request writes its ledger row first; of two concurrent runs for one order the
// later id backs off, so exactly one books.
export function inFlight(ledger: LedgerEntry[], selfId: number, nowMs: number): boolean {
  return ledger.some((e) => e.id < selfId && !e.summary?.done && !e.summary?.cancelledAt && nowMs - Date.parse(e.created_at) < IN_FLIGHT_MS);
}

export function orphanCandidates(ledger: LedgerEntry[], selfId: number): Candidate[] {
  return ledger
    .filter((e) => e.id !== selfId && e.summary?.orderId && !e.summary?.cancelledAt)
    .map((e) => ({ id: e.id, orderId: String(e.summary.orderId), connote: e.summary.connote || null, fp: String(e.summary.fp || "") }));
}

const isLive = (s?: PdStatus) => !!s && !!s.status && !!s.consign_no && !DEAD.test(s.status);

// Earlier bookings of this order that are still live at ParcelDaily but not saved on the order:
// same parcel details → reuse the newest (no second booking); other details (address/courier/price
// changed) or extra copies → cancel them (refund) before booking the new one.
export function resolveOrphans(cands: Candidate[], statuses: PdStatus[], fp: string) {
  const by = new Map(statuses.map((s) => [String(s.orderId), s] as [string, PdStatus]));
  const live = cands.filter((c) => isLive(by.get(c.orderId))).sort((a, b) => b.id - a.id);
  const same = live.find((c) => c.fp === fp);
  return {
    attach: same ? { id: same.id, orderId: same.orderId, trackingNumber: String(by.get(same.orderId)!.consign_no) } : null,
    cancel: live.filter((c) => c !== same).map((c) => ({ ...c, connote: c.connote || String(by.get(c.orderId)!.consign_no) })),
  };
}

// Sweep (bookings ≥ 30 min old, not yet resolved).
export function sweepAction(x: { referenced: boolean; row: { tracking_number?: string | null; delivery_status?: string | null } | null; status?: PdStatus }):
  "saved" | "unpaid" | "cancelled" | "attach" | "cancel" {
  if (x.referenced) return "saved";
  if (!x.status?.status || !x.status.consign_no) return "unpaid";
  if (DEAD.test(x.status.status)) return "cancelled";
  const r = x.row;
  if (r && !String(r.tracking_number ?? "").trim() && r.delivery_status !== "Cancelled" && r.delivery_status !== "Rejected") return "attach";
  return "cancel";
}

// ParcelDaily refused a cancel: was it already cancelled / never this merchant's (fine), or still live?
export function cancelOutcome(s: PdStatus | undefined): "cancelled" | "notFound" | "live" | "unknown" {
  if (!s) return "unknown";
  if (!s.status) return "notFound"; // a real booking always has a status; unknown ids are echoed back bare
  return DEAD.test(s.status) ? "cancelled" : "live";
}

// Both the orderId and the tracking are checked (a stale orderId can be cancelled while the tracking
// itself is a live booking): fine only when nothing is live and every lookup was readable.
export function cancelVerdict(outcomes: ReturnType<typeof cancelOutcome>[]): ReturnType<typeof cancelOutcome> {
  if (!outcomes.length) return "unknown";
  for (const o of ["live", "unknown", "cancelled"] as const) if (outcomes.includes(o)) return o;
  return "notFound";
}

export function toMsisdn(v: unknown): string {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.startsWith("0")) d = "6" + d; else if (d.startsWith("1")) d = "60" + d;
  return /^601\d{8,9}$/.test(d) ? d : "";
}

export function orphanReport(items: { idSale?: string; orderId: string; connote?: string | null; courier?: string; reason: string }[]): string {
  return [
    "⚠️ *ParcelDaily: tempahan berganda tak dapat dibatalkan*",
    "",
    "Tempahan ini dibayar tetapi tiada order yang menyimpannya, dan auto-cancel gagal:",
    ...items.map((i) => `• ${i.idSale || "-"} — ${String(i.courier || "").toUpperCase()} ${i.connote || i.orderId} (${i.reason})`),
    "",
    "Semak di ParcelDaily — jika parcel belum diambil, batalkan untuk refund.",
  ].join("\n");
}
