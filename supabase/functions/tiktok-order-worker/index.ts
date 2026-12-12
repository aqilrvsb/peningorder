// deno-lint-ignore-file no-explicit-any
// tiktok-order-worker — pg_cron every minute. Takes due rows from tiktok_order_queue, fetches
// Get Order Detail (202507, ≤50 ids per call, per shop), stores them (PII encrypted) and keeps the
// anonymised HQ sales mirror in step. Backs off on 429 / 36009002 and on per-order failures.
// Logs to ops_automation_log only when it did something.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, cronAuthorized, json } from "../_shared/tiktok-http.ts";
import { TtsError, ttsCall } from "../_shared/tiktok-api.ts";
import { accessTokenFor, errText, orderFinance, tenantCtx, ttsEnv, upsertOrder } from "../_shared/tiktok-store.ts";

const BATCH = 40;
const MAX_ATTEMPTS = 8;
const backoffMin = (attempts: number) => Math.min(2 ** attempts, 60);

serve(async (req) => {
  const admin = adminClient();
  if (!(await cronAuthorized(req, admin))) return json(401, { error: "unauthorized" });
  const out = { picked: 0, stored: 0, mirrored: 0, retried: 0, dropped: 0, rateLimited: 0, errors: [] as string[] };
  try {
    const nowIso = new Date().toISOString();
    const { data: due } = await admin.from("tiktok_order_queue").select("*")
      .lte("next_at", nowIso).or(`locked_until.is.null,locked_until.lt.${nowIso}`)
      .order("next_at", { ascending: true }).limit(BATCH);
    if (!due?.length) return json(200, { idle: true });
    out.picked = due.length;
    await admin.from("tiktok_order_queue").update({ locked_until: new Date(Date.now() + 3 * 60e3).toISOString() })
      .in("order_id", due.map((r: any) => r.order_id));

    const env = ttsEnv();
    const byShop = new Map<string, any[]>();
    for (const r of due) byShop.set(r.shop_id, [...(byShop.get(r.shop_id) ?? []), r]);

    const retry = async (rows: any[], why: string, minutes?: number) => {
      for (const r of rows) {
        const attempts = (r.attempts ?? 0) + 1;
        if (attempts > MAX_ATTEMPTS) {
          await admin.from("tiktok_order_queue").delete().eq("order_id", r.order_id);
          out.dropped++;
          out.errors.push(`${r.order_id}: dropped after ${MAX_ATTEMPTS} tries (${why})`);
          continue;
        }
        await admin.from("tiktok_order_queue").update({
          attempts, last_error: why.slice(0, 200), locked_until: null, updated_at: new Date().toISOString(),
          next_at: new Date(Date.now() + (minutes ?? backoffMin(attempts)) * 60e3).toISOString(),
        }).eq("order_id", r.order_id);
        out.retried++;
      }
    };

    for (const [shopId, rows] of byShop) {
      const { data: shop0 } = await admin.from("tiktok_shops").select("*").eq("shop_id", shopId).maybeSingle();
      if (!shop0 || shop0.status !== "active") {
        await admin.from("tiktok_order_queue").delete().in("order_id", rows.map((r) => r.order_id));
        out.dropped += rows.length;
        continue;
      }
      let token: string;
      let shop: any;
      try {
        ({ token, shop } = await accessTokenFor(admin, shop0, env));
      } catch (e) {
        await retry(rows, `token: ${errText(e)}`, 30);
        continue;
      }
      const ctx = await tenantCtx(admin, shop.owner_user_id);
      for (let i = 0; i < rows.length; i += 50) {
        const chunk = rows.slice(i, i + 50);
        let orders: any[] = [];
        try {
          const d = await ttsCall({ appKey: env.appKey, appSecret: env.appSecret, accessToken: token, shopCipher: shop.shop_cipher,
            path: "/order/202507/orders", query: { ids: chunk.map((r) => r.order_id).join(",") } });
          orders = Array.isArray(d?.orders) ? d.orders : [];
        } catch (e) {
          if (e instanceof TtsError && e.rateLimited) { out.rateLimited++; await retry(chunk, "rate limited", 2); continue; }
          await retry(chunk, errText(e));
          continue;
        }
        const got = new Set<string>();
        for (const o of orders) {
          const id = String(o?.id ?? "");
          got.add(id);
          try {
            const { data: prev } = await admin.from("tiktok_orders").select("net_settlement").eq("order_id", id).maybeSingle();
            const finance = String(o?.status).toUpperCase() === "COMPLETED" && prev?.net_settlement == null
              ? await orderFinance(env, token, shop, id) : null;
            const r = await upsertOrder(admin, shop, o, { env, ...ctx, finance });
            await admin.from("tiktok_order_queue").delete().eq("order_id", id);
            out.stored++;
            if (r.mirrored) out.mirrored++;
          } catch (e) {
            const qr = chunk.find((x) => x.order_id === id);
            if (qr) await retry([qr], errText(e));
            out.errors.push(`${id}: ${errText(e)}`);
          }
        }
        const missing = chunk.filter((r) => !got.has(r.order_id));
        if (missing.length) await retry(missing, "not returned by Get Order Detail");
      }
    }
  } catch (e) {
    out.errors.push(errText(e));
  }
  if (out.picked || out.errors.length) {
    await admin.from("ops_automation_log").insert({ job: "tiktok-order-worker", dry: false, summary: { ...out, errors: out.errors.slice(0, 20) } });
  }
  return json(200, out);
});
