// deno-lint-ignore-file no-explicit-any
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  CourierError, loadOwnCourierConfig, ownBook, ownBookTwoBoxes, ownCourierLive, OWN_COURIERS, providerOf, type OwnCourier,
} from "../_shared/own-couriers.ts";
import { bookingFingerprint, inFlight, orphanCandidates, resolveOrphans, rowGuard, type LedgerSummary } from "../_shared/pd-dupe.ts";
import { ledgerForSale, ledgerInsert, ledgerMarkCancelled, ledgerUpdate, pdCancel, pdStatuses } from "../_shared/pd-ledger.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const jsonHeaders = { ...corsHeaders, "Content-Type": "application/json" };
// Return 200 with { error } on application failures so callers can read the message
const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: jsonHeaders });
const fail = (error: string, extra?: Record<string, unknown>) =>
  new Response(JSON.stringify({ error, ...(extra || {}) }), {
    status: 200,
    headers: jsonHeaders,
  });

type Courier = "ninjavan" | "poslaju" | "jnt" | "dhl" | "spx";

interface OrderData {
  idSale?: string;
  customerName: string;
  phone: string;
  email?: string;
  address: string;
  postcode: string;
  city: string;
  state: string;
  price: number;
  weight?: number;
  paymentMethod?: string; // "COD" | "CASH"
  caraBayaran?: string;
  productName?: string;
  produk?: string;
  content?: string;
  courier?: Courier;
  serviceProvider?: Courier;
  isDropoff?: boolean;
  isNotify?: string; // "SMS" | "WhatsApp"
  isReschedule?: string; // "WhatsApp"
  marketerIdStaff?: string;
  ownerUserId?: string; // trusted server-to-server override (webhook / integration-map)
}

const clean = (v: unknown, fallback = ""): string => {
  if (v === null || v === undefined) return fallback;
  return String(v).replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim() || fallback;
};

