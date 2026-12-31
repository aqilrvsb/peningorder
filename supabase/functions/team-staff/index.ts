/**
 * team-staff — a CLIENT manages their marketer staff (team).
 *
 * POST JSON { action, ... } (caller's JWT = the client):
 *   create   { name, whatsapp, password, staff_role? }  -> new staff: marketer (<clientId>-N),
 *            logistic (<clientId>-LOG, one per client) or hr (<clientId>-HR, one per client)
 *   list                                    -> the client's staff (the client's HR account may
 *                                              also list them, read-only, for the HR pages)
 *   reset_password { user_id, password }
 *   set_profile { user_id, name, whatsapp }  -> edit name + WhatsApp (0… is turned into 60…)
 *   set_active { user_id, active }
 *   delete   { user_id }
 *
 * Staff log in with their ID staff (mapped to a synthetic email) + password.
 * Staff share the client's tenant data via parent_user_id (see tenant_owner()).
 */
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { allowSignup, revokeSignup } from "../_shared/signup-allow.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

// Staff auth email is derived deterministically from the ID staff so they can
// "log in by ID staff" without us storing a real email.
const STAFF_EMAIL_DOMAIN = "staff.peningorder.local";
const staffEmail = (idstaff: string) => `${idstaff.toLowerCase().replace(/[^a-z0-9-]/g, "")}@${STAFF_EMAIL_DOMAIN}`;

