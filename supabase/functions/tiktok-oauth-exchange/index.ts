// deno-lint-ignore-file no-explicit-any
// tiktok-oauth-exchange — finish connecting: validate the single-use state, swap the auth code for
// tokens (stored in supabase_vault), save the authorized shops, then queue a ONE-TIME backfill of
// OPEN orders only (AWAITING_SHIPMENT / AWAITING_COLLECTION). No history crawl.
//   POST { code, state }  (the logged-in owner who started the connect)
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, corsHeaders, getCaller, json } from "../_shared/tiktok-http.ts";
import { ttsCall, ttsToken } from "../_shared/tiktok-api.ts";
import { enqueue, errText, saveTokens, ttsEnv } from "../_shared/tiktok-store.ts";

const OPEN_STATUSES = ["AWAITING_SHIPMENT", "AWAITING_COLLECTION"];
const MAX_PAGES = 10; // 100 per page

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const admin = adminClient();
  // diagnostics for a failed connect: which step/endpoint failed + the scopes TikTok granted.
  // Never tokens, codes or buyer data.
  let stage = "auth";
  let grantedScopes: string[] | null = null;
  let callerInfo: { owner: string; by: string } | null = null;
  try {
    const caller = await getCaller(req, admin);
    if (!caller) return json(401, { error: "not_authenticated" });
    if (!caller.roles.includes("client")) return json(403, { error: "owner_only" });
    callerInfo = { owner: caller.owner, by: caller.userId };
    const body = await req.json().catch(() => ({}));
    const code = String(body?.code || "");
    const state = String(body?.state || "");
    if (!code || !state) return json(400, { error: "code_and_state_required" });

    // single use: claim the state atomically
    stage = "claim_state";
    const { data: claimed } = await admin.from("tiktok_oauth_states")
      .update({ used_at: new Date().toISOString() })
      .eq("state", state).is("used_at", null).gt("expires_at", new Date().toISOString())
      .select("owner_user_id").maybeSingle();
    if (!claimed) return json(400, { error: "invalid_or_expired_state" });
    if (claimed.owner_user_id !== caller.owner) return json(403, { error: "state_owner_mismatch" });

    const env = ttsEnv();
    stage = "GET /api/v2/token/get";
    const tok = await ttsToken("get", env.appKey, env.appSecret, code);
    grantedScopes = Array.isArray(tok?.granted_scopes) ? tok.granted_scopes.map(String) : null;
    stage = "GET /authorization/202309/shops";
    const shopsData = await ttsCall({ appKey: env.appKey, appSecret: env.appSecret, accessToken: tok.access_token, path: "/authorization/202309/shops" });
    const shops: any[] = Array.isArray(shopsData?.shops) ? shopsData.shops : [];
    if (!shops.length) return json(400, { error: "no_authorized_shops" });

    stage = "save_shops";
    const saved: any[] = [];
    const conflicts: string[] = [];
    for (const s of shops) {
      const shopId = String(s?.id ?? "");
      if (!shopId) continue;
      const { data: ex } = await admin.from("tiktok_shops").select("*").eq("shop_id", shopId).maybeSingle();
      if (ex && ex.owner_user_id !== caller.owner) { conflicts.push(String(s?.name ?? shopId)); continue; }
      const fields = {
        owner_user_id: caller.owner, shop_id: shopId, shop_cipher: String(s?.cipher ?? ""), shop_name: s?.name ?? null,
        shop_code: s?.code ?? null, region: s?.region ?? null, connected_by: caller.userId, updated_at: new Date().toISOString(),
      };
      const res = ex
        ? await admin.from("tiktok_shops").update(fields).eq("id", ex.id).select("*").single()
        : await admin.from("tiktok_shops").insert({ ...fields, connected_at: new Date().toISOString() }).select("*").single();
      if (res.error) throw new Error(`save shop: ${res.error.message}`);
      saved.push(res.data);
    }
    if (!saved.length) return json(409, { error: "shop_connected_to_another_account", conflicts });
    stage = "save_tokens";
    await saveTokens(admin, saved, tok);
    stage = "backfill";

    // one-time backfill of OPEN orders only
    let backfill = 0;
    const backfillErrors: string[] = [];
    for (const shop of saved) {
      try {
        const ids: string[] = [];
        for (const status of OPEN_STATUSES) {
          let pageToken = "";
          for (let p = 0; p < MAX_PAGES; p++) {
            const q: Record<string, string> = { page_size: "100" };
            if (pageToken) q.page_token = pageToken;
            const d = await ttsCall({ appKey: env.appKey, appSecret: env.appSecret, accessToken: tok.access_token, shopCipher: shop.shop_cipher,
              path: "/order/202309/orders/search", method: "POST", query: q, body: { order_status: status } });
            for (const o of d?.orders ?? []) if (o?.id) ids.push(String(o.id));
            pageToken = String(d?.next_page_token || "");
            if (!pageToken) break;
          }
        }
        backfill += await enqueue(admin, shop, ids, "backfill");
        await admin.from("tiktok_shops").update({ backfill_done_at: new Date().toISOString() }).eq("id", shop.id);
      } catch (e) {
        backfillErrors.push(`${shop.shop_id}: ${errText(e)}`);
      }
    }

    await admin.from("ops_automation_log").insert({ job: "tiktok-oauth", dry: false, summary: {
      action: "connect", owner: caller.owner, by: caller.userId, shops: saved.map((s) => s.shop_id), granted_scopes: grantedScopes,
      conflicts, backfill, backfillErrors,
    } });
    return json(200, { shops: saved.map((s) => ({ shop_id: s.shop_id, shop_name: s.shop_name, region: s.region })), conflicts, backfill, backfillErrors });
  } catch (e) {
    await admin.from("ops_automation_log").insert({ job: "tiktok-oauth", dry: false, summary: {
      action: "connect", failed_at: stage, error: errText(e), tts_code: (e as any)?.code ?? null,
      granted_scopes: grantedScopes, owner: callerInfo?.owner ?? null, by: callerInfo?.by ?? null,
    } });
    return json(500, { error: errText(e) });
  }
});
