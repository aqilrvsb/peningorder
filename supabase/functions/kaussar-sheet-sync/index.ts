// deno-lint-ignore-file no-explicit-any
// kaussar-sheet-sync — keeps the AL KAUSSAR Google Sheet (tab 2026, Table "TRACKING ORDER") in step
// with PeningOrder (PROCESS_RUNBOOK Part B, automated 2026-12-06).
// Spec: docs/superpowers/specs/2026-12-06-ajwa-kaussar-automation-design.md
//
// Every run (pg_cron, every 4 h):
//   1. Read the sheet through the Apps Script proxy (rows matched by tracking in column C).
//   2. KAUSSAR orders with tracking that Logistic has SHIPPED (Shipped/Success/Return; Pending = not yet,
//      owner 2026-12-06) -> their ParcelDaily webhook events and COD remits.
//   3. J&T failure reason + DP from tracking.my, only for parcels that are Gagal hantar / Return.
//   4. Append orders whose tracking is not in C (A..M, inside the Table); patch B/J..M of existing rows.
//   5. Re-read and check the box (rows 1-3) against the rows; report to ops_automation_log. Owner WhatsApp:
//      only the new rows added this run (logic.ts sheetUpdateMessage).
// Never writes rows 1-6, column N (Finance) or O, and never deletes a row (the proxy enforces this too).
//
// Auth: header x-cron-secret = platform_secrets.cron_secret. ?dry=1 = read and compute only.
// Live only when platform_secrets.ajwa_kaussar_automation.kaussar_live = true.
// ?target=test = the private test copy of the sheet (always written, unless ?dry=1).
// ?retry=1 (pg_cron 20 and 40 min after each slot, owner 10/12): runs only if the latest live run failed
//   or none happened in 3 h (logic.ts retryNeeded) — e.g. the Google Sheet proxy was slow. Else exits, no log.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { parcelState, newRow, cellPatches, appendCheck, boxCalc, sheetStats, sheetUpdateMessage, sheetReady, retryNeeded, makeGaz, FIRST_DATA_ROW, type Ev, type Remit, type Fail, type ParcelState, type Block, type Gaz } from "./logic.ts";

const OWNER = "95f2d1be-6608-4456-a721-9c0b6807bc63";
const MAX_MS = 120_000;
const WA_SEND = "https://dev-muse-automaton-production.up.railway.app/api/send";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const COLS = "id,id_sale,date_order,tracking_number,type_payment,total_sale,name_customer,phone_customer,receipt_payment_url," +
  "address_customer,postcode_customer,city_customer,state_customer,delivery_status,marketer_id_staff";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const err = (e: unknown) => String((e as any)?.message || e);
const mytNow = () => new Date(Date.now() + 8 * 3600_000).toISOString();
const money = (s: unknown) => Number(String(s ?? "").replace(/[^0-9.\-]/g, "")) || 0;
const rm = (n: number) => `RM${n.toFixed(2)}`;

// Postcode -> town/state table for the address tidy (same as ajwa-keyin; PostgREST pages of 1000).
async function loadGaz(admin: any): Promise<Gaz> {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from("my_postcodes").select("postcode,town,state").order("postcode").order("town").range(from, from + 999);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  if (rows.length < 2500) throw new Error(`my_postcodes hanya ${rows.length} baris`);
  return makeGaz(rows);
}

