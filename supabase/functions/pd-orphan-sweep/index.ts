// deno-lint-ignore-file no-explicit-any
// pd-orphan-sweep — safety net for ParcelDaily duplicate bookings (2026-12-06), all tenants, cron every 15 min.
// Takes every booking parceldaily-order recorded in the ledger (ops_automation_log job "pd-booking") that is
// 30 min – 7 days old and not yet closed, and closes it (decision: _shared/pd-dupe.ts sweepAction):
//   saved by an order / never paid / already cancelled → closed quietly
//   its order exists with NO tracking (response was lost)  → the booking is put on the order
//   otherwise (order saved another booking, or never saved) → cancelled at ParcelDaily (refund)
// A booking that cannot be cancelled (e.g. already picked up) → one WhatsApp to the tenant owner.
// Only ledger bookings are touched (never bookings made outside PeningOrder). ?dry=1 = decide, change nothing.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { LEDGER_JOB, orphanReport, sweepAction, toMsisdn, type LedgerEntry, type PdStatus } from "../_shared/pd-dupe.ts";
import { ledgerUpdate, pdCancel, pdStatuses } from "../_shared/pd-ledger.ts";

const AKHIRULNAIM = "95f2d1be-6608-4456-a721-9c0b6807bc63"; // alerts go to ajwa_kaussar_automation.notify_phone
const WA_SEND = "https://dev-muse-automaton-production.up.railway.app/api/send";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const err = (e: unknown) => String((e as any)?.message || e);

