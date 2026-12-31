/**
 * admin-users — superadmin-only client management.
 *
 * Actions (POST JSON { action, ... }):
 *   create        { email, password, full_name, business_name, plan, days }
 *   set_password  { user_id, password }
 *   set_email     { user_id, email }  -> change the client's login email
 *   send_credentials { user_id, password? } -> (re)send login via WhatsApp; sets
 *                     the password (typed or auto-generated) since the current
 *                     one can't be recovered, then WhatsApps email + password.
 *   delete        { user_id }
 *   impersonate   { user_id }  -> returns { email, token_hash } for the caller
 *                                 to verifyOtp() and become that client.
 *
 * The caller's JWT (sent automatically by supabase.functions.invoke) identifies
 * them; we verify they are superadmin via is_superadmin() before doing anything
 * with the service role.
 */
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { allowSignup, revokeSignup, planGivesAccess } from "../_shared/signup-allow.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

// ---- WhatsApp credential (re)send via the platform ADMIN device ------------
// PeningBot Baileys gateway (replaced Whacenter 2026-10-02): JSON body, no api_key.
const WA_SEND = "https://dev-muse-automaton-production.up.railway.app/api/send";
const APP_ORIGIN = Deno.env.get("APP_ORIGIN") || "https://peningorder.com";
const LOGIN_URL = `${APP_ORIGIN}/auth`;

function toMalayDigits(raw: string): string | null {
  const d = (raw || "").replace(/\D/g, "");
  if (!d) return null;
  if (/^60\d{8,12}$/.test(d)) return d;
  if (/^0\d{8,11}$/.test(d)) return "6" + d;
  if (/^1\d{8,10}$/.test(d)) return "60" + d;
  return d.length >= 9 ? d : null;
}
// Send from the platform admin device (PeningBot gateway). Mirrors billing-webhook's sender.
async function sendWhatsAppAdmin(admin: any, toPhone: string, message: string): Promise<boolean> {
  const number = toMalayDigits(toPhone);
  if (!number) return false;
  const { data: device } = await admin.from("admin_device").select("instance").eq("active", true).limit(1).maybeSingle();
  if (!device?.instance) return false;
  try {
    const res = await fetch(WA_SEND, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: device.instance, number, message }),
    });
    // HTTP is always 200 on the gateway — success is the body's `status`.
    const j = await res.json().catch(() => null);
    return res.ok && j?.status !== false;
  } catch (_) {
    return false;
  }
}
// Readable random password (no ambiguous chars) for a credential resend.
function genPassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const arr = new Uint32Array(10);
  crypto.getRandomValues(arr);
  let s = "";
  for (let i = 0; i < 10; i++) s += chars[arr[i] % chars.length];
  return s;
}

