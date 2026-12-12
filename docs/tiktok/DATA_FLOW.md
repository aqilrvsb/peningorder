# PeningOrder × TikTok Shop — Data Flow, Storage, Retention and Access

Last updated: 12 December 2026 · Applies to the PeningOrder TikTok Shop app (ERP, Malaysia).
Publisher: NAIMLEGACY MARKETING SDN. BHD. (202101038274), in partnership with AITHI CLOUD TECH SOLUTION.
Public policy: https://www.peningorder.com/privacy · Contact: aithitechsolution@gmail.com

This document describes what the code in this repository actually does. If the code changes, update this
file and `/privacy` in the same change.

## 1. Purpose

PeningOrder is an order-management (ERP) web app for Malaysian online sellers. A seller (tenant) connects
their TikTok Shop so that its orders appear in **Logistic → Customer TikTok** for packing and shipping, and
the sale is counted in the seller's own sales reports. Buyer data is processed **on behalf of the
seller, only to fulfil that order**. It is never used for marketing, never used to contact buyers outside
TikTok, never sold or shared.

Shipment arrangement and shipping-label printing are done by the seller's staff in **TikTok Seller Center**.
PeningOrder does not call the shipping-document, ship-package or finance APIs and stores no settlement, fee or
commission data; it shows the tracking number and
shipping provider that TikTok returns in the order detail.

## 2. Data we receive from TikTok

| Source (TikTok Shop Open API) | Data |
|---|---|
| Authorization (token get/refresh) | access token, refresh token, expiry times, open_id, seller name, granted scopes |
| Get Authorized Shops 202309 | shop id, shop cipher, shop name, region, shop code |
| Get Order Detail 202507 | order id, status, create/update times, line items (SKU, product name, price, package id), payment totals, buyer `user_id` (anonymous), fulfillment/shipping type, tracking number, shipping provider, **recipient name, phone, full address, postal code**, state/city |
| Webhooks (types 1, 2, 3, 4, 6, 7, 11, 12) | ids and statuses only; used as a signal to re-fetch the order |

TikTok redacts recipient data for TikTok-shipping orders (`*` in the values). Malaysian sellers ship with
TikTok-arranged couriers (`shipping_type = TIKTOK`), so in practice **almost every order arrives masked**, and
the module records orders and customers: order and status sync. For each order PeningOrder records only **flags**
saying which fields were masked or empty (`buyer_data_status` = full / partial / masked / pending, plus
`buyer_fields_masked` = {name, phone, address}: true/false). Those flags are not personal data and are kept
after the purge; they let the seller see how many orders arrive with full vs masked data.
A masked value is **never treated as real buyer data** and never overwrites a stored real value. So that the
order list can show what TikTok sent (e.g. "M***", "(+60)1*****89") with the note "Disembunyikan oleh TikTok",
the masked strings are kept inside the same encrypted record under separate display keys (`m_name`, `m_phone`,
`m_address`). They follow exactly the same purge and 120-day backstop as real values. Real (unmasked) values
are only ever present for seller-shipping orders (`shipping_type = SELLER`).

## 2a. Access scopes

| Scope | Used by PeningOrder for |
|---|---|
| `seller.authorization.info` (Shop Authorized Information) | Get Authorized Shops 202309 at connect: shop id, cipher, name, region, code |
| `seller.order.info` (Order Information) | Get Order Detail 202507 (every sync) and Search Orders 202309 (one-time open-order backfill at connect) |
| `seller.fulfillment.basic`, `seller.logistics` | Granted, but no endpoint is called. Shipment arrangement and labels are done in Seller Center; tracking number and provider come from the order detail |
| `seller.finance.info` | Granted, but no endpoint is called and no finance data is fetched or stored |

The exact scopes TikTok granted are logged (scope names only) with each connect attempt, together with the step that
failed, if any. Tokens, auth codes and buyer data are never logged.

## 3. Flow

```
Seller (owner role) ──"Sambung TikTok Shop"──► tiktok-oauth-start ──► TikTok authorize page
TikTok ──redirect ?code&state──► www.peningorder.com/integrations/tiktok/callback
        ──► tiktok-oauth-exchange: single-use state check (10 min) → token get → Get Authorized Shops
            → tokens into Supabase Vault → one-time backfill of OPEN orders only (awaiting shipment/collection)
TikTok webhook ──► tiktok-webhook: HMAC-SHA256 signature check → redacted log → order id onto a queue
pg_cron (every minute) ──► tiktok-order-worker: Get Order Detail (≤50 ids/call, backoff on 429/36009002)
            → recipient data encrypted (AES-256-GCM) → tiktok_orders
            → anonymised sales row in customer_purchases (no name/phone/address)
pg_cron (daily) ──► tiktok-token-refresh (tokens expiring within 48 h)
pg_cron (daily) ──► tiktok_purge_pii(): deletes buyer data that reached its purge date
```

No history crawl and no bulk polling: orders arrive by webhook; the only extra reads are the one-time
open-order backfill at connect, and a daily re-check (max 200) of the seller's own still-active orders that
have had no update for 7+ days.

## 4. Where data is stored

All data is in the PeningOrder Supabase Postgres database, region **ap-southeast-1 (Singapore)**.

