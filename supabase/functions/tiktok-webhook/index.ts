// deno-lint-ignore-file no-explicit-any
// tiktok-webhook — TikTok Shop push events. Public (verify_jwt off); every call must carry
// Authorization = hex HMAC-SHA256(app_key + raw body, app_secret) or it gets 401.
// Fast path only (TikTok wants 200 within 3 s): verify → log a REDACTED copy → enqueue order ids.
// Order detail is fetched later by tiktok-order-worker. Delivery is at-least-once; the queue is
// keyed by order_id, so repeats are harmless.
//   1 order status · 2 reverse (legacy) · 3 recipient address · 4 package · 11 cancellation
//   12 return status · 6 seller deauthorization · 7 authorization expiring
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, json } from "../_shared/tiktok-http.ts";
import { verifyWebhookSignature } from "../_shared/tiktok-api.ts";
import { redactPayload, returnEvent } from "../_shared/tiktok-logic.ts";
import { dropShopTokens, enqueue, errText, ttsEnv } from "../_shared/tiktok-store.ts";

serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const t0 = Date.now();
  const admin = adminClient();
  const raw = await req.text();
  let body: any = null;
  try { body = JSON.parse(raw); } catch { /* logged below */ }
  let status = 200;
  let note = "";
  try {
    const env = ttsEnv();
    const ok = await verifyWebhookSignature(env.appKey, env.appSecret, raw, req.headers.get("Authorization"));
    if (!ok) { status = 401; note = "bad signature"; return json(401, { error: "invalid signature" }); }
    if (!body) { status = 400; note = "bad json"; return json(400, { error: "invalid json" }); }

    const type = Number(body.type);
    const data = body.data ?? {};
    const { data: shop } = await admin.from("tiktok_shops").select("*").eq("shop_id", String(body.shop_id ?? "")).maybeSingle();
    if (!shop) { note = "unknown shop"; return new Response("", { status: 200 }); }
    if (shop.status === "disconnected") { note = "shop disconnected"; return new Response("", { status: 200 }); }

    if (type === 1 || type === 2 || type === 3 || type === 11) {
      await enqueue(admin, shop, [data.order_id], `webhook-${type}`);
    } else if (type === 4) {
      const ids = (data.package_list ?? []).flatMap((p: any) => p?.order_id_list ?? []);
      await enqueue(admin, shop, ids, "webhook-4");
    } else if (type === 12) {
      const orderId = String(data.order_id ?? "");
      if (orderId) {
        await admin.from("tiktok_orders").upsert(
          { order_id: orderId, owner_user_id: shop.owner_user_id, shop_id: shop.shop_id, status: "UNKNOWN" },
          { onConflict: "order_id", ignoreDuplicates: true });
        const ev = returnEvent(String(data.return_status ?? ""), String(data.return_type ?? ""));
        const upd: Record<string, unknown> = {
          return_open: ev.open, return_status: String(data.return_status ?? "") || null,
          return_closed_at: ev.open ? null : new Date().toISOString(), updated_at: new Date().toISOString(),
        };
        if (ev.completed) upd.return_completed = true; // sticky
        await admin.from("tiktok_orders").update(upd).eq("order_id", orderId);
        await enqueue(admin, shop, [orderId], "webhook-12"); // worker recomputes purge date + mirror
      }
    } else if (type === 6) {
      await dropShopTokens(admin, shop, "needs_reauth", "deauthorized");
    } else if (type === 7) {
      await admin.from("tiktok_shops").update({ status_reason: `auth_expiring:${String(data.expiration_time ?? "")}`, updated_at: new Date().toISOString() }).eq("id", shop.id);
    } else {
      note = `ignored type ${type}`;
    }
    return new Response("", { status: 200 });
  } catch (e) {
    status = 500;
    note = errText(e);
    return json(500, { error: "internal" });
  } finally {
    await admin.from("webhook_logs").insert({
      webhook_type: "tiktok", request_method: "POST",
      request_body: body ? redactPayload(body) : null,
      parsed_data: { type: body?.type ?? null, shop_id: body?.shop_id ?? null, order_id: body?.data?.order_id ?? null, note },
      response_status: status, processing_time_ms: Date.now() - t0,
    }).then(() => {}, () => {});
  }
});
