// jnt-selftest — TEMPORARY read-only J&T Open Platform check while the J&T courier is being built
// (owner 2026-12-20). cron-secret only. Calls logistics/trace only (no booking, no cancel) and returns
// J&T's code/msg — never a credential value.
//   { mode: "demo" }                      → J&T's PUBLISHED sandbox test account from their trace doc
//                                           (proves our signing), plus one call with a wrong key.
//   { mode: "client", owner_user_id, billCode? } → that tenant's saved J&T keys (own_courier_config),
//                                           each password variant, plus one call with a wrong key.
// Remove (or stub to 410) once the J&T own courier is live.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { JNT_BASE, jntPasswordVariants, jntPost, jntTraceBody } from "../_shared/jnt.ts";
import { JNT_LEGACY_URL, jntLegacyCancelDetail, jntLegacyCheckDetail, jntLegacyForm, jntLegacyKeyCheck } from "../_shared/jnt-legacy.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Public sample values printed in J&T's own trace doc (test environment only).
const DEMO = {
  apiAccount: "640826271705595946",
  privateKey: "8e88c8477d4e4939859c560192fcafbc",
  customerCode: "ITTEST0001",
  password: "9C75439FB1FD01EB01861670DD1B949C",
  billCode: "630002864925",
};

serve(async (req) => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: secretRow } = await admin.from("platform_secrets").select("value").eq("key", "cron_secret").maybeSingle();
  const expected = (secretRow?.value as any)?.secret;
  if (!expected || (req.headers.get("x-cron-secret") || "") !== expected) return json(401, { error: "unauthorized" });

  const body = await req.json().catch(() => ({}));
  const call = async (base: string, creds: { apiAccount: string; privateKey: string }, customerCode: string, password: string, billCode: string) => {
    const { bizJson } = jntTraceBody({ customerCode, password, billCode });
    try {
      const r = await jntPost(base, "logistics/trace", creds, bizJson);
      return { http: r.http, code: r.code, msg: r.msg, has_data: r.data != null };
    } catch (e: any) {
      return { http: 0, code: null, msg: `fetch_failed: ${String(e?.message || e).slice(0, 150)}`, has_data: false };
    }
  };

  if (body?.mode === "demo") {
    const ok = await call(JNT_BASE.sandbox, DEMO, DEMO.customerCode, DEMO.password, DEMO.billCode);
    const wrongKey = await call(JNT_BASE.sandbox, { ...DEMO, privateKey: "0".repeat(32) }, DEMO.customerCode, DEMO.password, DEMO.billCode);
    return json(200, { mode: "demo", correct_key: ok, wrong_key: wrongKey });
  }

  if (body?.mode === "client") {
    const owner = String(body?.owner_user_id || "");
    if (!owner) return json(400, { error: "owner_user_id required" });
    const { data: cfg } = await admin.from("own_courier_config")
      .select("api_account, private_key, customer_code, password, environment")
      .eq("owner_user_id", owner).eq("courier", "jnt").maybeSingle();
    if (!cfg) return json(404, { error: "no_jnt_config" });
    const apiAccount = String(cfg.api_account || "").trim();
    const privateKey = String(cfg.private_key || "").trim();
    const customerCode = String(cfg.customer_code || "").trim();
    const base = cfg.environment === "sandbox" ? JNT_BASE.sandbox : JNT_BASE.production;
    const billCode = String(body?.billCode || "630000000001");
    // Shape only (lengths / formats) to spot keys pasted into the wrong box — never the values.
    const shape = {
      environment: cfg.environment,
      api_account_len: apiAccount.length, api_account_digits: /^\d+$/.test(apiAccount),
      private_key_len: privateKey.length, private_key_hex32: /^[0-9a-f]{32}$/i.test(privateKey),
      customer_code_len: customerCode.length,
      password_len: String(cfg.password || "").trim().length,
      password_is_cipher: /^[0-9a-f]{32}$/i.test(String(cfg.password || "").trim()),
    };
    const variants: Record<string, unknown>[] = [];
    for (const v of jntPasswordVariants(cfg.password)) {
      variants.push({ variant: v.variant, ...(await call(base, { apiAccount, privateKey }, customerCode, v.value, billCode)) });
    }
    const first = jntPasswordVariants(cfg.password)[0]?.value || "";
    const wrongKey = await call(base, { apiAccount, privateKey: "0".repeat(32) }, customerCode, first, billCode);
    return json(200, { mode: "client", shape, variants, wrong_key: wrongKey });
  }

  // { mode: "legacy-client", owner_user_id } → the blibli API (Olive's) with J&T's fixed signing key
  // (platform_secrets 'jnt_partner'). Tries the tenant's saved values as Username / API Key with its
  // Customer Code in a complete order weighing 500 kg: S03 = account not recognised, any other
  // reason = keys accepted (the weight is refused, nothing is booked; an AWB is cancelled at once).
  // Returns arrangement labels + J&T reasons only.
  if (body?.mode === "legacy-client") {
    const owner = String(body?.owner_user_id || "");
    if (!owner) return json(400, { error: "owner_user_id required" });
    const { data: cfg } = await admin.from("own_courier_config")
      .select("api_account, private_key, customer_code, password")
      .eq("owner_user_id", owner).eq("courier", "jnt").maybeSingle();
    if (!cfg) return json(404, { error: "no_jnt_config" });
    const vals: Record<string, string> = {
      api_account: String(cfg.api_account || "").trim(),
      private_key: String(cfg.private_key || "").trim(),
      password: String(cfg.password || "").trim(),
      customer_code: String(cfg.customer_code || "").trim(),
    };
    const { data: partnerRow } = await admin.from("platform_secrets").select("value").eq("key", "jnt_partner").maybeSingle();
    const signingKey = String((partnerRow?.value as any)?.signing_key || "");
    if (!signingKey) return json(400, { error: "jnt_partner.signing_key missing" });
    // owner decision 20/12: one fixed PeningOrder API Key for every client
    const partnerApiKey = String((partnerRow?.value as any)?.api_key || "").trim();
    const check = async (username: string, apiKey: string, cuscode: string) => {
      const c = { username, apiKey, signingKey, cuscode };
      const orderid = `CHK-${crypto.randomUUID().slice(0, 8)}`;
      const post = async (url: string, detail: Record<string, unknown>) => {
        const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: jntLegacyForm(detail, signingKey).body });
        const text = await res.text();
        try { return JSON.parse(text); } catch (_) { return null; }
      };
      try {
        const k = jntLegacyKeyCheck(await post(JNT_LEGACY_URL.order, jntLegacyCheckDetail(c, orderid)));
        let cancelled: string | null = null;
        if (k.awb) cancelled = JSON.stringify(await post(JNT_LEGACY_URL.cancel, jntLegacyCancelDetail(c, orderid, "Ujian dibatalkan"))).slice(0, 160);
        return { accepted: k.accepted, reason: k.reason.slice(0, 160), booked_then_cancel: k.awb ? cancelled : undefined };
      } catch (e: any) {
        return { accepted: false, reason: `fetch_failed: ${String(e?.message || e).slice(0, 120)}` };
      }
    };
    const names = Object.keys(vals).filter((k) => vals[k]);
    const results: Record<string, unknown>[] = [];
    results.push({ arrangement: "baseline_fake_account", ...(await check("xfakeuser", "xfakeapi", "XFAKE00000")) });
    const extra = (Array.isArray(body?.extra_usernames) ? body.extra_usernames : []).map(String);
    const keyNames = partnerApiKey ? [...names, "partner_api_key"] : names;
    if (partnerApiKey) vals.partner_api_key = partnerApiKey;
    for (const u of [...names, ...extra.map((_: string, i: number) => `extra_${i}`)]) for (const a of keyNames) {
      const uv = u.startsWith("extra_") ? extra[Number(u.slice(6))] : vals[u];
      if (u === a || uv === vals[a]) continue;
      results.push({ arrangement: `username=${u} api_key=${a} cuscode=customer_code`, ...(await check(uv, vals[a], vals.customer_code)) });
    }
    return json(200, {
      mode: "legacy-client",
      shape: Object.fromEntries(Object.entries(vals).map(([k, v]) => [`${k}_len`, v.length])),
      results,
    });
  }

  return json(400, { error: "mode must be demo, client or legacy-client" });
});
