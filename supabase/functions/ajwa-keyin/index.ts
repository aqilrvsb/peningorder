// deno-lint-ignore-file no-explicit-any
// ajwa-keyin — scheduled AJWA key-in to Bizapp (PROCESS_RUNBOOK Part A, automated 2026-12-06).
// Spec: docs/superpowers/specs/2026-12-06-ajwa-kaussar-automation-design.md
//
// Every run (pg_cron, every 5 h):
//   1. A5  — keyed orders without tracking: read HQ's J&T tracking from Bizapp and write it.
//   2. A2-4 — Pending AJWA orders (no tracking, not pospada, not keyed): check, then key into
//            Bizapp with the exact runbook combo + AWB note, then mark Shipped (A4).
//   3. Report — holds first, then keyed / tracking; saved to ops_automation_log and sent by WhatsApp.
// Never keys anything it is unsure about: unknown mix/price, dupes, bad phone/address -> held.
// A save whose result is unclear keeps bizapp_order_id='LOCK:<run>' and is NEVER retried automatically.
//
// Auth: header x-cron-secret = platform_secrets.cron_secret. ?dry=1 = no saves, no DB writes.
// Live only when platform_secrets.ajwa_kaussar_automation.ajwa_live = true.
// ?verify=1 + body {since,offset,limit} compares our form with past Bizapp key-ins (read-only, masked).
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { parseMix, planCombo, tierOk, bzName, bzPhone, phoneKey, bzAddress, saveForm, dupeHits, a5Track, poDupe, bzTime, bzProducts, OWN_AGENT, PID, P } from "./logic.ts";

