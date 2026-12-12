// deno-lint-ignore-file no-explicit-any
// tiktok-token-refresh — pg_cron daily. Refreshes every active seller whose access token expires
// within 48 h (one refresh per seller open_id). A failure marks the shop needs_reauth, which shows
// the reconnect banner in Logistic → Customer TikTok.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, cronAuthorized, json } from "../_shared/tiktok-http.ts";
import { errText, refreshSeller, ttsEnv } from "../_shared/tiktok-store.ts";

serve(async (req) => {
  const admin = adminClient();
  if (!(await cronAuthorized(req, admin))) return json(401, { error: "unauthorized" });
  const out = { due: 0, refreshed: 0, failed: [] as string[] };
  try {
    const env = ttsEnv();
    const { data: shops } = await admin.from("tiktok_shops").select("*")
      .eq("status", "active").lt("access_expires_at", new Date(Date.now() + 48 * 36e5).toISOString());
    const seen = new Set<string>();
    for (const s of shops ?? []) {
      const key = s.open_id || s.id;
      if (seen.has(key)) continue;
      seen.add(key);
      out.due++;
      try { await refreshSeller(admin, s, env); out.refreshed++; } catch (e) { out.failed.push(`${s.shop_id}: ${errText(e)}`); }
    }
  } catch (e) {
    out.failed.push(errText(e));
  }
  await admin.from("ops_automation_log").insert({ job: "tiktok-token-refresh", dry: false, summary: out });
  return json(200, out);
});
