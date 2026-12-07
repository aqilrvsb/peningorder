// ajwa-cancel — Logistic > Pending > Cancel, AJWA only (owner 2026-12-07).
//
// The 6-hourly ajwa-keyin run may not have seen HQ's tracking yet, so Cancel first asks Bizapp directly:
//   tracked   -> write the tracking (order becomes Shipped) and say it can NOT be cancelled
//   cancelled -> HQ already cancelled it (CBS): record it
//   pending   -> write "BATAL - JANGAN PROSES" in the order's NOTA + NOTA DI AWB (the only cancel USERAJWA has;
//                HQ does the real cancel, Susu Ajwa 25/10 + 26/11), verify by a fresh read, WhatsApp the owner.
// The PeningOrder order stays Pending: clear Parcel Status (Edit) to key in a new order, or cancel it as usual.
// Auth: the caller's login (must see the order, tenant = AJWA owner), or the cron secret for a ?dry=1 check.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { bz, bzLogin, sendWa } from "../ajwa-keyin/bizapp.ts";
import { batalForm, bzOrderState, cancelTarget, PID } from "../ajwa-keyin/logic.ts";

const OWNER = "95f2d1be-6608-4456-a721-9c0b6807bc63";
const BATAL_AWB = "BATAL - JANGAN PROSES";
const COLS = "id,id_sale,name_customer,phone_customer,marketer_id_staff,bundle_id,delivery_status,tracking_number,date_processed," +
  "seos,bizapp_order_id,bizapp_keyin";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret" };