const OWNER = "95f2d1be-6608-4456-a721-9c0b6807bc63";
const MAX_MS = 120_000; // stop starting new checks after this (cron timeout 150 s)
const KEYIN_START_MS = 75_000; // a live save + lookup can take ~60 s: never start one later than this
const MAX_KEYIN = 20; // per run, safety cap
const WA_SEND = "https://dev-muse-automaton-production.up.railway.app/api/send";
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
const todayDmy = () => { const s = mytNow(); return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`; };
const err = (e: unknown) => String((e as any)?.message || e);

// ---- Bizapp form API ------------------------------------------------------------------
const BZ_URL = (api: string) => `https://web.bizapp.my/jomtrack_web/www/jomtrack/examples/inline-pages/apigeneratorweb.php?api_name=${api}&TX=${Math.random()}`;
async function bz(api: string, body: Record<string, string>, timeoutMs = 30_000): Promise<any> {
  const r = await fetch(BZ_URL(api), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=UTF-8", "x-requested-with": "XMLHttpRequest" },
    body: new URLSearchParams(body).toString(), signal: AbortSignal.timeout(timeoutMs),
  });
  const t = (await r.text()).replace(/^\uFEFF/, "").trim();
  if (!r.ok) throw new Error(`${api} HTTP ${r.status}`);
  if (t === "" || t === '""') return [];
  try { return JSON.parse(t); } catch { return { __raw: t.slice(0, 300) }; }
}
// A list call that did not return a list is an error, never "nothing found" (that would skip the dupe check).
function asList(api: string, v: any): any[] {
  if (!Array.isArray(v)) throw new Error(`${api}: respons bukan senarai ${JSON.stringify(v).slice(0, 120)}`);
  const items = v.filter((x) => x && typeof x === "object" && x.id);
  if (items.some((x) => x.hpno === undefined && x.customername === undefined)) throw new Error(`${api}: bentuk data tidak dikenali`);
  return items;
}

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

  const out = { run, dry, keyed: [] as any[], held: [] as any[], tracking: [] as any[], changed: [] as any[], locked: [] as any[], flags: [] as any[], pospada: [] as any[], errors: [] as string[] };
  let report = "";
  try {
    // Login once per run (the token changes on every login).
    const login = await bz("TRACK_LOGIN", { DOMAIN: "", username: cred.username || "", password: cred.password || "", platform: "BROWSER", regid: "null" });
    const L = Array.isArray(login) ? login[0] : login;
    if (!L || L.STATUS !== "1" || !L.MYTOKEN) throw new Error("Bizapp login gagal");
    const TOKEN = String(L.MYTOKEN), TOKEN2 = String(L.MYTOKEN2 || "");
    const doneBy = async (keyword: string) => asList("DONE", await bz("TRACK_LIST_DONETRACKINGNO_BYKEYWORD", { DOMAIN: "", pid: PID, keyword, TOKEN }));
    const pendingList = async () => asList("PENDING", await bz("TRACK_LIST_PENDINGTRACKINGNO_1000RECORDS", { DOMAIN: "", pid: PID, tahuntahun: "", jenissort: "", keyword: "", TOKEN, TOKEN2 }));

    const { data: bundles, error: bErr } = await admin.from("logistic_bundles").select("id,name")
      .eq("owner_user_id", OWNER).ilike("name", "%ajwa%"); // every AJWA bundle (Susu Ajwa 3b), skip_courier or not
    if (bErr) throw bErr;
    const bname = new Map<string, string>((bundles || []).map((b: any) => [b.id, b.name]));
    const bundleIds = [...bname.keys()];

    if (url.searchParams.get("verify") === "1") {
      const body = await req.json().catch(() => ({}));
      return json(200, await verifyHistory(admin, body || {}, bname, bundleIds, doneBy, startedAt));
    }

    // ---- A5: tracking for keyed orders --------------------------------------------------
    const { data: keyedRows, error: kErr } = await admin.from("customer_purchases").select(COLS)
      .eq("owner_user_id", OWNER).in("bundle_id", bundleIds).in("delivery_status", ["Pending", "Shipped"])
      .or("bizapp_order_id.not.is.null,seos.ilike.Dah key in Bizapp*").limit(1000);
    if (kErr) throw kErr;
    for (const r of keyedRows || []) {
      if (String(r.tracking_number || "").trim()) continue;
      if (String(r.bizapp_order_id || "").startsWith("LOCK:")) continue; // reported, with its reason, by the lock list below
      const bizId = /^\d+$/.test(r.bizapp_order_id || "") ? r.bizapp_order_id : ((/Dah key in Bizapp #(\d+)/.exec(r.seos || "") || [])[1] || "");
      if (!bizId || Date.now() - startedAt > MAX_MS) continue;
      try {
        // Only our own USERAJWA row, J&T 63xxxxxxxxxx, same phone (Susu Ajwa A5) — never a Ninja placeholder.
        const t5 = a5Track((await doneBy(bizId)).find((x) => String(x.id) === bizId), r.phone_customer);
        if (!t5) continue;
        if ("flag" in t5) { out.flags.push({ ...brief(r), bizId, why: t5.flag }); continue; }
        const trk = t5.trk;
        if (!dry) {
          const patch: any = { tracking_number: trk, delivery_status: "Shipped", bizapp_order_id: bizId };
          if (!r.date_processed) patch.date_processed = todayYmd();
          const { error } = await admin.from("customer_purchases").update(patch).eq("id", r.id).eq("owner_user_id", OWNER)
            .in("delivery_status", ["Pending", "Shipped"]).or('tracking_number.is.null,tracking_number.eq.""');
          if (error) throw error;
        }
        out.tracking.push({ ...brief(r), bizId, trk });
      } catch (e) { out.errors.push(`A5 ${r.id_sale}: ${err(e)}`); }
    }

    // Mix/price changed after the robot keyed it (top of the report) — reported once per change.
    for (const r of keyedRows || []) {
      const k = r.bizapp_keyin;
      if (!k) continue;
      const nowKey = `${r.bundle_id}|${Number(r.total_sale)}`;
      if ((k.bundle_id === r.bundle_id && Number(k.price) === Number(r.total_sale)) || k.change_reported === nowKey) continue;
      out.changed.push({ ...brief(r), bizId: r.bizapp_order_id, was: `${k.bundle_name || ""} RM${k.price}`, now: `${bname.get(r.bundle_id) || ""} RM${r.total_sale}` });
      if (!dry) await admin.from("customer_purchases").update({ bizapp_keyin: { ...k, change_reported: nowKey } }).eq("id", r.id);
    }

    // ---- A2-A4: key in pending orders ----------------------------------------------------
    const { data: cands, error: cErr } = await admin.from("customer_purchases").select(COLS)
      .eq("owner_user_id", OWNER).in("bundle_id", bundleIds).eq("delivery_status", "Pending")
      .is("pospada_date", null).is("bizapp_order_id", null).order("created_at", { ascending: true }).limit(200);
    if (cErr) throw cErr;
    const queue = (cands || []).filter((r: any) => !String(r.tracking_number || "").trim() && !/Dah key in Bizapp #/i.test(r.seos || ""));

    // Susu Ajwa 3c: customers already keyed from PeningOrder in the last 7 days (robot, AI or by hand,
    // incl. an unclear LOCK), plus every phone this run keys or attempts — a second order is held.
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const { data: keyedPo, error: pErr } = await admin.from("customer_purchases")
      .select("id_sale,phone_customer,date_processed,created_at,bizapp_keyin")
      .eq("owner_user_id", OWNER).in("bundle_id", bundleIds).neq("delivery_status", "Cancelled").gte("created_at", since)
      .or("bizapp_order_id.not.is.null,seos.ilike.Dah key in Bizapp*").limit(1000);
    if (pErr) throw pErr;
    const latest = (...xs: (string | null | undefined)[]) => xs.filter(Boolean).map((x) => new Date(x!).getTime()).filter((t) => !Number.isNaN(t)).reduce((a, b) => Math.max(a, b), 0);
    const poKeyed = (keyedPo || []).map((k: any) => ({ phone: String(k.phone_customer || ""), sale: k.id_sale,
      at: new Date(latest(k.created_at, k.bizapp_keyin?.keyed_at, k.date_processed ? `${k.date_processed}T23:59:59+08:00` : null)).toISOString() }));
    let stopLive = ""; // set after an unclear save: Bizapp is misbehaving, no more live saves this run (final review #3)

    let pend = await pendingList();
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
      const hold = (why: string, extra: any = {}) => out.held.push({ ...b, why, ...extra });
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
      const po = poDupe(hp, poKeyed, new Date());
      if (po) { hold(`No telefon sama dengan ${po.sale} yang sudah/sedang di-key in (7 hari) — semak, mungkin order berganda`); continue; }
      if (stopLive && !dry) { hold(`Ditangguh — ${stopLive}`); continue; }
      const address = bzAddress(r);
      if (!/\b\d{5}\b/.test(address)) { hold("Alamat tiada poskod"); continue; }
      const name = bzName(r.name_customer);
      if (name.length < 2) { hold("Nama pelanggan kosong"); continue; }
      const cod = String(r.type_payment || "").toUpperCase() !== "CASH";
      const key = phoneKey(hp);

      let claimed = false;
      try {
        const inPend = pend.find((x) => String(x.hpno || "").replace(/\D/g, "").endsWith(key) || bzName(x.customername) === name);
        if (inPend) { hold(`Sudah ada dalam pending Bizapp #${inPend.id} (${inPend.customername})`); continue; }
        const hits = dupeHits(await doneBy(key), hp, plan.products, new Date());
        if (hits.length) {
          const h = hits[0];
          hold(`Dupe: ${h.createdbypenggunaid} ${String(h.transactiondate).slice(0, 10)} ${h.productname} #${h.id}`);
          continue;
        }
        const infos = await Promise.all(plan.products.map(productInfo));
        if (infos.some((i) => !i.ok)) { hold(`Produk Bizapp berubah (${infos.map((i) => i.name || "?").join(" + ")}) — semak id combo`); continue; }
        const agent = infos.reduce((s, i) => s + i.agent, 0);
        const weight = infos.reduce((s, i) => s + i.weight, 0);
        const combo = plan.products.map((p) => SHORT[p]).join(" + ") + (plan.note ? ` + nota "${plan.note}"` : "");
        const line = { ...b, combo, mix: `${mix.susu} susu ${mix.coco} coco`, jenis: cod ? "CODK" : "POS", price, address };
        if (islandPostcode(address)) out.flags.push({ ...b, why: "Alamat pulau (Pangkor 32300) — pastikan HQ boleh hantar" });

        const mark = () => poKeyed.push({ phone: hp, sale: r.id_sale, at: new Date().toISOString() });
        if (dry) { out.keyed.push({ ...line, bizId: "(ujian)" }); keyedCount++; mark(); notaFlag(); continue; }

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
        mark(); claimed = true;

        const form = saveForm({ name, address, hpno: hp, products: plan.products, note: plan.note, price, cod, agent, weight,
          date: todayDmy(), token: TOKEN, rand: String(Math.random()) });
        const before = new Set(pend.map((x) => String(x.id)));
        let saveResp: any = null;
        try { saveResp = await bz("TRACK_SAVE_ORDER_MULTIPLE_NEW", form, 45_000); } catch (e) { saveResp = { __error: err(e) }; }
        keyedCount++;

        // Find the new order: our pending list by phone + name (exact), else today's done list.
        let bizId = "";
        for (let t = 0; t < 3 && !bizId; t++) {
          await sleep(t === 0 ? 2500 : 5000);
          pend = await pendingList();
          const mine = pend.filter((x) => !before.has(String(x.id)) && String(x.hpno || "").replace(/\D/g, "").endsWith(key) && bzName(x.customername) === name);
          if (mine.length === 1) bizId = String(mine[0].id);
          if (!bizId) {
            const today = todayDmy();
            const done = (await doneBy(key)).filter((x) => x.createdbypenggunaid === OWN_AGENT && String(x.transactiondate).startsWith(today) &&
              bzProducts(x).sort().join(",") === [...plan.products].sort().join(",") && !before.has(String(x.id)));
            if (done.length === 1) bizId = String(done[0].id);
          }
        }
        if (!bizId) {
          out.locked.push({ ...b, why: `Simpan tidak pasti — tidak jumpa dalam Bizapp. Semak Bizapp ikut no telefon SEBELUM key in manual. Respons: ${JSON.stringify(saveResp).slice(0, 160)}` });
          stopLive = `key-in ${r.id_sale} tidak pasti, semak Bizapp dulu`;
          continue; // LOCK stays: never retried automatically
        }
        const snapshot = { bundle_id: r.bundle_id, bundle_name: bundle, products: plan.products, note: plan.note, price, jenis: cod ? "CODK" : "POS", keyed_at: new Date().toISOString(), run };
        const { error: uErr } = await admin.from("customer_purchases").update({
          bizapp_order_id: bizId, bizapp_keyin: snapshot, delivery_status: "Shipped", date_processed: todayYmd(),
          seos: `Dah key in Bizapp #${bizId} - tunggu tracking HQ`,
        }).eq("id", r.id).eq("bizapp_order_id", `LOCK:${run}`);
        if (uErr) {
          out.locked.push({ ...b, why: `SUDAH di-key in Bizapp #${bizId} tapi DB gagal dikemas kini (${err(uErr)}) — JANGAN key in semula; tulis #${bizId} dalam order ini` });
          stopLive = `DB gagal selepas key-in ${r.id_sale}`;
          continue;
        }
        out.keyed.push({ ...line, bizId });
        notaFlag();
      } catch (e) {
        out.errors.push(`${r.id_sale}: ${err(e)}`);
        if (claimed) { out.locked.push({ ...b, why: `Ralat selepas dikunci: ${err(e)} — semak Bizapp ikut no telefon SEBELUM key in manual` }); stopLive = `ralat semasa key-in ${r.id_sale}`; }
      }
    }

    // Pospada bookings whose date has come (runbook: list them; Process turns them into a normal order).
    const { data: due } = await admin.from("customer_purchases").select("id_sale,pospada_date,tracking_number")
      .eq("owner_user_id", OWNER).in("bundle_id", bundleIds).eq("delivery_status", "Pending")
      .not("pospada_date", "is", null).lte("pospada_date", todayYmd()).order("pospada_date").limit(50);
    out.pospada = (due || []).filter((d: any) => !String(d.tracking_number || "").trim()).map((d: any) => ({ sale: d.id_sale, date: d.pospada_date }));

    // Older unclear saves stay listed until the owner resolves them.
    const { data: locks } = await admin.from("customer_purchases").select("id_sale,name_customer,marketer_id_staff,bizapp_order_id")
      .eq("owner_user_id", OWNER).like("bizapp_order_id", "LOCK:%").limit(50);
    for (const l of locks || []) if (!out.locked.some((x: any) => x.sale === l.id_sale)) out.locked.push({ ...brief(l), why: `Mungkin SUDAH di-key in (${l.bizapp_order_id}) — semak Bizapp ikut no telefon SEBELUM key in manual` });

    report = await buildReport(admin, out);
  } catch (e) {
    out.errors.push(err(e));
    report = await buildReport(admin, out);
  }

  const summary = { ...out, ms: Date.now() - startedAt };
  await admin.from("ops_automation_log").insert({ job: "ajwa-keyin", dry, summary: { ...summary, report } });
  const worth = out.keyed.length || out.held.length || out.tracking.length || out.changed.length || out.locked.length || out.errors.length || out.flags.length;
  const sent = worth ? await sendWa(admin, conf.notify_phone, report) : false;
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

async function buildReport(admin: any, o: any): Promise<string> {
  const names = await staffNames(admin, [...o.keyed, ...o.held, ...o.tracking, ...o.changed, ...o.locked, ...o.flags].map((x: any) => x.staff));
  const who = (x: any) => `${x.sale} ${x.nama} (${names.get(x.staff) || x.staff || "-"})`;
  const t = mytNow();
  const L: string[] = [`🤖 *AJWA auto key-in* ${t.slice(8, 10)}/${t.slice(5, 7)} ${t.slice(11, 16)}${o.dry ? "\n🧪 *UJIAN — tiada order disimpan ke Bizapp*" : ""}`];
  const need = [...o.changed.map((x: any) => `• ${who(x)} — mix/harga berubah selepas key-in #${x.bizId}: ${x.was} → ${x.now}`),
    ...o.locked.map((x: any) => `• ${who(x)} — ${x.why}`),
    ...o.held.map((x: any) => `• ${who(x)} — ${x.why}`),
    ...o.flags.map((x: any) => `• ${who(x)} — ${x.why}`)];
  if (need.length) L.push("", "⚠️ *Perlu keputusan / semak*", ...need);
  if (o.keyed.length) {
    L.push("", `✅ *${o.dry ? "Akan" : "Dah"} key in Bizapp* (${o.keyed.length})`);
    for (const k of o.keyed) L.push(`• ${who(k)} #${k.bizId} — ${k.mix} → ${k.combo} — ${k.jenis} RM${Number(k.price).toFixed(0)}`);
  }
  if (o.tracking.length) {
    L.push("", `🚚 *Tracking HQ ${o.dry ? "dijumpai" : "ditulis"}* (${o.tracking.length})`);
    for (const k of o.tracking) L.push(`• ${who(k)} #${k.bizId} → ${k.trk}`);
  }
  if (o.pospada.length) L.push("", `📅 *Pospada dah sampai tarikh* (${o.pospada.length}) — tekan Process: ` +
    o.pospada.map((x: any) => `${x.sale} (${String(x.date).slice(8, 10)}/${String(x.date).slice(5, 7)})`).join(", "));
  if (o.errors.length) L.push("", "❗ *Ralat*", ...o.errors.slice(0, 8).map((e: string) => `• ${e}`));
  if (L.length === 1) L.push("", "Tiada order baru untuk key in.");
  return L.join("\n");
}

// PeningBot gateway (HTTP is always 200; success is body.status). PeningOrder's active admin_device.
async function sendWa(admin: any, phone: string, message: string): Promise<boolean> {
  if (!phone) return false;
  const { data } = await admin.from("admin_device").select("instance").eq("active", true).limit(1).maybeSingle();
  if (!data?.instance) return false;
  try {
    const r = await fetch(WA_SEND, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: data.instance, number: phone, message }) });
    const j = await r.json().catch(() => ({}));
    return r.ok && j?.status !== false;
  } catch { return false; }
}