// Tables owned by a tenant via owner_user_id — cleaned on delete.
const OWNED_TABLES = [
  "customer_purchases", "prospects", "spends", "expenses", "products",
  "logistic_bundles", "stock_in_logistic", "stock_out_logistic",
  "parceldaily_config", "invoice_settings", "device_setting",
];

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader) return json(401, { error: "no_auth" });

    // Verify the caller is a superadmin (is_superadmin() uses their auth.uid()).
    const authed = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error: userErr } = await authed.auth.getUser();
    if (userErr || !user) return json(401, { error: "not_authenticated" });
    const { data: isAdmin } = await authed.rpc("is_superadmin");
    if (!isAdmin) return json(403, { error: "not_superadmin" });

    const admin = createClient(SUPABASE_URL, SERVICE);
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");

    if (action === "create") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const full_name = String(body.full_name || "").trim();
      const business_name = String(body.business_name || "").trim();
      const plan = String(body.plan || "growth").toLowerCase();
      const days = Number(body.days) || 30;
      // No trial (owner 31/12/2026): an account is only created on a real plan.
      if (!planGivesAccess(plan)) return json(400, { error: "trial_not_allowed" });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: "invalid_email" });
      if (password.length < 6) return json(400, { error: "password_min_6" });

      await allowSignup(admin, email);
      const { data: created, error: cErr } = await admin.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { username: email.split("@")[0], full_name, business_name, whatsapp: String(body.phone || "") },
      });
      if (cErr || !created?.user) {
        await revokeSignup(admin, email);
        const msg = cErr?.message || "create_failed";
        return json(/already|exist|registered/i.test(msg) ? 409 : 500, { error: "create_failed", detail: msg });
      }
      const expiresAt = new Date(Date.now() + days * 86400000).toISOString();
      await admin.from("profiles").update({
        plan, plan_expires_at: expiresAt,
        ...(business_name ? { business_name } : {}),
        ...(full_name ? { full_name } : {}),
      }).eq("id", created.user.id);
      return json(200, { success: true, user_id: created.user.id, email });
    }

    if (action === "set_password") {
      const user_id = String(body.user_id || "");
      const password = String(body.password || "");
      if (!user_id) return json(400, { error: "missing_user_id" });
      if (password.length < 6) return json(400, { error: "password_min_6" });
      const { error } = await admin.auth.admin.updateUserById(user_id, { password });
      if (error) return json(500, { error: "set_password_failed", detail: error.message });
      return json(200, { success: true });
    }

    if (action === "set_email") {
      const user_id = String(body.user_id || "");
      const email = String(body.email || "").trim().toLowerCase();
      if (!user_id) return json(400, { error: "missing_user_id" });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: "invalid_email" });
      // Change the auth email immediately (email_confirm skips the verification
      // round-trip so the client can log in with the new email right away).
      const { error: authErr } = await admin.auth.admin.updateUserById(user_id, { email, email_confirm: true });
      if (authErr) {
        const msg = authErr.message || "set_email_failed";
        return json(/already|exist|registered|duplicate/i.test(msg) ? 409 : 500, { error: "set_email_failed", detail: msg });
      }
      // Mirror to profiles.email (read by impersonate + the admin list). idstaff
      // and username are intentionally left unchanged.
      await admin.from("profiles").update({ email }).eq("id", user_id);
      return json(200, { success: true, email });
    }

    if (action === "send_credentials") {
      const user_id = String(body.user_id || "");
      if (!user_id) return json(400, { error: "missing_user_id" });
      const provided = String(body.password || "").trim();
      if (provided && provided.length < 6) return json(400, { error: "password_min_6" });

      const { data: prof } = await admin.from("profiles")
        .select("email, full_name, business_name, whatsapp, whatsapp_number, plan, plan_expires_at")
        .eq("id", user_id).maybeSingle();
      if (!prof?.email) return json(404, { error: "client_not_found" });

      // The stored hash can't be reversed, so to send WORKING credentials we set
      // the password we're about to send: the admin-typed one, or a fresh random
      // one when left blank.
      const password = provided || genPassword();
      const { error: pwErr } = await admin.auth.admin.updateUserById(user_id, { password });
      if (pwErr) return json(500, { error: "set_password_failed", detail: pwErr.message });

      const phone = String(prof.whatsapp_number || prof.whatsapp || "").trim();
      const name = prof.full_name || prof.business_name || "pelanggan";
      const label = String(prof.plan || "-");
      const expires = prof.plan_expires_at ? new Date(prof.plan_expires_at).toLocaleDateString("en-MY") : "-";
      const msg = `*PeningOrder — Login Info Anda* 🔐\n\nSalam ${name},\n\nBerikut maklumat login akaun anda:\n\nEmail    : ${prof.email}\nPassword : ${password}\n\nPlan     : ${label}\nSah hingga: ${expires}\n\nLogin di: ${LOGIN_URL}\n\nSila tukar password selepas login (Profile → Tukar Password).\n\nSebarang masalah? Reply WhatsApp ini.`;

      // Send if we have a phone; always return the password so the admin can copy
      // and pass it on manually if WhatsApp delivery failed / no number on file.
      let sent = false;
      if (phone) sent = await sendWhatsAppAdmin(admin, phone, msg);
      return json(200, { success: true, sent, phone: phone || null, email: prof.email, password });
    }

    if (action === "delete") {
      const user_id = String(body.user_id || "");
      if (!user_id) return json(400, { error: "missing_user_id" });
      if (user_id === user.id) return json(400, { error: "cannot_delete_self" });
      for (const t of OWNED_TABLES) {
        await admin.from(t).delete().eq("owner_user_id", user_id);
      }
      await admin.from("payments").delete().eq("user_id", user_id);
      await admin.from("user_roles").delete().eq("user_id", user_id);
      await admin.from("profiles").delete().eq("id", user_id);
      const { error } = await admin.auth.admin.deleteUser(user_id);
      if (error) return json(500, { error: "delete_failed", detail: error.message });
      return json(200, { success: true });
    }

    if (action === "impersonate") {
      const user_id = String(body.user_id || "");
      if (!user_id) return json(400, { error: "missing_user_id" });
      const { data: prof } = await admin.from("profiles").select("email").eq("id", user_id).maybeSingle();
      const email = prof?.email;
      if (!email) return json(404, { error: "client_not_found" });
      // Generate a magic-link token WITHOUT sending an email; the caller
      // exchanges token_hash via verifyOtp() to obtain the client's session.
      const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
      if (error || !data?.properties?.hashed_token) {
        return json(500, { error: "impersonate_failed", detail: error?.message });
      }
      return json(200, { success: true, email, token_hash: data.properties.hashed_token });
    }

    return json(400, { error: "unknown_action" });
  } catch (e) {
    console.error("admin-users fatal:", e);
    return json(500, { error: String((e as Error).message || e) });
  }
});
