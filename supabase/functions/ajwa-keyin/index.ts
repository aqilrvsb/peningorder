// deno-lint-ignore-file no-explicit-any
// ajwa-keyin — scheduled AJWA key-in to Bizapp (PROCESS_RUNBOOK Part A, automated 2026-12-06).
// Spec: docs/superpowers/specs/2026-12-06-ajwa-kaussar-automation-design.md
//
// Every run (pg_cron, every 5 h):
//   1. A5  — keyed orders without tracking: read HQ's J&T tracking from Bizapp and write it.
//   2. A2-4 — Pending AJWA orders (no tracking, not pospada, not keyed): check, then key into
//            Bizapp with the exact runbook combo + AWB note, then mark Shipped (A4).
//   3. Report — saved to ops_automation_log. Owner WhatsApp (2026-12-06): only the orders keyed into Bizapp
//      (report.ts keyedMessage). Decisions/errors (ajwaAlert) are logged and listed in the daily report.
// ?daily=1 (pg_cron 23:55 MYT): WhatsApps only the summary of today per brand (owner 07/12, report.ts buildSummary);
//      the full daily AJWA + AL KAUSSAR report (buildDaily) is still built from the DB and logged. No Bizapp login.
// Never keys anything it is unsure about: unknown mix/price, dupes, bad phone/address -> held.
// A save whose result is unclear keeps bizapp_order_id='LOCK:<run>' and is NEVER retried automatically.
//
// Auth: header x-cron-secret = platform_secrets.cron_secret. ?dry=1 = no saves, no DB writes.
// Live only when platform_secrets.ajwa_kaussar_automation.ajwa_live = true.
// ?verify=1 + body {since,offset,limit} compares our form with past Bizapp key-ins (read-only, masked).
// ?probe=1 + body {calls:[{api,body}]} shows what Bizapp's list calls answer: timings, counts, field names only.
// A run that cannot work at all (login refused, a list Bizapp will not give) is WhatsApped to the owner at once.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { parseMix, planCombo, tierOk, bzName, bzPhone, phoneKey, tidyAddress, makeGaz, saveForm, splitDupes, deadBizIds, poDupes, samePack, notaMix, a5Track, a5Patch, bzTime, bzProducts, rekeyOf, keyChange, bzOrderState, pendHit, oldShipped, bzCompare, bulkPrefixes, bulkMissing, bzCarry, OWN_AGENT, PID, P, dupeReleased, readBack } from "./logic.ts";
import { bz, bzLogin, sendWa } from "./bizapp.ts";
import type { Gaz, PoKeyed, RbDiff } from "./logic.ts";
import { ajwaSeos, fresh, remitBatches, buildDaily, keyedMessage, ajwaAlert, jntStale, stuckWhy, brandDay, buildSummary, actionItems, runFailAlert, type Action, type BrandDay, type DailyData } from "./report.ts";

const OWNER = "95f2d1be-6608-4456-a721-9c0b6807bc63";
// Orphan USERAJWA parcels already known (Susu Ajwa 07/12): ON-00002892's old wrong-COD parcel, Returned 24/11.
// More can go in platform_secrets ajwa_kaussar_automation.orphan_ignore.
const ORPHAN_IGNORE = ["632211665230"];
const MAX_MS = 120_000; // stop starting new checks after this (cron timeout 150 s)
const KEYIN_START_MS = 75_000; // a live save + lookup can take ~60 s: never start one later than this
const MAX_KEYIN = 20; // per run, safety cap
const BULK_END_MS = 112_000; // the bulk check (after the key-ins) reads Bizapp until here
const BULK_DAYS = 14; // ...for orders of this many days, plus every order still moving
const LABEL: Record<string, string> = {
  [P.A]: "(P.RAMADAN)(COMBO A)", [P.C]: "(P.RAMADAN)(COMBO C)", [P.D]: "(P.RAMADAN)(COMBO D)",
  [P.F]: "(P.RAMADAN)(COMBO F)", [P.K2]: "(AT-K2) SK AJWA TALBINAH 2 KOTAK", [P.K2C]: "(AT-K2-COCO)",
};
const SHORT: Record<string, string> = { [P.A]: "COMBO A", [P.C]: "COMBO C", [P.D]: "COMBO D", [P.F]: "COMBO F", [P.K2]: "AT-K2", [P.K2C]: "AT-K2-COCO" };
const COLS = "id,id_sale,name_customer,phone_customer,address_customer,postcode_customer,city_customer,state_customer," +
  "total_sale,type_payment,kurier,marketer_id_staff,bundle_id,date_order,date_processed,tracking_number,pd_order_id," +
  "waybill_url,seos,nota_staff,pospada_date,delivery_status,bizapp_order_id,bizapp_keyin,created_at";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mytNow = () => new Date(Date.now() + 8 * 3600_000).toISOString(); // YYYY-MM-DDTHH:MM
