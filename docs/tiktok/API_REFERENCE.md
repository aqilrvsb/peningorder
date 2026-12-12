# TikTok Shop Open API: ERP integration reference (Malaysia, v202309+)

Compiled 2026-12-12 from the official TikTok Shop Partner Center docs (partner.tiktokshop.com/docv2).

**How this was extracted.** Rendered docv2 pages collapse nested response tables and truncate the sample JSON. So the field tables below come from the docs site's own JSON content endpoints, which are the same data the page renders:
- `https://partner.tiktokshop.com/api/v1/document/api_meta?src_document_id=<slug>`: API reference schema
- `https://partner.tiktokshop.com/api/v1/document/detail?document_id=<slug>&workspace_id=3`: guide pages

These were read in-page with Firecrawl. Every section lists the human-readable docv2 page URL it came from.

Quotes are verbatim. Notes in *[brackets]* are mine and are not doc text. No SDK was used. Everything below is official-doc content.

---

## 1. Request signing (v202309+)

Source: https://partner.tiktokshop.com/docv2/page/sign-your-api-request
Also: https://partner.tiktokshop.com/docv2/page/common-parameters, https://partner.tiktokshop.com/docv2/page/api-versioning

**Algorithm:** "TikTok Shop APIs use **HMAC-SHA256** as the default algorithm for generating signatures." The key is the **app secret**: "TikTok Shop APIs use your **app secret** as the private key for authentication."

**Access token:** "For API version `202309` and later, send the access token in the `x-tts-access-token` request header instead of the query string. The access token is not included when generating the signature. For legacy APIs that still use `access_token` as a query parameter, exclude `access_token` from the reordered query keys."

**Steps (verbatim step headings from the doc):**
1. "Extract all query parameters excluding `sign` and `access_token`. Reorder the parameter keys in alphabetical order"
2. "Concatenate all the parameters in the format `{key}{value}`"
3. "Append the string from Step 3 to the API request path." The doc writes this as `input = path + input`, so the path comes **first**. Example path: `/authorization/202309/shops`
4. "If the request header content-type is not multipart/form-data, append the API request body to the string as well. Use the exact body bytes that are sent in the HTTP request. Do not parse and re-serialize or reformat the body for signing, because changes to field order, whitespace, escaping, or charset can produce a different signature." The doc writes this as `input = input + body`.
5. "Wrap the string generated in Step 4 with your `app_secret`": `input = app_secret + input + app_secret`
6. "Encode your wrapped string using **HMAC-SHA256**". The HMAC key is `app_secret`.

**Output encoding:** hex. All official samples emit lowercase hex: Go uses `hex.EncodeToString(h.Sum(nil))`, Java uses `String.format("%02x", ...)`, Node uses `hmac.digest("hex")` and Python uses `hmac_obj.hexdigest()`. *[The prose does not say "lowercase" for API signing, but every sample produces lowercase.]*

**Worked example from the doc** (app_secret `e59af819cc`):
```
GET https://open-api.tiktokglobalshop.com/authorization/202309/shops?app_key=29a39d&sign=...&timestamp=1623812664
sorted keys      : app_key, timestamp
param string     : app_key29a39dtimestamp1623812664
path + params    : /authorization/202309/shopsapp_key29a39dtimestamp1623812664
wrapped          : e59af819cc/authorization/202309/shopsapp_key29a39dtimestamp1623812664e59af819cc
sign             : b596b73e0cc6de07ac26f036364178ab16b0a907af13d43f0a0cd2345f582dc8
```
Example with a body and `shop_cipher` (from the doc, Update Shop Webhook):
```
/event/202309/webhooksapp_key68xu9ks5p4i8shop_cipherROW_xkMbgAAAeVAQra0eZWebFQq5aIKtimestamp1696909648{"address":"https://partner.tiktokshop.com","event_type":"PACKAGE_UPDATE"}
```

**Reference implementation (official Go sample, verbatim core):**
```go
for k := range queries {
    if k != "sign" && k != "access_token" { keys[idx] = k; idx++ }
}
sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
input := ""
for _, key := range keys { input = input + key + queries.Get(key) }
input = req.URL.Path + input
mediaType, _, _ := mime.ParseMediaType(req.Header.Get("Content-type"))
if mediaType != "multipart/form-data" { body, _ := io.ReadAll(req.Body); input = input + string(body) /* ... */ }
input = secret + input + secret
h := hmac.New(sha256.New, []byte(secret)); h.Write([]byte(input)); return hex.EncodeToString(h.Sum(nil))
```
*[The official Node sample signs `JSON.stringify(requestOption.body)` and the Python sample uses `json.dumps(body, separators=(',', ':'))`. The prose says to sign the exact bytes you send, so serialize once and send those same bytes.]*

**Common parameters** (from the common-parameters page):

| Param | Location | Notes (verbatim) |
|---|---|---|
| `app_key` | Query | "The unique key assigned to your app." |
| `sign` | Query | "A HMAC-SHA256 hash based on the request parameter values..." |
| `timestamp` | Query | "A 10-digit Unix timestamp in seconds ... Do not send a millisecond-level timestamp. ... Valid range: [current time - 5 mins, current time + 30 secs]. Sending an invalid timestamp may cause error `36009004 Invalid timestamp`." |
| `x-tts-access-token` | Header | "For API version `202309` and later, the access token must be sent in this header instead of the query string." |
| `content-type` | Header | "Use `application/json` when sending a JSON request body." |
| `shop_cipher` | "Depends on endpoint" | "If the field is part of the signed request parameters for the endpoint, include it when generating `sign`." For shop-scoped endpoints such as orders, fulfillment and finance it is a required **query** param. |

**`version`:** this is **not a query parameter in 202309+**. From the api-versioning page: "Starting with the `202309` API style, the API version is part of the request path." The URI pattern is `https://open-api.tiktokglobalshop.com/{category}/{version}/{resource}?app_key={app_key}&timestamp={timestamp}&sign={sign}`. The legacy style used `?version={version}`.

**Base host (from doc examples):** `https://open-api.tiktokglobalshop.com`

