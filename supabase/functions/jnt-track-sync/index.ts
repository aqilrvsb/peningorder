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
//   Delivered            -> Success, seo + seos 'Successful Delivery' (owner 07/12); COD with no date_payment
//                           also gets date_payment = delivery date + cod_remit_manual = true; received by
//                           someone else -> nota_staff += ' | DLV dd/mm: diterima <who>' (logic.ts successPatch)
//   Return (first event) -> Return, date_return, seos 'Returned to Sender', nota_staff += ' | RTS dd/mm: reason'
//   otherwise            -> seos text only (failed attempts / menunggu pickup / problem / in transit)
//   no events            -> skipped, never guessed
// Touches rows still 'Shipped', and a Return it set (not by hand) until J&T's final event: "Returned" ends it,
// a Delivered without "Returned" is only flagged (jnt_final, 23:20 report). jnt_last_ev_at = newest J&T event.
// Never sends WhatsApp.
//
// Schedule (owner 07/12: 100% tracking.my, try again a minute later when it refuses; Susu Ajwa's design, logic.ts):
// pg_cron calls this EVERY MINUTE. Each run reads at most BATCH due parcels (never read / read > 4 h ago, a failed
// one again after 10 min), one at a time with a 3–6 s gap. A refusal (too_many_requests / HTTP 429) stops the run
// and sets a cooldown 1→2→4→8→15→30 min (platform_secrets 'jnt_track_state'); a lease there stops overlapping runs.
// A failed read changes nothing on the order (only jnt_try_at); jnt_ok_at = last successful read, and the 23:20
// daily report lists parcels not read for > 12 h.
//
// Auth: header x-cron-secret = platform_secrets.cron_secret. ?dry=1 computes without writing.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  BATCH, classify, gapMs, isDue, isLimited, lastEvAt, mergeDue, nextCooldown, ownJntEvent, returnWatch, successPatch,
  type Ev, type OwnJntEvent,
} from "./logic.ts";

// Who gets synced: owner + bundle name pattern (skip_courier bundles only).
const TARGETS = [{ owner: "95f2d1be-6608-4456-a721-9c0b6807bc63", bundleLike: "%ajwa%" }];

// BYOC J&T (owner 20/12): parcels a client booked with its OWN J&T account (pd_order_id 'own:jnt:…',
// parceldaily-order). Read here on the same budget and lease, then posted to courier-webhook (?c=jnt) as a
// status group, so they are applied exactly like Ninja Van / Pos Laju BYOC (logic.ts ownJntEvent).
const OWN_RE = /^[A-Z0-9]{10,20}$/i;

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const JT_RE = /^\d{12}$/;
const MAX_MS = 90_000;            // no new parcel after this (edge wall-clock limit)
const LEASE_MS = 150_000;         // a crashed run's lease frees itself after this
const STATE_KEY = "jnt_track_state";
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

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

// A failed read fetches the page again once (fresh signed payload); a refusal stops at once.
async function readEvents(trk: string): Promise<{ ev: Ev[] | null; why: string }> {
  let ev: Ev[] | null = null, why = "";
  for (let attempt = 0; attempt < 2 && !ev; attempt++) {
    if (attempt) await sleep(2000);
    try { ev = await fetchEvents(trk); } catch (e) { why = String((e as any)?.message || e); if (isLimited(why)) break; }
  }
  return { ev, why };
}