// Malaysian phone → "60…" (accepts 0123456789, 123456789, +60…, 60…).
function normPhone(v: unknown): string {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.startsWith("600")) d = "60" + d.slice(3); // "60" prefilled + "012…" typed
  else if (d.startsWith("0")) d = "6" + d;
  else if (d.startsWith("1") && d.length >= 9 && d.length <= 10) d = "60" + d;
  return d;
}
const validPhone = (d: string) => /^60\d{8,11}$/.test(d);

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader) return json(401, { error: "no_auth" });
    const authed = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error: uErr } = await authed.auth.getUser();
    if (uErr || !user) return json(401, { error: "not_authenticated" });

    const admin = createClient(SUPABASE_URL, SERVICE);

    // The caller must be a CLIENT (owns a tenant) — not a staff, not superadmin.
    // One exception: the client's HR account may LIST the staff (read-only) for HR.
    const { data: me } = await admin.from("profiles").select("id, idstaff, parent_user_id, plan, plan_expires_at").eq("id", user.id).maybeSingle();
    if (!me) return json(404, { error: "profile_not_found" });
    const { data: roleRow } = await admin.from("user_roles").select("role").eq("user_id", user.id).limit(1).maybeSingle();
    if (roleRow?.role === "superadmin") return json(403, { error: "admin_not_a_tenant" });

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");

    if (me.parent_user_id) {
      if (roleRow?.role !== "hr" || action !== "list") return json(403, { error: "staff_cannot_manage_team" });
      // HR sees who works here — no pay, commission or invoice fields.
      const { data } = await admin
        .from("profiles")
        .select("id, idstaff, full_name, whatsapp, whatsapp_number, is_active")
        .eq("parent_user_id", me.parent_user_id)
        .order("idstaff", { ascending: true });
      const staff = data || [];
      const ids = staff.map((s: any) => s.id);
      const roleBy = new Map<string, string>();
      if (ids.length) {
        const { data: roles } = await admin.from("user_roles").select("user_id, role").in("user_id", ids);
        for (const r of roles || []) roleBy.set(r.user_id, r.role);
      }
      return json(200, { success: true, staff: staff.map((s: any) => ({ ...s, role: roleBy.get(s.id) || "marketer" })) });
    }

    const clientId = me.id;
    const clientIdstaff = me.idstaff as string;

    if (action === "list") {
      const { data } = await admin
        .from("profiles")
        .select("id, idstaff, full_name, whatsapp, whatsapp_number, is_active, pay_mode, commission_percent, roas_tiers, product_scope, hidden_tabs, invoice_full_name, invoice_address, invoice_phone, created_at")
        .eq("parent_user_id", clientId)
        .order("idstaff", { ascending: true });
      const staff = data || [];
      // Attach each staff's role (marketer | logistic | hr) from user_roles.
      const ids = staff.map((s: any) => s.id);
      const roleBy = new Map<string, string>();
      if (ids.length) {
        const { data: roles } = await admin.from("user_roles").select("user_id, role").in("user_id", ids);
        for (const r of roles || []) roleBy.set(r.user_id, r.role);
      }
      return json(200, { success: true, staff: staff.map((s: any) => ({ ...s, role: roleBy.get(s.id) || "marketer" })) });
    }

    if (action === "create") {
      const name = String(body?.name || "").trim();
      const whatsapp = normPhone(body?.whatsapp);
      const password = String(body?.password || "");
      const staffRole = body?.staff_role === "logistic" ? "logistic" : body?.staff_role === "hr" ? "hr" : "marketer";
      if (name.length < 2) return json(400, { error: "invalid_name" });
      // Password is optional: blank → default to the generated ID staff (below).
      // Only reject an explicitly-typed password that is too short.
      if (password && password.length < 6) return json(400, { error: "password_min_6" });

      const { data: existing } = await admin.from("profiles").select("id, idstaff").eq("parent_user_id", clientId);

      let newIdstaff: string;
      if (staffRole === "logistic" || staffRole === "hr") {
        // Only ONE logistic account and ONE HR account per client.
        const staffIds = (existing || []).map((s: any) => s.id);
        if (staffIds.length) {
          const { data: sameRole } = await admin.from("user_roles").select("user_id").eq("role", staffRole).in("user_id", staffIds);
          if ((sameRole || []).length >= 1) return json(400, { error: `${staffRole}_exists` });
        }
        newIdstaff = `${clientIdstaff}-${staffRole === "hr" ? "HR" : "LOG"}`;
      } else {
        // Next sequential numeric suffix: max existing N + 1 (robust to deletions).
        let maxN = 0;
        for (const s of existing || []) {
          const m = String(s.idstaff || "").match(/-(\d+)$/);
          if (m) maxN = Math.max(maxN, Number(m[1]));
        }
        newIdstaff = `${clientIdstaff}-${maxN + 1}`;
      }
      const email = staffEmail(newIdstaff);
      // Blank password → use the ID staff as the password (always ≥6 chars).
      const finalPassword = password || newIdstaff;

      // handle_new_user sees staff_of + staff_idstaff + staff_role and provisions
      // the profile as a staff of this client (idstaff set at INSERT — a BEFORE
      // UPDATE trigger locks idstaff, so it cannot be changed afterwards).
      await allowSignup(admin, email);
      const { data: created, error: cErr } = await admin.auth.admin.createUser({
        email,
        password: finalPassword,
        email_confirm: true,
        user_metadata: { username: newIdstaff, full_name: name, whatsapp, staff_of: clientId, staff_idstaff: newIdstaff, staff_role: staffRole },
      });
      if (cErr || !created?.user) {
        await revokeSignup(admin, email);
        return json(500, { error: "create_failed", detail: cErr?.message });
      }

      // Optional product scope for a logistic account: [] / missing = sees ALL
      // orders; a non-empty list of bundle ids = only those products' orders.
      if (staffRole === "logistic") {
        const scope = Array.isArray(body?.product_scope)
          ? body.product_scope.filter((x: unknown) => typeof x === "string")
          : [];
        if (scope.length) {
          await admin.from("profiles").update({ product_scope: scope }).eq("id", created.user.id);
        }
      }
      return json(200, { success: true, id: created.user.id, idstaff: newIdstaff, login: newIdstaff, password: finalPassword, role: staffRole });
    }

    // Remaining actions target a staff the caller owns.
    const targetId = String(body?.user_id || "");
    if (!targetId) return json(400, { error: "missing_user_id" });
    const { data: target } = await admin.from("profiles").select("id, parent_user_id").eq("id", targetId).maybeSingle();
    if (!target || target.parent_user_id !== clientId) return json(403, { error: "not_your_staff" });

    if (action === "reset_password") {
      const password = String(body?.password || "");
      if (password.length < 6) return json(400, { error: "password_min_6" });
      const { error } = await admin.auth.admin.updateUserById(targetId, { password });
      if (error) return json(500, { error: error.message });
      return json(200, { success: true });
    }

    if (action === "set_profile") {
      // Edit a staff's name + WhatsApp (both phone columns kept the same).
      const name = String(body?.name || "").trim().slice(0, 120);
      const whatsapp = normPhone(body?.whatsapp);
      if (name.length < 2) return json(400, { error: "invalid_name" });
      if (!validPhone(whatsapp)) return json(400, { error: "invalid_whatsapp" });
      const { error } = await admin.from("profiles").update({ full_name: name, whatsapp, whatsapp_number: whatsapp }).eq("id", targetId);
      if (error) return json(500, { error: error.message });
      return json(200, { success: true, full_name: name, whatsapp });
    }

    if (action === "set_active") {
      const active = !!body?.active;
      await admin.from("profiles").update({ is_active: active }).eq("id", targetId);
      return json(200, { success: true, active });
    }

    if (action === "set_pay_mode") {
      const mode = String(body?.pay_mode || "");
      if (mode !== "commission_order" && mode !== "gross_profit" && mode !== "roas") return json(400, { error: "invalid_pay_mode" });
      // Percent only meaningful for gross_profit; clamp 0–100. Reset to 0 otherwise.
      let pct = Number(body?.commission_percent);
      if (!Number.isFinite(pct)) pct = 0;
      pct = Math.max(0, Math.min(100, pct));

      // ROAS mode carries up to 5 tiers [{start,end,percent}]. Sanitise: keep
      // numeric rows with start<=end, clamp percent 0–100, cap at 5.
      let tiers: any = null;
      if (mode === "roas") {
        const raw = Array.isArray(body?.roas_tiers) ? body.roas_tiers : [];
        tiers = raw
          .map((t: any) => ({
            start: Number(t?.start),
            end: Number(t?.end),
            percent: Number(t?.percent),
          }))
          .filter((t: any) => Number.isFinite(t.start) && Number.isFinite(t.end) && Number.isFinite(t.percent) && t.end >= t.start)
          .map((t: any) => ({ start: t.start, end: t.end, percent: Math.max(0, Math.min(100, t.percent)) }))
          .slice(0, 5);
      }

      const patch: Record<string, unknown> = {
        pay_mode: mode,
        commission_percent: mode === "gross_profit" ? pct : 0,
        roas_tiers: mode === "roas" ? tiers : null,
      };
      await admin.from("profiles").update(patch).eq("id", targetId);
      return json(200, { success: true, pay_mode: mode, commission_percent: patch.commission_percent, roas_tiers: tiers });
    }

    if (action === "set_product_scope") {
      // Restrict a logistic account to specific products (bundle ids), or pass
      // an empty list to let it see ALL orders again.
      const scope = Array.isArray(body?.product_scope)
        ? body.product_scope.filter((x: unknown) => typeof x === "string")
        : [];
      await admin.from("profiles").update({ product_scope: scope.length ? scope : null }).eq("id", targetId);
      return json(200, { success: true, product_scope: scope });
    }

    if (action === "set_tab_access") {
      // Hide specific logistic tabs from this staff (path keys). Empty = show all.
      const tabs = Array.isArray(body?.hidden_tabs)
        ? body.hidden_tabs.filter((x: unknown) => typeof x === "string")
        : [];
      await admin.from("profiles").update({ hidden_tabs: tabs.length ? tabs : null }).eq("id", targetId);
      return json(200, { success: true, hidden_tabs: tabs });
    }

    if (action === "set_invoice") {
      // Per-staff salary-slip "bill to" details.
      const clip = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n) || null;
      const patch = {
        invoice_full_name: clip(body?.invoice_full_name, 200),
        invoice_address: clip(body?.invoice_address, 500),
        invoice_phone: clip(body?.invoice_phone, 40),
      };
      await admin.from("profiles").update(patch).eq("id", targetId);
      return json(200, { success: true, ...patch });
    }

    if (action === "delete") {
      await admin.from("profiles").delete().eq("id", targetId);
      await admin.auth.admin.deleteUser(targetId).catch(() => {});
      return json(200, { success: true });
    }

    return json(400, { error: "invalid_action" });
  } catch (e) {
    console.error("team-staff fatal:", e);
    return json(500, { error: String((e as Error).message || e) });
  }
});