const todayYmd = () => mytNow().slice(0, 10);
const dmy = (iso: string) => { const s = new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString(); return `${s.slice(8, 10)}/${s.slice(5, 7)}`; };
const todayDmy = () => { const s = mytNow(); return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`; };
const err = (e: unknown) => String((e as any)?.message || e);

// Postcode -> town/state table for the address tidy (public dataset, ~2.9k rows; PostgREST pages of 1000).
async function loadGaz(admin: any): Promise<Gaz> {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from("my_postcodes").select("postcode,town,state").order("postcode").order("town").range(from, from + 999);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  if (rows.length < 2500) throw new Error(`my_postcodes hanya ${rows.length} baris — alamat tidak dikemas tanpa jadual poskod`);
  return makeGaz(rows);
}
// AWB note: the runbook mix note, then any delivery instruction moved out of the address (Susu Ajwa (d)).
const awbNote = (mixNote: string, instr: string) => [mixNote, instr].filter(Boolean).join(" - ");
// GANTI = a replacement for a parcel that went wrong (nota_staff "GANTI 63xxxxxxxxxx"). Owner decides (Susu Ajwa (e)).
// A difference found by the read-back, for the owner (product ids shown by their combo name).
const prodNames = (ids?: string) => String(ids || "").split(",").filter(Boolean).map((i) => SHORT[i] || i).join(" + ") || "tiada";
const rbText = (d: RbDiff) => d.field === "harga" ? `harga RM${d.got} (order RM${d.want})` : d.field === "jenis" ? `jenis ${d.got || "-"} (order ${d.want})`
  : d.field === "produk" ? `produk ${prodNames(d.got)} (order ${prodNames(d.want)})` : d.field === "nota" ? `nota AWB "${d.got}" (order "${d.want}")` : `${d.field} lain`;
const ganti = (nota: string) => { const m = /GANTI/i.test(nota) ? /\b(63\d{10})\b/.exec(nota) : null; return m ? m[1] : ""; };

serve(async (req) => {
  const startedAt = Date.now();
  const url = new URL(req.url);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const provided = req.headers.get("x-cron-secret") || "";
  const { data: secretRow } = await admin.from("platform_secrets").select("value").eq("key", "cron_secret").maybeSingle();
  const expected = (secretRow?.value as any)?.secret || "";
  if (!expected || provided !== expected) return json(401, { error: "unauthorized" });

  const { data: rows } = await admin.from("platform_secrets").select("key,value").in("key", ["bizapp_ajwa", "ajwa_kaussar_automation"]);
  const cfg: any = Object.fromEntries((rows || []).map((r: any) => [r.key, r.value]));
  const cred = cfg.bizapp_ajwa || {};
  const conf = cfg.ajwa_kaussar_automation || {};
  // Live only with ajwa_live AND a report number: an unclear save must reach the owner (final review #6).
  const dry = url.searchParams.get("dry") === "1" || conf.ajwa_live !== true || !String(conf.notify_phone || "").trim();
  const run = crypto.randomUUID().slice(0, 8);
  // Reprocess button (owner 07/12, via ajwa-cancel): ?only=<order id> keys in that one released order now —
  // no tracking checks, no report lists; same key-in path (LOCK, no dupe checks for a re-key, snapshot, Shipped).
  const onlyQ = url.searchParams.get("only") || "";
  const only = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(onlyQ) ? onlyQ : "";
  if (onlyQ && !only) return json(400, { error: "only: bukan id order" });

  const out = { run, dry, keyed: [] as any[], held: [] as any[], tracking: [] as any[], changed: [] as any[], locked: [] as any[], flags: [] as any[], pospada: [] as any[], errors: [] as string[],
    oldBz: [] as any[], bzCheck: null as any }; // Bizapp orders the owner cancelled / replaced (Cancel button, re-key): HQ status
  let report = "";
  let bundleIds: string[] = [];
  let stage = "persediaan"; // where a run-stopping error happened (owner alert)
  let fatal: { stage: string; why: string } | null = null;
  try {
    const { data: bundles, error: bErr } = await admin.from("logistic_bundles").select("id,name")
      .eq("owner_user_id", OWNER).ilike("name", "%ajwa%"); // every AJWA bundle (Susu Ajwa 3b), skip_courier or not
    if (bErr) throw bErr;
    const bname = new Map<string, string>((bundles || []).map((b: any) => [b.id, b.name]));
    bundleIds = [...bname.keys()];

    // Daily (pg_cron 23:55 MYT). Owner 07/12: WhatsApp ONLY the summary of today per brand (buildSummary).
    // The full report (Susu Ajwa cadence) is still built and kept in the log, not sent.
    if (url.searchParams.get("daily") === "1") {
      const dryD = url.searchParams.get("dry") === "1";
      try {
        const day = await runSummary(admin, bundleIds);
        let rep = "", shipped: string[] = [], fullErr = "", actions: Action[] | null = null;
        try {
          const full = await runDaily(admin, bname, bundleIds);
          ({ report: rep, shipped } = full);
          actions = actionItems(full.d); // owner 09/12: one "Perlu tindakan" line from the full report
        } catch (e) { fullErr = err(e); }
        const text = buildSummary(day.date, day.a, day.k, actions);
        // Send first, then log WITH the result, so the log proves the owner got it (audit 09/12).
        const sentD = dryD ? false : await sendWa(admin, conf.notify_phone, text);
        await admin.from("ops_automation_log").insert({ job: "ajwa-kaussar-daily", dry: dryD, summary: { sent: sentD, sent_text: text, day, actions, report: rep, shipped, ...(fullErr ? { full_error: fullErr } : {}) } });
        return json(200, { daily: true, dry: dryD, sent: sentD, report: text, full: rep, ...(fullErr ? { full_error: fullErr } : {}) });
      } catch (e) {
        // The owner no longer gets per-run error alerts, so a failed daily must not be silent. Logged under its own
        // job so the next daily's "since" still starts at the last good report and covers the missed day.
        const rep = `📋 *Laporan harian AJWA + AL KAUSSAR* gagal dibina\n❗ ${err(e)} — semak ajwa-keyin?daily=1`;
        const sentD = dryD ? false : await sendWa(admin, conf.notify_phone, rep);
        await admin.from("ops_automation_log").insert({ job: "ajwa-kaussar-daily-failed", dry: dryD, summary: { sent: sentD, report: rep } });
        return json(500, { daily: true, dry: dryD, sent: sentD, report: rep });
      }
    }

    // Login once per run (the token changes on every login).
    stage = "login";
    const { TOKEN, TOKEN2, doneBy, pendingList } = await bzLogin(cred);
    stage = "semak tracking";

    if (url.searchParams.get("probe") === "1") {
      const body = await req.json().catch(() => ({}));
      return json(200, await probe(body || {}, TOKEN, TOKEN2, startedAt));
    }

    if (url.searchParams.get("verify") === "1") {
      const body = await req.json().catch(() => ({}));
      return json(200, await verifyHistory(admin, body || {}, bname, bundleIds, doneBy, startedAt, await loadGaz(admin)));
    }

    // ---- A5: tracking for keyed orders --------------------------------------------------
    const { data: keyedRows, error: kErr } = only ? { data: [] as any[], error: null } : await admin.from("customer_purchases").select(COLS)
      .eq("owner_user_id", OWNER).in("bundle_id", bundleIds).in("delivery_status", ["Pending", "Shipped"])
      .or("bizapp_order_id.not.is.null,seos.ilike.Dah key in Bizapp*").limit(1000);
    if (kErr) throw kErr;
    // 29/12: Bizapp's own pending list, read once. An order still in it has no tracking yet, so it needs no lookup
    // (one lookup per waiting order took most of the run and left little time to key in). If the list cannot be
    // read here, every order is looked up as before; the key-in step below reads it again and stops if it fails.
    let pendEarly: any[] | null = null;
    if (!only && (keyedRows || []).some((r: any) => !String(r.tracking_number || "").trim())) {
      try { pendEarly = await pendingList(); } catch { pendEarly = null; }
    }
    const stillPending = new Set((pendEarly || []).map((x: any) => String(x.id)));
    for (const r of keyedRows || []) {
      if (String(r.tracking_number || "").trim()) continue;
      if (String(r.bizapp_order_id || "").startsWith("LOCK:")) continue; // reported, with its reason, by the lock list below
      const bizId = /^\d+$/.test(r.bizapp_order_id || "") ? r.bizapp_order_id : ((/Dah key in Bizapp #(\d+)/.exec(r.seos || "") || [])[1] || "");
      if (!bizId || Date.now() - startedAt > MAX_MS) continue;
      const k = r.bizapp_keyin || {};
      if (k.cancel?.done_at) continue; // HQ already cancelled this Bizapp order (CBS) — nothing to track
      if (stillPending.has(bizId)) { // HQ has not processed it yet
        if (k.cancel?.biz === bizId) out.oldBz.push({ ...brief(r), bizId, why: `Cancel #${bizId} dihantar ${dmy(k.cancel.at)} — HQ belum batalkan` });
        continue;
      }
      try {
        const hit = (await doneBy(bizId)).find((x) => String(x.id) === bizId);
        // CBS = HQ cancelled it (Susu Ajwa). Recorded once and reported for the owner's decision — never the
        // "bukan format J&T" flag. The order is NOT re-keyed by itself: the owner presses Reprocess for that.
        // bizapp_order_id keeps the id (an order keyed by hand had it only in seos, which is rewritten here).
        if (hit && /^cbs$/i.test(String(hit.trackingno || "").trim())) {
          const asked = k.cancel?.biz === bizId;
          if (!dry) {
            const { error } = await admin.from("customer_purchases").update({
              seos: `Bizapp #${bizId} dibatalkan HQ`, bizapp_order_id: bizId,
              bizapp_keyin: { ...k, cancel: { ...(asked ? k.cancel : { biz: bizId, by: "HQ" }), done_at: new Date().toISOString() } },
            }).eq("id", r.id).eq("owner_user_id", OWNER).or('tracking_number.is.null,tracking_number.eq.""');
            if (error) throw error;
          }
          out.oldBz.push({ ...brief(r), bizId, once: true, why: `Bizapp #${bizId} dibatalkan HQ${asked ? " (Cancel)" : " — TANPA diminta"}; order masih ${r.delivery_status}` +
            ` — tekan Reprocess untuk key in semula, atau batalkan order` });
          continue;
        }
        if (k.cancel?.biz === bizId && !String(hit?.trackingno || "").trim()) {
          out.oldBz.push({ ...brief(r), bizId, why: `Cancel #${bizId} dihantar ${dmy(k.cancel.at)} — HQ belum batalkan` });
        }
        // Only our own USERAJWA row, J&T 63xxxxxxxxxx, same phone (Susu Ajwa A5) — never a Ninja placeholder.
        const t5 = a5Track(hit, r.phone_customer);
        if (!t5) continue;
        if ("flag" in t5) { out.flags.push({ ...brief(r), bizId, why: t5.flag }); continue; }
        const trk = t5.trk;
        if (!dry) {
          const { error } = await admin.from("customer_purchases").update(a5Patch(trk, bizId, r.date_processed, todayYmd())).eq("id", r.id).eq("owner_user_id", OWNER)
            .in("delivery_status", ["Pending", "Shipped"]).or('tracking_number.is.null,tracking_number.eq.""');
          if (error) throw error;
        }
        out.tracking.push({ ...brief(r), bizId, trk });
      } catch (e) { out.errors.push(`A5 ${r.id_sale}: ${err(e)}`); }
    }

    // Re-keyed orders (Reprocess button): watch the OLD Bizapp order until HQ cancels it (CBS) —
    // Susu Ajwa rule B, listed in the daily report until then. If HQ ships it anyway, reported once (2 parcels).
    const { data: rekeyed, error: rkErr } = only ? { data: [] as any[], error: null } : await admin.from("customer_purchases").select(COLS)
      .eq("owner_user_id", OWNER).in("bundle_id", bundleIds).not("bizapp_keyin->>rekey_of", "is", null)
      .is("bizapp_keyin->>rekey_done", null).not("bizapp_order_id", "is", null).limit(200);
    if (rkErr) throw rkErr;
    for (const r of rekeyed || []) {
      const k = r.bizapp_keyin || {};
      const old = String(k.rekey_of || ""), now = String(r.bizapp_order_id || "");
      if (!/^\d+$/.test(old) || !/^\d+$/.test(now) || now === old || Date.now() - startedAt > MAX_MS) continue;
      try {
        const st = bzOrderState((await doneBy(old)).find((x) => String(x.id) === old), false, r.phone_customer);
        if (st.state === "cancelled" || st.state === "tracked") {
          if (!dry) {
            const { error } = await admin.from("customer_purchases").update({ bizapp_keyin: { ...k, rekey_done: st.state === "cancelled" ? "CBS" : `TRK:${st.trk}` } })
              .eq("id", r.id).eq("owner_user_id", OWNER);
            if (error) throw error;
          }
          if (st.state === "tracked") {
            out.oldBz.push({ ...brief(r), bizId: old, once: true, why: `Bizapp lama #${old} SUDAH DIPROSES HQ (tracking ${st.trk}) walaupun diganti #${now} — 2 parcel mungkin keluar, semak` });
            // Susu Ajwa 07/12 rule 4: two COD parcels to one customer cost a return — the one alert sent at once
            // (once: rekey_done is saved above, so the next run does not see it again).
            if (!dry) await sendWa(admin, conf.notify_phone, `⚠️ HQ tetap proses #${old} (trk ${st.trk}) walaupun BATAL — dua parcel ke pelanggan ${r.id_sale} ${brief(r).nama}, minta HQ/J&T tahan salah satu sebelum pickup`);
          }
        } else {
          out.oldBz.push({ ...brief(r), bizId: old, why: st.state === "other" ? `Bizapp lama #${old} (diganti #${now}): ${st.why}` : `Bizapp lama #${old} belum dibatalkan HQ (diganti #${now}) — minta HQ batalkan` });
        }
      } catch (e) { out.errors.push(`Ganti ${r.id_sale}: ${err(e)}`); }
    }

    // Mix/price/payment changed after the robot keyed it (top of the report) — reported once per change.
    // Not for an order the owner already cancelled in Bizapp (Cancel button): that change is the reason.
    for (const r of keyedRows || []) {
      const k = r.bizapp_keyin;
      if (!k || k.cancel) continue;
      const nowKey = keyChange(k, r);
      if (!nowKey || k.change_reported === nowKey) continue;
      const nowJenis = nowKey.split("|")[2];
      out.changed.push({ ...brief(r), bizId: r.bizapp_order_id, was: `${k.bundle_name || ""} RM${k.price}${k.jenis ? ` ${k.jenis}` : ""}`,
        now: `${bname.get(r.bundle_id) || ""} RM${r.total_sale} ${nowJenis}` });
      if (!dry) await admin.from("customer_purchases").update({ bizapp_keyin: { ...k, change_reported: nowKey } }).eq("id", r.id);
    }

    // ---- A2-A4: key in pending orders ----------------------------------------------------
    stage = "senarai order";
    let cq = admin.from("customer_purchases").select(COLS)
      .eq("owner_user_id", OWNER).in("bundle_id", bundleIds).eq("delivery_status", "Pending")
      .is("pospada_date", null).is("bizapp_order_id", null);
    if (only) cq = cq.eq("id", only);
    const { data: cands, error: cErr } = await cq.order("created_at", { ascending: true }).limit(200);
    if (cErr) throw cErr;
    const queue = (cands || []).filter((r: any) => !String(r.tracking_number || "").trim() && !/Dah key in Bizapp #/i.test(r.seos || ""));

    // Susu Ajwa 3c: customers already keyed from PeningOrder in the last 7 days (robot, AI or by hand,
    // incl. an unclear LOCK), plus every phone this run keys or attempts — a second order is held.
    // Only orders still alive count (Susu Ajwa (a)(ii): Cancel/Rejected/Return are ignored).
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const { data: keyedPo, error: pErr } = await admin.from("customer_purchases")
      .select("id_sale,phone_customer,date_processed,created_at,bizapp_keyin,bizapp_order_id,bundle_id,seos")
      .eq("owner_user_id", OWNER).in("bundle_id", bundleIds).in("delivery_status", ["Pending", "Shipped", "Success"]).gte("created_at", since)
      .or("bizapp_order_id.not.is.null,seos.ilike.Dah key in Bizapp*").limit(1000);
    if (pErr) throw pErr;
    const latest = (...xs: (string | null | undefined)[]) => xs.filter(Boolean).map((x) => new Date(x!).getTime()).filter((t) => !Number.isNaN(t)).reduce((a, b) => Math.max(a, b), 0);
    const poKeyed: PoKeyed[] = (keyedPo || []).map((k: any) => {
      const bMix = parseMix(bname.get(k.bundle_id) || "");
      const kMix = k.bizapp_keyin?.note ? notaMix(k.bizapp_keyin.note).mix : null;
      const products = Array.isArray(k.bizapp_keyin?.products) ? k.bizapp_keyin.products : ((bMix && planCombo(bMix)?.products) || []);
      return { phone: String(k.phone_customer || ""), sale: k.id_sale, bundle: bname.get(k.bundle_id) || "",
        bizId: /^\d+$/.test(k.bizapp_order_id || "") ? k.bizapp_order_id : ((/Dah key in Bizapp #(\d+)/.exec(k.seos || "") || [])[1] || String(k.bizapp_order_id || "")),
        pack: { products, mix: kMix || bMix }, cbs: !!k.bizapp_keyin?.cancel?.done_at,
        at: new Date(latest(k.created_at, k.bizapp_keyin?.keyed_at, k.date_processed ? `${k.date_processed}T23:59:59+08:00` : null)).toISOString() };
    });
    const ourNew = new Set<string>(); // Bizapp ids this run created: not "already pending" for this run's next order (Susu Ajwa (a)(iii))
    let stopLive = ""; // set after an unclear save: Bizapp is misbehaving, no more live saves this run (final review #3)

    // Address tidy needs the postcode table; without it nothing is keyed this run (A5 above still ran).
    stage = "jadual poskod";
    const gaz = await loadGaz(admin);
    stage = "senarai pending Bizapp";
    let pend = pendEarly || await pendingList();
    stage = "key-in";
    const info = new Map<string, { agent: number; weight: number; ok: boolean; name: string }>();
    const productInfo = async (id: string) => {
      if (!info.has(id)) {
        const x = (await bz("TRACK_GET_PRODUCT_INFO", { DOMAIN: "", pid: PID, productid: id, TOKEN }))?.[0] || {};
        const ok = x.STATUS === "1" && String(x.productname || "").startsWith(LABEL[id]) && Number(x.agentprice) > 0 && Number(x.weight) > 0;
        info.set(id, { agent: Number(x.agentprice), weight: Number(x.weight), ok, name: String(x.productname || "") });
      }
      return info.get(id)!;
    };

    let keyedCount = 0;
    for (const r of queue) {
      const b = brief(r);
      // Owner 2026-12-07: a released order (Reprocess button in Logistic) is keyed in again as a NEW Bizapp
      // order: no GANTI hold, and the duplicate checks skip only its OLD Bizapp order (Susu Ajwa rule 2).
      const rk = rekeyOf(r);
      // A returned order sent again (Logistic > Return > Reprocess): its old order shipped and came back — expected.
      const rkReturn = !!rk && r.bizapp_keyin?.rekey_why === "return";
      const okDupe = dupeReleased(r.bizapp_keyin); // the owner released this possible duplicate (customer wants it)
      const hold = (why: string, extra: any = {}) => out.held.push({ ...b, why: rk ? `Key in semula (ganti #${rk}): ${why}` : why, ...extra });
      const late = Date.now() - startedAt > (dry ? MAX_MS : KEYIN_START_MS);
      if (late || keyedCount >= MAX_KEYIN) { hold("Ditangguh ke run seterusnya (had masa/bilangan)"); continue; }
      const bundle = bname.get(r.bundle_id) || "";
      const mix = parseMix(bundle);
      if (!mix) { hold(`Bundle tidak dikenali: "${bundle}"`); continue; }
      const plan = planCombo(mix);
      if (!plan) { hold(`Mix luar jadual: ${mix.susu} susu ${mix.coco} coco`); continue; }
      const price = Number(r.total_sale);
      if (!tierOk(mix, price)) { hold(`Harga luar jadual: RM${price} untuk ${mix.susu + mix.coco} kotak`); continue; }
      // Owner's rule (Susu Ajwa 3a): follow PeningOrder 100% — key the bundle, nota_staff never holds; it is
      // only shown in the report so the owner sees it.
      const nota = String(r.nota_staff || "").trim();
      const notaFlag = () => { if (nota) out.flags.push({ ...b, why: `Nota staff: "${nota.slice(0, 100)}" — di-key ikut bundle` }); };
      if (/PICKUP/i.test(r.kurier || "")) { hold("Self Pickup — AJWA dihantar HQ, semak"); continue; }
      if (r.pd_order_id || r.waybill_url) { hold("Ada booking ParcelDaily/waybill — tersilap book?"); continue; }
      const hp = bzPhone(r.phone_customer);
      if (!hp) { hold(`No telefon tidak sah: ${r.phone_customer || "-"}`); continue; }
      const gt = ganti(nota);
      if (gt && !rk) { hold(`Order GANTI ${gt} — keputusan owner (cadangan nota AWB "GANTI ${gt} - DAH BAYAR")`); continue; }
      const tidy = tidyAddress(r, gaz);
      const address = tidy.address;
      if (!tidy.postcode) { hold("Alamat tiada poskod sah (dalam alamat & kolum poskod) — semak"); continue; }
      const mine = { products: plan.products, mix, address };
      const po = poDupes(hp, poKeyed, mine, new Date(), rk);
      if (po.hold && okDupe) out.flags.push({ ...b, why: `Dilepaskan owner walaupun no telefon sama dengan ${po.hold.sale}` });
      if (po.hold && !okDupe) {
        const h = po.hold;
        hold(`No telefon sama dengan ${h.sale}${h.bizId ? ` #${h.bizId}` : ""} (${h.bundle}) dalam 7 hari — ${h.thisRun && !samePack(mine, h.pack) ? "pek lain, alamat sama" : "pek sama"}: mungkin order berganda`);
        continue;
      }
      if (stopLive && !dry) { hold(`Ditangguh — ${stopLive}`); continue; }
      const name = bzName(r.name_customer);
      if (name.length < 2) { hold("Nama pelanggan kosong"); continue; }
      const cod = String(r.type_payment || "").toUpperCase() !== "CASH";
      const key = phoneKey(hp);
      const note = awbNote(plan.note, tidy.note);
      // Shown with the key-in: repeat customers (another pack), the state the postcode corrected.
      const info2: string[] = po.repeat.map((k) => `pelanggan ulang: ${k.sale} ${dmy(k.at)} ${k.bundle}${k.bizId ? ` #${k.bizId}` : ""}`);
      if (tidy.stateFix) info2.push(`negeri dibetulkan ikut poskod: ${tidy.stateFix.from} → ${tidy.stateFix.to}`);

      let claimed = false;
      try {
        // Susu Ajwa 07/12 rule 2: a Reprocess skips only its OLD Bizapp order (still pending with the BATAL note, or
        // CBS); any other pending/done order for the customer still holds. CBS rows never count (rule 6).
        const inPend = pendHit(pend, key, name, rk ? new Set([...ourNew, rk]) : ourNew);
        if (inPend) { hold(`Sudah ada dalam pending Bizapp #${inPend.id} (${inPend.customername})`); continue; }
        if (rk && !rkReturn) {
          const oldTrk = oldShipped(await doneBy(rk), rk);
          if (oldTrk) { hold(`Bizapp lama #${rk} SUDAH DIPROSES HQ (tracking ${oldTrk}) — order baru TIDAK di-key in (elak 2 parcel); tekan Cancel untuk tulis tracking itu`); continue; }
        }
        const doneList = await doneBy(key);
        let dd = splitDupes(doneList, hp, mine, new Date(), rk);
        if (dd.same.length) {
          // Owner 23/12 "100% follow order PeningOrder": our own Bizapp order whose PeningOrder order is Return /
          // Cancelled / Rejected is not a duplicate. Unreadable -> keep holding (never guess).
          const { data: linked, error: dErr } = await admin.from("customer_purchases").select("bizapp_order_id,delivery_status")
            .eq("owner_user_id", OWNER).in("bizapp_order_id", dd.same.map((o) => String(o.id)));
          if (!dErr) {
            const dead = deadBizIds(linked || []);
            if (dead.size) dd = splitDupes(doneList, hp, mine, new Date(), rk, dead);
          }
        }
        if (dd.same.length && okDupe) out.flags.push({ ...b, why: `Dilepaskan owner walaupun pek sama: ${dd.same[0].createdbypenggunaid} #${dd.same[0].id}` });
        if (dd.same.length && !okDupe) {
          const h = dd.same[0];
          hold(`Dupe (pek sama): ${h.createdbypenggunaid} ${String(h.transactiondate).slice(0, 10)} ${h.productname} #${h.id}`);
          continue;
        }
        info2.push(...dd.other.map((h) => `pelanggan ulang: ${h.createdbypenggunaid} ${String(h.transactiondate).slice(0, 10)} ${h.productname} #${h.id}`));
        const infos = await Promise.all(plan.products.map(productInfo));
        if (infos.some((i) => !i.ok)) { hold(`Produk Bizapp berubah (${infos.map((i) => i.name || "?").join(" + ")}) — semak id combo`); continue; }
        const agent = infos.reduce((s, i) => s + i.agent, 0);
        const weight = infos.reduce((s, i) => s + i.weight, 0);
        const combo = plan.products.map((p) => SHORT[p]).join(" + ") + (note ? ` + nota "${note}"` : "");
        const line = { ...b, combo, mix: `${mix.susu} susu ${mix.coco} coco`, jenis: cod ? "CODK" : "POS", price, address, ...(rk ? { rekeyOf: rk } : {}) };
        if (islandPostcode(address)) out.flags.push({ ...b, why: "Alamat pulau (Pangkor 32300) — pastikan HQ boleh hantar" });
        const infoFlags = () => { for (const w of info2) out.flags.push({ ...b, why: w }); };

        const mark = (bizId: string) => poKeyed.push({ phone: hp, sale: r.id_sale, at: new Date().toISOString(), pack: { products: plan.products, mix }, bizId, bundle, address, thisRun: true });
        if (dry) { out.keyed.push({ ...line, bizId: "(ujian)" }); keyedCount++; mark(""); notaFlag(); infoFlags(); continue; }

        // Lock first: a second run (or a crash) can never key this order again. The claim re-checks the
        // whole selection and the fields keyed (final review #2): an order edited since it was read — made a
        // pospada booking, given tracking, another bundle/price/payment/phone — is not keyed this run.
        const { data: lk, error: lErr } = await admin.from("customer_purchases").update({ bizapp_order_id: `LOCK:${run}` })
          .eq("id", r.id).eq("owner_user_id", OWNER).eq("delivery_status", "Pending").is("bizapp_order_id", null)
          .is("pospada_date", null).or('tracking_number.is.null,tracking_number.eq.""')
          .eq("bundle_id", r.bundle_id).eq("total_sale", r.total_sale).eq("type_payment", r.type_payment).eq("phone_customer", r.phone_customer)
          .select("id");
        if (lErr) throw lErr;
        if (!lk?.length) { hold("Order berubah semasa run (pospada/tracking/bundle/harga/telefon/status) — tidak di-key in, run seterusnya semak semula"); continue; }
        mark(""); claimed = true;

        // A reprocess is keyed in like any order — no re-key note for HQ or on the AWB (owner 07/12).
        const form = saveForm({ name, address, hpno: hp, products: plan.products, note, price, cod, agent, weight,
          date: todayDmy(), token: TOKEN, rand: String(Math.random()) });
        const before = new Set(pend.map((x) => String(x.id)));
        let saveResp: any = null;
        try { saveResp = await bz("TRACK_SAVE_ORDER_MULTIPLE_NEW", form, 45_000); } catch (e) { saveResp = { __error: err(e) }; }
        keyedCount++;

        // Find the new order: our pending list by phone + name (exact), else today's done list.
        let bizId = "";
        let stored: any = null; // the new order as Bizapp lists it (read-back)
        for (let t = 0; t < 3 && !bizId; t++) {
          await sleep(t === 0 ? 2500 : 5000);
          pend = await pendingList();
          const mine = pend.filter((x) => !before.has(String(x.id)) && String(x.id) !== rk && String(x.hpno || "").replace(/\D/g, "").endsWith(key) && bzName(x.customername) === name);
          if (mine.length === 1) { bizId = String(mine[0].id); stored = mine[0]; }
          if (!bizId) {
            const today = todayDmy();
            const done = (await doneBy(key)).filter((x) => x.createdbypenggunaid === OWN_AGENT && String(x.transactiondate).startsWith(today) &&
              bzProducts(x).sort().join(",") === [...plan.products].sort().join(",") && !before.has(String(x.id)) && String(x.id) !== rk);
            if (done.length === 1) { bizId = String(done[0].id); stored = done[0]; }
          }
        }
        if (!bizId) {
          out.locked.push({ ...b, why: `Simpan tidak pasti — tidak jumpa dalam Bizapp. Semak Bizapp ikut no telefon SEBELUM key in manual. Respons: ${JSON.stringify(saveResp).slice(0, 160)}` });
          stopLive = `key-in ${r.id_sale} tidak pasti, semak Bizapp dulu`;
          continue; // LOCK stays: never retried automatically
        }
        ourNew.add(bizId);
        // Susu Ajwa 29/12: read back what Bizapp stored and keep it with the key-in; a difference goes to the owner
        // with this run's key-in message. Nothing is changed in Bizapp.
        const rb = stored ? readBack(stored, { name, hpno: hp, address, products: plan.products, note, price, jenis: cod ? "CODK" : "POS" }) : null;
        const rbWhy = rb && !rb.ok ? rb.diff.map(rbText).join(", ") : "";
        const mk = poKeyed.find((k) => k.thisRun && k.sale === r.id_sale);
        if (mk) mk.bizId = bizId;
        const snapshot = { bundle_id: r.bundle_id, bundle_name: bundle, products: plan.products, note, price, jenis: cod ? "CODK" : "POS", keyed_at: new Date().toISOString(), run, ...(rk ? { rekey_of: rk } : {}), ...(okDupe ? { dupe_ok: true } : {}), ...(rb ? { readback: rb } : {}),
          ...(rk && r.bizapp_keyin?.cancel ? { old_cancel: r.bizapp_keyin.cancel } : {}),
          // A Return sent again: nothing to watch on the old order (rekey_done), the return kept for the record.
          ...(rkReturn ? { rekey_why: "return", return_trk: r.bizapp_keyin.return_trk, return_date: r.bizapp_keyin.return_date, rekey_done: "RETURN" } : {}) };
        const { error: uErr } = await admin.from("customer_purchases").update({
          bizapp_order_id: bizId, bizapp_keyin: snapshot, delivery_status: "Shipped", date_processed: todayYmd(),
          seos: `Dah key in Bizapp #${bizId} - tunggu tracking HQ`,
        }).eq("id", r.id).eq("bizapp_order_id", `LOCK:${run}`);
        if (uErr) {
          out.locked.push({ ...b, why: `SUDAH di-key in Bizapp #${bizId} tapi DB gagal dikemas kini (${err(uErr)}) — JANGAN key in semula; tulis #${bizId} dalam order ini` });
          stopLive = `DB gagal selepas key-in ${r.id_sale}`;
          continue;
        }
        out.keyed.push({ ...line, bizId, ...(rbWhy ? { check: rbWhy } : {}) });
        if (rbWhy) out.flags.push({ ...b, bizId, why: `Bizapp #${bizId} menyimpan lain daripada order: ${rbWhy} — semak di Bizapp` });
        notaFlag(); infoFlags();
      } catch (e) {
        out.errors.push(`${r.id_sale}: ${err(e)}`);
        if (claimed) { out.locked.push({ ...b, why: `Ralat selepas dikunci: ${err(e)} — semak Bizapp ikut no telefon SEBELUM key in manual` }); stopLive = `ralat semasa key-in ${r.id_sale}`; }
      }
    }

    // Pospada bookings whose date has come (runbook: list them; Process turns them into a normal order).
    const { data: due } = only ? { data: [] as any[] } : await admin.from("customer_purchases").select("id_sale,pospada_date,tracking_number")
      .eq("owner_user_id", OWNER).in("bundle_id", bundleIds).eq("delivery_status", "Pending")
      .not("pospada_date", "is", null).lte("pospada_date", todayYmd()).order("pospada_date").limit(50);
    out.pospada = (due || []).filter((d: any) => !String(d.tracking_number || "").trim()).map((d: any) => ({ sale: d.id_sale, date: d.pospada_date }));

    // Older unclear saves stay listed until the owner resolves them.
    const { data: locks } = only ? { data: [] as any[] } : await admin.from("customer_purchases").select("id_sale,name_customer,marketer_id_staff,bizapp_order_id")
      .eq("owner_user_id", OWNER).like("bizapp_order_id", "LOCK:%").limit(50);
    for (const l of locks || []) if (!out.locked.some((x: any) => x.sale === l.id_sale)) out.locked.push({ ...brief(l), why: `Mungkin SUDAH di-key in (${l.bizapp_order_id}) — semak Bizapp ikut no telefon SEBELUM key in manual` });

    // Susu Ajwa 07/12 #5/#6/#12: the Bizapp done list against every AJWA order — AWB changed / CBS after the tracking
    // was written, and USERAJWA parcels no live order carries. Flag only (the daily report reads the latest bzCheck);
    // nothing is written. 29/12: after the key-ins (they come first), read by 6-digit J&T prefix for as long as the
    // run has time; what was not read is carried over from the last run (logic.ts bulkPrefixes / bzCarry).
    if (!only) {
      stage = "semak pukal";
      try {
        const po: any[] = [];
        for (let from = 0; ; from += 1000) {
          const { data, error } = await admin.from("customer_purchases")
            .select("id_sale,name_customer,marketer_id_staff,delivery_status,tracking_number,bizapp_order_id,seos,bizapp_keyin,date_order")
            .eq("owner_user_id", OWNER).in("bundle_id", bundleIds).order("id_sale").range(from, from + 999);
          if (error) throw error;
          po.push(...(data || []));
          if (!data || data.length < 1000) break;
        }
        const orders = po.map((r) => ({ ...brief(r), status: String(r.delivery_status || ""), trk: String(r.tracking_number || "").trim(),
          bizId: /^\d+$/.test(r.bizapp_order_id || "") ? r.bizapp_order_id : ((/Dah key in Bizapp #(\d+)/.exec(r.seos || "") || [])[1] || ""),
          returnTrk: String(r.bizapp_keyin?.return_trk || "").trim() }));
        const { data: prevRun } = await admin.from("ops_automation_log").select("summary").eq("job", "ajwa-keyin").eq("dry", false)
          .not("summary->>bzCheck", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
        const prev = prevRun?.summary?.bzCheck || null;
        const since = new Date(Date.now() + 8 * 3600_000 - BULK_DAYS * 864e5).toISOString().slice(0, 10);
        const { list, known } = bulkPrefixes(po.map((r, i) => ({ status: orders[i].status, trk: orders[i].trk, date: String(r.date_order || "") })),
          (prev?.orphans || []).map((x: any) => String(x?.trk || "")), Array.isArray(prev?.prefixes) ? prev.prefixes.map(String) : [], since);
        const inPo = new Set(known);
        const end = startedAt + BULK_END_MS;
        const byId = new Map<string, any>();
        const read: string[] = [], failed: string[] = [], skipped: string[] = [];
        let bad = 0; // two failed reads in a row: Bizapp is not answering, stop for this run
        for (const pfx of list) {
          const left = end - Date.now();
          if (left < 6_000 || bad >= 2) { skipped.push(pfx); continue; }
          try {
            const rows = await doneBy(pfx, Math.min(30_000, left));
            // An empty list for a range PeningOrder has parcels in is a failed read, never "no parcels" (Susu Ajwa 29/12).
            if (!rows.length && inPo.has(pfx)) { failed.push(pfx); bad++; continue; }
            for (const x of rows) byId.set(String(x.id), x);
            read.push(pfx); bad = 0;
          } catch { failed.push(pfx); bad++; }
        }
        let looked = 0;
        for (const id of bulkMissing(orders, read, new Set(byId.keys()), 8)) {
          const left = end - Date.now();
          if (left < 6_000 || bad >= 2) break;
          try {
            const hit = (await doneBy(id, Math.min(30_000, left))).find((x) => String(x.id) === id);
            if (hit) byId.set(id, hit);
            looked++;
          } catch { bad++; }
        }
        const ignore = [...ORPHAN_IGNORE, ...(Array.isArray(conf.orphan_ignore) ? conf.orphan_ignore.map(String) : [])];
        const rows = [...byId.values()];
        out.bzCheck = { ...bzCarry(prev, bzCompare(rows, orders, ignore, Date.now()), read, new Set(byId.keys()), orders), rows: rows.length, prefixes: read, skipped, failed, looked };
        if (failed.length) out.errors.push(`Semak Bizapp pukal: ${failed.length} julat tracking gagal dibaca (${failed.slice(0, 4).join(", ")})`);
      } catch (e) { out.errors.push(`Semak Bizapp pukal: ${err(e)}`); }
    }

  } catch (e) {
    out.errors.push(err(e));
    fatal = { stage, why: err(e) };
  }

  // Owner 29/12: a run that could not work is WhatsApped at once, with the orders waiting and how many runs in
  // a row have failed. Not for a test run or the Reprocess button (its caller shows the error).
  let fatalSent: boolean | null = null;
  if (fatal && !dry && !only) {
    try {
      let waiting: number | null = null;
      if (bundleIds.length) {
        const { count, error } = await admin.from("customer_purchases").select("id", { count: "exact", head: true })
          .eq("owner_user_id", OWNER).in("bundle_id", bundleIds).eq("delivery_status", "Pending").is("pospada_date", null).is("bizapp_order_id", null)
          .or('tracking_number.is.null,tracking_number.eq.""');
        if (!error) waiting = count || 0;
      }
      const { data: prevRuns } = await admin.from("ops_automation_log").select("summary").eq("job", "ajwa-keyin").eq("dry", false)
        .order("created_at", { ascending: false }).limit(20);
      let streak = 1;
      for (const pr of prevRuns || []) { if (pr.summary?.fatal) streak++; else break; }
      const tf = mytNow();
      fatalSent = await sendWa(admin, conf.notify_phone, runFailAlert({ at: `${tf.slice(8, 10)}/${tf.slice(5, 7)} ${tf.slice(11, 16)}`, stage: fatal.stage, why: fatal.why, waiting, streak }));
    } catch (e) { fatalSent = false; out.errors.push(`amaran owner: ${err(e)}`); }
  }

  // Owner's WhatsApp per run (2026-12-06): ONLY the orders keyed into Bizapp. The decision/error alert is
  // built for the log but not sent (owner: "buang Mesej Perlu keputusan"); holds/locks/changes are in the
  // 23:20 daily report, problem parcels go to the marketers (staff-alerts).
  const news = await runNews(admin, out).catch((e) => { out.errors.push(`berita: ${err(e)}`); return { held: out.held, flags: out.flags, locked: out.locked }; });
  const names = Object.fromEntries(await staffNames(admin, [...out.keyed, ...out.changed, ...news.held, ...news.locked, ...news.flags].map((x: any) => x.staff)));
  const t = mytNow();
  const keyedMsg = dry ? null : keyedMessage(out.keyed, names);
  const alert = ajwaAlert({ at: `${t.slice(8, 10)}/${t.slice(5, 7)} ${t.slice(11, 16)}`, dry, changed: out.changed, locked: news.locked, held: news.held, flags: news.flags, errors: out.errors }, names);
  report = [keyedMsg, alert].filter(Boolean).join("\n\n");
  const summary = { ...out, ms: Date.now() - startedAt, ...(fatal ? { fatal, fatal_sent: fatalSent } : {}) };
  // Send first, then log WITH the result (audit 09/12: the log must show whether the owner got it).
  const sent = keyedMsg ? await sendWa(admin, conf.notify_phone, keyedMsg) : false;
  await admin.from("ops_automation_log").insert({ job: only ? "ajwa-keyin-reprocess" : "ajwa-keyin", dry, summary: { ...summary, report, sent, ...(keyedMsg && !sent ? { wa_failed: true } : {}), news: { held: news.held.length, flags: news.flags.length, locked: news.locked.length } } });
  console.log("ajwa-keyin", JSON.stringify({ run, dry, keyed: out.keyed.length, held: out.held.length, tracking: out.tracking.length, errors: out.errors.length }));
  return json(out.errors.length && !out.keyed.length && !out.tracking.length ? 500 : 200, { ...summary, report, sent });
});

function brief(r: any) {
  return { sale: r.id_sale, nama: String(r.name_customer || "").trim(), staff: r.marketer_id_staff || "" };
}
const islandPostcode = (a: string) => /\b32300\b/.test(a);

async function staffNames(admin: any, ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return new Map();
  const { data } = await admin.from("profiles").select("idstaff,full_name,username").in("idstaff", uniq);
  return new Map((data || []).map((p: any) => [p.idstaff, String(p.full_name || p.username || p.idstaff).split(" ")[0]]));
}

type News = { held: any[]; flags: any[]; locked: any[] };
const rtsWhy = (nota: string) => ((/RTS \d\d\/\d\d: ([^|]*)$/.exec(String(nota || "")) || [])[1] || "Returned to Sender").trim();
const who4 = (r: any) => ({ ...brief(r), phone: String(r.phone_customer || ""), trk: String(r.tracking_number || "").trim(),
  cod: String(r.type_payment || "").toUpperCase() === "CASH" ? 0 : Number(r.total_sale) || 0 });

// Owner decisions not reported yet: holds/flags/locks that the previous run of the same kind (live vs
// test) did not already list. Old ones stay in the 23:20 daily report until resolved.
async function runNews(admin: any, o: any): Promise<News> {
  const { data: prev } = await admin.from("ops_automation_log").select("created_at,summary").eq("job", "ajwa-keyin").eq("dry", o.dry)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  const p = prev?.summary || {};
  return { held: fresh(p.held, o.held), flags: fresh(p.flags, o.flags), locked: fresh(p.locked, o.locked) };
}

// ---- Daily summary of today (owner 07/12): the only daily WhatsApp ----------------------------------
// Today = Malaysia date. Rows: dated today, or status changed / problem flagged today (report.ts brandDay).
// AJWA "Key In Order" = keyed into Bizapp today; KAUSSAR "Key In Sheet" = rows the live sheet sync added today.
async function runSummary(admin: any, ajwaIds: string[]): Promise<{ date: string; a: BrandDay; k: BrandDay }> {
  const today = todayYmd();
  const start = new Date(`${today}T00:00:00+08:00`);
  const startIso = start.toISOString();
  const { data: kb, error: kbErr } = await admin.from("logistic_bundles").select("id").eq("owner_user_id", OWNER).ilike("name", "%kaussar%");
  if (kbErr) throw kbErr;
  const kIds = (kb || []).map((b: any) => b.id);
  const rows = async (ids: string[]) => {
    const out: any[] = [];
    if (!ids.length) return out;
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from("customer_purchases")
        .select("date_order,total_sale,delivery_status,pospada_date,status_changed_at,problem_at")
        .eq("owner_user_id", OWNER).in("bundle_id", ids)
        .or(`date_order.eq.${today},status_changed_at.gte."${startIso}",problem_at.gte."${startIso}"`)
        .order("id").range(from, from + 999);
      if (error) throw error;
      out.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return out;
  };
  let aKey = 0;
  if (ajwaIds.length) {
    const { count, error } = await admin.from("customer_purchases").select("id", { count: "exact", head: true })
      .eq("owner_user_id", OWNER).in("bundle_id", ajwaIds).gte("bizapp_keyin->>keyed_at", startIso);
    if (error) throw error;
    aKey = count || 0;
  }
  const { data: kLogs, error: klErr } = await admin.from("ops_automation_log").select("summary").eq("job", "kaussar-sheet-sync").eq("dry", false)
    .eq("summary->>target", "live").gte("created_at", startIso).limit(50);
  if (klErr) throw klErr;
  const kKey = (kLogs || []).reduce((s: number, l: any) => s + (Array.isArray(l.summary?.appended) ? l.summary.appended.length : 0), 0);
  return {
    date: `${today.slice(8, 10)}/${today.slice(5, 7)}`,
    a: { ...brandDay(await rows(ajwaIds), today, start.getTime()), keyIn: aKey },
    k: { ...brandDay(await rows(kIds), today, start.getTime()), keyIn: kKey },
  };
}

// ---- Full daily report (logged only since 07/12; built after the last run of the day) ---------------
// customer_purchases has no delivered timestamp (and updated_at is not maintained), so each daily report
// saves the AJWA sales that were Shipped; the next one lists those now Success. Returns use date_return.
async function runDaily(admin: any, bname: Map<string, string>, bundleIds: string[]): Promise<{ report: string; shipped: string[]; d: DailyData }> {
  const { data: last } = await admin.from("ops_automation_log").select("created_at,summary").eq("job", "ajwa-kaussar-daily").eq("dry", false)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  const since = last?.created_at || new Date(Date.now() - 24 * 3600_000).toISOString();
  const myt = (iso: string) => { const s = new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString(); return `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)}`; };
  const today = todayYmd();
  const rowsAll = async (q: () => any) => {
    const out: any[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await q().range(from, from + 999);
      if (error) throw error;
      out.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return out;
  };
  const C = COLS + ",problem_at,updated_at,jnt_ok_at,jnt_try_at,jnt_last_ev_at,jnt_final";
  const base = () => admin.from("customer_purchases").select(C).eq("owner_user_id", OWNER).in("bundle_id", bundleIds);
  const shipped = bundleIds.length ? await rowsAll(() => base().eq("delivery_status", "Shipped").order("id_sale")) : [];
  const sinceYmd = new Date(new Date(since).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
  const prevShipped: string[] = Array.isArray(last?.summary?.shipped) ? last.summary.shipped : [];
  const returned = bundleIds.length ? await rowsAll(() => base().eq("delivery_status", "Return").gte("date_return", sinceYmd).order("id_sale")) : [];
  const succ: any[] = [];
  if (bundleIds.length && prevShipped.length) {
    for (let i = 0; i < prevShipped.length; i += 200) succ.push(...await rowsAll(() => base().eq("delivery_status", "Success").in("id_sale", prevShipped.slice(i, i + 200)).order("id_sale")));
  } else if (bundleIds.length) {
    // first daily report: COD deliveries carry date_payment = delivery date
    succ.push(...await rowsAll(() => base().eq("delivery_status", "Success").gte("date_payment", sinceYmd).order("id_sale")));
  }
  const ended = [...succ, ...returned];
  const pos = bundleIds.length ? await rowsAll(() => base().eq("delivery_status", "Pending").not("pospada_date", "is", null).order("pospada_date")) : [];
  const keyedRows = bundleIds.length ? await rowsAll(() => base().gte("bizapp_keyin->>keyed_at", since).order("id_sale")) : [];
  const bizOf = (r: any) => (/^\d+$/.test(r.bizapp_order_id || "") ? r.bizapp_order_id : ((/Dah key in Bizapp #(\d+)/.exec(r.seos || "") || [])[1] || ""));

  const d: DailyData = { title: myt(new Date().toISOString()), since: myt(since), names: {}, holds: [], locked: [], changed: [], call: [], keyed: [], tracking: [],
    success: [], returns: [], transit: [], hq: [], pospada: [], k: null };
  for (const r of shipped) {
    const w = { ...who4(r), bizId: bizOf(r) };
    if (!w.trk) {
      const at = r.bizapp_keyin?.keyed_at || (r.date_processed ? `${r.date_processed}T12:00:00+08:00` : r.created_at);
      if (Date.now() - new Date(at).getTime() > 48 * 3600_000) d.hq.push({ ...w, why: "tracking HQ belum keluar lebih 2 hari" });
      else d.transit.push(w);
      continue;
    }
    const stuck = stuckWhy(r, Date.now(), today); // Susu Ajwa #4: read fine, but J&T has not moved it
    if (stuck) { d.hq.push({ ...w, why: stuck }); continue; }
    const s = ajwaSeos(r.seos);
    if (s.kind === "call") d.call.push({ ...w, fails: s.fails, today: s.today, text: s.text });
    else if (s.kind === "hq") d.hq.push({ ...w, why: s.text });
    else d.transit.push(w);
  }
  for (const r of ended) {
    if (r.delivery_status === "Success") d.success.push({ ...brief(r), trk: String(r.tracking_number || "").trim() });
    else d.returns.push({ ...brief(r), trk: String(r.tracking_number || "").trim(), why: rtsWhy(r.nota_staff),
      cash: !(r.type_payment === "COD" || /COD/i.test(r.kurier || "")) });
  }
  for (const r of keyedRows) {
    const k = r.bizapp_keyin || {};
    const mix = parseMix(k.bundle_name || bname.get(r.bundle_id) || "");
    d.keyed.push({ ...brief(r), bizId: bizOf(r), mix: mix ? `${mix.susu} susu ${mix.coco} coco` : String(k.bundle_name || ""),
      combo: (k.products || []).map((p: string) => SHORT[p] || p).join(" + "), note: String(k.note || ""), jenis: String(k.jenis || ""),
      price: Number(k.price) || 0, trk: String(r.tracking_number || "").trim() });
  }
  for (const r of pos) {
    if (String(r.tracking_number || "").trim()) continue;
    const date = String(r.pospada_date).slice(0, 10);
    const isNew = new Date(r.created_at).getTime() >= new Date(since).getTime();
    if (date <= today || isNew) d.pospada.push({ sale: r.id_sale, nama: String(r.name_customer || "").trim(), date, overdue: date < today, isNew });
  }

  // AJWA runs since the last daily: tracking written, mix changes; the current holds from the latest run.
  const { data: aLogs } = await admin.from("ops_automation_log").select("created_at,summary").eq("job", "ajwa-keyin").eq("dry", false)
    .gte("created_at", since).order("created_at", { ascending: true }).limit(20);
  // Errors are no longer WhatsApped per run (owner 2026-12-06): every run's errors since the last daily go in the report.
  const errors: { job: string; at: string; msg: string }[] = [];
  if (!(aLogs || []).length && Date.now() - new Date(since).getTime() > 6 * 36e5) {
    errors.push({ job: "AJWA", at: "", msg: "tiada run AJWA (live) sejak laporan lepas — semak cron ajwa-keyin / ajwa_live" });
  }
  for (const l of aLogs || []) {
    errors.push(...(l.summary?.errors || []).map((e: unknown) => ({ job: "AJWA", at: myt(l.created_at), msg: String(e) })));
    d.tracking.push(...(l.summary?.tracking || []));
    d.changed.push(...(l.summary?.changed || []).map((x: any) => ({ ...x, why: `mix/harga berubah selepas key-in #${x.bizId}: ${x.was} → ${x.now}` })));
  }
  const { data: aLast } = await admin.from("ops_automation_log").select("created_at,summary").eq("job", "ajwa-keyin").eq("dry", false)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  d.holds = aLast?.summary?.held || [];
  // The latest bulk check there is: a run Bizapp stopped has none, and its findings must not vanish from the report.
  const { data: bzLast } = await admin.from("ops_automation_log").select("summary").eq("job", "ajwa-keyin").eq("dry", false)
    .not("summary->>bzCheck", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  d.bzChanged = bzLast?.summary?.bzCheck?.changed || [];
  d.orphans = bzLast?.summary?.bzCheck?.orphans || [];
  d.locked = aLast?.summary?.locked || [];
  // Cancelled / replaced Bizapp orders: one-time events (HQ cancelled, old order shipped anyway) from every run
  // since the last daily; "still waiting for HQ" only from the latest run (it may have been cancelled since).
  const seenOld = new Set<string>();
  for (const x of [...(aLogs || []).flatMap((l: any) => (l.summary?.oldBz || []).filter((o: any) => o.once)), ...(aLast?.summary?.oldBz || []).filter((o: any) => !o.once)]) {
    const key = `${x.sale}|${x.why}`;
    if (!seenOld.has(key)) { seenOld.add(key); d.holds.push(x); }
  }

  // KAUSSAR: live sheet runs since the last daily (the sheet is the source for the box and Tunggu remit).
  const { data: kLogs } = await admin.from("ops_automation_log").select("created_at,summary").eq("job", "kaussar-sheet-sync").eq("dry", false)
    .eq("summary->>target", "live").gte("created_at", since).order("created_at", { ascending: true }).limit(20);
  const kl = kLogs || [];
  for (const l of kl) errors.push(...(l.summary?.errors || []).map((e: unknown) => ({ job: "KAUSSAR", at: myt(l.created_at), msg: String(e) })));
  d.errors = errors;
  // Owner 10/12: "Perlu tindakan" counts only errors the LATEST run of each job still has (a KAUSSAR retry
  // 20/40 min later, or the next slot, may already have got past a slow Google Sheet). Full list stays in d.errors.
  const lastErr = (job: string, l: any) => (l?.summary?.errors || []).map((e: unknown) => ({ job, at: l.created_at ? myt(l.created_at) : "", msg: String(e) }));
  d.openErrors = [...errors.filter((e) => e.job === "AJWA" && !e.at), ...lastErr("AJWA", aLast), ...lastErr("KAUSSAR", kl[kl.length - 1])];
  if (kl.length) {
    const ks = kl[kl.length - 1].summary || {};
    const box = ks.box ? { ok: !!ks.box.ok, total: ks.box.sheet?.total, collection: ks.box.sheet?.collection, returned: ks.box.sheet?.returned,
      remaining: ks.box.sheet?.remaining, customers: ks.box.calc?.orders } : null;
    d.k = {
      at: myt(kl[kl.length - 1].created_at), call: ks.fails || [],
      remits: remitBatches(kl.flatMap((l: any) => l.summary?.remits || [])),
      delivered: kl.reduce((s: number, l: any) => s + (l.summary?.changes || []).filter((c: any) => c.to === "Sampai").length +
        (l.summary?.appended || []).filter((a: any) => a.K === "Sampai").length, 0),
      newRows: kl.reduce((s: number, l: any) => s + (l.summary?.appended || []).length, 0),
      transit: Number(ks.stats?.byK?.["Dalam perjalanan"] || 0),
      tunggu: { n: Number(ks.stats?.tunggu?.n || 0), rm: Number(ks.stats?.tunggu?.rm || 0) },
      box,
      orphans: Array.isArray(ks.orphans) ? ks.orphans : [],
    };
  }
  // jnt-track-sync (every minute, Susu Ajwa 07/12): parcels tracking.my has not read for > 12 h + an active cooldown.
  const nowMs = Date.now();
  // Susu Ajwa #1: a Return J&T later showed as Delivered — every day until someone decides.
  d.returnDelivered = bundleIds.length ? (await rowsAll(() => base().eq("delivery_status", "Return").eq("jnt_final", "Delivered").order("id_sale")))
    .map((r: any) => ({ ...brief(r), trk: String(r.tracking_number || "").trim() })) : [];
  d.jntStale = shipped.filter((r: any) => jntStale(r, nowMs))
    .map((r: any) => ({ ...brief(r), trk: String(r.tracking_number).trim(), last: r.jnt_ok_at ? myt(r.jnt_ok_at) : "" }));
  const { data: jst } = await admin.from("platform_secrets").select("value").eq("key", "jnt_track_state").maybeSingle();
  const cd = (jst?.value as any)?.cooldown_until;
  if (cd && Date.parse(cd) > nowMs) d.jntCooldown = myt(cd);
  const ids = [...d.holds, ...d.locked, ...d.changed, ...d.call, ...d.keyed, ...d.tracking, ...d.success, ...d.returns, ...d.transit, ...d.hq, ...d.jntStale, ...(d.returnDelivered || []), ...(d.bzChanged || []), ...(d.k?.call || [])].map((x: any) => x.staff);
  d.names = Object.fromEntries(await staffNames(admin, ids));
  return { report: buildDaily(d), shipped: shipped.map((r: any) => r.id_sale), d };
}

// ?probe=1: what Bizapp's own list calls answer right now — time, row counts and field NAMES only, never a value.
// For the day Bizapp changes its web again (23/12/2026) and for sizing the bulk check. Read-only list calls only.
const PROBE_OK = /^TRACK_(LIST_(DONE|PENDING)TRACKINGNO[A-Z0-9_]*|GET_ORDER_DETAILS)$/;
async function probe(body: any, TOKEN: string, TOKEN2: string, startedAt: number) {
  const calls: any[] = [];
  for (const c of (Array.isArray(body?.calls) ? body.calls : []).slice(0, 16)) {
    const api = String(c?.api || "");
    if (!PROBE_OK.test(api) || /SAVE|UPDATE|CLEAR/.test(api)) { calls.push({ api, error: "api tidak dibenarkan" }); continue; }
    if (Date.now() - startedAt > 105_000) { calls.push({ api, error: "had masa" }); continue; }
    const extra = Object.fromEntries(Object.entries(c?.body && typeof c.body === "object" ? c.body : {}).map(([k, v]) => [String(k), String(v)]));
    const t0 = Date.now();
    try {
      const v = await bz(api, { DOMAIN: "", pid: PID, TOKEN, TOKEN2, ...extra }, Math.min(Number(c?.timeout) || 30_000, 45_000));
      const rows: any[] = Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : [];
      const trk = (x: any) => String(x.trackingno || "").trim();
      const own = rows.filter((x) => x.createdbypenggunaid === OWN_AGENT);
      const days = rows.map((x) => bzTime(String(x.transactiondate || ""))).filter((n): n is number => n !== null);
      const day = (n: number) => new Date(n + 8 * 3600_000).toISOString().slice(0, 10);
      calls.push({ api, sent: Object.keys(extra), ms: Date.now() - t0, kind: Array.isArray(v) ? "senarai" : typeof v, rows: rows.length,
        fields: Object.keys(rows[0] || (v && typeof v === "object" && !Array.isArray(v) ? v : {})).slice(0, 90),
        status: rows[0]?.STATUS ?? null, own: own.length, agents: new Set(rows.map((x) => x.createdbypenggunaid)).size,
        jnt: rows.filter((x) => /^63\d{10}$/.test(trk(x))).length, ownJnt: own.filter((x) => /^63\d{10}$/.test(trk(x))).length,
        cbs: rows.filter((x) => /^cbs$/i.test(trk(x))).length, ownCbs: own.filter((x) => /^cbs$/i.test(trk(x))).length,
        noTrk: rows.filter((x) => !trk(x)).length, from: days.length ? day(Math.min(...days)) : null, to: days.length ? day(Math.max(...days)) : null });
    } catch (e) { calls.push({ api, sent: Object.keys(extra), ms: Date.now() - t0, error: err(e) }); }
  }
  return { probe: true, ms: Date.now() - startedAt, calls };
}

// PeningBot gateway (HTTP is always 200; success is body.status). PeningOrder's active admin_device.
// Diffs leave Supabase masked: letters -> x, digits -> 9; postcodes (5 digits), state names and
// punctuation kept so the address SHAPE can be compared without customer data.
const KEEP = /^(JOHOR|KEDAH|KELANTAN|MELAKA|NEGERI|SEMBILAN|PAHANG|PULAU|PINANG|PENANG|PERAK|PERLIS|SABAH|SARAWAK|SELANGOR|TERENGGANU|KUALA|LUMPUR|PUTRAJAYA|LABUAN|WP|MALAYSIA|SUSU|COCO|COKLAT|ASLI|ORIGINAL|ORI|KOTAK)$/;
const mask = (s: unknown) => String(s ?? "").toUpperCase().replace(/[A-Z]+|\d+/g, (w) =>
  /^\d/.test(w) ? (w.length <= 2 || w.length === 5 ? w : "9".repeat(w.length)) : (KEEP.test(w) ? w : "x".repeat(w.length)));

// Regression: rebuild the form for past key-ins and compare with what is in Bizapp.
// body {since:'YYYY-MM-DD', offset, limit}: AJWA orders with tracking since that date, each found in the
// done list by phone and matched on the exact tracking number (no Bizapp # needed).
async function verifyHistory(admin: any, body: any, bname: Map<string, string>, bundleIds: string[], doneBy: (k: string) => Promise<any[]>, startedAt: number, gaz: Gaz) {
  const res: any = { checked: 0, skipped: 0, skippedSales: [] as string[], mismatch: {} as Record<string, number>, examples: [] as any[] };
  const add = (field: string, ex: any) => { res.mismatch[field] = (res.mismatch[field] || 0) + 1; if (res.examples.length < 60) res.examples.push({ field, ...ex }); };
  const norm = (s: string) => String(s || "").toLowerCase().replace(/\s+/g, "");
  const offset = Number(body.offset) || 0, limit = Math.min(Number(body.limit) || 60, 200);
  const { data: rows, error } = await admin.from("customer_purchases").select(COLS).eq("owner_user_id", OWNER).in("bundle_id", bundleIds)
    .gte("date_order", String(body.since || "2026-11-01")).not("tracking_number", "is", null).neq("tracking_number", "")
    .order("id_sale", { ascending: true }).range(offset, offset + limit - 1);
  if (error) throw error;
  res.batch = { offset, size: (rows || []).length };
  for (const r of rows || []) {
    if (Date.now() - startedAt > MAX_MS) { res.deferred = (res.deferred || 0) + 1; continue; }
    const trk = String(r.tracking_number).trim();
    const hit = (await doneBy(phoneKey(r.phone_customer)).catch(() => [])).find((x: any) => String(x.trackingno || "").trim() === trk);
    if (!hit) { res.skipped++; res.skippedSales.push(r.id_sale); continue; }
    res.checked++;
    const sale = r.id_sale, bizId = String(hit.id);
    const mix = parseMix(bname.get(r.bundle_id) || "");
    const plan = mix && planCombo(mix);
    const ex = { sale, bizId };
    if (!plan) { add("plan", { ...ex, bundle: bname.get(r.bundle_id) || r.bundle_id }); continue; }
    if (bzName(hit.customername) !== bzName(r.name_customer)) add("name", { ...ex, want: mask(bzName(r.name_customer)), got: mask(hit.customername) });
    if (String(hit.hpno || "").replace(/\D/g, "") !== bzPhone(r.phone_customer)) add("hpno", { ...ex, want: mask(bzPhone(r.phone_customer)), got: mask(hit.hpno) });
    const t = tidyAddress(r, gaz);
    const want = t.address;
    const got = String(hit.address || "").toUpperCase().replace(/\s+/g, " ").trim();
    if (got !== want) add("address", { ...ex, want: mask(want), got: mask(got), bzPostcode: hit.postcode, bzState: hit.state });
    const prods = bzProducts(hit).join(",");
    if (prods !== plan.products.join(",")) add("products", { ...ex, want: plan.products.map((p) => SHORT[p]).join("+"), got: prods, bundle: bname.get(r.bundle_id) });
    const wantNote = awbNote(plan.note, t.note);
    if (norm(hit.noteonawb) !== norm(wantNote)) add("note", { ...ex, want: mask(wantNote), got: mask(hit.noteonawb), bundle: bname.get(r.bundle_id) });
    if (Number(hit.actualsellingprice) !== Number(r.total_sale)) add("price", { ...ex, want: r.total_sale, got: hit.actualsellingprice });
    const jenis = String(r.type_payment || "").toUpperCase() === "CASH" ? "POS" : "CODK";
    if (hit.jenispenghantaran !== jenis) add("jenis", { ...ex, want: jenis, got: hit.jenispenghantaran });
    if (bzTime(hit.transactiondate) === null) add("date", ex);
  }
  return res;
}
