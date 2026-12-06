// staff-alerts: per-marketer WhatsApp alerts for problem AJWA + AL KAUSSAR orders (team akhirulnaim).
// Cron hourly 08:50-21:50 MYT; anything found at night waits for the 08:50 run (Susu Ajwa: no sends 22:00-08:00).
// Per marketer per run: one AJWA message + one AL KAUSSAR message (only if that product has new problems), each event once (ledger = this job's own ops_automation_log rows),
// 2x+ failures get one morning reminder a day. Recipients: platform_secrets.ajwa_kaussar_automation.staff_phones
// (idstaff -> owner-given 60… fallback); the number used is the marketer's own Profile "No. WhatsApp" when valid,
// so they change it themselves. Sends only when .staff_alerts_live is true. ?dry=1 = build the messages, send nothing.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { ajwaItems, kaussarItems, heldItems, changedItems, pospadaItems, pickNew, staffMessages, dupeOthers, staffPhone, phoneChanges, ownerPhoneMessage, type Item } from "./logic.ts";

const OWNER = "95f2d1be-6608-4456-a721-9c0b6807bc63";
const WA_SEND = "https://dev-muse-automaton-production.up.railway.app/api/send";
const COLS = "id_sale,name_customer,marketer_id_staff,phone_customer,tracking_number,total_sale,type_payment,seos,nota_staff,address_customer,postcode_customer,delivery_status,date_return,pospada_date,date_order,created_at,bundle_id";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const mytNow = () => new Date(Date.now() + 8 * 3600_000).toISOString();
const mytYmd = (iso: string) => new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
const err = (e: unknown) => String((e as any)?.message || e);
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

