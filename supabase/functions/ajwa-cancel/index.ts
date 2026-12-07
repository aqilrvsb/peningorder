// ajwa-cancel — Logistic > Pending > Cancel / Reprocess buttons, AJWA only (owner 2026-12-07).
//
// Both buttons first ask Bizapp about the order's Bizapp order (the 6-hourly ajwa-keyin run may not have seen
// HQ's tracking yet):
//   tracked   -> write the tracking (order becomes Shipped) and say it can NOT be cancelled / reprocessed
//   cancelled -> HQ already cancelled it (CBS): record it
//   pending   -> write "BATAL - JANGAN PROSES" in the order's NOTA + NOTA DI AWB (the only cancel USERAJWA has;
//                HQ does the real cancel, Susu Ajwa 25/10 + 26/11), verify by a fresh read, WhatsApp the owner.
// Cancel: the PeningOrder order stays Pending on the old Bizapp id (cancel it in PeningOrder as usual).
// Reprocess (body.action "reprocess"): once the old Bizapp order is HQ-cancelled or BATAL-noted, the order is
// released (logic.ts releaseForRekey) and ajwa-keyin?only=<order> keys in a NEW Bizapp order at once — no dupe
// checks, NOTA "GANTI #old (BATAL)" — and puts the new id on this order (Shipped); the automation takes over.
// Auth: the caller's login (must see the order, tenant = AJWA owner), or the cron secret for a read-only check.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { bz, bzLogin, sendWa, type BzSession } from "../ajwa-keyin/bizapp.ts";
import { batalForm, bzOrderState, cancelTarget, rekeyOf, releaseForRekey, reprocessStep, PID } from "../ajwa-keyin/logic.ts";

const OWNER = "95f2d1be-6608-4456-a721-9c0b6807bc63";
const BATAL_AWB = "BATAL - JANGAN PROSES";
const COLS = "id,id_sale,name_customer,phone_customer,marketer_id_staff,bundle_id,delivery_status,tracking_number,date_processed," +
  "seos,bizapp_order_id,bizapp_keyin,pospada_date";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret" };
const reply = (body: Record<string, unknown>) => new Response(JSON.stringify(body), { status: 200, headers: { ...cors, "Content-Type": "application/json" } });
const err = (e: unknown) => String((e as any)?.message || e);
const dm = (iso: string) => { const s = new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString(); return `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)}`; };
const todayYmd = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const one = (v: any) => (Array.isArray(v) ? v[0] : v) || {};
const isBizId = (v: string) => /^[0-9]+$/.test(v);
const CHANGED = "Order berubah semasa proses (mungkin sedang di-key in automation) — cuba lagi selepas 5 minit.";