**Signing-related error codes** (https://partner.tiktokshop.com/docv2/page/common-errors):
- `106001`: "Invalid credentials. The `sign` query parameter is invalid."
- `36009004`: reused for several failures: missing sign, invalid `x-tts-access-token`, invalid `app_key`, invalid timestamp, or unexpected `shop_cipher`. The doc warns: "Do not use the numeric code alone for programmatic branching. Combine it with the response `message` keyword."
- `105002`: "Expired credentials. The `access_token` or `x-tts-access-token` header has expired."
- `105005`: "Access denied ... access token do not contain the required access scope for the endpoint."
- `36009014` / `36009004`: "Invalid API version"

---

## 2. Webhook signature verification

Source: https://partner.tiktokshop.com/docv2/page/tts-webhooks-overview (section "Header and signature verification")
Also: https://partner.tiktokshop.com/docv2/page/configuration-guide

- **Header:** "TikTok Shop sends the webhook signature in the HTTP `Authorization` header. The value is the lowercase hexadecimal HMAC-SHA256 digest. It is not a bearer token and should not include a `Bearer` prefix."
- **String signed and key:**
```
signature_base_string = app_key + raw_request_body
signature = HMAC-SHA256(signature_base_string, app_secret)
```
- From the configuration guide: "Concatenate `{app_key}{raw_webhook_payload}` with no added whitespace or reformatting. Use your app secret as the HMAC-SHA256 key. Compare the generated lowercase hexadecimal value with the `Authorization` header value."
- The rules call for the raw body exactly as received, signing before parsing, constant-time comparison, and rejecting a missing or mismatched signature.
- The configuration guide also says: "This webhook signature is different from the signature you generate when your app calls TikTok Shop APIs."

**Test vector from the doc:** app_key `abcdef`, app_secret `123`, and this raw body:
```
{"type":1,"tts_notification_id":"7380066284010030890","shop_id":"7495540735365777507","timestamp":1718305585,"data":{"is_on_hold_order":true,"order_id":"576653688135258178","order_status":"UNPAID","update_time":1718305585}}
```
The expected value of `Authorization` is `5dec0f11ec2f6783b8deee53c9ffbf8d024302f7c7e7fa55a35d17629031ac05`.

**Official pseudocode (verbatim):**
```javascript
function verifyWebhookSignature({ appKey, appSecret, rawBody, authorization }) {
 const base = appKey + rawBody;
 const expected = crypto.createHmac("sha256", appSecret).update(base, "utf8").digest("hex");
 const expectedBuffer = Buffer.from(expected, "utf8");
 const receivedBuffer = Buffer.from(authorization || "", "utf8");
 return expectedBuffer.length === receivedBuffer.length && crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}
```

**Delivery and acknowledgement rules** (configuration guide):
- The URL must use `https://` with TLS v1.2 or later and a domain name (no IP address, no custom port).
- "Return HTTP `200` within 3 seconds when the notification is accepted" with an empty body. Return `401` only for auth failure; it is treated as a failed delivery.
- Retries: 1st retry at +2 min, 2nd at +30 min after the 1st failure, 3rd at +3 h, 4th at +12 h. "TikTok Shop stops retrying after the 4th retry failure."
- "Webhook delivery is at-least-once ... Store and deduplicate by `tts_notification_id` when it is present in the payload."
- The overview says: "Do not rely on webhooks as the only source of truth ... also reconcile critical business state through scheduled API polling."

---

## 3. Token get and refresh

Source: https://partner.tiktokshop.com/docv2/page/authorization-overview-202407 (this is where doc id `678e3a3292b0f40314a92d75` redirects)

**Authorize link for sellers outside the US:** `https://services.tiktokshop.com/open/authorize?service_id={service_id}`. The US uses `services.us.tiktokshop.com`.

**Redirect:** `{redirect_url}?code=...&state={state}`. "The `auth_code` expires in **30 minutes** and can be used **only once**." A rejection looks like `code=null&error=auth_denied`.

### Get Access Token: `GET https://auth.tiktok-shops.com/api/v2/token/get`

| Param | Required | Note |
|---|---|---|
| `app_key` | Yes | |
| `app_secret` | Yes | |
| `auth_code` | Yes | the `code` from the redirect |
| `grant_type` | Yes | "Only `authorized_code` is accepted." The doc warns: it is "**not** the standard OAuth `authorization_code`. Do not 'fix' it" |

### Refresh: `GET https://auth.tiktok-shops.com/api/v2/token/refresh`

| Param | Required | Note |
|---|---|---|
| `app_key` | Yes | |
| `app_secret` | Yes | |
| `refresh_token` | Yes | |
| `grant_type` | Yes | "Only `refresh_token` is accepted." |

"The response has the same shape as Get Access Token."

### Response fields (verbatim types)

| Field | Type | Description |
|---|---|---|
| `data.access_token` | string | "User access token. Pass it in the `x-tts-access-token` header of API requests." |
| `data.access_token_expire_in` | **Unix timestamp** | "Access token expiration (default validity: **7 days**)." Sample `1660556783` |
| `data.refresh_token` | string | |
| `data.refresh_token_expire_in` | **Unix timestamp** | "Refresh token expiration (equals the authorization duration the user granted)." Sample `1691487031` |
| `data.open_id` | string | "ID identifying the authorizing user." |
| `data.seller_name` | string | |
| `data.seller_base_region` | string | |
| `data.user_type` | int | 0 = Seller, 1 = Creator, 2 = Partner (legacy), 3 = Partner (TAP), 4 and 5 = Global Selling seller |
| `data.granted_scopes` | []string | "The **Scope Key** values authorized for the app." |

**Both `*_expire_in` fields are absolute Unix timestamps, not durations**, despite their names. This is per the doc's Type column.

Sample response (verbatim):
```json
{"code":0,"message":"success","request_id":"2024080809462301024509910319695C45",
 "data":{"access_token":"TTP_Fw8r...","access_token_expire_in":1660556783,
  "refresh_token":"TTP_NTUx...","refresh_token_expire_in":1691487031,
  "open_id":"7010736057180325637","seller_name":"Test Seller","seller_base_region":"US",
  "user_type":0,"granted_scopes":["seller.affiliate_collaboration.read","seller.affiliate_collaboration.write"]}}
```
Related error: `36004004` "Invalid auth code. The `auth_code` has already been used, is expired, or is invalid." (from common-errors)

---

## 4. Get Authorized Shops

Source: https://partner.tiktokshop.com/docv2/page/get-authorized-shops-202309

- `GET /authorization/202309/shops`, version **202309**. The query takes only `app_key`, `sign` and `timestamp` (**no** `shop_cipher`). Headers are `content-type` and `x-tts-access-token`.
- Scope: "Shop Authorized Information (seller.authorization.info)" or "FS Order&Fulfillment Management (seller.fs.order&fufillment.management)"

| Field | Type | Description (verbatim) |
|---|---|---|
| `data.shops[]` | []object | "The list of shops that a seller has authorized for the app." |
| `id` | string | "An internal identifier for the TikTok Shop." |
| `name` | string | "The TikTok Shop name." |
| `region` | string | "The region of the shop." |
| `seller_type` | string | "`CROSS_BORDER`: Cross border sellers with multiple shops in different countries. `LOCAL`: Local sellers with only 1 shop." |
| `cipher` | string | "An encrypted token used to securely identify a shop in API requests. There is no need for decryption on the receiving end." |
| `code` | string | "The TikTok Shop code, which is also displayed on Seller Center." |

Example: `{"id":"7000714532876273420","name":"Maomao beauty shop","region":"GB","seller_type":"CROSS_BORDER","cipher":"GCP_XF90igAAAABh00qsWgtvOiGFNqyubMt3","code":"CNGBCBA4LLU8"}`

Error `36009003`: "Internal error. Please try again."

*[The webhook `shop_id` is the same kind of identifier as `shops[].id`. Map webhooks to the local shop with it, then use `cipher` for API calls.]*

---

## 5. Get Order Detail (latest = 202507)

Source: https://partner.tiktokshop.com/docv2/page/get-order-detail-202507
Concepts: https://partner.tiktokshop.com/docv2/page/order-api-overview

- **`GET /order/202507/orders`**, version **202507**
- Scope: "Order Information (seller.order.info)" or "FS Order&Fulfillment Management"
- Query parameters: `app_key`, `sign`, `timestamp`, `shop_cipher` (required), and `ids` (required). For `ids` the doc says: "TikTok Shop order IDs to retrieve. Specify 1 to 50 IDs as a comma-separated list." **The maximum is 50 per call.**
- Response: `data.orders[]`

### 5.1 Order status enum (`orders[].status`), verbatim
- `UNPAID`: The order is placed, but payment is not yet completed.
- `ON_HOLD`: The order is accepted and is waiting for fulfillment so the buyer may still cancel without the seller's approval. (Also covers PRE_ORDER awaiting release.)
- `AWAITING_SHIPMENT`: The order is ready for shipment, but no items are shipped yet.
- `PARTIALLY_SHIPPING`: Some items in the order are shipped, but not all.
- `AWAITING_COLLECTION`: The shipment is arranged, but the package is waiting to be collected by the carrier.
- `IN_TRANSIT`: The package is collected by the carrier and delivery is in progress.
- `DELIVERED`: The package is delivered to buyer.
- `COMPLETED`: The order is completed, and no further returns or refunds are allowed.
- `CANCELLED`: The order is cancelled.

Related flags:
- `is_on_hold_order` (bool): "Whether the order has entered or will enter an `ON_HOLD` period after buyer payment. This does not indicate that the order's current `status` is `ON_HOLD`."
- `cancellation_initiator`: `SELLER` | `BUYER` | `SYSTEM`

### 5.2 `recipient_address` (object)

"`recipient_address` is not available under `UNPAID` and `ON_HOLD` status."

| Field | Type | Description (verbatim) |
|---|---|---|
| `full_address` | string | "The complete recipient address composed from the administrative-area names and detailed address lines." |
| `phone_number` | string | "The telephone number of the buyer. Please notice, if this order uses platform logistics, phone number will be desensitized." Example `(+1)213-***-1234` |
| `name` | string | "The name of the recipient. Please note, if this order uses platform logistics, recipient name will be desensitized" |
| `first_name` | string | "If the buyer does not provide their first and last name separately, this parameter will have the same value as the 'name' parameter." |
| `last_name` | string | "If the buyer does not provide their first and last name separately, this parameter will be empty." |
| `first_name_local_script` / `last_name_local_script` | string | JP market only (katakana) |
| `region_code` | string | "Region code." Example `US` |
| `postal_code` | string | "The postal code that can be used by seller for shipping" |
| `post_town` | string | UK only |
| `address_line1` .. `address_line4` | string | street address lines 1-4 |
| `address_detail` | string | "Detailed street address of the recipient." |
| `district_info` | []object | "District information list." |
| `district_info[].address_level_name` | string | "The label of this administrative division level, such as country, state, county, city, district, or town." Example `Country` |
| `district_info[].address_name` | string | "The name of the administrative area at this level, such as London or United Kingdom." |
| `district_info[].address_level` | string | "Administrative district level code. Value can be L0/L1/L2/L3/L4. eg. US is L0" |
| `district_info[].iso_code` | string | "ISO code of the administrative district level" |
| `delivery_preferences.drop_off_location` | string | US only |

From the overview ("Localized Recipient Address"): "Different countries may have different address hierarchy and naming conventions. To accommodate such differences, use 'district_info_list' to obtain address information expressed in the local address hierarchy and naming convention." *[The overview says `district_info_list`; the 202507 schema field is named `district_info`.]*

### 5.3 `line_items[]`

**Quantity semantics** (order-api-overview, "Order Structure", verbatim):
> "SKU ID: An order line contains 1 or more items of products of the same Stock Keeping Unit... Order Line Item id: Each single item in a line is identified by its unique order line item id."

The doc's example: an order of 2 Red Large T-shirts, 2 Red Medium T-shirts and 1 pair of shoes yields 5 line items, each "1x". **Each `line_items[]` entry is one unit, and there is no `quantity` field in the 202507 line_items schema.** To get the quantity, count line items grouped by `sku_id`.

| Field | Type | Description (verbatim, trimmed) |
|---|---|---|
| `id` | string | "Line item ID." |
| `sku_id` | string | "The SKU ID for the line item. For a gift line item with gift information, the original SKU ID is returned when available." |
| `seller_sku` | string | "The seller stock keeping unit (SKU) of the item." |
| `product_id` | string | "The product ID for the line item." |
| `product_name` | string | "Product name." |
| `sku_name` | string | "The name of the SKU, combined by product SKU attribute like size or color. For example, 'Black, 26.'" |
| `sku_image` | string | "SKU image." |
| `original_price` | string | "The line item's original price in the currency specified by `currency`." |
| `sale_price` | string | "Item sale price, please refer to the currency of `payment_info`." |
| `seller_discount` | string | "The seller discount amount for the line item" |
| `platform_discount` | string | "The platform discount amount for the line item" |
| `currency` | string | "The ISO 4217 currency code for monetary amounts in this line item." |
| `package_id` | string | "This field matches the `id` of the package in `orders[].packages[]` that contains this line item. Read the package-specific tracking value from this line item's `tracking_number`." |
| `package_status` | string | `TO_FULFILL`, `PROCESSING`, `FULFILLING`, `COMPLETED` or `CANCELLED` |
| `display_status` | string | `UNPAID`, `AWAITING_SHIPMENT`, `AWAITING_COLLECTION`, `IN_TRANSIT`, `DELIVERED`, `COMPLETED` or `CANCELLED` (the sample value is `TO_SHIP`) |
| `is_gift` | bool | "Indicates whether the current order line is a gift." |
| `gift_retail_price` | string | "Retail price of the free item in orders Live giveaway, free sample and gift with purchase. For other orders, this field always returns 0." |
| `tracking_number` | string | "Tracking number. Available after package has been shipped." |
| `shipping_provider_id` / `shipping_provider_name` | string | per-item shipping provider |
| `rts_time` | int | when this line item was submitted via Ship Order |
| `cancel_user` | string | `BUYER`, `SELLER`, `OPERATOR` or `SYSTEM` |
| `cancel_reason` | string | "Item cancellation reason." |
| `sku_type` | string | **Deprecated**: "Use `order_type` instead." |
| `combined_listing_skus[]` | []object | virtual bundle components: `sku_id`, `sku_count` (int), `product_id`, `seller_sku` |
| `item_tax[]` | []object | `tax_type` (`SALES_TAX`, US), `tax_amount`, `tax_rate` |
| `small_order_fee` | string | TH only |
| `is_dangerous_good`, `needs_prescription` | bool | |

Other line-item fields in the schema: `sub_item_info[]`, `unboxing_*`, `is_pod_customized`, `pod_info_id`, `room_id`, `product_listing_type`, `distance_*`, `shipping_vat_*`, `pfand_fee`, `retail_delivery_fee`, `buyer_service_fee` and `handling_duration_days` (deprecated).

### 5.4 `payment` (object)

| Field | Description (verbatim) |
|---|---|
| `currency` | "The ISO 4217 currency code for monetary amounts in this payment object." |
| `sub_total` | "Buyer paid subtotal of all the SKUs in the order. ... `sub_total` = `original_total_product_price` - `seller_discount` - `platform_discount`" |
| `shipping_fee` | "Buyer paid shipping fee. `shipping_fee` = `original_shipping_fee` - `shipping_fee_seller_discount` - `shipping_fee_platform_discount`" |
| `seller_discount` | "Product discount by seller." |
| `platform_discount` | "Product discount by platform." |
| `payment_platform_discount` | "The portion of `platform_discount` funded by a payment platform. This amount is already included in `platform_discount`." |
| `total_amount` | "Buyer paid total amount. `total_amount` = `sub_total` + `shipping_fee` + `taxes` + `retail_delivery_fee`" |
| `original_total_product_price` | "Total original price of products (VAT included for crossborder shop)." |
| `original_shipping_fee` | "Shipping fee before discount" |
| `shipping_fee_seller_discount`, `shipping_fee_platform_discount`, `shipping_fee_cofunded_discount` | shipping discounts |
| `tax` | "Buyer paid total taxes of the order. Applicable to crossborder shops and the US market." |
| `shipping_fee_tax`, `product_tax` | |
| `small_order_fee` (TH), `retail_delivery_fee` (US), `buyer_service_fee` (ID), `handling_fee`, `shipping_insurance_fee` (ID), `item_insurance_fee` (US/ID), `item_insurance_tax` (US), `distance_shipping_fee` / `distance_fee` (ID), `payment_discount_service_fee` | market-specific |

**The schema field is `tax`. There is no field named `taxes`**, even though the `total_amount` formula text says `taxes`.

### 5.5 Buyer, message and shipping fields (order level)

| Field | Type | Description (verbatim) |
|---|---|---|
| `user_id` | string | "The buyer's user ID." |
| `buyer_email` | string | "The anonymized email address of the buyer. It is not recommended to send messages directly to this email address." Example `v2b2V5@chat.seller.tiktok.com` |
| `buyer_message` | string | "The note from buyer." |
| `seller_note` | string | note entered by the seller in Seller Center |
| `buyer_nickname` / `buyer_avatar` | string | only for supported virtual unboxing orders. The doc says: "Use `user_id`, not this display name, for programmatic buyer identification." |
| `shipping_provider` | string | "The name of the current shipping provider." |
| `shipping_provider_id` | string | "The ID of the current shipping provider." |
| `tracking_number` | string | "Tracking number. Available after ship package." |
| `packages[]` | []object | "List of packages included in this order". Its only sub-field is `id` ("Package ID"). |
| `split_or_combine_tag` | string | `COMBINED` or `SPLIT` |
| `has_updated_recipient_address` | bool | whether the address was changed |
| `is_cod` | bool | "Whether the order uses cash on delivery (COD)... Available only in countries where COD is supported." |
| `payment_method_name` | string | "Payment method name, only for display" |
| `warehouse_id` | string | seller warehouse ID |
| `commerce_platform` | string | `TIKTOK_SHOP`, `TOKOPEDIA` or `TIKTOK_SHOP_APP` |
| `order_type` | string | `NORMAL`, `ZERO_LOTTERY` or `AUCTION` in all regions; `PRE_ORDER` and `MADE_TO_ORDER` in the US |
| `is_sample_order`, `is_replacement_order`, `replaced_order_id`, `is_exchange_order`, `is_buyer_request_cancel`, `request_cancel_time` | | |
| `create_time`, `paid_time`, `update_time`, `rts_time`, `rts_sla_time`, `tts_sla_time`, `shipping_due_time`, `collection_due_time`, `delivery_due_time`, `collection_time`, `delivery_time`, `cancel_time`, `cancel_order_sla_time`, `delivery_sla_time` | int | Unix timestamps in seconds |
| SEA-only | | `pick_up_cut_off_time`, `fulfillment_priority_level` (100 = Instant … 800 = Cargo), `recommended_shipping_time`, `instore_pickup_sla_time`, `fast_rts_sla_time`, `fast_collection_sla_time`, `order_rights` (1 = Shipping Fee Reimbursement Program, 2 = Horizon+ Program) |
| `order_tag` | []string | `TEAM_BREAK`, `SURPRISE_SET` |

**Tracking numbers in SEA/MY** (https://partner.tiktokshop.com/docv2/page/for-sea-market-upcoming-changes-on-tracking-number-availability-in-orders-api): "Starting from March 25, 2024, the tracking_number field will remain empty until the package is shipped." The change "applies to local shops and cross-border shops in TH, SG, MY, PH, VN markets".

### 5.6 Delivery, fulfillment and shipping type

- `fulfillment_type`: `FULFILLMENT_BY_SELLER`, `FULFILLMENT_BY_TIKTOK` or `FULFILLMENT_BY_DILAYANI_TOKOPEDIA`. The doc says: "Only orders with fulfillment type can be shipped by sellers."
- `shipping_type`: `TIKTOK` ("shipping service provided by TikTok. The seller should obtain shipping label from TikTok."), `SELLER` ("seller provides shipping, including through 3rd party fulfillment providers") or `TIKTOK_DIGITAL`
- `delivery_type`: `HOME_DELIVERY` (not a PUDO location) or `COLLECTION_POINT` (a PUDO location)
- `delivery_option_id`, `delivery_option_name` ("For display purposes only"), `delivery_option_required_delivery_time`

### 5.7 Masking and redaction of recipient data

1. **Order API overview, "Recipient Information Redaction" (verbatim):** "In the following scenarios, the recipient's address and personal information will be redacted. 1. Order fulfillment_type = FULFILLMENT_BY_TIKTOK 2. Order fulfillment_type = FULFILLMENT_BY_SELLER and shipping type = TikTok"
2. **Field-level notes:** `name` and `phone_number` "will be desensitized" if the order uses platform logistics. `recipient_address` is not returned while the order is `UNPAID` or `ON_HOLD`. `buyer_email` is always anonymized.
3. **App-category gating (Buyer Personal Information Masking):** https://partner.tiktokshop.com/docv2/page/pgd9hfyy, published 10-08-2026.
   - "Starting from **October 12**, ... TikTok Shop will determine whether relevant APIs return unmasked or masked buyer information based on the shop market and App Category." This controls the buyer's name, phone number, email address and shipping address.
   - Affected APIs: Get Order Detail, Get Order List and Get Package Detail.
   - Categories that "may receive unmasked" data include **Enterprise Resource Planning**, Connectors, Multi-Channel Management, Order Management (OMS/WMS), Shipping, TikTok Shop Seller, Dropshipping, CRM and others.
   - "Other App Categories will receive masked data by default." Fulfillment/3PL apps in other categories can apply to Support for an App Key allowlist.

Get Order Detail error codes: `10002014`, `10002015`, `10037002`, `10037003`, `10037004` ("Failed to get orders..."), `10006402` and `36009003` (internal error), and `21008111` ("The order or package does not belong to the current seller.").

---

## 6. Search Orders (Get Order List)

Source: https://partner.tiktokshop.com/docv2/page/get-order-list-202309

- **`POST /order/202309/orders/search`**, version **202309**. No newer version is listed in the docs nav.
- "Returns a list of orders created or updated during the timeframe indicated by the specified parameters... A response is successful when `code` is `0`, including when no orders match the request."

**Query parameters:**

| Param | Required | Description (verbatim) |
|---|---|---|
| `page_size` | **Yes** | "Valid range: [1-100]." |
| `page_token` | No | "Retrieve this value from the result of the `next_page_token` from a previous response. It is not needed for the first page." |
| `sort_field` | No | "Default: `create_time`. Possible values: `create_time`, `update_time`" |
| `sort_order` | No | "Default: ASC. Possible values: ASC, DESC" |
| `shop_cipher` | Yes | |

**Body filters (JSON):**

| Field | Type | Description (verbatim, trimmed) |
|---|---|---|
| `order_status` | string | One value from `UNPAID`, `ON_HOLD`, `AWAITING_SHIPMENT`, `PARTIALLY_SHIPPING`, `AWAITING_COLLECTION`, `IN_TRANSIT`, `DELIVERED`, `COMPLETED` or `CANCELLED` |
| `create_time_ge` / `create_time_lt` | int | Unix seconds. "If `create_time_ge` is filled but `create_time_lt` is empty, `create_time_lt` will default to the current time. If `create_time_lt` is filled but `create_time_ge` is empty, `create_time_ge` will default to the earliest shop time." |
| `update_time_ge` / `update_time_lt` | int | Same defaults. "Update times may exceed the selected search range due to ongoing data refreshes during the search process." |
| `shipping_type` | string | `TIKTOK`, `SELLER`, `TIKTOK_DIGITAL` or `IN-STORE PICKUP` (SEA only) |
| `buyer_user_id` | string | |
| `is_buyer_request_cancel` | bool | |
| `warehouse_ids` | []string | "Max count: 100" |

**Response:** `data.next_page_token`, `data.total_count` ("Total number of orders in the search result.") and `data.orders[]`. The order object has the same shape as Get Order Detail (211 schema rows).

---

## 7. Package shipping document

Source: https://partner.tiktokshop.com/docv2/page/get-package-shipping-document-202309

- **`GET /fulfillment/202309/packages/{package_id}/shipping_documents`**, version **202309**
- From the doc: "For packages shipped with TikTok Shipping, use this API to retrieve the URL of the shipping document ... First call `Ship Package` to arrange shipment, then retrieve the document before the package is picked up."
- The path parameter is `package_id`. The query takes `shop_cipher` (required) plus the parameters below.

| Query param | Required | Values (verbatim) |
|---|---|---|
| `document_type` | **Yes** | `SHIPPING_LABEL` (PDF), `PACKING_SLIP` (PDF), `SHIPPING_LABEL_AND_PACKING_SLIP` (both, PDF), `SHIPPING_LABEL_PICTURE` (PNG), `HAZMAT_LABEL` (PDF, `document_size` fixed to A4), `INVOICE_LABEL` (Brazil only, A6) |
| `document_size` | No | "`A6` (Default)", "`A5`". Ignored for `SHIPPING_LABEL_PICTURE`; hazmat is fixed to A4. |
| `document_format` | No | "PDF (Default)", "ZPL (Only for BR and MX market)" |
| `shipping_period` | No | `DEFAULT` (Default) or `LAST_MILE` (cross-border 4PL only) |

**Response:**
- `data.doc_url`: "The URL of the shipping document generated for the specified package according to the requested `document_type`. **The URL is valid for 24 hours.**"
- `data.tracking_number`: "The package tracking number from the shipping carrier."

---

## 8. Finance (per-order settlement)

Sources:
- https://partner.tiktokshop.com/docv2/page/get-transactions-by-order-202501
- https://partner.tiktokshop.com/docv2/page/get-statements-202309
- https://partner.tiktokshop.com/docv2/page/get-transactions-by-statement-202501
- https://partner.tiktokshop.com/docv2/page/get-unsettled-transactions-202507
- Deprecation: https://partner.tiktokshop.com/docv2/page/supplementary-notice-on-api-deprecation-finance-apis

### 8.1 Endpoints

| API | Method + path | Key inputs |
|---|---|---|
| Get Transactions by Order | `GET /finance/202501/orders/{order_id}/statement_transactions` | path `order_id`, query `shop_cipher` |
| Get Statements | `GET /finance/202309/statements` | `sort_field` (required, only `statement_time`), `statement_time_ge` / `statement_time_lt` (half-open range), `payment_status` (`PAID`, `FAILED` or `PROCESSING`), `page_size` (default 20, range 1-100), `page_token`, `sort_order` |
| Get Transactions by Statement | `GET /finance/202501/statements/{statement_id}/statement_transactions` | `sort_field` (required, only `order_create_time`), `page_size` (default 20, range 1-100), `page_token`, `sort_order` |
| Get Unsettled Transactions | `GET /finance/202507/orders/unsettled` | `sort_field` (required, `order_create_time`), `search_time_ge` / `search_time_lt`, `page_size`, `page_token`. "all data returned through this API is an estimated amount"; it only returns transactions created after 2025-01-01. |

*[The GET method is from the doc's api_meta method code 2, which also maps to GET on Get Order Detail.]*

**Deprecation:** "the **202309 versions** of [Get Transactions by Order and Get Transactions by Statement] will also be included in the deprecation plan ... **By December 31, 2025**: The 202309 version of these APIs will be fully sunset, and all requests will be blocked." The replacement is **202501**.

**Data window** for the 202501 Get Transactions by Order: "Only data after 2023-07-01 is available".

### 8.2 Get Transactions by Order (202501): key response fields

Order-level fields (`data.*`):

| Field | Description (verbatim) |
|---|---|
| `order_id`, `order_create_time`, `currency` | |
| `revenue_amount` | "The revenue amount for the order at the time of order settlement. This is equivalent to the net sales amount." |
| `fee_and_tax_amount` | "The fees and taxes charged by the platform for the order at the time of order settlement. Shipping-related costs are excluded." |
| `shipping_cost_amount` | "The shipping costs for the order at the time of order settlement." |
| `settlement_amount` | "The settlement amount for the order. Formula: revenue_amount - shipping_cost_amount - fee_tax_amount" |
| `sku_transactions[]` | SKU-level rows (below) |
| `total_count` | "The number of transaction records" |

SKU-level fields (`sku_transactions[]`):
- `sku_id`, `sku_name`, `product_name`, `statement_id`
- `quantity` (string): "The SKU quantity included in the order settlement."
- `settlement_amount`, `revenue_amount`
- `revenue_breakdown`: `subtotal_before_discount_amount` ("equivalent to the shop's gross sales"), `seller_discount_amount`, `refund_subtotal_before_discount_amount`, `seller_discount_refund_amount`, `cod_service_fee_amount`, `refund_cod_service_fee_amount`, `distant_item_fee_amount`
- `shipping_cost_amount` and `shipping_cost_breakdown`: `actual_shipping_fee_amount`, `shipping_fee_discount_amount`, `customer_paid_shipping_fee_amount`, `return_shipping_fee_amount`, plus a `supplementary_component{...}` object and many other fields
- `fee_tax_amount` and `fee_tax_breakdown.fee`:
  - **`platform_commission_amount`**: "The commission amount charged by TikTok Shop."
  - `transaction_fee_amount`: "The transaction fee charged for processing successful orders."
  - `referral_fee_amount` (US only)
  - `affiliate_commission_amount`: "charged to the seller for payment to the creator"
  - `affiliate_partner_commission_amount`, `affiliate_ads_commission_amount`
  - `sfp_service_fee_amount`, `live_specials_fee_amount`, `bonus_cashback_service_fee_amount`, `mall_service_fee_amount`, `voucher_xtra_service_fee_amount`, `flash_sales_service_fee_amount`, `cofunded_promotion_service_fee_amount`, `pre_order_service_fee_amount`
  - `credit_card_handling_fee_amount`, `refund_administration_fee_amount`, `seller_paylater_handling_fee_amount`, `gmv_max_ad_fee_amount`, `smart_shipping_fee_amount`, among about 60 fee fields in total
- `fee_tax_breakdown.tax`: `vat_amount`, `import_vat_amount`, `customs_duty_amount`, `customs_clearance_amount`, `gst_amount`, `pit_amount` and others, plus **`sst_amount`** for Malaysia: "The sales and service tax (SST) collected and remitted to the tax authority by the platform for low-value goods imported into Malaysia, effective January 1, 2024."

Sample values in the doc: `revenue_amount` "200", `shipping_cost_amount` "-70", `fee_tax_amount` "-30", `settlement_amount` "130".

### 8.3 Other finance responses (field names only)

- **Get Statements** (`statements[]`): `id`, `statement_time`, `settlement_amount`, `currency`, `revenue_amount`, `fee_amount`, `adjustment_amount`, `payment_status`, `payment_id`, `net_sales_amount`, `shipping_cost_amount`, `payment_time`, and `next_page_token`
- **Get Transactions by Statement:** `id`, `create_time`, `status`, `currency`, `payable_amount`, `total_reserve_amount`, `total_settlement_amount`, `total_settlement_breakdown{total_revenue_amount, total_shipping_cost_amount, total_fee_tax_amount, total_adjustment_amount}`, `total_count`, and `transactions[]{id, type, order_id, order_create_time, adjustment_id, adjustment_order_id, adjustment_amount, settlement_amount, revenue_amount, revenue_breakdown, shipping_cost_amount, shipping_cost_breakdown, ...}`

---

## 9. Rate limits

Sources:
- https://partner.tiktokshop.com/docv2/page/rate-limits
- https://partner.tiktokshop.com/docv2/page/common-errors
- https://partner.tiktokshop.com/docv2/page/eibloj08
- https://partner.tiktokshop.com/docv2/page/p9x5je85

**No fixed per-app, per-shop or per-API QPS is published.** The rate-limits page says:
- "The TTS Open Platform uses a dynamic QPS allocation mechanism."
- "The platform does not expose a single fixed QPS query API for all endpoints."
- "Endpoint reference documentation, if it publishes a specific limit or counting rule, takes precedence over this page." None of the endpoint pages read for this file (Order Detail, Order List, Shipping Document, Finance) published a limit.

**Isolation unit:** "The minimum shop-scoped isolation unit is the **App ID x Authorized Shop** combination." Some endpoints are limited at App ID x endpoint level. Platform-protection and abuse limits also exist.

**Planning baseline** per App ID x Authorized Shop. The doc says these are "**not guaranteed platform limits**":

| API type | Suggested initial dispatch target |
|---|---|
| Heavy write / complex analytics | 0.2-1 request/second |
| Standard write | 1-3 requests/second |
| Standard read or sync | 3-10 requests/second |
| Lightweight read or batch | 5-20 requests/second |

The suggested ramp is "+20-30% every 10-15 minutes". "Batch endpoints are typically counted as one call per HTTP request, not per item in the batch, unless the endpoint documentation states otherwise."

**Throttling signal:**
- "HTTP `429 Too Many Requests`" and/or "Business code `36009002`". The common-errors text is "Too many requests. You've made too many requests in a short period of time."
- "If either HTTP status `429` or business code `36009002` appears, handle the response as a throttling event."
- `503` "Not a rate limit".
- Retry with `wait = max(retry_after_seconds, min(base_delay * (2 ** retry_count) + random_jitter, cap))`, with base 1 s, cap about 60 s, jitter 0-500 ms and at most about 5 retries. Honor `Retry-After`.

**Sandbox and test accounts.** The two official notices conflict:
- p9x5je85: sandbox shops have a "QPH limit of **1000**". Exceeding it returns HTTP `429` with `error_code` **`36009037`**: "Too many requests. Current sandbox user made too many requests in a short period of time."
- eibloj08: "Requests may be throttled with a **429** ... if the App-level QPH (Queries Per Hour) exceeds **100**."
- Both say production accounts are not affected.

**Inactive shops** (p9x5je85, effective 2026-07-20): calls for shops or sellers with status `DEACTIVATED`, `REJECTED`, `WITHDRAW` or `CLOSING` are rejected with `401` and `36009043` (shop) or `36009044` (seller).

---

## 10. Webhook payloads

Sources:
- https://partner.tiktokshop.com/docv2/page/tts-webhooks-overview
- per-topic pages linked below

### 10.0 Common envelope (overview, "Body parameters")

| Param | Sample | Description (verbatim) |
|---|---|---|
| `type` | `1` | "Numeric notification type in the delivered payload. Do not confuse this with the `event_type` string used when configuring webhook subscriptions." |
| `tts_notification_id` | `7380066284010030890` | "Unique TikTok Shop notification ID. Store this value for idempotency and duplicate-event handling when present." |
| `shop_id` | `7495540735365777507` | "TikTok Shop ID associated with the event." |
| `timestamp` | `1718305585` | "Unix timestamp, in seconds, when the notification was pushed." |
| `data` | object | "Topic-specific business payload." |

The overview warns: "Do not branch only on the numeric `type`; use the subscribed `event_type` context and the topic-specific payload schema."

**Subscription:** `PUT /event/202309/webhooks` with body `{"address": "...", "event_type": "ORDER_STATUS_CHANGE"}`. `address` has a maximum of 255 characters. Use `GET /event/202309/webhooks` to list and `DELETE /event/202309/webhooks` to remove. Source: https://partner.tiktokshop.com/docv2/page/update-shop-webhook-202309

### 10.1 Type 1: Order status change (`ORDER_STATUS_CHANGE`)

Source: https://partner.tiktokshop.com/docv2/page/1-order-status-change

| Param | Description (verbatim) |
|---|---|
| `order_id` | "The identification of a TikTok Shop order" |
| `order_status` | "The most recent order status, with possible values: `UNPAID`, `ON_HOLD`, `AWAITING_SHIPMENT`, `AWAITING_COLLECTION`, **`CANCEL`**, `IN_TRANSIT`, `DELIVERED`, `COMPLETED`" |
| `is_on_hold_order` | "Indicates whether the order has experienced or will experience `ON_HOLD` status" |
| `update_time` | "The order status update time, represented as a Unix timestamp (seconds)." |

```json
{
    "type":1,
    "tts_notification_id": "7327112393057371910",
    "shop_id":"7494049642642441621",
    "timestamp":1644412885,
    "data":{
        "order_id":"576486316948490001",
        "order_status":"UNPAID",
        "is_on_hold_order": false,
        "update_time":1644412885
    }
}
```

### 10.2 Type 2: Reverse status update (`REVERSE_STATUS_UPDATE`), legacy doc only

Source: **legacy doc** https://partner.tiktokshop.com/doc/page/63fd7459715d622a338c5437. The `event_type` enum on Update Shop Webhook links to this page. There is no docv2 topic page: the docv2 Webhooks tree has no "(2)" entry.

Trigger: "When Buyer raises any request of cancellation/refund only/return & refund that needs Seller to accept or reject, it will trigger this push."

| Param | Values (verbatim) |
|---|---|
| `order_id` | "The identification of a tiktok order" |
| `reverse_type` (int) | `CANCEL=1, REFUND=2, RETURN_AND_REFUND=3, REQUEST_CANCEL=4` |
| `reverse_user` (int) | `BUYER=1, SELLER=2, OPERATOR=3, SYSTEM=4` |
| `reverse_order_status` (int) | `AFTERSALE_APPLYING = 1, AFTERSALE_REJECT_APPLICATION = 2, AFTERSALE_RETURNING = 3, AFTERSALE_BUYER_SHIPPED = 4, AFTERSALE_SELLER_REJECT_RECEIVE = 5, AFTERSALE_SUCCESS = 50, CANCEL_SUCCESS = 51, CLOSED = 99, COMPLETE = 100` |
| `reverse_event_type` | `ORDER_REQUEST_CANCEL`, `ORDER_REFUND` or `ORDER_RETURN` (each "pending seller's approval") |
| `reverse_order_id` | "The identification of a tiktok reverse order" |
| `update_time` | "The time when Buyer raised the request" |

```json
{
 "type":2,
 "shop_id":"7494049642642441621",
 "timestamp":1644412885,
 "data":{
 "order_id":"576486316948490001",
 "reverse_type":2,
 "reverse_user":1,
 "reverse_order_status":3,
 "reverse_event_type":"ORDER_REQUEST_CANCEL",
 "reverse_order_id":"576486316948490001",
 "update_time":1644412885
 }
}
```

### 10.3 Type 3: Recipient address update (`RECIPIENT_ADDRESS_UPDATE`)

Source: https://partner.tiktokshop.com/docv2/page/3-recipient-address-update

- `order_id`
- `update_time`: "The time when recipient address is updated, represented as a Unix timestamp (seconds)."
- The payload does **not** carry the new address. Re-fetch it with Get Order Detail.

```json
{
 "type":3,
 "shop_id":"7494049642642441621",
 "timestamp":1644412885,
 "data":{
 "order_id":"576486316948490001",
 "update_time":1644412885
 }
}
```

### 10.4 Type 6: Seller deauthorization (`SELLER_DEAUTHORIZATION`)

Source: https://partner.tiktokshop.com/docv2/page/6-seller-deauthorization

- `data.message`, e.g. "Shop_id {xxx} is deauthorized from your APP by merchant."
- Overview guidance: "Mark the shop connection inactive, stop seller-scoped API calls for the shop".

```json
{
 "type": 6,
 "tts_notification_id": "7327112393057371910",
 "shop_id": "7494049642642441621",
 "timestamp": 1644412885,
 "data": {
 "message": "Shop_id {xxx} is deauthorized from your APP by merchant."
 }
}
```
Related: `UPCOMING_AUTHORIZATION_EXPIRATION` (type 7) is "sent 30 days before expiration and then daily at 00:00 until reauthorization is completed." Its page is https://partner.tiktokshop.com/docv2/page/7-upcoming-authorization-expiration; its payload was not extracted.

### 10.5 Type 11: Cancellation status change (`CANCELLATION_STATUS_CHANGE`)

Source: https://partner.tiktokshop.com/docv2/page/11-cancellation-status-change

| Param | Values (verbatim) |
|---|---|
| `order_id` | |
| `cancellations_role` | `BUYER`, `SELLER`, `SYSTEM` |
| `cancel_status` | `CANCELLATION_REQUEST_PENDING`, `CANCELLATION_REQUEST_SUCCESS`, `CANCELLATION_REQUEST_CANCELLED`, `CANCELLATION_REQUEST_COMPLETE` |
| `cancel_id` | "The identifier of a specific order cancellation" |
| `create_time` | "The time when the buyer initiated the cancellation request" |

The doc's triggers for each status:
- `CANCELLATION_REQUEST_PENDING`: cancellation initiated
- `CANCELLATION_REQUEST_SUCCESS`: accepted by `SELLER`/`SYSTEM`
- `CANCELLATION_REQUEST_CANCELLED`: closed by `BUYER`/`SYSTEM`
- `CANCELLATION_REQUEST_COMPLETE`: "cancellation is successful and a refund is issued"

```json
{
 "type": 11,
 "tts_notification_id": "7327112393057371910",
 "shop_id": "7494049642642441621",
 "timestamp": 1644412885,
 "data": {
 "order_id": "576486316948490001",
 "cancellations_role": "BUYER",
 "cancel_status": "CANCELLATION_REQUEST_PENDING",
 "cancel_id": "4035318504086604100",
 "create_time": 1627587600
 }
}
```
Changelog for SEA (MY is in SEA): https://partner.tiktokshop.com/docv2/page/jsqxpibu, "For SEA market: Configure 'Cancellation status change' webhook to receive cancellation message". Its content was not extracted.

### 10.6 Type 12: Return status change (`RETURN_STATUS_CHANGE`)

Source: https://partner.tiktokshop.com/docv2/page/12-return-status-change

| Param | Values (verbatim) |
|---|---|
| `order_id` | |
| `return_role` | `BUYER`, `SELLER`, `SYSTEM` |
| `return_type` | `REFUND`, `REPLACEMENT`, `RETURN_AND_REFUND` |
| `return_status` | `AWAITING_BUYER_SHIP`, `BUYER_SHIPPED_ITEM`, `REFUND_OR_RETURN_REQUEST_REJECT`, `REJECT_RECEIVE_PACKAGE`, `REPLACEMENT_REQUEST_CANCEL`, `REPLACEMENT_REQUEST_COMPLETE`, `REPLACEMENT_REQUEST_PENDING`, `REPLACEMENT_REQUEST_REFUND_SUCCESS`, `REPLACEMENT_REQUEST_REJECT`, `RETURN_OR_REFUND_REQUEST_CANCEL`, `RETURN_OR_REFUND_REQUEST_COMPLETE`, `RETURN_OR_REFUND_REQUEST_PENDING`, `RETURN_OR_REFUND_REQUEST_SUCCESS` |
| `return_id` | "The identifier of a specific return" |
| `create_time` | "The time when the request was created." |
| `update_time` | "The time when return order status update, represented as a Unix timestamp (seconds)." |

Example, verbatim from the doc. **Note that it is invalid JSON as published: there is no comma after `create_time`.**
```
{
 "type": 12,
 "tts_notification_id": "7327112393057371910",
 "shop_id": "7494049642642441621",
 "timestamp": 1644412885,
 "data": {
 "order_id": "576486316948490001",
 "return_role": "BUYER",
 "return_type": "REFUND",
 "return_status": "RETURN_OR_REFUND_REQUEST_PENDING",
 "return_id": "576486316948490001",
 "create_time": 1627587600
 "update_time": 1644412885
 }
}
```
Newer related topics in the same section, not extracted: (64) Aftersales Request Status Update `AFTERSALES_REQUEST_STATUS_UPDATE`, (65) RMA Status Update `RMA_STATUS_UPDATE`, and (67) Refund Success. Also (4) Package update `PACKAGE_UPDATE`.

---

## Gaps / uncertain

1. **Webhook type 2 (Reverse status update)** exists only on the legacy `/doc/page/63fd7459715d622a338c5437` page. The docv2 Webhooks tree has no "(2)" page. Its legacy example omits `tts_notification_id`, and its sample pairs `reverse_type: 2` (REFUND) with `reverse_event_type: "ORDER_REQUEST_CANCEL"`, which is internally inconsistent. Treat it as legacy and prefer types 11, 12, 64 and 65.
2. **Order status naming differs between webhook and API.** The type 1 webhook lists `CANCEL` and does not list `PARTIALLY_SHIPPING`. Get Order Detail and Search Orders use `CANCELLED` and include `PARTIALLY_SHIPPING`. Map both spellings, and re-fetch the order on every webhook.
3. **Return status enum spelling is inconsistent within the type 12 page.** The trigger list says `RETURN_OR_REFUND__REQUEST_CANCELLED` (double underscore) and the parameter table says `RETURN_OR_REFUND_REQUEST_CANCEL`. The type 12 example JSON is also malformed (missing comma).
4. **`tts_notification_id` may be absent.** It is missing from the type 3 and legacy type 2 examples. The configuration guide gives a fallback dedupe key: event type + `shop_id` + timestamp + business object ID.
5. **Exact QPS per app, shop or API: NOT FOUND IN DOCS.** Limits are dynamic, and only non-guaranteed baselines are given. The two sandbox notices conflict: 1000 QPH with code `36009037` (p9x5je85) versus 100 QPH (eibloj08).
6. **API-signing hex case** is not stated in prose. All four official samples emit lowercase hex. Webhook signatures are explicitly lowercase hex.
7. **Body serialization for signing:** the prose says to sign the exact bytes sent. The Node sample re-serializes with `JSON.stringify`. Serialize once and sign that exact string.
8. **`payment.taxes`: NOT FOUND IN DOCS as a field.** The 202507 schema field is `tax`; the `total_amount` formula text mentions `taxes`.
9. **Line-item `quantity` field: NOT FOUND IN DOCS for Get Order Detail 202507**, which has one line item per unit per the Order API overview. Finance `sku_transactions[].quantity` does exist, as a string.
10. **Finance `settlement_amount` formula vs. signs.** The doc formula is "revenue_amount - shipping_cost_amount - fee_tax_amount", but its sample values are signed (200, -70, -30 giving 130). Arithmetically that means settlement = revenue + shipping_cost + fee_tax with signed values. *[This observation comes from the doc's own sample values; confirm against live data.]*
11. **Malaysia-specific masking rules: NOT FOUND IN DOCS** beyond the general rules in 5.7. The app-category gating (pgd9hfyy) took effect October 12 and is market- and category-dependent. "Enterprise Resource Planning" is listed as eligible for unmasked data, but which fields are unmasked "depend on the market, App Category, and App Key permissions." Orders with `shipping_type = TIKTOK` or with FBT are redacted regardless (order-api-overview).
12. **A `version` common parameter: NOT FOUND IN DOCS for 202309+.** The version is a path segment; the legacy style used `?version=`.
13. **The `packages[]` object in Get Order Detail 202507 only documents `id`.** Package-level shipping detail requires Get Package Detail (`get-package-detail-202309`), which was not extracted here.
14. **HTTP methods for the finance endpoints** come from the docs' api_meta method code (2 = GET, consistent with Get Order Detail). The rendered method label on the finance pages was not individually checked.
15. **Not extracted:** the type 7 (upcoming authorization expiration) payload, the type 4 (package update) payload, and the SEA cancellation-webhook changelog `jsqxpibu`.