// Diffs leave Supabase masked: letters -> x, digits -> 9; postcodes (5 digits), state names and
// punctuation kept so the address SHAPE can be compared without customer data.
const KEEP = /^(JOHOR|KEDAH|KELANTAN|MELAKA|NEGERI|SEMBILAN|PAHANG|PULAU|PINANG|PENANG|PERAK|PERLIS|SABAH|SARAWAK|SELANGOR|TERENGGANU|KUALA|LUMPUR|PUTRAJAYA|LABUAN|WP|MALAYSIA|SUSU|COCO|COKLAT|ASLI|ORIGINAL|ORI|KOTAK)$/;
const mask = (s: unknown) => String(s ?? "").toUpperCase().replace(/[A-Z]+|\d+/g, (w) =>
  /^\d/.test(w) ? (w.length <= 2 || w.length === 5 ? w : "9".repeat(w.length)) : (KEEP.test(w) ? w : "x".repeat(w.length)));

// Regression: rebuild the form for past key-ins and compare with what is in Bizapp.
// body {since:'YYYY-MM-DD', offset, limit}: AJWA orders with tracking since that date, each found in the
// done list by phone and matched on the exact tracking number (no Bizapp # needed).
async function verifyHistory(admin: any, body: any, bname: Map<string, string>, bundleIds: string[], doneBy: (k: string) => Promise<any[]>, startedAt: number) {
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
    const want = bzAddress(r);
    const got = String(hit.address || "").toUpperCase().replace(/\s+/g, " ").trim();
    if (got !== want) add("address", { ...ex, want: mask(want), got: mask(got), bzPostcode: hit.postcode, bzState: hit.state });
    const prods = bzProducts(hit).join(",");
    if (prods !== plan.products.join(",")) add("products", { ...ex, want: plan.products.map((p) => SHORT[p]).join("+"), got: prods, bundle: bname.get(r.bundle_id) });
    if (norm(hit.noteonawb) !== norm(plan.note)) add("note", { ...ex, want: plan.note, got: mask(hit.noteonawb), bundle: bname.get(r.bundle_id) });
    if (Number(hit.actualsellingprice) !== Number(r.total_sale)) add("price", { ...ex, want: r.total_sale, got: hit.actualsellingprice });
    const jenis = String(r.type_payment || "").toUpperCase() === "CASH" ? "POS" : "CODK";
    if (hit.jenispenghantaran !== jenis) add("jenis", { ...ex, want: jenis, got: hit.jenispenghantaran });
    if (bzTime(hit.transactiondate) === null) add("date", ex);
  }
  return res;
}