// The BATAL note on an untracked Bizapp order: copy every value, change only the two notes, verify by a fresh read.
type Batal = { ok: true; fields: number } | { ok: false; why: string; written: boolean };
async function writeBatal(s: BzSession, bizId: string, note: string, dry: boolean): Promise<Batal> {
  const d = one(await bz("TRACK_GET_ORDER_DETAILS", { DOMAIN: "", pid: PID, orderid: bizId, TOKEN: s.TOKEN }));
  const fb = batalForm(d, bizId, note, BATAL_AWB, s.TOKEN);
  if ("error" in fb) return { ok: false, why: fb.error, written: false };
  const fields = Object.keys(fb.form).length;
  if (dry) return { ok: true, fields };
  let resp: any = null;
  try { resp = await bz("TRACK_UPDATE_ORDER_MULTIPLE_NEW", fb.form, 45_000); } catch (e) { resp = { __error: err(e) }; }
  const d2 = one(await bz("TRACK_GET_ORDER_DETAILS", { DOMAIN: "", pid: PID, orderid: bizId, TOKEN: s.TOKEN }));
  const noted = String(d2.note || "").trim() === note && String(d2.noteonawb || "").trim() === BATAL_AWB;
  const moved = ["customername", "hpno", "productid", "productid2", "actualsellingprice", "jenispenghantaran"].filter((f) => String(d2[f] ?? "") !== String(d[f] ?? ""));
  if (!noted) return { ok: false, written: true, why: `Nota BATAL tidak berjaya ditulis di Bizapp #${bizId} (respons ${JSON.stringify(resp).slice(0, 80)})` };
  if (moved.length) return { ok: false, written: true, why: `Nota BATAL ditulis di Bizapp #${bizId} tapi medan lain berubah (${moved.join(", ")}) — semak Bizapp` };
  return { ok: true, fields };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const url = new URL(req.url);
  const SUPA = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(SUPA, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let by = "system";
  let dry = url.searchParams.get("dry") === "1";
  const body = await req.json().catch(() => ({}));
  const purchaseId = String(body?.purchaseId || "");
  const RP = body?.action === "reprocess";
  const verb = RP ? "reprocess" : "cancel";
  const log = (summary: Record<string, unknown>) =>
    admin.from("ops_automation_log").insert({ job: "ajwa-cancel", dry, summary: { ...summary, action: verb, by } }).then(() => {}, () => {});
  try {
    const { data: sec } = await admin.from("platform_secrets").select("value").eq("key", "cron_secret").maybeSingle();
    const cronSecret = String((sec?.value as any)?.secret || "");
    const cron = req.headers.get("x-cron-secret") || "";
    if (cron) {
      if (!cronSecret || cron !== cronSecret) return reply({ ok: false, message: "unauthorized" });
      dry = true; // the cron secret can only check, never write
    } else {
      const user = createClient(SUPA, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
      const { data: { user: u } } = await user.auth.getUser();
      if (!u) return reply({ ok: false, message: "Sila log masuk semula." });
      const { data: tenant } = await user.rpc("tenant_owner");
      if (tenant !== OWNER) return reply({ ok: false, message: "Butang ini hanya untuk akaun AJWA." });
      // Same visibility as the Pending tab: the caller must be able to read the order.
      const { data: seen } = await user.from("customer_purchases").select("id").eq("id", purchaseId).maybeSingle();
      if (!seen) return reply({ ok: false, message: "Order tidak dijumpai." });
      const { data: p } = await admin.from("profiles").select("username").eq("id", u.id).maybeSingle();
      by = String(p?.username || u.id);
    }
    if (!purchaseId) return reply({ ok: false, message: "purchaseId diperlukan." });

    const { data: r } = await admin.from("customer_purchases").select(COLS).eq("id", purchaseId).eq("owner_user_id", OWNER).maybeSingle();
    if (!r) return reply({ ok: false, message: "Order tidak dijumpai." });
    const { data: bun } = await admin.from("logistic_bundles").select("name").eq("id", r.bundle_id).maybeSingle();
    if (!/ajwa/i.test(String(bun?.name || ""))) return reply({ ok: false, message: "Butang ini hanya untuk order AJWA." });
    // The cron-secret probe is read-only (dry), so it may also check a Shipped untracked order end to end.
    if (r.delivery_status !== "Pending" && !(cron && r.delivery_status === "Shipped")) return reply({ ok: false, message: `Hanya order Pending boleh di-${verb}.` });
    if (String(r.tracking_number || "").trim()) return reply({ ok: false, message: `Order ini sudah ada tracking ${r.tracking_number} — tidak boleh ${verb}.` });
    if (String(r.bizapp_order_id || "").startsWith("LOCK:")) return reply({ ok: false, message: "Order ini sedang di-key in Bizapp oleh automation. Cuba lagi selepas 5 minit." });
    if (RP && r.pospada_date) return reply({ ok: false, message: "Order pospada — tekan Process dulu." });
    const bizId = cancelTarget(r);
    if (!bizId) {
      return reply({ ok: false, message: RP ? "Order ini belum pernah di-key in Bizapp — automation akan key in seperti biasa pada run seterusnya."
        : "Order ini belum di-key in Bizapp — tiada order Bizapp untuk dibatalkan." });
    }
    const k = r.bizapp_keyin || {};
    // Released by an earlier Reprocess whose key-in did not happen yet (held / failed): the old id is only in rekey_of.
    // Cancel (or a shipped old order) puts the order back on the old id, so it is not keyed in again.
    const released = !!rekeyOf(r);
    const { rekey_of: _o, rekey_at: _a, ...kBase } = k;
    // Every write re-checks the Bizapp id read above: never overwrite a key-in that claimed the order meanwhile.
    const sameBiz = (q: any) => (r.bizapp_order_id ? q.eq("bizapp_order_id", r.bizapp_order_id) : q.is("bizapp_order_id", null));
    const write = async (patch: Record<string, unknown>, extra: (q: any) => any = (q) => q) => {
      const { data, error } = await extra(sameBiz(admin.from("customer_purchases").update(patch).eq("id", r.id).eq("owner_user_id", OWNER))).select("id");
      if (error) throw error;
      return !!data?.length;
    };
    const staff = r.marketer_id_staff || "-";
    const nama = String(r.name_customer || "").trim();

    const { data: secs } = await admin.from("platform_secrets").select("key,value").in("key", ["bizapp_ajwa", "ajwa_kaussar_automation"]);
    const cfg: any = Object.fromEntries((secs || []).map((x: any) => [x.key, x.value]));
    const notify = String(cfg.ajwa_kaussar_automation?.notify_phone || "");
    const s = await bzLogin(cfg.bizapp_ajwa || {});
    const hit = (await s.doneBy(bizId)).find((x) => String(x.id) === bizId);
    const inPending = hit ? false : (await s.pendingList()).some((x) => String(x.id) === bizId);
    const st = bzOrderState(hit, inPending, r.phone_customer);
    const now = new Date().toISOString();
    const noted = k.cancel?.biz === bizId && !!k.cancel?.note;

    if (st.state === "tracked") {
      if (!dry) {
        const patch: Record<string, unknown> = { tracking_number: st.trk, delivery_status: "Shipped", bizapp_order_id: bizId };
        if (!r.date_processed) patch.date_processed = todayYmd();
        if (released) { patch.bizapp_keyin = kBase; patch.seos = `Dah key in Bizapp #${bizId}`; } // the old order shipped: no re-key
        if (!await write(patch, (q) => q.eq("delivery_status", "Pending").or('tracking_number.is.null,tracking_number.eq.""'))) return reply({ ok: false, message: CHANGED });
      }
      await log({ sale: r.id_sale, bizId, state: "tracked", ok: false });
      return reply({ ok: false, tracked: true, trk: st.trk, dry,
        message: `Bizapp #${bizId} sudah ada tracking ${st.trk} — order ini TIDAK boleh ${RP ? "reprocess" : "cancel/reject"}. Tracking sudah dikemas kini (order jadi Shipped).` +
        ` Terlambat — parcel #${bizId} trk ${st.trk} sudah dicetak; untuk hentikan, minta HQ/J&T tahan sebelum pickup.` });
    }

    // ---- Cancel -----------------------------------------------------------------------------------------------
    if (!RP) {
      if (st.state === "cancelled") {
        if (!dry) {
          const cancel = { ...(k.cancel?.biz === bizId ? k.cancel : { biz: bizId, at: now, by }), done_at: now };
          // The seos no longer says "Dah key in Bizapp #N": the id stays in bizapp_order_id (an order keyed by hand
          // had it only in seos) so the order is never picked up again as a fresh key-in.
          if (!await write({ bizapp_keyin: { ...kBase, cancel }, seos: `Bizapp #${bizId} dibatalkan HQ`, bizapp_order_id: bizId })) return reply({ ok: false, message: CHANGED });
        }
        await log({ sale: r.id_sale, bizId, state: "cancelled", ok: true });
        return reply({ ok: true, cancelled: true, dry, message: `Bizapp #${bizId} sudah dibatalkan HQ. Tekan Reprocess jika mahu key in order baru.` });
      }
      if (st.state !== "pending") {
        const why = st.state === "other" ? st.why : `Bizapp #${bizId} tidak dijumpai dalam senarai pending atau selesai — semak Bizapp`;
        await log({ sale: r.id_sale, bizId, state: st.state, ok: false, why });
        return reply({ ok: false, dry, message: why });
      }
      if (noted) {
        // A Reprocess left this order released (its key-in did not happen): Cancel stops that re-key too.
        if (released && !dry && !await write({ bizapp_keyin: kBase, seos: `CANCEL: nota BATAL di Bizapp #${bizId} — tunggu HQ batalkan`, bizapp_order_id: bizId })) {
          return reply({ ok: false, message: CHANGED });
        }
        return reply({ ok: true, requested: true, dry, message: `Nota BATAL sudah ditulis di Bizapp #${bizId} pada ${dm(k.cancel.at)} — masih menunggu HQ batalkan.` +
          (released ? " Reprocess dibatalkan (order baru tidak akan di-key in)." : "") });
      }

      const note = `BATAL - JANGAN PROSES. Order dibatalkan di PeningOrder (${r.id_sale}, staff ${staff}). Mohon HQ batalkan order ini.`;
      const b = await writeBatal(s, bizId, note, dry);
      if (!b.ok) {
        if (b.written) await sendWa(admin, notify, `⚠️ AJWA Cancel ${r.id_sale} (${staff}): ${b.why}. Mohon minta HQ batalkan #${bizId} secara manual.`);
        await log({ sale: r.id_sale, bizId, state: "pending", ok: false, why: b.why });
        return reply({ ok: false, dry, message: b.written ? `${b.why}. Minta HQ batalkan #${bizId} secara manual.` : b.why });
      }
      if (dry) return reply({ ok: true, dry: true, state: "pending", fields: b.fields, message: `Boleh cancel: Bizapp #${bizId} belum ada tracking (ujian — tiada apa ditulis).` });
      const saved = await write({ bizapp_keyin: { ...kBase, cancel: { biz: bizId, at: now, by, note: true } },
        seos: `CANCEL: nota BATAL di Bizapp #${bizId} — tunggu HQ batalkan`, bizapp_order_id: bizId });
      const sent = await sendWa(admin, notify,
        `🛑 AJWA Cancel: ${r.id_sale} ${nama} (${staff}) — nota "${BATAL_AWB}" sudah ditulis di Bizapp #${bizId}. Mohon minta HQ batalkan #${bizId}.`);
      await log({ sale: r.id_sale, bizId, state: "pending", ok: true, sent, saved });
      return reply({ ok: true, requested: true, message: `Nota "${BATAL_AWB}" ditulis di Bizapp #${bizId}. HQ perlu batalkan order ini — ` +
        (sent ? "owner sudah dimaklumkan melalui WhatsApp." : "WhatsApp owner GAGAL dihantar, maklumkan HQ sendiri.") });
    }

    // ---- Reprocess ----------------------------------------------------------------------------------------------
    const step = reprocessStep(st, noted);
    if ("stop" in step) {
      await log({ sale: r.id_sale, bizId, state: st.state, ok: false, why: step.stop });
      return reply({ ok: false, dry, message: step.stop });
    }
    let cancel: any = k.cancel?.biz === bizId ? k.cancel : undefined;
    if (st.state === "cancelled") cancel = { ...(cancel || { biz: bizId, at: now, by }), done_at: now };
    let batalNow = false;
    if (step.go === "note") {
      const note = `BATAL - JANGAN PROSES. Order diganti dengan order baru di PeningOrder (${r.id_sale}, staff ${staff}). Mohon HQ batalkan order ini.`;
      const b = await writeBatal(s, bizId, note, dry);
      if (!b.ok) {
        if (b.written) await sendWa(admin, notify, `⚠️ AJWA Reprocess ${r.id_sale} (${staff}): ${b.why}. Order baru TIDAK di-key in. Mohon minta HQ batalkan #${bizId} secara manual.`);
        await log({ sale: r.id_sale, bizId, state: "pending", ok: false, why: b.why });
        return reply({ ok: false, dry, message: `${b.why}. Order baru TIDAK di-key in.` });
      }
      cancel = { biz: bizId, at: now, by, note: true };
      batalNow = !dry;
    }
    if (dry) {
      return reply({ ok: true, dry: true, state: st.state, message: `Boleh reprocess: Bizapp lama #${bizId} ` +
        (st.state === "cancelled" ? "sudah dibatalkan HQ" : noted ? "sudah ada nota BATAL" : "belum ada tracking — nota BATAL akan ditulis dulu") +
        ", kemudian order baru di-key in (ujian — tiada apa ditulis)." });
    }
    // The BATAL note was written: the owner must ask HQ to cancel the old order, whatever the key-in result.
    const tellBatal = (result: string) => batalNow ? sendWa(admin, notify,
      `🔁 AJWA Reprocess: ${r.id_sale} ${nama} (${staff}) — nota "${BATAL_AWB}" ditulis di Bizapp lama #${bizId}; ${result}. Mohon minta HQ batalkan #${bizId}.`) : Promise.resolve(false);

    // Release the order and key in the new Bizapp order now (the same code path as the 6-hourly run).
    if (!await write(releaseForRekey(kBase, bizId, now, cancel), (q) => q.eq("delivery_status", "Pending").is("pospada_date", null)
      .or('tracking_number.is.null,tracking_number.eq.""'))) {
      await tellBatal("order baru TIDAK di-key in (order berubah semasa proses)");
      await log({ sale: r.id_sale, bizId, state: st.state, ok: false, why: "changed", batal: batalNow });
      return reply({ ok: false, message: CHANGED + (batalNow ? ` (Nota BATAL sudah ditulis di #${bizId}.)` : "") });
    }
    let kr: any = {};
    try {
      const resp = await fetch(`${SUPA}/functions/v1/ajwa-keyin?only=${r.id}`, { method: "POST",
        headers: { "x-cron-secret": cronSecret, "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(110_000) });
      kr = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
    } catch (e) { kr = { error: err(e) }; }
    const { data: after } = await admin.from("customer_purchases").select("bizapp_order_id").eq("id", r.id).maybeSingle();
    const newId = String(after?.bizapp_order_id || "");
    const oldNote = st.state === "cancelled" ? "" : ` Nota BATAL ada di #${bizId} — HQ perlu batalkan order lama.`;
    let ok = false, message: string;
    if (isBizId(newId) && newId !== bizId) {
      ok = true;
      message = `Order baru Bizapp #${newId} di-key in (ganti #${bizId}). Order jadi Shipped — tracking dikemas kini oleh automation bila HQ proses.${oldNote}`;
    } else if (newId.startsWith("LOCK:")) {
      const why = kr.locked?.[0]?.why || "";
      message = `Key in order baru TIDAK PASTI (${newId}) — semak Bizapp ikut no telefon SEBELUM key in manual.${why ? ` ${why}` : ""}`;
    } else {
      const why = kr.held?.[0]?.why || kr.locked?.[0]?.why || kr.errors?.[0] || kr.error || (kr.dry ? "mod ujian (ajwa_live off)" : "tiada respons");
      message = `Order dilepaskan untuk key in semula tetapi belum di-key in: ${why}. Automation akan cuba lagi pada run seterusnya (atau tekan Reprocess sekali lagi).${oldNote}`;
    }
    await tellBatal(ok ? `order baru #${newId} sudah di-key in` : `order baru BELUM di-key in (${message.slice(0, 120)})`);
    await log({ sale: r.id_sale, bizId, state: st.state, ok, newId, batal: batalNow, keyin: { held: kr.held?.length || 0, errors: kr.errors || kr.error || null } });
    return reply({ ok, reprocessed: ok, newId: ok ? newId : null, message });
  } catch (e) {
    await log({ purchaseId, ok: false, error: err(e) });
    return reply({ ok: false, message: `Ralat: ${err(e)}` });
  }
});