serve(async (req) => {
  const url = new URL(req.url);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: secretRow } = await admin.from("platform_secrets").select("value").eq("key", "cron_secret").maybeSingle();
  const expected = (secretRow?.value as any)?.secret || "";
  if (!expected || (req.headers.get("x-cron-secret") || "") !== expected) return json(401, { error: "unauthorized" });

  const dry = url.searchParams.get("dry") === "1";
  const out: any = { dry, checked: 0, closed: {} as Record<string, number>, attached: [] as any[], cancelled: [] as any[], report: [] as any[], unknown: 0, errors: [] as string[] };
  const close = async (e: LedgerEntry, resolved: string, extra: Record<string, unknown> = {}) => {
    out.closed[resolved] = (out.closed[resolved] || 0) + 1;
    if (!dry) await ledgerUpdate(admin, e.id, { ...e.summary, ...extra, resolved, resolvedAt: new Date().toISOString() });
  };

  try {
    const { data: led, error: lErr } = await admin.from("ops_automation_log").select("id,created_at,summary").eq("job", LEDGER_JOB)
      .gte("created_at", ago(7 * 864e5)).lte("created_at", ago(30 * 60_000))
      .not("summary->>orderId", "is", null).is("summary->>resolved", null).is("summary->>cancelledAt", null)
      .order("id", { ascending: true }).limit(500);
    if (lErr) throw lErr;
    const byOwner = new Map<string, LedgerEntry[]>();
    for (const e of (led || []) as LedgerEntry[]) {
      const o = String(e.summary?.owner || "");
      if (o) byOwner.set(o, [...(byOwner.get(o) || []), e]);
    }

    for (const [owner, list] of byOwner) {
      try {
        out.checked += list.length;
        const { data: config } = await admin.from("parceldaily_config").select("*").eq("owner_user_id", owner).maybeSingle();
        if (!config) { out.errors.push(`${owner.slice(0, 8)}: no ParcelDaily config`); continue; }
        const ids = list.map((e) => String(e.summary.orderId));
        const keys = [...new Set([...ids, ...list.map((e) => String(e.summary.connote || "")).filter(Boolean)])];

        // Which bookings an order references (pd_order_id, or tracking = connote / orderId placeholder).
        const refs = new Set<string>();
        for (const [col, vals] of [["pd_order_id", ids], ["tracking_number", keys]] as [string, string[]][]) {
          const { data, error } = await admin.from("customer_purchases").select("pd_order_id,tracking_number").eq("owner_user_id", owner).in(col, vals);
          if (error) throw error;
          for (const r of data || []) { if (r.pd_order_id) refs.add(String(r.pd_order_id)); if (r.tracking_number) refs.add(String(r.tracking_number)); }
        }
        const sales = [...new Set(list.map((e) => String(e.summary.idSale || "")).filter(Boolean))];
        const rows = new Map<string, any>();
        if (sales.length) {
          const { data, error } = await admin.from("customer_purchases").select("id,id_sale,tracking_number,delivery_status").eq("owner_user_id", owner).in("id_sale", sales);
          if (error) throw error;
          for (const r of data || []) if (!rows.has(r.id_sale) || !String(r.tracking_number || "").trim()) rows.set(r.id_sale, r);
        }

        const unref = list.filter((e) => !refs.has(String(e.summary.orderId)) && !(e.summary.connote && refs.has(String(e.summary.connote))));
        for (const e of list) if (!unref.includes(e)) await close(e, "saved");
        const status = new Map<string, PdStatus>();
        for (let i = 0; i < unref.length; i += 50) {
          const st = await pdStatuses(config, { orderIds: unref.slice(i, i + 50).map((e) => String(e.summary.orderId)) });
          if (!st) throw new Error("ParcelDaily checkout-status unavailable");
          for (const s of st) status.set(String(s.orderId), s);
        }

        const report: any[] = [];
        for (const e of unref) {
          const s = status.get(String(e.summary.orderId));
          if (!s) { out.unknown++; continue; } // not in ParcelDaily's answer — try again next run
          const row = rows.get(String(e.summary.idSale || "")) || null;
          const action = sweepAction({ referenced: false, row, status: s });
          const tag = { idSale: e.summary.idSale || "", orderId: e.summary.orderId, connote: s.consign_no || e.summary.connote || null, courier: e.summary.courier || "" };
          if (action === "attach") {
            if (!dry) {
              const upd: Record<string, unknown> = { tracking_number: String(s.consign_no), pd_order_id: e.summary.orderId };
              if (e.summary.price != null) upd.cost_postage = e.summary.price;
              const { error } = await admin.from("customer_purchases").update(upd).eq("id", row.id).or("tracking_number.is.null,tracking_number.eq.");
              if (error) throw error;
            }
            out.attached.push(tag);
            await close(e, "attached");
          } else if (action === "cancel") {
            const x = dry ? { ok: true, message: "dry" } : await pdCancel(config, String(e.summary.orderId), tag.connote);
            if (x.ok) {
              out.cancelled.push(tag);
              await close(e, "auto-cancelled", { cancelledAt: new Date().toISOString(), via: "sweep" });
            } else {
              report.push({ ...tag, reason: `${s.status}; ${x.message}`.slice(0, 120) });
              await close(e, "report", { error: x.message.slice(0, 200) });
            }
          } else {
            await close(e, action);
          }
        }
        if (report.length) {
          out.report.push(...report.map((r) => ({ owner: owner.slice(0, 8), ...r })));
          if (!dry) out.reportSent = (out.reportSent || 0) + ((await tellOwner(admin, owner, orphanReport(report))) ? 1 : 0);
        }
      } catch (e) {
        out.errors.push(`${owner.slice(0, 8)}: ${err(e)}`);
      }
    }
  } catch (e) {
    out.errors.push(err(e));
  }

  if (out.checked || out.errors.length) await admin.from("ops_automation_log").insert({ job: "pd-orphan-sweep", dry, summary: out });
  console.log("pd-orphan-sweep", JSON.stringify({ dry, checked: out.checked, closed: out.closed, attached: out.attached.length, cancelled: out.cancelled.length, report: out.report.length, errors: out.errors.length }));
  return json(out.errors.length ? 500 : 200, out);
});

async function tellOwner(admin: any, owner: string, message: string): Promise<boolean> {
  let phone = "";
  if (owner === AKHIRULNAIM) {
    const { data } = await admin.from("platform_secrets").select("value").eq("key", "ajwa_kaussar_automation").maybeSingle();
    phone = toMsisdn((data?.value as any)?.notify_phone);
  }
  if (!phone) {
    const { data } = await admin.from("profiles").select("whatsapp_number,whatsapp").eq("id", owner).maybeSingle();
    phone = toMsisdn(data?.whatsapp_number) || toMsisdn(data?.whatsapp);
  }
  if (!phone) return false;
  const { data: dev } = await admin.from("admin_device").select("instance").eq("active", true).limit(1).maybeSingle();
  if (!dev?.instance) return false;
  try {
    const r = await fetch(WA_SEND, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device_id: dev.instance, number: phone, message }) });
    const j = await r.json().catch(() => ({}));
    return r.ok && j?.status !== false;
  } catch {
    return false;
  }
}
