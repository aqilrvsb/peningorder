// deno-lint-ignore-file no-explicit-any
// ParcelDaily booking ledger + API helpers shared by parceldaily-order, parceldaily-cancel and
// pd-orphan-sweep. Ledger = ops_automation_log rows with job "pd-booking" (service role only; holds a
// parcel fingerprint, never customer data). Decisions live in pd-dupe.ts (unit-tested).
import { LEDGER_JOB, type LedgerEntry, type LedgerSummary, type PdStatus } from "./pd-dupe.ts";

export const pdBase = (config: any) =>
  (config?.environment || "sandbox") === "production" ? "https://api.parceldaily.com" : "https://api.sandbox.parceldaily.com";
const pdHeaders = (config: any) => ({ "Content-Type": "application/json", token: config.token, merchantid: config.merchant_id });
const safeId = (v: unknown) => String(v ?? "").trim().replace(/[^A-Za-z0-9_-]/g, "");

// Get Checkout Status by orderIds (or consign_nos). null = lookup failed (never treat as "not found").
export async function pdStatuses(config: any, by: { orderIds?: string[]; consign_nos?: string[] }): Promise<PdStatus[] | null> {
  try {
    const r = await fetch(`${pdBase(config)}/v1/partner/checkout-status`, { method: "POST", headers: pdHeaders(config), body: JSON.stringify(by) });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    return Array.isArray(j?.data) ? j.data : null;
  } catch {
    return null;
  }
}

export async function pdCancel(config: any, orderId: string | null, consign: string | null): Promise<{ ok: boolean; message: string }> {
  const body: Record<string, string> = {};
  if (orderId) body.orderId = orderId;
  if (consign) body.consign_no = consign;
  try {
    const r = await fetch(`${pdBase(config)}/v1/partner/order/cancel`, { method: "POST", headers: pdHeaders(config), body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, message: String(j?.message || j?.error || (r.ok ? "cancelled" : `HTTP ${r.status}`)) };
  } catch (e) {
    return { ok: false, message: String((e as Error)?.message || e) };
  }
}

export async function ledgerInsert(service: any, summary: LedgerSummary): Promise<number | null> {
  const { data, error } = await service.from("ops_automation_log").insert({ job: LEDGER_JOB, dry: false, summary }).select("id").single();
  return error ? null : Number(data?.id) || null;
}

export async function ledgerUpdate(service: any, id: number, summary: LedgerSummary): Promise<void> {
  await service.from("ops_automation_log").update({ summary }).eq("id", id);
}

// This order's bookings in the last 24 h, oldest first.
export async function ledgerForSale(service: any, owner: string, idSale: string): Promise<LedgerEntry[]> {
  const { data } = await service.from("ops_automation_log").select("id,created_at,summary")
    .eq("job", LEDGER_JOB).eq("summary->>owner", owner).eq("summary->>idSale", idSale)
    .gte("created_at", new Date(Date.now() - 24 * 3600_000).toISOString()).order("id", { ascending: true }).limit(50);
  return (data || []) as LedgerEntry[];
}

// A booking cancelled at ParcelDaily (edit re-book, delete, sweep) is closed in the ledger so the guard
// never treats it as live.
export async function ledgerMarkCancelled(service: any, owner: string, orderId: string | null, connote: string | null, via: string): Promise<void> {
  const ors = [safeId(orderId) && `summary->>orderId.eq.${safeId(orderId)}`, safeId(connote) && `summary->>connote.eq.${safeId(connote)}`].filter(Boolean);
  if (!ors.length) return;
  const { data } = await service.from("ops_automation_log").select("id,summary").eq("job", LEDGER_JOB).eq("summary->>owner", owner)
    .gte("created_at", new Date(Date.now() - 30 * 864e5).toISOString()).or(ors.join(",")).limit(20);
  const at = new Date().toISOString();
  for (const e of data || []) {
    if (e.summary?.cancelledAt) continue;
    await ledgerUpdate(service, e.id, { ...e.summary, cancelledAt: at, via });
  }
}
