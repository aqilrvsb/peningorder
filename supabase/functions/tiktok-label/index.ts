// deno-lint-ignore-file no-explicit-any
// tiktok-label — the TikTok shipping label (Get Package Shipping Document, 202309) for an order's
// package. The address is printed by TikTok, never re-rendered by us. Owner / logistic only.
// Works only after the package is shipped/arranged in TikTok; the doc_url is valid ~24 h.
//   POST { order_id, package_id? }  → { doc_url }
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, canWorkOrders, corsHeaders, getCaller, json } from "../_shared/tiktok-http.ts";
import { TtsError, ttsCall } from "../_shared/tiktok-api.ts";
import { accessTokenFor, errText, ttsEnv } from "../_shared/tiktok-store.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  try {
    const admin = adminClient();
    const caller = await getCaller(req, admin);
    if (!caller) return json(401, { error: "not_authenticated" });
    if (!canWorkOrders(caller.roles)) return json(403, { error: "role_not_allowed" });
    const body = await req.json().catch(() => ({}));
    const { data: o } = await admin.from("tiktok_orders").select("order_id, owner_user_id, shop_id, package_ids")
      .eq("order_id", String(body?.order_id || "")).maybeSingle();
    if (!o || o.owner_user_id !== caller.owner) return json(404, { error: "order_not_found" });
    const pkg = String(body?.package_id || o.package_ids?.[0] || "");
    if (!pkg || !(o.package_ids ?? []).includes(pkg)) return json(409, { error: "no_package_yet" });
    const { data: shop0 } = await admin.from("tiktok_shops").select("*").eq("shop_id", o.shop_id).maybeSingle();
    if (!shop0) return json(404, { error: "shop_not_found" });
    const env = ttsEnv();
    const { token, shop } = await accessTokenFor(admin, shop0, env);
    try {
      const d = await ttsCall({ appKey: env.appKey, appSecret: env.appSecret, accessToken: token, shopCipher: shop.shop_cipher,
        path: `/fulfillment/202309/packages/${encodeURIComponent(pkg)}/shipping_documents`,
        query: { document_type: "SHIPPING_LABEL", document_size: "A6" } });
      if (!d?.doc_url) return json(409, { error: "label_not_ready" });
      return json(200, { doc_url: d.doc_url, tracking_number: d.tracking_number ?? null });
    } catch (e) {
      if (e instanceof TtsError) return json(409, { error: "label_not_ready", tiktok_code: e.code, message: e.message });
      throw e;
    }
  } catch (e) {
    return json(500, { error: errText(e) });
  }
});
