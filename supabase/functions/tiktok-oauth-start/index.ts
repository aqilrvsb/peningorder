// deno-lint-ignore-file no-explicit-any
// tiktok-oauth-start — begin connecting a TikTok Shop (or disconnect one). Owner (client role) only,
// and only when the tenant's TikTok flag (tiktok_settings.enabled) is on.
//   POST {}                                   → { url }  (TikTok authorize URL with a single-use state)
//   POST { action: "disconnect", shop_id }    → tokens deleted from the vault, sync stopped
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, corsHeaders, getCaller, json, tiktokEnabled } from "../_shared/tiktok-http.ts";
import { authorizeUrl } from "../_shared/tiktok-api.ts";
import { dropShopTokens, errText } from "../_shared/tiktok-store.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  try {
    const admin = adminClient();
    const caller = await getCaller(req, admin);
    if (!caller) return json(401, { error: "not_authenticated" });
    if (!caller.roles.includes("client")) return json(403, { error: "owner_only" });
    if (!(await tiktokEnabled(admin, caller.owner))) return json(403, { error: "tiktok_not_enabled" });
    const body = await req.json().catch(() => ({}));

    if (body?.action === "disconnect") {
      const { data: shop } = await admin.from("tiktok_shops").select("*")
        .eq("shop_id", String(body.shop_id || "")).eq("owner_user_id", caller.owner).maybeSingle();
      if (!shop) return json(404, { error: "shop_not_found" });
      await dropShopTokens(admin, shop, "disconnected", "disconnected_by_owner");
      await admin.from("ops_automation_log").insert({ job: "tiktok-oauth", dry: false, summary: { action: "disconnect", shop_id: shop.shop_id, by: caller.userId } });
      return json(200, { ok: true });
    }

    const serviceId = Deno.env.get("TIKTOK_SERVICE_ID") ?? "";
    if (!serviceId) return json(500, { error: "service_id_not_configured" });
    const state = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
    await admin.from("tiktok_oauth_states").delete().lt("expires_at", new Date().toISOString());
    const { error } = await admin.from("tiktok_oauth_states").insert({
      state, owner_user_id: caller.owner, created_by: caller.userId, expires_at: new Date(Date.now() + 10 * 60e3).toISOString(),
    });
    if (error) return json(500, { error: "state_save_failed" });
    return json(200, { url: authorizeUrl(serviceId, state) });
  } catch (e) {
    return json(500, { error: errText(e) });
  }
});
