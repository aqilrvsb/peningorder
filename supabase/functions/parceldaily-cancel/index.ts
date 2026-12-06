// deno-lint-ignore-file no-explicit-any
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CourierError, loadOwnCourierConfig, ownCancel, parseOwnRef, providerOf } from "../_shared/own-couriers.ts";
import { cancelOutcome, cancelVerdict } from "../_shared/pd-dupe.ts";
import { ledgerMarkCancelled, pdStatuses } from "../_shared/pd-ledger.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const jsonHeaders = { ...corsHeaders, "Content-Type": "application/json" };
const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: jsonHeaders });
const fail = (error: string, extra?: Record<string, unknown>) =>
  new Response(JSON.stringify({ error, ...(extra || {}) }), {
    status: 200,
    headers: jsonHeaders,
  });

// Cancel a Parcel Daily shipment.
// Payload: { orderId?: string, trackingNumber?: string, purchaseId?: string }
// One of the three IDs must be provided. purchaseId lets the caller reference the DB row directly.
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const authHeader = req.headers.get("Authorization") || "";
    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();
    if (userError || !user) return fail("Not authenticated. Sign in and try again.");

    // Resolve the tenant owner (client id even when the caller is a staff member)
    // and use the service role for config/row access — staff cannot read the
    // tenant's parceldaily_config directly (RLS), which previously made cancels
    // silently fail for staff and left the ParcelDaily booking active (double cost).
    const { data: ownerUuid } = await supabase.rpc("tenant_owner");
    if (!ownerUuid) return fail("Tenant not found.");
    const service = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");

    const body: {
      orderId?: string;
      trackingNumber?: string;
      purchaseId?: string;
      keepStatus?: boolean;
      onlyIfUnsaved?: boolean;
    } = await req.json();

    let orderId = body.orderId?.trim() || null;
    let trackingNumber = body.trackingNumber?.trim() || null;
    // keepStatus = cancel ONLY at Parcel Daily (release the old booking), do NOT
    // mark the order Cancelled. Used when an EDIT changes courier: the order is
    // being re-booked, not cancelled, and the edit itself sets the final status.
    // Without this the order could be stranded "Cancelled" if the re-book/status
    // reset raced or failed — the order then "disappeared" from the active list.
    const keepStatus = body.keepStatus === true;

    // If a purchaseId is given, look up its ids (scoped to this tenant).
    if (body.purchaseId) {
      const { data: row } = await service
        .from("customer_purchases")
        .select("id, id_sale, pd_order_id, tracking_number, owner_user_id")
        .eq("id", body.purchaseId)
        .maybeSingle();
      if (!row || row.owner_user_id !== ownerUuid) return fail("Order not found or not yours");
      orderId = orderId || row.pd_order_id || null;
      trackingNumber = trackingNumber || row.tracking_number || null;
    }

    if (!orderId && !trackingNumber) {
      return fail("orderId, trackingNumber, or purchaseId required");
    }

    // onlyIfUnsaved: key-in / edit could not save the order after booking → release the booking unless
    // an order holds it after all (checked here with the service role, not the caller's RLS view).
    if (body.onlyIfUnsaved) {
      const keys = [orderId, trackingNumber].map((k) => String(k || "").replace(/[^A-Za-z0-9_-]/g, "")).filter(Boolean);
      const { data: kept, error: keptErr } = await service.from("customer_purchases").select("id").eq("owner_user_id", ownerUuid)
        .or(keys.flatMap((k) => [`pd_order_id.eq.${k}`, `tracking_number.eq.${k}`]).join(",")).limit(1);
      if (keptErr) return fail(`Tak dapat semak order: ${keptErr.message}`);
      if (kept?.length) return ok({ success: false, kept: true, message: "Tempahan ini disimpan pada order — tidak dibatalkan." });
    }

    // Mark the DB row as cancelled (service-scoped) — UNLESS this is a re-book (edit changing
    // courier), where the caller keeps ownership of the status.
    const markCancelled = async () => {
      if (keepStatus) return;
      if (body.purchaseId) {
        await service.from("customer_purchases").update({ delivery_status: "Cancelled" }).eq("id", body.purchaseId);
      } else if (trackingNumber) {
        await service.from("customer_purchases").update({ delivery_status: "Cancelled" }).eq("tracking_number", trackingNumber).eq("owner_user_id", ownerUuid);
      } else if (orderId) {
        await service.from("customer_purchases").update({ delivery_status: "Cancelled" }).eq("pd_order_id", orderId).eq("owner_user_id", ownerUuid);
      }
    };

    // Bring Your Courier booking (pd_order_id "own:<courier>:<tracking>") → cancel at the tenant's
    // own courier account, never ParcelDaily.
    const own = parseOwnRef(orderId);
    if (own) {
      const cfg = await loadOwnCourierConfig(service, ownerUuid, own.courier);
      if (!cfg) return fail("Akaun kurier tidak dijumpai di Courier Settings → Kurier Sendiri.", { orderId });
      // A "2 Tracking" order holds both boxes ("own:<courier>:<box 1>,<box 2>"): cancel every box.
      const failed: string[] = [];
      let details: unknown;
      for (const t of own.trackings) {
        try {
          await ownCancel(service, cfg, t);
        } catch (e) {
          const msg = e instanceof CourierError ? e.message : String((e as Error).message || e);
          failed.push(own.trackings.length > 1 ? `${t}: ${msg}` : msg);
          if (e instanceof CourierError) details = e.details;
        }
      }
      if (failed.length) {
        return fail(failed.join(" | "), { orderId, trackingNumber: own.tracking, details });
      }
      await markCancelled();
      return ok({ success: true, orderId, trackingNumber: own.tracking, trackings: own.trackings, message: "Order dibatalkan di kurier." });
    }
    // A BYOC tenant with no ParcelDaily booking on this order: nothing to cancel at ParcelDaily.
    if ((await providerOf(service, ownerUuid)) === "own" && !orderId) {
      return fail("Tiada tempahan kurier untuk dibatalkan bagi order ini.");
    }

    const { data: config, error: configError } = await service
      .from("parceldaily_config")
      .select("*")
      .eq("owner_user_id", ownerUuid)
      .maybeSingle();
    if (configError || !config) {
      return fail("Parcel Daily configuration not found. Configure in Courier Settings.");
    }

    const apiBase =
      (config.environment || "sandbox") === "production"
        ? "https://api.parceldaily.com"
        : "https://api.sandbox.parceldaily.com";

    const authHeaders = {
      "Content-Type": "application/json",
      token: config.token,
      merchantid: config.merchant_id,
    };

    // Parcel Daily cancel — try orderId first, then consign_no as fallback.
    const cancelPayload: Record<string, unknown> = {};
    if (orderId) cancelPayload.orderId = orderId;
    if (trackingNumber) cancelPayload.consign_no = trackingNumber;

    const res = await fetch(`${apiBase}/v1/partner/order/cancel`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify(cancelPayload),
    });
    const txt = await res.text();
    let result: any;
    try {
      result = JSON.parse(txt);
    } catch {
      result = { raw: txt };
    }

    if (!res.ok) {
      const msg = result?.message || result?.error || `Cancel failed (HTTP ${res.status})`;
      // Refused: already cancelled (e.g. in the ParcelDaily dashboard) or not this merchant's booking
      // = nothing left to refund, so the caller may go on (an edit re-book stops ONLY on a live booking).
      // Check the orderId AND the tracking: a stale orderId may be cancelled while the tracking is live.
      const outcomes: ReturnType<typeof cancelOutcome>[] = [];
      if (orderId) {
        const st = await pdStatuses(config, { orderIds: [orderId] });
        outcomes.push(st ? cancelOutcome(st.find((s) => s.orderId === orderId) || { orderId }) : "unknown");
      }
      if (trackingNumber && trackingNumber !== orderId) {
        const st = await pdStatuses(config, { consign_nos: [trackingNumber] });
        outcomes.push(st ? cancelOutcome(st.find((s) => s.consign_no === trackingNumber) || { consign_no: trackingNumber }) : "unknown");
      }
      const outcome = cancelVerdict(outcomes);
      if (outcome === "cancelled" || outcome === "notFound") {
        await ledgerMarkCancelled(service, ownerUuid, orderId, trackingNumber, "cancel");
        await markCancelled();
        return ok({
          success: true, orderId, trackingNumber,
          alreadyCancelled: outcome === "cancelled", notFound: outcome === "notFound",
          message: outcome === "cancelled" ? "Tempahan ini sudah dibatalkan di ParcelDaily." : "Tiada tempahan ParcelDaily aktif untuk tracking ini.",
        });
      }
      return fail(`Parcel Daily cancel: ${msg}`, { details: result, orderId, trackingNumber, pdCheck: outcome });
    }

    await ledgerMarkCancelled(service, ownerUuid, orderId, trackingNumber, "cancel");
    await markCancelled();

    return ok({
      success: true,
      orderId,
      trackingNumber,
      message: "Order cancelled. Refund (if any) will be credited by Parcel Daily.",
      details: result,
    });
  } catch (err: unknown) {
    const errorMessage = err instanceof Error ? err.message : "Internal server error";
    console.error("parceldaily-cancel error:", err);
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: jsonHeaders,
    });
  }
});
