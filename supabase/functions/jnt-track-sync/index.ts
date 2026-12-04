// deno-lint-ignore-file no-explicit-any
// jnt-track-sync — scheduled J&T status sync for SKIP-COURIER orders (brand/HQ ships
// with J&T, so there is no ParcelDaily webhook). Owner 2026-12-04: AJWA (akhirulnaim)
// only — it automates step A6 of the Susu Ajwa "process" runbook (jtsync2.js + seos_sql.py).
//
// Source: tracking.my. Its page HTML carries a signed {timestamp, verify} payload per
// tracking number; sending that payload to wss://www.tracking.my/websocket returns the
// full J&T event list as JSON (no browser needed).
//
// Rules (same as jtsync2.js / PROCESS_RUNBOOK A6):
//   Delivered            -> Success, seos 'Successful Delivery'; COD with no date_payment
//                           also gets date_payment = delivery date + cod_remit_manual = true
//   Return (first event) -> Return, date_return, seos 'Returned to Sender', nota_staff += ' | RTS dd/mm: reason'
//   otherwise            -> seos text only (failed attempts / menunggu pickup / problem / in transit)
//   no events            -> skipped, never guessed
// Only touches rows still 'Shipped'. Never sends WhatsApp.
//
// Auth: header x-cron-secret = platform_secrets.cron_secret. ?dry=1 computes without writing.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Who gets synced: owner + bundle name pattern (skip_courier bundles only).
const TARGETS = [{ owner: "95f2d1be-6608-4456-a721-9c0b6807bc63", bundleLike: "%ajwa%" }];

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const JT_RE = /^\d{12}$/;
const PROBLEM_RE = /problem|failed|gagal|unsuccess|unable|reject|reschedul|not available|no answer|wrong address|attempt|tidak dapat|return/i;
const MAX_MS = 120_000;
// tracking.my rate-limits ({"error":"too_many_requests"}): one parcel at a time, a gap
// between parcels, a 15 s back-off when limited, then one slow retry pass.
const GAP_MS = 1500;
const BACKOFF_MS = 15_000;
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Ev = { ts: number; s: string; l: string };

// Unix seconds -> Kuala Lumpur date parts.
const klYmd = (ts: number) => new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 10);
const ddmm = (ts: number) => { const y = klYmd(ts); return `${y.slice(8, 10)}/${y.slice(5, 7)}`; };
const dp = (l: string) => (l || "").replace(/^Drop Point /i, "DP ").replace(/\s+-\s+.*$/, "").trim();
// J&T sometimes base64-encodes the reason ("Returned - UGVuZXJpbWEgU2VuZGlyaQ==").
const unb64 = (s: string) => {
  if (!/^[A-Za-z0-9+/]{8,}={0,2}$/.test(s)) return s;
  try { const t = atob(s); return /^[\x20-\x7E]+$/.test(t) ? t : s; } catch { return s; }
};
const reasonOf = (e?: Ev) => (e ? unb64(e.s.replace(/^(On Hold|Return Confirm|Returned|Return)\s*-\s*/i, "").trim()) : "");

