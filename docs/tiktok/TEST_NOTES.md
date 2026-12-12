# TikTok Shop module: dev-shop test notes

## Setup (12 December 2026)

- **Development Shop:** "PeningOrder Test Shop". TikTok returns its name as `SANDBOX_MY7714642468705470228` (shop_id `7495121471163631223`, code `MYMYLC4JLYFC`, Core-function).
- **Connected tenant:** PO-0002, the test tenant. The module flag is on for PO-0002 only.
- **No sales-report rows:** sandbox shops (`SANDBOX_*`), plus anything listed in `platform_secrets.tiktok_test_shops`, sync into Customer TikTok but never get a `customer_purchases` row.
- **Required scope:** Get Authorized Shops needs `seller.authorization.info`. After enabling it, the first re-authorization still failed with "Access denied"; one a few minutes later succeeded, probably due to propagation delay.

## Creating test orders (Partner Center → Test functions)

- **"Standard shipping":** works. It gives `shipping_type = TIKTOK`, the real-world case for Malaysian sellers.
- **"Shipped by seller (Standard)":** fails on the Core dev shop with `logistic unreachable; ADDR_UNREACHABLE, FEE_3PL_NO_SHIPPING_TEMPLATE`. The seller-shipping (possibly unmasked) path cannot be tested on this account yet. It is covered by unit tests: `supabase/functions/_shared/tiktok-api.test.ts` (masking, `buyerData`) and `tiktok-crypto.test.ts` (encryption).
- **Products:** AI-generated sandbox products, SKU `SANDBOX-DEFAULT-7495121471163631223-858` / `-859`.

## Observed

| Time (MYT) | Event | Result |
|---|---|---|
| 15:15 | Connect | 1 shop saved, tokens in Vault, backfill 0 open orders |
| 15:16–15:17 | Webhooks: 2 × type 5 (product review), 1 × type 1 UNPAID | 200 in 78–147 ms; logged bodies hold ids/status only |
| 15:17 | Order 587750498373567498 | ON_HOLD, buyer data `pending`, TIKTOK / FBS, 2 SKU lines × 1, RM 80.00, no mirror row |