// BYOC J&T: hand one parcel's status to courier-webhook (the Ninja Van / Pos Laju BYOC path).
async function postOwnEvent(token: string | undefined, cronSecret: string, tracking: string, e: OwnJntEvent): Promise<{ ok: boolean; action: string }> {
  if (!token) return { ok: false, action: "no_webhook_token" };
  try {
    const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/courier-webhook?c=jnt&t=${token}`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-cron-secret": cronSecret },
      body: JSON.stringify({ tracking, group: e.group, detail: e.detail }), signal: AbortSignal.timeout(20000),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || j?.error) return { ok: false, action: String(j?.error || `HTTP ${res.status}`).slice(0, 120) };
    return { ok: true, action: String(j?.action || "ok") };
  } catch (err) {
    return { ok: false, action: `post_failed: ${String((err as any)?.message || err).slice(0, 80)}` };
  }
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
  const counts = { checked: 0, success: 0, return: 0, seos_updated: 0, unchanged: 0, skipped: 0, flagged: 0, errors: 0, own_posted: 0 };
  let leased = false;

  try {
    // 1. tracking.my refused recently: wait out the cooldown.
    const { data: stRow, error: sErr } = await admin.from("platform_secrets").select("value").eq("key", STATE_KEY).maybeSingle();
    if (sErr) throw sErr;
    const state: any = stRow?.value || { step: 0 };
    if (state.cooldown_until && Date.now() < Date.parse(state.cooldown_until)) return json(200, { dry, cooldown_until: state.cooldown_until });

    // 2. Due parcels, oldest read first.
    type Item = { r: any; owner: string; own?: boolean; jnt_ok_at?: string | null };
    const due: Item[] = [];
    for (const t of TARGETS) {
      const { data: bundles, error: bErr } = await admin.from("logistic_bundles").select("id")
        .eq("owner_user_id", t.owner).eq("skip_courier", true).ilike("name", t.bundleLike);
      if (bErr) throw bErr;
      const ids = (bundles || []).map((b: any) => b.id);
      if (!ids.length) continue;
      const { data: rows, error: oErr } = await admin.from("customer_purchases")
        .select("id, id_sale, delivery_status, tracking_number, type_payment, kurier, date_payment, nota_staff, seos, jnt_ok_at, jnt_try_at")
        .eq("owner_user_id", t.owner).in("bundle_id", ids)
        // Shipped, plus a Return set by this sync (not by hand) until J&T's final event (Susu Ajwa #1)
        .or("delivery_status.eq.Shipped,and(delivery_status.eq.Return,jnt_final.is.null,delivery_status_manual.eq.false)")
        .not("tracking_number", "is", null).order("jnt_ok_at", { ascending: true, nullsFirst: true })
        .order("date_order", { ascending: true }).limit(1000);
      if (oErr) throw oErr;
      for (const r of rows || []) {
        if (JT_RE.test(String(r.tracking_number || "").trim()) && isDue(r, Date.now())) due.push({ r, owner: t.owner, jnt_ok_at: r.jnt_ok_at });
      }
    }
    // 2b. BYOC J&T: every client with a J&T row in Kurier Sendiri (switched off too — parcels already booked
    //     still need their status). Pending / Shipped, and a Return until it is back at the sender.
    const { data: jntCfgs, error: cErr } = await admin.from("own_courier_config").select("owner_user_id, webhook_token").eq("courier", "jnt");
    if (cErr) throw cErr;
    const tokens = new Map<string, string>((jntCfgs || []).map((c: any) => [c.owner_user_id, c.webhook_token]));
    const ownDue: Item[] = [];
    if (tokens.size) {
      const { data: rows, error: wErr } = await admin.from("customer_purchases")
        .select("id, id_sale, owner_user_id, delivery_status, tracking_number, tracking_number_2, seos, seos_2, jnt_ok_at, jnt_try_at")
        .in("owner_user_id", [...tokens.keys()]).like("pd_order_id", "own:jnt:%")
        .or("delivery_status.in.(Pending,Shipped),and(delivery_status.eq.Return,jnt_final.is.null)")
        .not("tracking_number", "is", null).order("jnt_ok_at", { ascending: true, nullsFirst: true }).limit(1000);
      if (wErr) throw wErr;
      for (const r of rows || []) {
        if (OWN_RE.test(String(r.tracking_number || "").trim()) && isDue(r, Date.now())) ownDue.push({ r, owner: r.owner_user_id, own: true, jnt_ok_at: r.jnt_ok_at });
      }
    }
    const all = mergeDue(due, ownDue);
    const queue = all.slice(0, BATCH);
    if (!queue.length) return json(200, { dry, due: 0 });

    // 3. Lease: one run at a time (the cron fires every minute).
    if (!dry) {
      const nowIso = new Date().toISOString();
      const { data: got, error: lErr } = await admin.from("platform_secrets")
        .update({ value: { ...state, lease_until: new Date(Date.now() + LEASE_MS).toISOString() } })
        .eq("key", STATE_KEY).or(`value->>lease_until.is.null,value->>lease_until.lt."${nowIso}"`).select("key");
      if (lErr) throw lErr;
      if (!got?.length) return json(200, { dry, busy: true, due: all.length });
      leased = true;
    }

    // 4. Read each parcel; a refusal stops the run.
    let limited = false;
    for (let k = 0; k < queue.length; k++) {
      if (Date.now() - startedAt > MAX_MS) break;
      if (k) await sleep(gapMs(Math.random()));
      const { r, owner, own } = queue[k];
      const trk = String(r.tracking_number).trim();

      if (own) {
        // BYOC J&T: box 1 (+ box 2 of a "2 Tracking" order) → courier-webhook, like Ninja Van / Pos Laju.
        // Only a changed status is posted; jnt_ok_at moves on only when every box was read and posted.
        const byId = (q: any) => q.eq("id", r.id).eq("owner_user_id", owner);
        if (!dry) await byId(admin.from("customer_purchases").update({ jnt_try_at: new Date().toISOString() }));
        const trk2 = String(r.tracking_number_2 || "").trim();
        const boxes = [{ trk, prev: r.seos }, ...(trk2 && trk2 !== trk && OWN_RE.test(trk2) ? [{ trk: trk2, prev: r.seos_2 }] : [])];
        let allEv: Ev[] = [], jntFinal: string | null = null, failed = false;
        for (let b = 0; b < boxes.length && !failed; b++) {
          if (b) await sleep(gapMs(Math.random()));
          const { ev, why } = await readEvents(boxes[b].trk);
          if (!ev) {
            failed = true;
            if (isLimited(why)) { limited = true; out.push({ sale: r.id_sale, trk: boxes[b].trk, result: "limited", why }); }
            else { counts.errors++; out.push({ sale: r.id_sale, trk: boxes[b].trk, result: "fetch_failed", why }); }
            break;
          }
          counts.checked++;
          allEv = allEv.concat(ev);
          const e = ownJntEvent(ev);
          if (b === 0 && e?.group === "Returned") jntFinal = e.final; // back at the sender: no more reads
          if (!e) { counts.skipped++; continue; }
          if (String(boxes[b].prev || "") === e.detail) { counts.unchanged++; continue; }
          const p = dry ? { ok: true, action: "dry" } : await postOwnEvent(tokens.get(owner), expected, boxes[b].trk, e);
          if (!p.ok) { failed = true; counts.errors++; out.push({ sale: r.id_sale, trk: boxes[b].trk, result: "post_failed", why: p.action }); break; }
          counts.own_posted++; out.push({ sale: r.id_sale, trk: boxes[b].trk, result: `own:${e.group}`, action: p.action });
        }
        if (limited) break;
        if (!failed && !dry) {
          const { error } = await byId(admin.from("customer_purchases").update({
            jnt_ok_at: new Date().toISOString(), jnt_last_ev_at: lastEvAt(allEv), ...(jntFinal ? { jnt_final: jntFinal } : {}),
          }));
          if (error) { counts.errors++; out.push({ sale: r.id_sale, trk, result: "error", error: error.message }); }
        }
        continue;
      }

      const guard = (q: any) => q.eq("id", r.id).eq("owner_user_id", owner).eq("delivery_status", r.delivery_status);
      if (!dry) await guard(admin.from("customer_purchases").update({ jnt_try_at: new Date().toISOString() }));
      const { ev, why } = await readEvents(trk);
      if (!ev) {
        if (isLimited(why)) { limited = true; out.push({ sale: r.id_sale, trk, result: "limited", why }); break; }
        counts.errors++; out.push({ sale: r.id_sale, trk, result: "fetch_failed", why }); // order untouched; retried in 10 min
        continue;
      }
      counts.checked++;
      try {
        const ok = { jnt_ok_at: new Date().toISOString(), jnt_last_ev_at: lastEvAt(ev) };
        if (r.delivery_status === "Return") {
          // A Return is only watched for its final event: "Returned" (back at the sender) ends it; a Delivered
          // without "Returned" is flagged to the owner (23:20 report), never changed automatically.
          const w = returnWatch(ev);
          if (!dry) { const { error } = await guard(admin.from("customer_purchases").update({ ...ok, ...(w.final ? { jnt_final: w.final } : {}) })); if (error) throw error; }
          if (w.final === "Delivered") { counts.flagged++; out.push({ sale: r.id_sale, trk, result: "return_delivered", note: w.note }); }
          else counts.unchanged++;
          continue;
        }
        const v = classify(ev);
        if (v.kind === "skip" || (v.kind === "seos" && (r.seos || "") === v.seos)) {
          if (v.kind === "skip") { counts.skipped++; out.push({ sale: r.id_sale, trk, result: "skip", note: v.note }); } else counts.unchanged++;
          if (!dry) { const { error } = await guard(admin.from("customer_purchases").update(ok)); if (error) throw error; }
        } else if (v.kind === "seos") {
          if (!dry) { const { error } = await guard(admin.from("customer_purchases").update({ seos: v.seos, ...ok })); if (error) throw error; }
          counts.seos_updated++; out.push({ sale: r.id_sale, trk, result: "seos", seos: v.seos });
        } else if (v.kind === "success") {
          const patch = { ...successPatch(r, v.date, v.who), ...ok };
          if (!dry) { const { error } = await guard(admin.from("customer_purchases").update(patch)); if (error) throw error; }
          counts.success++; out.push({ sale: r.id_sale, trk, result: "Success", date: v.date, cod: "date_payment" in patch, note: v.note });
        } else {
          const nota = `${r.nota_staff || ""} | RTS ${v.date.slice(8, 10)}/${v.date.slice(5, 7)}: ${v.reason}`;
          const w = returnWatch(ev); // already back at the sender (or delivered after the return) -> no more reads
          const patch = { delivery_status: "Return", date_return: v.date, seos: "Returned to Sender", nota_staff: nota, ...ok, ...(w.final ? { jnt_final: w.final } : {}) };
          if (!dry) { const { error } = await guard(admin.from("customer_purchases").update(patch)); if (error) throw error; }
          counts.return++; out.push({ sale: r.id_sale, trk, result: "Return", date: v.date, reason: v.reason });
        }
      } catch (e) { counts.errors++; out.push({ sale: r.id_sale, trk, result: "error", error: String((e as any)?.message || e) }); }
    }

    // 5. Backoff state; the lease is released.
    let cooldown_until: string | null = null;
    if (!dry) {
      const next: any = limited ? nextCooldown(state.step || 0, Date.now()) : { step: 0 };
      cooldown_until = limited ? next.until : null;
      const { error: wErr } = await admin.from("platform_secrets")
        .update({ value: { step: next.step, ...(cooldown_until ? { cooldown_until } : {}), lease_until: null } }).eq("key", STATE_KEY);
      if (wErr) throw wErr;
      leased = false;
    }
    const summary = { dry, ms: Date.now() - startedAt, due: all.length, own_due: ownDue.length, ...counts, limited, cooldown_until, changes: out };
    console.log("jnt-track-sync", JSON.stringify({ dry, due: all.length, own_due: ownDue.length, ...counts, limited }));
    if (!dry) await admin.from("ops_automation_log").insert({ job: "jnt-track-sync", dry, summary });
    return json(200, summary);
  } catch (e) {
    console.error("jnt-track-sync error:", e);
    if (leased) await admin.from("platform_secrets").update({ value: { step: 0, lease_until: null } }).eq("key", STATE_KEY);
    return json(500, { error: String((e as any)?.message || e), ...counts, changes: out });
  }
});
