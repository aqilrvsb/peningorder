// deno-lint-ignore-file no-explicit-any
// tiktok-pii-view — buyer name / phone / address for the Customer TikTok list, decrypted server-side
// for the owner or logistic staff of that tenant, ONE PAGE at a time (≤100 orders per call).
//   * real values only while the order is active (or has an open return); "pending" for UNPAID/ON_HOLD;
//     "purged" after the return-window purge (rules: piiView in _shared/tiktok-logic.ts)
//   * TikTok's masked strings ("M***") are returned as display text, flagged masked
//   * every call that returns a real value is logged: who + which order ids, never the values
//   POST { order_ids: string[] }   (or { order_id } for one)
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, canWorkOrders, corsHeaders, getCaller, json } from "../_shared/tiktok-http.ts";
import { decryptPii } from "../_shared/tiktok-crypto.ts";
import { piiView, type PiiView } from "../_shared/tiktok-logic.ts";
import { errText } from "../_shared/tiktok-store.ts";

const MAX_IDS = 100;

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  try {
    const admin = adminClient();
    const caller = await getCaller(req, admin);
    if (!caller) return json(401, { error: "not_authenticated" });
    if (!canWorkOrders(caller.roles)) return json(403, { error: "role_not_allowed" });
    const body = await req.json().catch(() => ({}));
    const raw: unknown[] = Array.isArray(body?.order_ids) ? body.order_ids : body?.order_id ? [body.order_id] : [];
    const ids = [...new Set(raw.map((x) => String(x ?? "")).filter(Boolean))];
    if (!ids.length) return json(400, { error: "order_ids_required" });
    if (ids.length > MAX_IDS) return json(400, { error: `max_${MAX_IDS}_orders` });

    const { data: rows, error } = await admin.from("tiktok_orders")
      .select("order_id, owner_user_id, status, return_open, pii_ciphertext, pii_iv, pii_purged_at")
      .in("order_id", ids).eq("owner_user_id", caller.owner);
    if (error) throw new Error(error.message);

    const key = Deno.env.get("TIKTOK_PII_KEY") ?? "";
    const views: PiiView[] = [];
    for (const o of rows ?? []) {
      let blob: Record<string, string> | null = null;
      if (o.pii_ciphertext && o.pii_iv && !o.pii_purged_at && key) {
        try { blob = await decryptPii(o.pii_ciphertext, o.pii_iv, key, o.order_id); } catch { blob = null; }
      }
      views.push(piiView(o, blob));
    }

    const revealedIds = views.filter((v) => v.revealed).map((v) => v.order_id);
    if (revealedIds.length) {
      await admin.from("ops_automation_log").insert({ job: "tiktok-pii-view", dry: false, summary: {
        by: caller.userId, owner: caller.owner, order_ids: revealedIds, count: revealedIds.length,
      } });
    }
    return json(200, { views });
  } catch (e) {
    return json(500, { error: errText(e) });
  }
});