| Table | Contents | Protection |
|---|---|---|
| `tiktok_shops` | shop id/name/region, status, **vault ids** of the tokens, expiry times | RLS (tenant + owner/logistic role); browser roles cannot read the cipher, vault ids or open_id (column grants) |
| `vault.secrets` (Supabase Vault) | access + refresh tokens | encrypted by Vault; read/write only through `tiktok_secret_*` functions executable by `service_role` only |
| `tiktok_orders` | order id, status, items (SKU × qty), amounts, state/city, buyer `user_id`, tracking, package ids, fulfillment/shipping type, buyer-data **flags**; **`pii_ciphertext` + `pii_iv`** (unmasked orders only) | RLS as above; ciphertext and IV are not granted to browser roles at all |
| `customer_purchases` (mirror row `TT-<order id>`) | order id, amounts, unit count, product cost, state/city, buyer `user_id` — for the seller's sales reports | a database trigger forces name/phone/address/postcode to NULL and disables notifications for every marketplace row |
| `tiktok_order_queue`, `tiktok_oauth_states` | order ids to fetch; OAuth state values | service_role only |
| `webhook_logs` | webhook body with every recipient/buyer/address/phone/email/name field replaced by `[redacted]` | admin only |
| `ops_automation_log` | job counts; each list page that returned real buyer values as *user id + order ids* (never the values) | admin only |

## 5. Encryption

- Recipient name, phone, address, postal code are encrypted **before storage** with **AES-256-GCM**
  (WebCrypto), a fresh random 96-bit IV per write, and the order id as additional authenticated data (a
  ciphertext cannot be moved to another order).
- The 256-bit key is the Supabase Edge Function secret `TIKTOK_PII_KEY`. It is never stored in the
  database, the repository, or logs.
- Tokens are stored in Supabase Vault (encrypted at rest).
- All traffic is HTTPS/TLS. App key/secret, tokens and the PII key are never logged or sent to the browser.

## 6. Access control

- Tenant isolation: every row carries `owner_user_id`; Postgres row-level security limits reads to the
  caller's own tenant (`tenant_owner()`).
- Roles: only the seller's **owner** and **logistic staff** can see TikTok orders. Marketers, HR and other
  tenants cannot.
- The order list (Logistic → Customer TikTok) shows Nama / No. Telefon / Alamat columns. Buyer data is not part
  of the list query: for the **visible page only** (50 orders, at most 100 per call) the browser calls
  `tiktok-pii-view`, which checks the role and tenant and decrypts server-side. Real values are returned
  **only for active orders** (awaiting shipment → delivered, or an open return); completed/cancelled orders
  show "Order selesai". UNPAID / ON_HOLD orders show "Menunggu" (TikTok sends no address yet); purged orders
  show "Dipadam". Every call that returns a real value is logged as user id + order ids, never the values.
- The buyer cells cannot be text-selected. There is no export, print or copy action for them.
- No export of buyer phone/address, no copy-to-WhatsApp, no customer list or repeat-buyer history is built
  from TikTok data. TikTok mirror rows are excluded from Leads/Prospects, Notification (WhatsApp) lists,
  COD/Logistic lists and phone matching.

## 7. Retention and deletion

- Buyer PII is deleted (columns set to NULL, `pii_purged_at` stamped) once **all** are true: order status is
  COMPLETED or CANCELLED, no return/after-sale case is open, and the return window has passed since the
  later of the terminal update and the case closing. Window: **15 days** by default (TikTok MY non-Mall);
  configurable per tenant (e.g. 30 for Mall).
- A return/after-sale event (webhook 12) pauses the purge until the case closes.
- Backstop: buyer PII is never kept longer than **120 days**, whatever the status.
- Disconnect or seller deauthorization (webhook 6): tokens are deleted from the Vault immediately, syncing
  stops, and the shop's remaining buyer PII is scheduled for deletion after the return window.
- Kept long-term (non-personal): order id, products, amounts, state/city, anonymous buyer `user_id`.

## 8. Off-platform contact is blocked by design

- Mirror rows never contain a phone number (DB trigger), so the WhatsApp key-in notification, tracking
  notifications and lead matching — which all require a phone — cannot fire for TikTok orders.
- Marketplace rows are also flagged `skip_keyin_notify`, and are filtered out of every operational list.

## 9. Code map

| Concern | File |
|---|---|
| Schema, RLS, grants, vault wrappers, PII guard trigger, purge function | `supabase/migrations/20261212120000_tiktok_shop.sql` |
| Signing, webhook signature, API calls, order mapping, masking | `supabase/functions/_shared/tiktok-api.ts` |
| AES-256-GCM | `supabase/functions/_shared/tiktok-crypto.ts` |
| Status, purge, reveal and redaction rules | `supabase/functions/_shared/tiktok-logic.ts` |
| Token + order persistence | `supabase/functions/_shared/tiktok-store.ts` |
| Edge functions | `tiktok-oauth-start`, `tiktok-oauth-exchange`, `tiktok-webhook`, `tiktok-order-worker`, `tiktok-token-refresh`, `tiktok-pii-view` |
| UI | `src/components/logistic/CustomerTikTok.tsx`, `src/pages/TiktokCallback.tsx` |
| Tests | `supabase/functions/_shared/tiktok-*.test.ts` |
| API facts used | `docs/tiktok/API_REFERENCE.md` |