// Turn a Parcel Daily error payload into a readable message. Their validation
// errors come back as objects like { content_value: ["Does not fulfill ..."] },
// which naive string interpolation renders as "[object Object]".
const pdErrMsg = (r: any, fallback: string): string => {
  if (typeof r?.message === "string" && r.message) return r.message;
  const e = r?.error;
  if (typeof e === "string" && e) return e;
  if (e && typeof e === "object") {
    const parts = Object.entries(e).map(
      ([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`,
    );
    if (parts.length) return parts.join("; ");
  }
  return fallback;
};

// Parcel Daily wants phone WITHOUT country code, digits only (e.g. "171425324")
const normalizeLocalPhone = (raw: string): string => {
  const digits = (raw || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("60")) return digits.slice(2);
  if (digits.startsWith("0")) return digits.slice(1);
  return digits;
};

const SUPPORTED_COURIERS: Courier[] = ["ninjavan", "poslaju", "jnt", "dhl", "spx"];

const OWN_LABEL: Record<OwnCourier, string> = { ninjavan: "Ninja Van", poslaju: "Pos Laju", jnt: "J&T" };

// Bring Your Courier (plan 'byoc'): book with the tenant's OWN courier account — ParcelDaily is
// never used (nor named) for them. Same response shape as the ParcelDaily path, plus pdfLink, so
// every caller (key-in, edit, Logistic, History, WooCommerce, Integration) works unchanged.
async function bookOwnCourier(service: any, ownerUuid: string, courier: string, orderData: OrderData, twoBoxes = false): Promise<Response> {
  if (!(OWN_COURIERS as string[]).includes(courier)) {
    return fail(`Kurier ${courier.toUpperCase()} tiada dalam Kurier Sendiri. Pilih Ninja Van, Pos Laju atau J&T.`, { code: "courier_not_supported", courier });
  }
  const c = courier as OwnCourier;
  const cfg = await loadOwnCourierConfig(service, ownerUuid, c);
  const switchedOn = !!cfg?.enabled;
  if (!ownCourierLive(cfg)) {
    const why = c === "jnt" && switchedOn ? " (tekan Test Connection sehingga berjaya)" : "";
    return fail(`${OWN_LABEL[c]} belum disetup / belum aktif di Courier Settings → Kurier Sendiri${why}.`, { code: "courier_not_configured", courier });
  }
  const { data: pc } = await service.from("parceldaily_config")
    .select("sender_name, sender_phone, sender_email, sender_line1, sender_line2, sender_city, sender_postcode, sender_state, is_dropoff")
    .eq("owner_user_id", ownerUuid).maybeSingle();
  if (!clean(pc?.sender_line1) || !clean(pc?.sender_postcode)) {
    return fail("Alamat pickup belum diisi. Lengkapkan di Courier Settings.", { code: "sender_missing", courier });
  }
  const isCOD = clean(orderData.paymentMethod || orderData.caraBayaran).toUpperCase() === "COD";
  const contentValue = Number(orderData.price) || 0;
  if (contentValue <= 0) {
    return fail("Harga order RM0 — sila set harga order dahulu sebelum jana tracking.", { code: "zero_price", courier });
  }
  const product = clean((orderData as any).productSku) || clean(orderData.productName || orderData.produk) || "Parcel";
  const qty = Number((orderData as any).quantity) || 1;
  try {
    // "2 Tracking" bundle → two boxes, two bookings (box 1 carries the full COD).
    const r: { trackingNumber: string; orderRef: string; waybillUrl: string | null; trackings?: string[] } =
      await (twoBoxes ? ownBookTwoBoxes : ownBook)(service, cfg, {
      name: clean(pc.sender_name), phone: clean(pc.sender_phone), email: clean(pc.sender_email),
      line1: clean(pc.sender_line1), line2: clean(pc.sender_line2), city: clean(pc.sender_city),
      postcode: clean(pc.sender_postcode), state: clean(pc.sender_state), isDropoff: !!pc.is_dropoff,
    }, {
      idSale: clean(orderData.idSale),
      customerName: clean(orderData.customerName, "Customer"),
      phone: clean(orderData.phone),
      email: clean(orderData.email) || clean(pc.sender_email) || "noreply@peningorder.local",
      address: clean(orderData.address), postcode: clean(orderData.postcode), city: clean(orderData.city), state: clean(orderData.state),
      isCOD, codAmount: isCOD ? contentValue : 0, contentValue,
      description: [`${product} - ${qty}`, clean(orderData.marketerIdStaff)].filter(Boolean).join(", "),
      weightKg: Number(orderData.weight) || 0.5,
    });
    const trackings = r.trackings || [r.trackingNumber];
    return ok({
      success: true,
      provider: "own",
      // own:<courier>:<tracking>[,<box 2>] → stored in pd_order_id (cancel/print know it's own). A DB
      // trigger copies box 2 into tracking_number_2, so callers need no change.
      orderId: r.orderRef,
      trackingNumber: r.trackingNumber,
      trackingNumber2: trackings[1] || null,
      boxes: trackings.length,
      courier,
      // Own couriers have no price API in Malaysia: cost postage comes from the bundle's Postage Bundle
      // (trigger apply_bundle_postage). null = no courier price recorded (no "PD" reference price).
      shippingPrice: null,
      waybillUrl: r.waybillUrl,
      pdfLink: r.waybillUrl, // callers already save pdfLink as waybill_url
      status: "checked_out",
      message: trackings.length > 1
        ? `Order dihantar ke ${OWN_LABEL[c]} sebagai ${trackings.length} kotak. Tracking: ${trackings.join(", ")}.`
        : `Order dihantar ke ${OWN_LABEL[c]}. Tracking: ${r.trackingNumber}.`,
    });
  } catch (e) {
    const msg = e instanceof CourierError ? e.message : `${OWN_LABEL[c]}: ${(e as Error).message || e}`;
    return fail(msg, { code: "courier_error", courier, details: e instanceof CourierError ? e.details : undefined });
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  // Ledger row of this booking run (closed with the error if the function throws).
  let ledgerCtx: { service: any; id: number; led: LedgerSummary } | null = null;

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    // Build supabase client with the caller's JWT so RLS applies (multi-tenant).
    // Config lookup respects owner_user_id = auth.uid() automatically.
    const authHeader = req.headers.get("Authorization") || "";
    const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const isServiceCall = !!SERVICE_KEY && authHeader === `Bearer ${SERVICE_KEY}`;
    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const service = createClient(supabaseUrl, SERVICE_KEY);

    const orderData: OrderData = await req.json();

    // Resolve courier
    const courier = (orderData.courier || orderData.serviceProvider || "poslaju").toLowerCase() as Courier;
    if (!SUPPORTED_COURIERS.includes(courier)) {
      return fail(`Unsupported courier '${courier}'. Use one of: ${SUPPORTED_COURIERS.join(", ")}`);
    }

    // Resolve the tenant owner. Trusted server-to-server callers (the WooCommerce
    // webhook / integration-map, authenticated with the service-role key) pass
    // ownerUserId explicitly; interactive callers are resolved from their JWT.
    let ownerUuid: string | null = null;
    if (isServiceCall && orderData.ownerUserId) {
      ownerUuid = orderData.ownerUserId;
    } else {
      const { data: { user }, error: userError } = await supabase.auth.getUser();
      if (userError || !user) {
        return fail("Not authenticated. Sign in and try again.");
      }
      const { data } = await supabase.rpc("tenant_owner");
      ownerUuid = data;
    }

    // A Rejected order (duplicate, fake receipt…) is never shipped, so never book a courier for it,
    // whichever screen asks (e.g. a History page opened before the order was rejected).
    const idSaleIn = clean(orderData.idSale);
    if (ownerUuid && idSaleIn) {
      const { data: rejected } = await service.from("customer_purchases").select("id")
        .eq("owner_user_id", ownerUuid).eq("id_sale", idSaleIn).eq("delivery_status", "Rejected").limit(1);
      if (rejected?.length) {
        return fail(`Order ${idSaleIn} telah di-Reject — tracking tidak dijana.`, { rejected: true });
      }
    }

    // Bundles set to "Tanpa tracking ParcelDaily" (logistic_bundles.skip_courier — e.g.
    // MOMMYHANA, shipped by the brand) are never booked, whichever path calls this
    // (key-in, WooCommerce webhook, Integration map, manual Generate Tracking).
    // Callers send the bundle SKU and/or name; match either within this tenant.
    if (ownerUuid) {
      const sku = clean((orderData as any).productSku);
      const name = clean(orderData.productName || orderData.produk);
      const isSkipped = async (col: "sku" | "name", val: string) => {
        if (!val) return false;
        const { data } = await service.from("logistic_bundles").select("id")
          .eq("owner_user_id", ownerUuid).eq("skip_courier", true).eq(col, val).limit(1);
        return !!data?.length;
      };
      if ((await isSkipped("sku", sku)) || (await isSkipped("name", name))) {
        return fail("Bundle ini ditetapkan 'Tanpa tracking' — tiada no. tracking dijana. (Tukar di Logistic → Bundle jika perlu.)", { skipped: true });
      }
    }

    if (ownerUuid && (await providerOf(service, ownerUuid)) === "own") {
      // Bundle set to "2 Tracking" (logistic_bundles.two_tracking) → two boxes. Matched by SKU or
      // name like skip_courier above; a lookup error (e.g. column not there yet) = one box.
      const sku = clean((orderData as any).productSku);
      const name = clean(orderData.productName || orderData.produk);
      const isTwoBox = async (col: "sku" | "name", val: string) => {
        if (!val) return false;
        const { data, error } = await service.from("logistic_bundles").select("id")
          .eq("owner_user_id", ownerUuid).eq("two_tracking", true).eq(col, val).limit(1);
        return !error && !!data?.length;
      };
      const twoBoxes = (await isTwoBox("sku", sku)) || (await isTwoBox("name", name));
      return await bookOwnCourier(service, ownerUuid, courier, orderData, twoBoxes);
    }

    const { data: config, error: configError } = await service
      .from("parceldaily_config")
      .select("*")
      .eq("owner_user_id", ownerUuid)
      .maybeSingle();

    if (configError || !config) {
      console.error("Parcel Daily config not found:", configError);
      return fail("Parcel Daily configuration not found. Please configure in Settings.");
    }

    const apiBase =
      (config.environment || "sandbox") === "production"
        ? "https://api.parceldaily.com"
        : "https://api.sandbox.parceldaily.com";

    // Build addresses
    const senderPhone = normalizeLocalPhone(clean(config.sender_phone));
    const receiverPhone = normalizeLocalPhone(clean(orderData.phone));

    const rawAddress = clean(orderData.address);
    const line1 = rawAddress.slice(0, 200);
    const line2 = rawAddress.length > 200 ? rawAddress.slice(200, 400) : "";

    const paymentMethod = clean(orderData.paymentMethod || orderData.caraBayaran).toUpperCase();
    const isCOD = paymentMethod === "COD";
    const codAmount = isCOD ? Math.max(0, Math.round(Number(orderData.price) || 0)) : undefined;

    const contentDescription =
      clean(orderData.content) ||
      clean(orderData.productName) ||
      clean(orderData.produk) ||
      "Parcel";
    const contentValue = Number(orderData.price) || 0;

    // Parcel Daily rejects a parcel with a 0 content value ("content_value: Does
    // not fulfill requirement: isFloat"). Catch it early with a clear message.
    if (contentValue <= 0) {
      return fail("Harga order RM0 — sila set harga order dahulu sebelum jana tracking.", { code: "zero_price", courier });
    }

    // Notify features require receiver email. Account may force notifications on,
    // so fall back to sender email (or a safe default) if none provided.
    const receiverEmail =
      clean(orderData.email) ||
      clean(config.sender_email) ||
      "noreply@peningorder.local";

    const senderAddress = {
      fullName: clean(config.sender_name),
      countryCode: clean(config.sender_country_code, "+60"),
      phone: senderPhone,
      email: clean(config.sender_email),
      line1: clean(config.sender_line1),
      line2: clean(config.sender_line2),
      city: clean(config.sender_city),
      postcode: clean(config.sender_postcode),
      state: clean(config.sender_state),
      country: clean(config.sender_country, "Malaysia"),
    };
    const receiverAddress = {
      fullName: clean(orderData.customerName, "Customer"),
      countryCode: "+60",
      phone: receiverPhone,
      email: receiverEmail,
      line1: line1 || "-",
      line2,
      city: clean(orderData.city),
      postcode: clean(orderData.postcode),
      state: clean(orderData.state),
      country: "Malaysia",
    };

    const kg = Number(orderData.weight) || 0.5;

    const authHeadersEarly = {
      "Content-Type": "application/json",
      token: config.token,
      merchantid: config.merchant_id,
    };

    // ── Duplicate-booking guard (2026-12-06, see _shared/pd-dupe.ts) ──────────────────────────
    // Bookings used to be saved only by the browser after this returned; a slow ParcelDaily (pay 504
    // after 60 s) or a lost response left a PAID booking unsaved, the user tried again → paid twice.
    const owner = String(ownerUuid);
    const fp = bookingFingerprint({
      courier, phone: orderData.phone, postcode: orderData.postcode, address: orderData.address,
      price: orderData.price, paymentMethod: orderData.paymentMethod || orderData.caraBayaran,
    });
    // Save the booking on the order server-side (only an order that has no tracking yet), so it is
    // kept even when the caller never gets the response. Callers still save it too (same values).
    const persist = async (pdOrderId: string, tracking: string | null, price: number | null) => {
      if (!idSaleIn) return;
      const upd: Record<string, unknown> = { tracking_number: tracking || pdOrderId, pd_order_id: pdOrderId };
      if (price != null) upd.cost_postage = price;
      const { error } = await service.from("customer_purchases").update(upd)
        .eq("owner_user_id", owner).eq("id_sale", idSaleIn)
        .or("tracking_number.is.null,tracking_number.eq.").not("delivery_status", "in", "(Cancelled,Rejected)");
      if (error) console.error("[parceldaily] persist failed:", error.message);
    };
    const existing = (orderId: string, trackingNumber: string, message: string) =>
      ok({ success: true, existing: true, orderId, trackingNumber, courier, shippingPrice: null, status: "existing", message });

    // 1. The order already has a booking → never book again.
    if (idSaleIn) {
      const { data: rows } = await service.from("customer_purchases").select("tracking_number,pd_order_id,delivery_status,phone_customer")
        .eq("owner_user_id", owner).eq("id_sale", idSaleIn).limit(5);
      const has = (rows || []).map((r: any) => rowGuard(r, orderData.phone)).find(Boolean);
      if (has && "conflict" in has) {
        return fail(`ID Sale ${idSaleIn} sudah digunakan oleh order lain (pelanggan berbeza) — tiada tempahan dibuat. Simpan semula order untuk ID Sale baru.`, { code: "id_sale_conflict" });
      }
      if (has) return existing(has.orderId, has.trackingNumber, `Order ${idSaleIn} sudah ada tracking ${has.trackingNumber} — tiada tempahan baru dibuat.`);
    }
    // 2. Ledger row first (insert-then-check: of two concurrent runs for one order, the later backs off).
    const led: LedgerSummary = { owner, idSale: idSaleIn, fp, courier };
    const ledgerId = await ledgerInsert(service, led);
    if (!ledgerId) return fail("Tak dapat merekod tempahan kurier sekarang — cuba lagi sebentar.", { code: "ledger_unavailable" });
    ledgerCtx = { service, id: ledgerId, led };
    const settle = async (res: Response, patch: LedgerSummary = {}) => {
      const body = await res.clone().json().catch(() => ({}));
      Object.assign(led, patch, { done: true });
      if (body?.error && !led.error) led.error = String(body.error).slice(0, 200);
      await ledgerUpdate(service, ledgerId, led);
      return res;
    };
    if (idSaleIn) {
      const ledger = await ledgerForSale(service, owner, idSaleIn);
      // 3. Same order already being booked right now (double click / retry while ParcelDaily is slow).
      if (inFlight(ledger, ledgerId, Date.now())) {
        return settle(fail("Tempahan kurier untuk order ini sedang diproses. Tunggu 1–2 minit kemudian refresh — jangan tekan lagi (elak caj berganda).", { code: "booking_in_progress" }), { skipped: "busy" });
      }
      // 4. Earlier paid bookings of this order that were never saved: reuse one with the same details,
      //    cancel (refund) the rest before booking again.
      let cands = orphanCandidates(ledger, ledgerId);
      if (cands.length) {
        // Never touch a booking any order holds (an edit may have saved it on an order with another ID Sale).
        const keys = [...new Set(cands.flatMap((c) => [c.orderId, c.connote || ""]).filter(Boolean))];
        const held = new Set<string>();
        for (const col of ["pd_order_id", "tracking_number"]) {
          const { data, error } = await service.from("customer_purchases").select("pd_order_id,tracking_number").eq("owner_user_id", owner).in(col, keys);
          if (error) return settle(fail("Tak dapat menyemak tempahan lama order ini — cuba lagi sebentar.", { code: "check_failed" }), { skipped: "check failed" });
          for (const r of data || []) { if (r.pd_order_id) held.add(String(r.pd_order_id)); if (r.tracking_number) held.add(String(r.tracking_number)); }
        }
        cands = cands.filter((c) => !held.has(c.orderId) && !(c.connote && held.has(c.connote)));
      }
      if (cands.length) {
        const statuses = await pdStatuses(config, { orderIds: cands.map((c) => c.orderId) });
        if (!statuses) {
          return settle(fail("Tak dapat menyemak tempahan lama order ini di ParcelDaily — cuba lagi sebentar.", { code: "status_unknown" }), { skipped: "status unknown" });
        }
        const r = resolveOrphans(cands, statuses, fp);
        for (const c of r.cancel) {
          const x = await pdCancel(config, c.orderId, c.connote);
          if (x.ok) await ledgerMarkCancelled(service, owner, c.orderId, c.connote, "rebook-guard");
          else if (!r.attach) {
            return settle(fail(`Tempahan lama ${c.connote || c.orderId} untuk order ini masih aktif dan tak dapat dibatalkan (${x.message}). Tiada tempahan baru dibuat — semak di ParcelDaily.`, { code: "old_booking_live" }), { skipped: "old booking live" });
          }
        }
        if (r.attach) {
          await persist(r.attach.orderId, r.attach.trackingNumber, null);
          return settle(existing(r.attach.orderId, r.attach.trackingNumber, `Tempahan sebelum ini untuk order ${idSaleIn} sudah dibayar — tracking ${r.attach.trackingNumber} digunakan (tiada caj baru).`), { reused: r.attach.orderId });
        }
      }
    }

    // 0) Pricing quote — Parcel Daily validates order.price against their quote.
    //    Quote endpoint takes just postcodes+weight and returns prices for every courier.
    //    IMPORTANT: pass ALL params that affect price (isNotify, isReschedule, isNextDayRemittance)
    //    or the create endpoint's calculated price will differ.
    const rawNotify = orderData.isNotify ?? config.is_notify ?? null;
    // 'None' (or empty) = no courier SMS/notify fee — notifications go via WhatsApp Device
    const notifyValue = rawNotify && rawNotify !== "None" ? rawNotify : null;
    const rescheduleValue =
      (courier === "dhl" || courier === "jnt" || courier === "ninjavan")
        ? (orderData.isReschedule || null)
        : null;
    const nextDayRemit = isCOD ? Boolean(config.is_next_day_remittance) : null;

    const quotePayload: Record<string, unknown> = {
      origin: clean(config.sender_postcode),
      destination: clean(orderData.postcode),
      originCountry: clean(config.sender_country, "Malaysia"),
      destinationCountry: "Malaysia",
      weight: kg,
    };
    if (isCOD) quotePayload.cod = codAmount;
    if (notifyValue) quotePayload.isNotify = notifyValue;
    if (rescheduleValue) quotePayload.isReschedule = rescheduleValue;
    if (nextDayRemit !== null) quotePayload.isNextDayRemittance = nextDayRemit;

    const quoteRes = await fetch(`${apiBase}/v1/partner/merchant/quote`, {
      method: "POST",
      headers: authHeadersEarly,
      body: JSON.stringify(quotePayload),
    });
    const quoteText = await quoteRes.text();
    let quoteResult: any;
    try {
      quoteResult = JSON.parse(quoteText);
    } catch {
      quoteResult = { raw: quoteText };
    }
    console.log(
      `[parceldaily] quote status=${quoteRes.status} body=${quoteText.slice(0, 500)}`,
    );

    if (!quoteRes.ok) {
      return await settle(fail(`Parcel Daily quote: ${pdErrMsg(quoteResult, `Quote failed (HTTP ${quoteRes.status})`)}`, { details: quoteResult, courier }));
    }

    // Extract per-courier price. Response shape: { success: { <courier>Price: "10.00", ... } }
    const quoteRoot = quoteResult?.success || quoteResult?.data || quoteResult;
    const priceKey = `${courier}Price`;
    const rawPrice = quoteRoot?.[priceKey];
    // Parcel Daily returns an EMPTY string for a courier that doesn't service the
    // destination (e.g. Poslaju to many East-Malaysia postcodes). Number("") is 0
    // — which is "finite" — so guarding only NaN would let a price:0 through and
    // the create endpoint rejects it with the cryptic "Price is required". Treat
    // blank / non-positive as "no coverage" and tell the seller to pick another.
    const rawPriceStr = rawPrice == null ? "" : String(rawPrice).trim();
    const shippingPrice = rawPriceStr === "" ? NaN : Number(rawPrice);
    if (!isFinite(shippingPrice) || shippingPrice <= 0) {
      // Which couriers DO cover this postcode? (non-empty *Price keys)
      const covered = Object.keys(quoteRoot || {})
        .filter((k) => k.endsWith("Price") && String((quoteRoot as any)[k] || "").trim() !== "")
        .map((k) => k.replace(/Price$/, ""));
      const suggest = covered.length ? ` Kurier yang boleh: ${covered.join(", ")}.` : "";
      // For COD this is usually a COD-service limit (e.g. Poslaju COD is not
      // offered to Sabah/Sarawak) rather than the courier not covering the area
      // at all — say so, so the seller isn't confused ("Poslaju cover semua MY").
      const reason = isCOD
        ? `Kurier '${courier}' COD tidak tersedia ke poskod ${orderData.postcode} (servis COD mungkin tak sampai kawasan ni).`
        : `Kurier '${courier}' tidak servis poskod ${orderData.postcode}.`;
      return await settle(fail(
        `${reason} Sila pilih kurier lain.${suggest}`,
        { code: "courier_no_coverage", courier, postcode: orderData.postcode, cod: isCOD, covered, details: quoteResult },
      ));
    }

    // Pre-flight credit check: make sure the merchant has enough ParcelDaily
    // balance to cover the postage BEFORE we create/pay — otherwise the client
    // gets a cryptic failure. Alert them clearly to top up. Non-fatal if the
    // balance endpoint itself errors (we let the create attempt proceed).
    try {
      const accRes = await fetch(`${apiBase}/v1/partner/account-info`, { headers: authHeadersEarly });
      if (accRes.ok) {
        const acc = await accRes.json().catch(() => null);
        const credit = Number(acc?.data?.credit ?? acc?.credit);
        if (isFinite(credit) && credit < shippingPrice) {
          return await settle(fail(
            `Baki ParcelDaily tidak mencukupi. Baki: RM${credit.toFixed(2)}, Kos pos: RM${shippingPrice.toFixed(2)}. Sila top up ParcelDaily dulu sebelum hantar order.`,
            { code: "insufficient_credit", credit, needed: shippingPrice, courier },
          ));
        }
      }
    } catch (_) { /* balance check failed — let the create attempt proceed */ }

    const createPayload: Record<string, unknown> = {
      serviceProvider: courier,
      pickupAddress: senderAddress,
      clientAddress: receiverAddress,
      kg,
      price: shippingPrice, // MUST match quote API
      content: contentDescription,
      content_value: contentValue,
      contentValueCurrency: "MYR",
      // Handover mode (Courier Settings → Cara Serah Parcel): false = courier picks up
      // from pickupAddress, true = seller drops it at the courier. Same price either way.
      isDropoff: typeof orderData.isDropoff === "boolean" ? orderData.isDropoff : Boolean(config.is_dropoff),
      isNotify: notifyValue,
    };
    // Ninjavan requires a quantity field
    if (courier === "ninjavan") {
      (createPayload as any).quantity = 1;
    }

    if (isCOD) {
      createPayload.cod = codAmount;
      createPayload.isNextDayRemittance = Boolean(config.is_next_day_remittance);
    }
    // Reschedule notify only supported for dhl / jnt / ninjavan
    if (
      (courier === "dhl" || courier === "jnt" || courier === "ninjavan") &&
      orderData.isReschedule
    ) {
      (createPayload as any).isReschdule = orderData.isReschedule; // Parcel Daily uses this spelling
    }

    const authHeaders = authHeadersEarly;

    // 1) Create Order (adds to cart, returns orderId)
    const createRes = await fetch(`${apiBase}/v1/partner/order/create`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify(createPayload),
    });
    const createText = await createRes.text();
    let createResult: any;
    try {
      createResult = JSON.parse(createText);
    } catch {
      createResult = { raw: createText };
    }
    console.log(
      `[parceldaily] create status=${createRes.status} body=${createText.slice(0, 500)}`,
    );

    if (!createRes.ok) {
      return await settle(fail(`Parcel Daily create: ${pdErrMsg(createResult, `Create failed (HTTP ${createRes.status})`)}`, { details: createResult, courier }));
    }

    // Extract orderId from response (Parcel Daily returns { success: { objectId: "..." } })
    const orderId =
      createResult?.success?.objectId ||
      createResult?.success?.orderId ||
      createResult?.data?.orderId ||
      createResult?.data?.id ||
      createResult?.orderId ||
      createResult?.id;
    if (!orderId) {
      return await settle(fail("Parcel Daily create: response missing orderId", {
        details: createResult,
      }));
    }
    // Recorded BEFORE paying: if the pay response is lost (or this function dies), the guard and
    // pd-orphan-sweep still know this booking exists.
    led.orderId = String(orderId);
    led.price = shippingPrice;
    await ledgerUpdate(service, ledgerId, led);

    // 2) Checkout Order (pay + book the shipment)
    // NOTE: PD's pay endpoint sometimes returns HTTP 400 / times out even though
    // the checkout actually succeeded server-side (observed on dhl/ninjavan).
    // So on failure we retry once — if the retry says "already been checked out",
    // the original pay DID succeed and we treat it as success.
    const doPay = async (): Promise<{ ok: boolean; result: any; status: number }> => {
      const res = await fetch(`${apiBase}/v1/partner/order/pay`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ orderId }),
      });
      const txt = await res.text();
      let result: any;
      try {
        result = JSON.parse(txt);
      } catch {
        result = { raw: txt };
      }
      console.log(`[parceldaily] pay status=${res.status} body=${txt.slice(0, 300)}`);
      return { ok: res.ok, result, status: res.status };
    };

    let pay = await doPay();
    if (!pay.ok) {
      await new Promise((r) => setTimeout(r, 2000));
      const retry = await doPay();
      const alreadyPaid = String(retry.result?.message || "").toLowerCase().includes("already been checked out");
      if (retry.ok || alreadyPaid) {
        pay = { ok: true, result: retry.ok ? retry.result : { data: { status: "checkout_pending" } }, status: 200 };
      } else {
        return await settle(fail(`Parcel Daily checkout: ${pdErrMsg(retry.result, `Checkout failed (HTTP ${retry.status})`)}`, {
          details: retry.result,
          orderId,
          courier,
        }));
      }
    }
    const payResult = pay.result;

    // The Checkout (pay) response returns the generated tracking number (connote)
    // SYNCHRONOUSLY — so we don't depend on the Checkout Webhook to get tracking.
    // Docs: "Checkout Order … Returns the processed Order with generated Tracking
    // Number." Shape: { data: { orderId, connote, reference } }.
    // The webhook (if it fires) only refines status/waybill later; if it never
    // fires, the order still has its real tracking number from here.
    const payData = payResult?.data || {};
    const trackingNumber =
      payData.connote ||
      payData.consign_no ||
      payData.trackingNumber ||
      payData.tracking_number ||
      null;

    led.connote = trackingNumber;
    await persist(String(orderId), trackingNumber, shippingPrice);

    return await settle(ok({
      success: true,
      orderId,
      trackingNumber, // real connote captured at checkout (webhook not required)
      courier,
      shippingPrice, // caller stores this in customer_purchases.cost_postage
      status: payData.status || (trackingNumber ? "checked_out" : "checkout_pending"),
      message: trackingNumber
        ? "Order created and checked out. Tracking number captured."
        : "Order created and checked out. Tracking number will arrive via webhook.",
    }));
  } catch (err: unknown) {
    const errorMessage = err instanceof Error ? err.message : "Internal server error";
    console.error("Error in parceldaily-order function:", err);
    if (ledgerCtx && !ledgerCtx.led.done) {
      await ledgerUpdate(ledgerCtx.service, ledgerCtx.id, { ...ledgerCtx.led, done: true, error: errorMessage.slice(0, 200) }).catch(() => {});
    }
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: jsonHeaders,
    });
  }
});
