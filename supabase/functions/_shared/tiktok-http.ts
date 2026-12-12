// deno-lint-ignore-file no-explicit-any
// HTTP plumbing for the tiktok-* edge functions: CORS, JSON replies, caller identity + roles.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

export const adminClient = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

/** The logged-in caller: user id, their tenant owner and app roles. null = not logged in. */
export async function getCaller(req: Request, admin: any): Promise<{ userId: string; owner: string; roles: string[] } | null> {
  const authed = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") || "" } },
  });
  const { data: { user } } = await authed.auth.getUser();
  if (!user) return null;
  const { data: owner } = await authed.rpc("tenant_owner");
  const { data: roles } = await admin.from("user_roles").select("role").eq("user_id", user.id);
  return { userId: user.id, owner: String(owner || user.id), roles: (roles ?? []).map((r: any) => String(r.role)) };
}

/** Owner + logistic staff may work TikTok orders (spec: owner/admin/packer; packer = logistic). */
export const canWorkOrders = (roles: string[]) => roles.includes("client") || roles.includes("logistic");

export async function tiktokEnabled(admin: any, owner: string): Promise<boolean> {
  const { data } = await admin.from("tiktok_settings").select("enabled").eq("owner_user_id", owner).maybeSingle();
  return !!data?.enabled;
}

/** Shared-secret check for pg_cron callers (platform_secrets.cron_secret). */
export async function cronAuthorized(req: Request, admin: any): Promise<boolean> {
  const provided = req.headers.get("x-cron-secret") || "";
  const { data } = await admin.from("platform_secrets").select("value").eq("key", "cron_secret").maybeSingle();
  const expected = (data?.value as any)?.secret || "";
  return !!expected && provided === expected;
}