serve(async (req) => {
  const url = new URL(req.url);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const provided = req.headers.get("x-cron-secret") || "";
  const { data: secretRow } = await admin.from("platform_secrets").select("value").eq("key", "cron_secret").maybeSingle();
  const expected = (secretRow?.value as any)?.secret || "";
  if (!expected || provided !== expected) return json(401, { error: "unauthorized" });

  const { data: cfgRow } = await admin.from("platform_secrets").select("value").eq("key", "ajwa_kaussar_automation").maybeSingle();
  const conf: any = cfgRow?.value || {};
  const given: Record<string, string> = conf.staff_phones || {}; // who gets alerts (owner's list) + fallback number
  const phones: Record<string, string> = {};
  const names = new Map<string, string>();
  const now = mytNow(), today = now.slice(0, 10), hour = Number(now.slice(11, 13));
  const inWindow = hour >= 8 && hour < 22;
  const dry = url.searchParams.get("dry") === "1" || conf.staff_alerts_live !== true || !inWindow;
  const out: any = { dry, inWindow, items: 0, noPhone: {} as Record<string, number>, sent: [] as any[], errors: [] as string[] };

  try {
    // Number = the marketer's own Profile "No. WhatsApp" (they change it there), else the owner-given one.
    const ids = Object.keys(given);
    if (ids.length) {
      const { data: profs, error: pErr } = await admin.from("profiles").select("idstaff,full_name,username,whatsapp_number").in("idstaff", ids);
      if (pErr) throw pErr;
      const prof = new Map<string, any>((profs || []).map((p: any) => [String(p.idstaff), p] as [string, any]));
      for (const id of ids) {
        const p = prof.get(id);
        phones[id] = staffPhone(p?.whatsapp_number, given[id]);
        names.set(id, String(p?.full_name || p?.username || id).split(" ")[0]);
      }
    }
    const rowsAll = async (q: () => any) => {
      const rows: any[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await q().range(from, from + 999);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < 1000) break;
      }
      return rows;
    };
    const { data: bundles, error: bErr } = await admin.from("logistic_bundles").select("id,name").eq("owner_user_id", OWNER).or("name.ilike.%ajwa%,name.ilike.%kaussar%");
    if (bErr) throw bErr;
    const ajwa = (bundles || []).filter((b: any) => /ajwa/i.test(b.name)).map((b: any) => b.id);
    const kaussar = (bundles || []).filter((b: any) => /kaussar/i.test(b.name)).map((b: any) => b.id);
    const cp = () => admin.from("customer_purchases").select(COLS).eq("owner_user_id", OWNER);
    const items: Item[] = [];

    // 1. AJWA delivery problems straight from the orders (jnt-track-sync writes seos / Return).
    if (ajwa.length) {
      const since3 = new Date(Date.parse(`${today}T00:00:00Z`) - 3 * 864e5).toISOString().slice(0, 10);
      const ship = await rowsAll(() => cp().in("bundle_id", ajwa).in("delivery_status", ["Shipped", "Return"]).or(`delivery_status.eq.Shipped,date_return.gte.${since3}`).order("id_sale"));
      items.push(...ajwaItems(ship, today));
    }

    // 2. AJWA held (latest live run) + pack changed after key-in (live runs, last 48 h).
    const { data: aLogs } = await admin.from("ops_automation_log").select("created_at,summary").eq("job", "ajwa-keyin").eq("dry", false).gte("created_at", ago(48)).order("created_at", { ascending: false }).limit(20);
    const lastA = (aLogs || [])[0];
    const held = lastA && lastA.created_at >= ago(12) ? lastA.summary?.held || [] : [];
    const changed = (aLogs || []).flatMap((l: any) => l.summary?.changed || []);
    const sales = [...new Set([...held.map((h: any) => h.sale), ...changed.map((c: any) => c.sale), ...dupeOthers(held)].filter(Boolean))];
    const orders = new Map<string, any>();
    for (let i = 0; i < sales.length; i += 100) {
      const { data, error } = await cp().in("id_sale", sales.slice(i, i + 100));
      if (error) throw error;
      for (const r of data || []) orders.set(r.id_sale, r);
    }
    items.push(...heldItems(held, orders, orders), ...changedItems(changed, orders));

    // 3. AL KAUSSAR: current "Gagal hantar" (latest live sheet run) + rows that turned Return (live runs, 48 h).
    const { data: kLogs } = await admin.from("ops_automation_log").select("created_at,summary").eq("job", "kaussar-sheet-sync").eq("dry", false).eq("summary->>target", "live").gte("created_at", ago(48)).order("created_at", { ascending: false }).limit(20);
    const lastK = (kLogs || [])[0];
    const kFails = lastK && lastK.created_at >= ago(12) ? lastK.summary?.fails || [] : [];
    const kReturns = (kLogs || []).flatMap((l: any) => [
      ...(l.summary?.changes || []).filter((c: any) => c.to === "Return"),
      ...(l.summary?.appended || []).filter((a: any) => a.K === "Return"),
    ]);
    items.push(...kaussarItems(kFails, kReturns));

    // 4. Overdue pospada (both products).
    const both = [...ajwa, ...kaussar];
    if (both.length) {
      const pos = await rowsAll(() => cp().in("bundle_id", both).eq("delivery_status", "Pending").not("pospada_date", "is", null).lt("pospada_date", today).order("id_sale"));
      items.push(...pospadaItems(pos.map((r: any) => ({ ...r, src: ajwa.includes(r.bundle_id) ? "AJWA" : "AL KAUSSAR" })), today));
    }
    out.items = items.length;

    // 5. Ledger: keys this job already delivered (live, last 30 days) -> MYT day first sent.
    const sent = new Map<string, string>();
    const { data: led } = await admin.from("ops_automation_log").select("created_at,summary").eq("job", "staff-alerts").eq("dry", false).gte("created_at", ago(30 * 24)).order("created_at", { ascending: true }).limit(1000);
    for (const l of led || []) for (const s of l.summary?.sent || []) if (s.ok) for (const k of s.keys || []) if (!sent.has(k)) sent.set(k, mytYmd(l.created_at));

    // Owner hears about any alert-number change (Susu Ajwa guard). Baseline = numbers of the last live run;
    // if the owner message fails, keep the old number in the baseline so the next run tells them again.
    const prevPhones = [...(led || [])].reverse().find((l: any) => l.summary?.phones)?.summary?.phones;
    const changes = phoneChanges(prevPhones, phones);
    out.phones = { ...phones };
    if (changes.length) {
      out.phoneChanges = changes.map((c) => c.staff);
      const told = dry ? false : await sendWa(admin, String(conf.notify_phone || ""), ownerPhoneMessage(changes, names));
      out.ownerTold = told;
      if (!told) for (const c of changes) out.phones[c.staff] = c.from;
    }

    for (const x of items) if (!String(phones[x.staff] || "").trim() && !sent.has(x.key)) out.noPhone[x.staff || "-"] = (out.noPhone[x.staff || "-"] || 0) + 1;
    const per = pickNew(items, phones, sent, today, hour < 12);
    const when = `${now.slice(8, 10)}/${now.slice(5, 7)} ${now.slice(11, 16)}`;
    for (const [staff, list] of per) {
      for (const m of staffMessages(names.get(staff) || staff, list, when)) { // AJWA and AL KAUSSAR = separate messages
        const ok = dry ? false : await sendWa(admin, phones[staff], m.msg);
        out.sent.push({ staff, product: m.product, keys: m.items.map((x) => x.key), ok, ...(dry ? { msg: m.msg } : {}) });
      }
    }
  } catch (e) {
    out.errors.push(err(e));
  }

  await admin.from("ops_automation_log").insert({ job: "staff-alerts", dry, summary: out });
  console.log("staff-alerts", JSON.stringify({ dry, inWindow, items: out.items, staff: out.sent.length, ok: out.sent.filter((s) => s.ok).length, errors: out.errors.length }));
  return json(out.errors.length ? 500 : 200, out);
});

// PeningBot gateway (HTTP is always 200; success is body.status). PeningOrder's active admin_device.
async function sendWa(admin: any, phone: string, message: string): Promise<boolean> {
  if (!phone) return false;
  const { data } = await admin.from("admin_device").select("instance").eq("active", true).limit(1).maybeSingle();
  if (!data?.instance) return false;
  try {
    const r = await fetch(WA_SEND, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device_id: data.instance, number: phone, message }) });
    const j = await r.json().catch(() => ({}));
    return r.ok && j?.status !== false;
  } catch {
    return false;
  }
}