serve(async (req) => {
  const startedAt = Date.now();
  const url = new URL(req.url);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const provided = req.headers.get("x-cron-secret") || "";
  const { data: secretRow } = await admin.from("platform_secrets").select("value").eq("key", "cron_secret").maybeSingle();
  const expected = (secretRow?.value as any)?.secret || "";
  if (!expected || provided !== expected) return json(401, { error: "unauthorized" });

  const { data: rows } = await admin.from("platform_secrets").select("key,value").in("key", ["kaussar_sheet", "ajwa_kaussar_automation"]);
  const cfg: any = Object.fromEntries((rows || []).map((r: any) => [r.key, r.value]));
  const sheet = cfg.kaussar_sheet || {};
  const conf = cfg.ajwa_kaussar_automation || {};
  const target = url.searchParams.get("target") === "test" ? "test" : undefined;
  const dry = url.searchParams.get("dry") === "1" || (!target && conf.kaussar_live !== true);
  if (url.searchParams.get("retry") === "1") {
    if (dry || target) return json(200, { retry: true, skipped: "not live" });
    const { data: last } = await admin.from("ops_automation_log").select("created_at,summary").eq("job", "kaussar-sheet-sync")
      .eq("dry", false).eq("summary->>target", "live").order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (!retryNeeded(last, Date.now())) return json(200, { retry: true, skipped: "last run ok" });
  }

  const out = {
    dry, target: target || "live", appended: [] as any[], patched: [] as any[], changes: [] as any[], remits: [] as any[],
    fails: [] as any[], orphans: [] as string[], dupes: [] as string[], box: null as any, stats: null as any, errors: [] as string[],
    notes: [] as string[], // not errors: e.g. the post-write check deferred because Google was slow
  };
  let report = "";
  try {
    if (!sheet.url || !sheet.secret) throw new Error("kaussar_sheet belum disetup");
    const proxy = async (op: string, extra: Record<string, unknown> = {}) => {
      const r = await fetch(sheet.url, {
        method: "POST", headers: { "Content-Type": "application/json" }, redirect: "follow",
        body: JSON.stringify({ secret: sheet.secret, op, tab: sheet.tab || "2026", target, ...extra }), signal: AbortSignal.timeout(60_000),
      });
      const t = await r.text();
      let j: any;
      try { j = JSON.parse(t); } catch { throw new Error(`proxy ${op}: bukan JSON (HTTP ${r.status})`); }
      if (!j?.ok) throw new Error(`proxy ${op}: ${j?.error || "gagal"}`);
      return j;
    };

    // ---- 1. Sheet ---------------------------------------------------------------------------
    // Rows are matched by tracking (column C). Read once to pick the work, and again right before
    // writing (step 4) so a sort/insert during the slow tracking.my phase cannot shift a write.
    const indexSheet = (vals: string[][]) => {
      const rowOf = new Map<string, number>(), dupes: string[] = [];
      for (let i = FIRST_DATA_ROW - 1; i < vals.length; i++) {
        const trk = String(vals[i]?.[2] ?? "").trim();
        if (!trk) continue;
        if (rowOf.has(trk)) { dupes.push(`${trk} (baris ${rowOf.get(trk)} & ${i + 1})`); continue; }
        rowOf.set(trk, i + 1);
      }
      return { rowOf, dupes };
    };
    const read = await proxy("read");
    const values: string[][] = read.values || [];
    const { rowOf } = indexSheet(values);
    const cur = (rowNo: number) => values[rowNo - 1] || [];

    // ---- 2. Orders, events, remits -----------------------------------------------------------
    const { data: bundles, error: bErr } = await admin.from("logistic_bundles").select("id").eq("owner_user_id", OWNER).ilike("name", "%kaussar%");
    if (bErr) throw bErr;
    const bundleIds = (bundles || []).map((b: any) => b.id);
    const orders: any[] = [];
    for (let from = 0; bundleIds.length; from += 1000) {
      const { data, error } = await admin.from("customer_purchases").select(COLS).eq("owner_user_id", OWNER).in("bundle_id", bundleIds)
        // Rejected keeps its tracking but never ships (final review #4)
        .not("delivery_status", "in", "(Cancelled,Rejected)").not("tracking_number", "is", null).neq("tracking_number", "")
        .order("date_order", { ascending: true }).order("id_sale", { ascending: true }).range(from, from + 999);
      if (error) throw error;
      orders.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    const byTrk = new Map<string, any>();
    for (const o of orders) { const t = String(o.tracking_number).trim(); if (!byTrk.has(t)) byTrk.set(t, o); }

    // A row already final in the sheet (Sampai/Return, paid or returned, pickup date filled) cannot change.
    const finalRow = (c: string[]) => c[1] !== "" && (c[10] === "Return" || (c[10] === "Sampai" && String(c[11] || "").startsWith("✔")));
    // Pending orders (tracking booked, not shipped yet) stay in byTrk so their rows are not reported as
    // orphans, but nothing is appended or updated until Logistic ships them (owner 2026-12-06, logic.ts sheetReady).
    const work = [...byTrk.values()].filter((o) => { const r = rowOf.get(String(o.tracking_number).trim()); return sheetReady(o.delivery_status) && (!r || !finalRow(cur(r))); });

    const evs = new Map<string, Ev[]>(), remits = new Map<string, Remit>();
    for (let i = 0; i < work.length; i += 50) {
      const ids = work.slice(i, i + 50).map((o) => o.id);
      for (let from = 0; ; from += 1000) {
        const { data, error } = await admin.from("webhook_logs")
          .select("created_at, ev:parsed_data->>event, mid:parsed_data->>matched_id, sg:request_body->>statusGroup, st:request_body->>status, remittedAt:request_body->>remittedAt")
          .eq("webhook_type", "parceldaily").in("parsed_data->>matched_id", ids).in("parsed_data->>event", ["STATUS_UPDATED", "COD_REMITTED"])
          .order("created_at", { ascending: true }).range(from, from + 999);
        if (error) throw error;
        for (const w of data || []) {
          if (w.ev === "STATUS_UPDATED" && w.sg) {
            if (!evs.has(w.mid)) evs.set(w.mid, []);
            evs.get(w.mid)!.push({ sg: String(w.sg), st: String(w.st || ""), at: new Date(w.created_at) });
          } else if (w.ev === "COD_REMITTED") {
            const at = new Date(w.remittedAt || w.created_at);
            if (!Number.isNaN(at.getTime())) remits.set(w.mid, { at });
          }
        }
        if (!data || data.length < 1000) break;
      }
    }

    // ---- 3. Wanted state per order (the slow part: tracking.my for failed/returned parcels) --------
    const wanted: { o: any; trk: string; s: ParcelState; fetched: boolean; who: any }[] = [];
    for (const o of work) {
      const trk = String(o.tracking_number).trim();
      const rowNo = rowOf.get(trk);
      const ev = evs.get(o.id) || [], remit = remits.get(o.id) || null;
      let s: ParcelState = parcelState(ev, remit, null, o.type_payment);
      let fetched = true;
      if ((s.K === "Gagal hantar" || s.K === "Return") && !(rowNo && cur(rowNo)[10] === "Return" && s.K === "Return")) {
        let fail: Fail = null;
        fetched = false;
        if (/^\d{12}$/.test(trk) && Date.now() - startedAt < MAX_MS - 20_000) {
          try { fail = failOf(await jtEvents(trk)); fetched = true; } catch (e) { out.errors.push(`tracking.my ${trk}: ${err(e)}`); }
          await sleep(1500);
        }
        s = parcelState(ev, remit, fail, o.type_payment);
      }
      wanted.push({ o, trk, s, fetched, who: { sale: o.id_sale, nama: String(o.name_customer || "").trim(), staff: o.marketer_id_staff || "", trk,
        phone: String(o.phone_customer || ""), cod: String(o.type_payment || "").toUpperCase() === "CASH" ? 0 : Number(o.total_sale) || 0 } });
    }

    // ---- 4. Fresh read, then appends + patches by tracking (final review #5) ----------------------
    // New rows need the postcode table for the address (Susu Ajwa R1-R10); without it they wait a run.
    let gaz: Gaz | null = null;
    try { gaz = await loadGaz(admin); } catch (e) { out.errors.push(`Jadual poskod gagal (${err(e)}) — baris baru ditangguh ke run seterusnya`); }
    const read2 = await proxy("read");
    const values2: string[][] = read2.values || [];
    const fresh = indexSheet(values2);
    out.dupes.push(...fresh.dupes);
    for (const [t, r] of fresh.rowOf) if (!byTrk.has(t)) out.orphans.push(`${t} (baris ${r})`);
    const appendRows: (string | number)[][] = [], appendWho: any[] = [], blocks: (Block & { trk: string })[] = [];
    for (const w of wanted) {
      const rowNo = fresh.rowOf.get(w.trk);
      const c = rowNo ? values2[rowNo - 1] || [] : [];
      if (rowNo && finalRow(c)) continue;
      // tracking.my unreachable: keep the J already in the sheet rather than dropping the reason.
      const s = !w.fetched && rowNo && c[10] === w.s.K ? { ...w.s, J: String(c[9] ?? "") } : w.s;
      if (s.K === "Gagal hantar") out.fails.push({ ...w.who, J: s.J });
      if (!rowNo) {
        if (!gaz) continue;
        appendRows.push(newRow(w.o, s, gaz));
        appendWho.push({ ...w.who, K: s.K, J: s.J, jualan: Number(w.o.total_sale) });
        continue;
      }
      const p = cellPatches(rowNo, c, s);
      if (!p.length) continue;
      blocks.push(...p.map((b) => ({ ...b, trk: w.trk }))); // the proxy refuses a block whose row no longer holds trk
      const remit = s.L === "✔ COD" && c[11] !== "✔ COD" ? s.M : "";
      out.patched.push({ ...w.who, row: rowNo, from: c[10] || "-", K: s.K, remit });
      if (c[10] !== s.K) out.changes.push({ ...w.who, row: rowNo, from: c[10] || "-", to: s.K, J: s.J }); // J = reason, for staff-alerts
      if (remit) out.remits.push({ ...w.who, row: rowNo, jualan: money(c[4]), at: s.M });
    }

    // ---- 5. Write -----------------------------------------------------------------------------
    if (!dry) {
      if (appendRows.length) {
        try {
          const a = await proxy("append", { rows: appendRows });
          // (the proxy's post-append lastDataRow is stale — checked on the re-read below instead)
          appendWho.forEach((w, i) => out.appended.push({ ...w, row: a.firstRow + i }));
        } catch (e) { out.errors.push(`Tambah baris gagal: ${err(e)}`); }
      }
      for (let i = 0; i < blocks.length; i += 200) {
        try {
          const wr = await proxy("write", { blocks: blocks.slice(i, i + 200) });
          for (const k of wr.skipped || []) out.errors.push(`Baris ${k.row} bukan lagi ${k.trk} (jumpa "${k.found}") — tidak ditulis, run seterusnya cuba semula`);
        } catch (e) { out.errors.push(`Kemas kini gagal: ${err(e)}`); }
      }
    } else {
      out.appended.push(...appendWho.map((w) => ({ ...w, row: "(ujian)" })));
    }

    // ---- 6. Box check (rows 1-3 are the owner's formulas; we only compare) ---------------------
    // Owner 10/12: the writes above are done; if Google is too slow for this check-only re-read, it is not an
    // error (the next run reads the sheet again and matches rows by tracking, so nothing is lost or doubled).
    let reread: any = null, deferred = "";
    if (!dry && (appendRows.length || blocks.length)) {
      try { reread = await proxy("read"); } catch (e) { deferred = err(e); }
    }
    if (deferred) {
      out.notes.push(`Semakan selepas tulis ditangguh (${deferred}) — run seterusnya semak semula`);
    } else {
      const after: string[][] = reread ? reread.values || [] : values2;
      if (reread && out.appended.length) out.errors.push(...appendCheck(reread, out.appended));
      out.box = boxCheck(after);
      out.stats = sheetStats(after);
    }
  } catch (e) {
    out.errors.push(err(e));
  }

  // Owner's WhatsApp per run (2026-12-06, owner: "bila masuk new order update dekat sheet... saya xnk recent
  // perubahan tu"): ONLY the new rows added (logic.ts sheetUpdateMessage). The errors / box-mismatch alarm is
  // logged, not sent; status changes, remits and the box are in the daily full report (logged only since 07/12).
  const update = dry || target ? null : sheetUpdateMessage(out.appended);
  const alarm = out.errors.length || (out.box && !out.box.ok) ? await buildReport(admin, out) : null;
  report = [update, alarm].filter(Boolean).join("\n\n");
  const summary = { ...out, ms: Date.now() - startedAt };
  // Send first, then log WITH the result (audit 09/12: the log must show whether the owner got it).
  const sent = update ? await sendWa(admin, conf.notify_phone, update) : false;
  await admin.from("ops_automation_log").insert({ job: "kaussar-sheet-sync", dry, summary: { ...summary, report, sent, ...(update && !sent ? { wa_failed: true } : {}) } });
  console.log("kaussar-sheet-sync", JSON.stringify({ dry, target: out.target, appended: out.appended.length, patched: out.patched.length, errors: out.errors.length }));
  return json(out.errors.length && !out.appended.length && !out.patched.length ? 500 : 200, { ...summary, report, sent });
});

// Box row 2 (the owner's formulas) vs the data rows recomputed by boxCalc (logic.ts, tested).
function boxCheck(values: string[][]) {
  const calc = boxCalc(values);
  const b = values[1] || [];
  const sheet = { total: money(b[0]), collection: money(b[1]), returned: money(b[2]), remaining: money(b[3]) };
  const ok = (["total", "collection", "returned", "remaining"] as const).every((k) => Math.abs(sheet[k] - calc[k]) < 0.005);
  return { ok, sheet, calc };
}

// ---- tracking.my (same source as jnt-track-sync) ------------------------------------------------
type TEv = { ts: number; s: string; l: string };
const dp = (l: string) => (l || "").replace(/^Drop Point /i, "DP ").replace(/\s+-\s+.*$/, "").trim();
const unb64 = (s: string) => {
  if (!/^[A-Za-z0-9+/]{8,}={0,2}$/.test(s)) return s;
  try { const t = atob(s); return /^[\x20-\x7E]+$/.test(t) ? t : s; } catch { return s; }
};
const reasonOf = (e?: TEv) => (e ? unb64(e.s.replace(/^(On Hold|Return Confirm|Returned|Return)\s*-\s*/i, "").trim()) : "");

async function jtEvents(awb: string): Promise<TEv[]> {
  const res = await fetch(`https://www.tracking.my/jt/${awb}`, { headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`page HTTP ${res.status}`);
  const m = (await res.text()).match(/socket\.send\("(\{.*?\})"\)/);
  if (!m) throw new Error("page has no tracking payload");
  const payload = m[1].replace(/&quot;/g, '"');
  const data: any = await new Promise((resolve) => {
    const ws = new WebSocket("wss://www.tracking.my/websocket");
    const done = (v: any) => { clearTimeout(to); try { ws.close(); } catch { /* ignore */ } resolve(v); };
    const to = setTimeout(() => done({ __err: "websocket timeout" }), 20000);
    ws.onopen = () => ws.send(payload);
    ws.onmessage = (e) => { try { done(JSON.parse(String(e.data))); } catch { done({ __err: "bad json" }); } };
    ws.onerror = () => done({ __err: "websocket error" });
    ws.onclose = (e: any) => done({ __err: `websocket closed ${e?.code ?? ""}` });
  });
  if (data?.__err) throw new Error(data.__err);
  if (!data || !Array.isArray(data.result)) throw new Error("no result");
  return data.result.filter((r: any) => r && r.status !== "sponsored" && r.timestamp)
    .map((r: any) => ({ ts: Number(r.timestamp), s: String(r.content || "").trim(), l: String(r.location || "").trim() }));
}

// Latest failed delivery attempt (an On Hold right after an On Delivery), else the return reason.
function failOf(evIn: TEv[]): Fail {
  const old = [...evIn].sort((a, b) => a.ts - b.ts);
  const fails: TEv[] = [];
  let onDel = false;
  for (const e of old) {
    if (/^On Delivery/i.test(e.s)) onDel = true;
    else if (/^On Hold/i.test(e.s)) { if (onDel) fails.push(e); onDel = false; }
    else if (!/^Arrived/i.test(e.s)) onDel = false;
  }
  const f = fails[fails.length - 1];
  const ret = old.find((e) => /^Return/i.test(e.s));
  const reason = reasonOf(f) || reasonOf(ret);
  return reason ? { reason, dp: f ? dp(f.l) : "" } : null;
}

// ---- Report (Malay, runbook Part C) ---------------------------------------------------------------
// Alarm (errors / box mismatch) — saved in the run log only (owner gets new rows only).
async function buildReport(admin: any, o: any): Promise<string> {
  const t = mytNow();
  const L: string[] = [`🧾 *AL KAUSSAR sheet* ${t.slice(8, 10)}/${t.slice(5, 7)} ${t.slice(11, 16)}` +
    (o.target === "test" ? "\n🧪 *Salinan ujian*" : "") + (o.dry ? "\n🧪 *UJIAN — sheet tidak diubah*" : "")];
  if (o.errors.length) L.push("", "❗ *Ralat*", ...o.errors.slice(0, 8).map((e: string) => `• ${e}`));
  if (o.box && !o.box.ok) {
    const s = o.box.sheet, c = o.box.calc;
    L.push("", "⚠️ *Kotak atas tak sama dengan baris*",
      `• Jualan ${rm(s.total)} vs ${rm(c.total)} · Collection ${rm(s.collection)} vs ${rm(c.collection)}`,
      `• Return ${rm(s.returned)} vs ${rm(c.returned)} · Remaining ${rm(s.remaining)} vs ${rm(c.remaining)}`);
  }
  L.push("", "🔒 Kolum Finance tidak disentuh.");
  if (o.orphans.length) L.push("", `❔ *Tracking dalam sheet tiada dalam PeningOrder* (${o.orphans.length}): ${o.orphans.slice(0, 10).join(", ")}`);
  if (o.dupes.length) L.push("", `❔ *Tracking berulang dalam sheet*: ${o.dupes.slice(0, 10).join(", ")}`);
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