const reply = (body: Record<string, unknown>) => new Response(JSON.stringify(body), { status: 200, headers: { ...cors, "Content-Type": "application/json" } });
const err = (e: unknown) => String((e as any)?.message || e);
const dm = (iso: string) => { const s = new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString(); return `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)}`; };
const todayYmd = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const one = (v: any) => (Array.isArray(v) ? v[0] : v) || {};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const url = new URL(req.url);
  const SUPA = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(SUPA, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let by = "system";
  let dry = url.searchParams.get("dry") === "1";
  const body = await req.json().catch(() => ({}));
  const purchaseId = String(body?.purchaseId || "");
  const log = (summary: Record<string, unknown>) =>
    admin.from("ops_automation_log").insert({ job: "ajwa-cancel", dry, summary: { ...summary, by } }).then(() => {}, () => {});
  try {
    const cron = req.headers.get("x-cron-secret") || "";
    if (cron) {
      const { data: s } = await admin.from("platform_secrets").select("value").eq("key", "cron_secret").maybeSingle();
      if (!(s?.value as any)?.secret || cron !== (s?.value as any).secret) return reply({ ok: false, message: "unauthorized" });
      dry = true; // the cron secret can only check, never write
    } else {
      const user = createClient(SUPA, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
      const { data: { user: u } } = await user.auth.getUser();
      if (!u) return reply({ ok: false, message: "Sila log masuk semula." });
      const { data: tenant } = await user.rpc("tenant_owner");
      if (tenant !== OWNER) return reply({ ok: false, message: "Cancel AJWA hanya untuk akaun AJWA." });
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
    if (!/ajwa/i.test(String(bun?.name || ""))) return reply({ ok: false, message: "Cancel ini hanya untuk order AJWA." });
    // The cron-secret probe is read-only (dry), so it may also check a Shipped untracked order end to end.
    if (r.delivery_status !== "Pending" && !(cron && r.delivery_status === "Shipped")) return reply({ ok: false, message: "Hanya order Pending boleh di-cancel." });
    if (String(r.tracking_number || "").trim()) return reply({ ok: false, message: `Order ini sudah ada tracking ${r.tracking_number} — tidak boleh cancel.` });
    if (String(r.bizapp_order_id || "").startsWith("LOCK:")) return reply({ ok: false, message: "Order ini sedang di-key in Bizapp oleh automation. Cuba lagi selepas 5 minit." });
    const bizId = cancelTarget(r);
    if (!bizId) return reply({ ok: false, message: "Order ini belum di-key in Bizapp — tiada order Bizapp untuk dibatalkan." });
    const k = r.bizapp_keyin || {};
    // Released for re-key (Parcel Status cleared): the old id lives only in bizapp_keyin.rekey_of.
    const released = !r.bizapp_order_id && !/Dah key in Bizapp #/i.test(String(r.seos || ""));

    const { data: secs } = await admin.from("platform_secrets").select("key,value").in("key", ["bizapp_ajwa", "ajwa_kaussar_automation"]);
    const cfg: any = Object.fromEntries((secs || []).map((x: any) => [x.key, x.value]));
    const s = await bzLogin(cfg.bizapp_ajwa || {});
    const hit = (await s.doneBy(bizId)).find((x) => String(x.id) === bizId);
    const inPending = hit ? false : (await s.pendingList()).some((x) => String(x.id) === bizId);
    const st = bzOrderState(hit, inPending, r.phone_customer);
    const now = new Date().toISOString();

    if (st.state === "tracked") {
      if (!dry) {
        const patch: Record<string, unknown> = { tracking_number: st.trk, delivery_status: "Shipped", bizapp_order_id: bizId };
        if (!r.date_processed) patch.date_processed = todayYmd();
        if (released) {
          const { rekey_of: _o, rekey_at: _a, ...rest } = k; // the old order shipped: no re-key
          patch.bizapp_keyin = rest;
          patch.seos = `Dah key in Bizapp #${bizId}`;
        }
        const { error } = await admin.from("customer_purchases").update(patch).eq("id", r.id).eq("owner_user_id", OWNER)
          .eq("delivery_status", "Pending").or('tracking_number.is.null,tracking_number.eq.""');
        if (error) throw error;
      }
      await log({ sale: r.id_sale, bizId, state: "tracked", ok: false });
      return reply({ ok: false, tracked: true, trk: st.trk, dry,
        message: `Bizapp #${bizId} sudah ada tracking ${st.trk} — order ini TIDAK boleh cancel/reject. Tracking sudah dikemas kini (order jadi Shipped).` });
    }

    if (st.state === "cancelled") {
      if (!dry) {
        const patch: Record<string, unknown> = { bizapp_keyin: { ...k, cancel: { ...(k.cancel?.biz === bizId ? k.cancel : { biz: bizId, at: now, by }), done_at: now } } };
        if (!released) patch.seos = `Bizapp #${bizId} dibatalkan HQ`;
        const { error } = await admin.from("customer_purchases").update(patch).eq("id", r.id).eq("owner_user_id", OWNER);
        if (error) throw error;
      }
      await log({ sale: r.id_sale, bizId, state: "cancelled", ok: true });
      return reply({ ok: true, cancelled: true, dry, message: `Bizapp #${bizId} sudah dibatalkan HQ.` +
        (released ? " Order baru akan di-key in pada run automation seterusnya." : " Kosongkan Parcel Status (Edit) jika mahu key in order baru.") });
    }

    if (st.state !== "pending") {
      const why = st.state === "other" ? st.why : `Bizapp #${bizId} tidak dijumpai dalam senarai pending atau selesai — semak Bizapp`;
      await log({ sale: r.id_sale, bizId, state: st.state, ok: false, why });
      return reply({ ok: false, dry, message: why });
    }

    if (k.cancel?.biz === bizId && k.cancel?.note) {
      return reply({ ok: true, requested: true, dry, message: `Nota BATAL sudah ditulis di Bizapp #${bizId} pada ${dm(k.cancel.at)} — masih menunggu HQ batalkan.` });
    }

    // Untracked and still pending: write the BATAL note (copy every value, change only the two notes).
    const d = one(await bz("TRACK_GET_ORDER_DETAILS", { DOMAIN: "", pid: PID, orderid: bizId, TOKEN: s.TOKEN }));
    const note = `BATAL - JANGAN PROSES. Order dibatalkan di PeningOrder (${r.id_sale}, staff ${r.marketer_id_staff || "-"}). Mohon HQ batalkan order ini.`;
    const fb = batalForm(d, bizId, note, BATAL_AWB, s.TOKEN);
    if ("error" in fb) {
      await log({ sale: r.id_sale, bizId, state: "pending", ok: false, why: fb.error });
      return reply({ ok: false, dry, message: fb.error });
    }
    if (dry) return reply({ ok: true, dry: true, state: "pending", fields: Object.keys(fb.form).length, message: `Boleh cancel: Bizapp #${bizId} belum ada tracking (ujian — tiada apa ditulis).` });

    let resp: any = null;
    try { resp = await bz("TRACK_UPDATE_ORDER_MULTIPLE_NEW", fb.form, 45_000); } catch (e) { resp = { __error: err(e) }; }
    const d2 = one(await bz("TRACK_GET_ORDER_DETAILS", { DOMAIN: "", pid: PID, orderid: bizId, TOKEN: s.TOKEN }));
    const noted = String(d2.note || "").trim() === note && String(d2.noteonawb || "").trim() === BATAL_AWB;
    const moved = ["customername", "hpno", "productid", "productid2", "actualsellingprice", "jenispenghantaran"].filter((f) => String(d2[f] ?? "") !== String(d[f] ?? ""));
    const staff = r.marketer_id_staff || "-";
    if (!noted || moved.length) {
      const why = !noted ? `Nota BATAL tidak berjaya ditulis di Bizapp #${bizId} (respons ${JSON.stringify(resp).slice(0, 80)})` :
        `Nota BATAL ditulis di Bizapp #${bizId} tapi medan lain berubah (${moved.join(", ")}) — semak Bizapp`;
      await sendWa(admin, cfg.ajwa_kaussar_automation?.notify_phone || "", `⚠️ AJWA Cancel ${r.id_sale} (${staff}): ${why}. Mohon minta HQ batalkan #${bizId} secara manual.`);
      await log({ sale: r.id_sale, bizId, state: "pending", ok: false, why });
      return reply({ ok: false, message: `${why}. Minta HQ batalkan #${bizId} secara manual.` });
    }
    const patch: Record<string, unknown> = { bizapp_keyin: { ...k, cancel: { biz: bizId, at: now, by, note: true } } };
    if (!released) patch.seos = `CANCEL: nota BATAL di Bizapp #${bizId} — tunggu HQ batalkan`;
    const { error } = await admin.from("customer_purchases").update(patch).eq("id", r.id).eq("owner_user_id", OWNER);
    if (error) throw error;
    const sent = await sendWa(admin, cfg.ajwa_kaussar_automation?.notify_phone || "",
      `🛑 AJWA Cancel: ${r.id_sale} ${String(r.name_customer || "").trim()} (${staff}) — nota "${BATAL_AWB}" sudah ditulis di Bizapp #${bizId}. Mohon minta HQ batalkan #${bizId}.`);
    await log({ sale: r.id_sale, bizId, state: "pending", ok: true, sent });
    return reply({ ok: true, requested: true, message: `Nota "${BATAL_AWB}" ditulis di Bizapp #${bizId}. HQ perlu batalkan order ini — ` +
      (sent ? "owner sudah dimaklumkan melalui WhatsApp." : "WhatsApp owner GAGAL dihantar, maklumkan HQ sendiri.") });
  } catch (e) {
    await log({ purchaseId, ok: false, error: err(e) });
    return reply({ ok: false, message: `Ralat: ${err(e)}` });
  }
});
