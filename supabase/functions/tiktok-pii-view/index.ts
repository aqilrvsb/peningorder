// deno-lint-ignore-file no-explicit-any
// tiktok-pii-view — "Lihat alamat": decrypt ONE order's recipient name/phone/address for the
// owner or logistic staff of that tenant, only while the order is still active (not completed /
// cancelled / purged). Each reveal is logged as a count (order id + who), never the data itself.
//   POST { order_id }
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, canWorkOrders, corsHeaders, getCaller, json } from "../_shared/tiktok-http.ts";
import { decryptPii } from "../_shared/tiktok-crypto.ts";
import { canReveal } from "../_shared/tiktok-logic.ts";
import { errText } from "../_shared/tiktok-store.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  try {
    const admin = adminClient();
    const caller = await getCaller(req, admin);
    if (!caller) return json(401, { error: "not_authenticated" });
    if (!canWorkOrders(caller.roles)) return json(403, { error: "role_not_allowed" });
    const body = await req.json().catch(() => ({}));
    const orderId = String(body?.order_id || "");
    const { data: o } = await admin.from("tiktok_orders")
      .select("order_id, owner_user_id, status, pii_ciphertext, pii_iv, pii_purged_at")
      .eq("order_id", orderId).maybeSingle();
    if (!o || o.owner_user_id !== caller.owner) return json(404, { error: "order_not_found" });
    if (o.pii_purged_at) return json(410, { error: "purged" });
    if (!canReveal({ status: o.status, pii_purged_at: o.pii_purged_at, has_pii: !!o.pii_ciphertext })) {
      return json(409, { error: "not_active" });
    }
    const key = Deno.env.get("TIKTOK_PII_KEY") ?? "";
    const pii = await decryptPii(o.pii_ciphertext, o.pii_iv, key, o.order_id);
    await admin.from("ops_automation_log").insert({ job: "tiktok-pii-view", dry: false, summary: {
      order_id: o.order_id, by: caller.userId, fields: Object.keys(pii).length,
    } });
    return json(200, { pii });
  } catch (e) {
    return json(500, { error: errText(e) });
  }
});