// Throws Error(reason) on any failure so the run report says why.
async function fetchEvents(awb: string): Promise<Ev[]> {
  const res = await fetch(`https://www.tracking.my/jt/${awb}`, { headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`page HTTP ${res.status}`);
  const html = await res.text();
  const m = html.match(/socket\.send\("(\{.*?\})"\)/);
  if (!m) throw new Error("page has no tracking payload");
  const payload = m[1].replace(/&quot;/g, '"');
  const data: any = await new Promise((resolve) => {
    const ws = new WebSocket("wss://www.tracking.my/websocket");
    const done = (v: any) => { clearTimeout(to); try { ws.close(); } catch { /* ignore */ } resolve(v); };
    const to = setTimeout(() => done({ __err: "websocket timeout" }), 20000);
    ws.onopen = () => ws.send(payload);
    ws.onmessage = (e) => { try { done(JSON.parse(String(e.data))); } catch { done({ __err: "bad json: " + String(e.data).slice(0, 80) }); } };
    ws.onerror = (e: any) => done({ __err: "websocket error " + (e?.message || "") });
    ws.onclose = (e: any) => done({ __err: `websocket closed ${e?.code ?? ""}` });
  });
  if (data?.__err) throw new Error(data.__err);
  if (!data || !Array.isArray(data.result)) throw new Error("no result: " + JSON.stringify(data).slice(0, 120));
  return data.result
    .filter((r: any) => r && r.status !== "sponsored" && r.timestamp)
    .map((r: any) => ({ ts: Number(r.timestamp), s: String(r.content || "").trim(), l: String(r.location || "").trim() }))
    .sort((a: Ev, b: Ev) => b.ts - a.ts); // newest first
}

type Verdict =
  | { kind: "success"; date: string; note: string }
  | { kind: "return"; date: string; reason: string }
  | { kind: "seos"; seos: string }
  | { kind: "skip"; note: string };

// Port of jtsync2.js classification.
function classify(ev: Ev[]): Verdict {
  if (!ev.length) return { kind: "skip", note: "no tracking.my events" };
  const old = [...ev].reverse(); // oldest first
  const ret = old.find((e) => /^Return/i.test(e.s));
  const delivered = ev.find((e) => /^Delivered/i.test(e.s));
  // failed delivery attempts = an On Hold right after an On Delivery
  const fails: Ev[] = [];
  let onDel = false;
  for (const e of old) {
    if (/^On Delivery/i.test(e.s)) onDel = true;
    else if (/^On Hold/i.test(e.s)) { if (onDel) fails.push(e); onDel = false; }
    else if (!/^Arrived/i.test(e.s)) onDel = false;
  }
  // A "Delivered" that comes after a Return event is the parcel reaching the sender -> Return.
  if (delivered && !(ret && ret.ts <= delivered.ts)) {
    return { kind: "success", date: klYmd(delivered.ts), note: `${delivered.s} @ ${dp(delivered.l)}` };
  }
  if (ret) {
    const why = [reasonOf(ret), fails.length ? reasonOf(fails[fails.length - 1]) : ""].filter(Boolean);
    return { kind: "return", date: klYmd(ret.ts), reason: [...new Set(why)].join(" / ") || "Return" };
  }
  const last = ev[0];
  const pickedUp = ev.some((e) => /^(Picked Up|Departure|Arrived|On Delivery)/i.test(e.s));
  if (fails.length) {
    const f = fails[fails.length - 1];
    let s = `J&T: Failed delivery attempt ${fails.length}x: ${reasonOf(f)} (${fails.map((x) => ddmm(x.ts)).join(", ")}) - ${dp(f.l)}`;
    if (/^On Delivery/i.test(last.s) && last !== f) s = `J&T: On Delivery hari ini (cubaan ke-${fails.length + 1}) - ` + s.slice(5);
    return { kind: "seos", seos: s };
  }
  if (!pickedUp && /^On Hold/i.test(last.s)) {
    let s = `J&T: Menunggu pickup J&T di ${dp(last.l)} (isu HQ: ${reasonOf(last)})`;
    if (PROBLEM_RE.test(s)) s = `J&T: Menunggu pickup J&T di ${dp(last.l)} (isu HQ)`;
    return { kind: "seos", seos: s };
  }
  if (/^On Hold/i.test(last.s) && /sedang diatur|being arranged|arrived at (the )?DP/i.test(last.s)) {
    return { kind: "seos", seos: `J&T: Sampai di DP, sedang diatur untuk penghantaran (${ddmm(last.ts)}) - ${dp(last.l)}` };
  }
  if (/^On Hold/i.test(last.s)) {
    return { kind: "seos", seos: `J&T: Problem - ${last.s} (${ddmm(last.ts)}) - ${dp(last.l)}` };
  }
  let s = `J&T: ${last.s} - ${dp(last.l)}`;
  if (PROBLEM_RE.test(s)) s = `J&T: ${last.s.split(" - ")[0]} - ${dp(last.l)}`;
  return { kind: "seos", seos: s };
}

serve(async (req) => {
  const startedAt = Date.now();
  const url = new URL(req.url);
  const dry = url.searchParams.get("dry") === "1";
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const provided = req.headers.get("x-cron-secret") || "";
  const { data: secretRow } = await admin.from("platform_secrets").select("value").eq("key", "cron_secret").maybeSingle();
  const expected = (secretRow?.value as any)?.secret || "";
  if (!expected || provided !== expected) return json(401, { error: "unauthorized" });

  const out: any[] = [];
  const counts = { checked: 0, success: 0, return: 0, seos_updated: 0, unchanged: 0, skipped: 0, errors: 0, deferred: 0 };

  try {
    for (const t of TARGETS) {
      const { data: bundles, error: bErr } = await admin.from("logistic_bundles").select("id")
        .eq("owner_user_id", t.owner).eq("skip_courier", true).ilike("name", t.bundleLike);
      if (bErr) throw bErr;
      const ids = (bundles || []).map((b: any) => b.id);
      if (!ids.length) continue;

      const { data: rows, error: oErr } = await admin.from("customer_purchases")
        .select("id, id_sale, tracking_number, type_payment, kurier, date_payment, nota_staff, seos")
        .eq("owner_user_id", t.owner).eq("delivery_status", "Shipped").in("bundle_id", ids)
        .not("tracking_number", "is", null).order("date_order", { ascending: true }).limit(1000);
      if (oErr) throw oErr;
      const queue = (rows || []).filter((r: any) => JT_RE.test(String(r.tracking_number || "").trim()));

      const failed: any[] = [];
      let limited = false;
      const work = async (r: any, finalTry: boolean) => {
        const trk = String(r.tracking_number).trim();
        let ev: Ev[] | null = null, why = "";
        try { ev = await fetchEvents(trk); } catch (e) { why = String((e as any)?.message || e); }
        if (!ev) {
          if (/too_many_requests/i.test(why)) limited = true;
          if (!finalTry) { failed.push(r); return; }
          counts.checked++; counts.errors++; out.push({ sale: r.id_sale, trk, result: "fetch_failed", why }); return;
        }
        counts.checked++;
        const v = classify(ev);
        const guard = (q: any) => q.eq("id", r.id).eq("owner_user_id", t.owner).eq("delivery_status", "Shipped");

        if (v.kind === "skip") { counts.skipped++; out.push({ sale: r.id_sale, trk, result: "skip", note: v.note }); return; }
        if (v.kind === "seos") {
          if ((r.seos || "") === v.seos) { counts.unchanged++; return; }
          if (!dry) { const { error } = await guard(admin.from("customer_purchases").update({ seos: v.seos })); if (error) throw error; }
          counts.seos_updated++; out.push({ sale: r.id_sale, trk, result: "seos", seos: v.seos });
          return;
        }
        if (v.kind === "success") {
          const isCod = r.type_payment === "COD" || /COD/i.test(r.kurier || "");
          const patch: Record<string, unknown> = { delivery_status: "Success", seos: "Successful Delivery" };
          if (isCod && !r.date_payment) { patch.date_payment = v.date; patch.cod_remit_manual = true; }
          if (!dry) { const { error } = await guard(admin.from("customer_purchases").update(patch)); if (error) throw error; }
          counts.success++; out.push({ sale: r.id_sale, trk, result: "Success", date: v.date, cod: isCod, note: v.note });
          return;
        }
        const nota = `${r.nota_staff || ""} | RTS ${v.date.slice(8, 10)}/${v.date.slice(5, 7)}: ${v.reason}`;
        const patch = { delivery_status: "Return", date_return: v.date, seos: "Returned to Sender", nota_staff: nota };
        if (!dry) { const { error } = await guard(admin.from("customer_purchases").update(patch)); if (error) throw error; }
        counts.return++; out.push({ sale: r.id_sale, trk, result: "Return", date: v.date, reason: v.reason });
      };

      // Sequential and polite to tracking.my; fits the wall-clock budget.
      const safe = async (r: any, finalTry: boolean) => {
        try { await work(r, finalTry); } catch (e) { counts.errors++; out.push({ sale: r.id_sale, result: "error", error: String((e as any)?.message || e) }); }
      };
      for (let k = 0; k < queue.length; k++) {
        if (Date.now() - startedAt > MAX_MS) { counts.deferred += queue.length - k; break; }
        await safe(queue[k], false);
        if (limited) { limited = false; await sleep(BACKOFF_MS); } else await sleep(GAP_MS);
      }
      // One slow retry pass for anything that failed (next run picks up the rest).
      if (failed.length) await sleep(BACKOFF_MS);
      for (let k = 0; k < failed.length; k++) {
        if (Date.now() - startedAt > MAX_MS) { counts.deferred += failed.length - k; break; }
        await safe(failed[k], true);
        if (limited) { limited = false; await sleep(BACKOFF_MS); } else await sleep(3000);
      }
    }
    const summary = { dry, ms: Date.now() - startedAt, ...counts, changes: out };
    console.log("jnt-track-sync", JSON.stringify({ dry, ...counts }));
    return json(200, summary);
  } catch (e) {
    console.error("jnt-track-sync error:", e);
    return json(500, { error: String((e as any)?.message || e), ...counts, changes: out });
  }
});
