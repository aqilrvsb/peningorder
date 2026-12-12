// TikTok Shop API helpers: request signing, webhook signature, order mapping, anonymised mirror.
// Fake data and fake secrets only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { stringToSign, signRequest, verifyWebhookSignature, mapOrder, buildMirror, authorizeUrl, buyerData, parseFinance } from './tiktok-api.ts';

test('stringToSign matches the documented example (docs: sign-your-api-request)', () => {
  // Doc example: secret e59af819cc, GET /authorization/202309/shops, app_key 29a39d, timestamp 1623812664
  const s = stringToSign('/authorization/202309/shops',
    { app_key: '29a39d', timestamp: '1623812664', sign: 'x', access_token: 'y' }, '', 'e59af819cc');
  assert.equal(s, 'e59af819cc/authorization/202309/shopsapp_key29a39dtimestamp1623812664e59af819cc');
});

test('stringToSign sorts params, skips sign/access_token, appends the JSON body', () => {
  const s = stringToSign('/order/202309/orders/search',
    { timestamp: '2', shop_cipher: 'C', app_key: 'K', page_size: '50' }, '{"order_status":"AWAITING_SHIPMENT"}', 'SEC');
  assert.equal(s, 'SEC/order/202309/orders/searchapp_keyKpage_size50shop_cipherCtimestamp2{"order_status":"AWAITING_SHIPMENT"}SEC');
});

test('signRequest = lowercase hex HMAC-SHA256 of stringToSign, keyed by the app secret', async () => {
  const q = { app_key: '29a39d', timestamp: '1623812664' };
  const want = createHmac('sha256', 'e59af819cc')
    .update('e59af819cc/authorization/202309/shopsapp_key29a39dtimestamp1623812664e59af819cc').digest('hex');
  assert.equal(await signRequest('/authorization/202309/shops', q, '', 'e59af819cc'), want);
  assert.match(want, /^[0-9a-f]{64}$/);
});

test('verifyWebhookSignature: HMAC-SHA256(app_key + raw body, app_secret) in the Authorization header', async () => {
  const body = '{"type":1,"shop_id":"S1","data":{"order_id":"O1"}}';
  const good = createHmac('sha256', 'APPSECRET').update('APPKEY' + body).digest('hex');
  assert.equal(await verifyWebhookSignature('APPKEY', 'APPSECRET', body, good), true);
  assert.equal(await verifyWebhookSignature('APPKEY', 'APPSECRET', body + ' ', good), false);
  assert.equal(await verifyWebhookSignature('APPKEY', 'APPSECRET', body, ''), false);
  assert.equal(await verifyWebhookSignature('APPKEY', 'WRONG', body, good), false);
});

test('authorizeUrl carries service_id and state', () => {
  const u = new URL(authorizeUrl('123', 'abc'));
  assert.equal(u.origin + u.pathname, 'https://services.tiktokshop.com/open/authorize');
  assert.equal(u.searchParams.get('service_id'), '123');
  assert.equal(u.searchParams.get('state'), 'abc');
});

const detail = {
  id: 'O1', status: 'AWAITING_SHIPMENT', user_id: 'BUYER1', create_time: 1797036000, update_time: 1797039600,
  payment: { currency: 'MYR', sub_total: '120.00', shipping_fee: '5.00', total_amount: '125.00' },
  recipient_address: {
    name: 'Ali Test', phone_number: '(+60)120000000', full_address: 'No 1 Jalan Ujian, 50000 KL', address_detail: 'No 1',
    postal_code: '50000',
    district_info: [
      { address_level: 'L0', address_level_name: 'Country', address_name: 'Malaysia' },
      { address_level: 'L1', address_level_name: 'State', address_name: 'Wilayah Persekutuan Kuala Lumpur' },
      { address_level: 'L2', address_level_name: 'City', address_name: 'Kuala Lumpur' },
    ],
  },
  line_items: [
    { id: 'L1', sku_id: 'SKU1', seller_sku: 'AJ-4', product_name: 'Produk A', sku_name: '4 kotak', sale_price: '50.00', package_id: 'P1', tracking_number: 'T1', shipping_provider_name: 'J&T Express' },
    { id: 'L2', sku_id: 'SKU1', seller_sku: 'AJ-4', product_name: 'Produk A', sku_name: '4 kotak', sale_price: '50.00', package_id: 'P1', tracking_number: 'T1', shipping_provider_name: 'J&T Express' },
    { id: 'L3', sku_id: 'SKU2', seller_sku: 'GF-1', product_name: 'Produk B', sku_name: '1', sale_price: '20.00', package_id: 'P1', tracking_number: 'T1', shipping_provider_name: 'J&T Express' },
  ],
  packages: [{ id: 'P1' }],
};

test('mapOrder: one line item = one unit, grouped by SKU; PII kept apart from the row', () => {
  const m = mapOrder(detail);
  assert.equal(m.row.order_id, 'O1');
  assert.equal(m.row.status, 'AWAITING_SHIPMENT');
  assert.equal(m.row.buyer_user_id, 'BUYER1');
  assert.equal(m.row.recipient_state, 'Wilayah Persekutuan Kuala Lumpur');
  assert.equal(m.row.recipient_city, 'Kuala Lumpur');
  assert.equal(m.row.total_amount, 125);
  assert.equal(m.row.sub_total, 120);
  assert.equal(m.row.shipping_fee, 5);
  assert.equal(m.row.currency, 'MYR');
  assert.equal(m.row.tracking_number, 'T1');
  assert.equal(m.row.shipping_provider, 'J&T Express');
  assert.deepEqual(m.row.package_ids, ['P1']);
  assert.equal(m.row.tts_create_time, new Date(1797036000 * 1000).toISOString());
  assert.deepEqual(m.row.line_items, [
    { sku_id: 'SKU1', seller_sku: 'AJ-4', product_name: 'Produk A', sku_name: '4 kotak', qty: 2, unit_price: 50, package_id: 'P1' },
    { sku_id: 'SKU2', seller_sku: 'GF-1', product_name: 'Produk B', sku_name: '1', qty: 1, unit_price: 20, package_id: 'P1' },
  ]);
  assert.deepEqual(m.pii, { name: 'Ali Test', phone: '(+60)120000000', full_address: 'No 1 Jalan Ujian, 50000 KL', address_detail: 'No 1', postal_code: '50000' });
  const rowText = JSON.stringify(m.row);
  assert.ok(!rowText.includes('Ali') && !rowText.includes('120000000') && !rowText.includes('Jalan'));
});

test('mapOrder: no address yet (UNPAID / ON_HOLD) gives pii = null', () => {
  const m = mapOrder({ ...detail, status: 'ON_HOLD', recipient_address: { name: '', phone_number: '', full_address: '' } });
  assert.equal(m.pii, null);
});

test('buildMirror: anonymised HQ sales row, no PII, never Pending, no bundle link', () => {
  const m = mapOrder({ ...detail, status: 'IN_TRANSIT' });
  const r = buildMirror(m.row, { ownerUserId: 'OWNER', hqIdstaff: 'PO-HQ', bundleCostBySku: { 'AJ-4': 30 }, returnCompleted: false, netSettlement: null });
  assert.ok(r);
  assert.equal(r!.id_sale, 'TT-O1');
  assert.equal(r!.owner_user_id, 'OWNER');
  assert.equal(r!.marketer_id_staff, 'PO-HQ');
  assert.equal(r!.jenis_platform, 'Tiktok');
  assert.equal(r!.kurier, 'Tiktok');
  assert.equal(r!.delivery_status, 'Shipped');
  assert.equal(r!.total_sale, 120);
  assert.equal(r!.unit, 3);
  assert.equal(r!.cost_baseproduct, 60); // AJ-4 base 30 × 2; GF-1 unmapped = 0
  assert.equal(r!.state_customer, 'Wilayah Persekutuan Kuala Lumpur');
  assert.equal(r!.city_customer, 'Kuala Lumpur');
  assert.equal(r!.marketplace_order_id, 'O1');
  assert.equal(r!.marketplace_buyer_id, 'BUYER1');
  assert.equal(r!.date_order, '2026-12-12'); // 1797036000 = 2026-12-12 08:40 MYT
  assert.equal(r!.skip_keyin_notify, true);
  for (const k of ['name_customer', 'phone_customer', 'address_customer', 'postcode_customer', 'bundle_id', 'nota_staff', 'tracking_number', 'seo', 'seos']) {
    assert.equal((r as any)[k] ?? null, null, k);
  }
});

test('buildMirror: COMPLETED counts as collected (date_payment), unpaid gives no row', () => {
  const done = buildMirror(mapOrder({ ...detail, status: 'COMPLETED', update_time: 1797536000 }).row,
    { ownerUserId: 'OWNER', hqIdstaff: 'PO-HQ', bundleCostBySku: {}, returnCompleted: false, netSettlement: 101.5 });
  assert.equal(done!.delivery_status, 'Success');
  assert.equal(done!.date_payment, '2026-12-18');
  assert.equal(done!.marketplace_net, 101.5);
  assert.equal(buildMirror(mapOrder({ ...detail, status: 'UNPAID' }).row,
    { ownerUserId: 'OWNER', hqIdstaff: 'PO-HQ', bundleCostBySku: {}, returnCompleted: false, netSettlement: null }), null);
});

test('buildMirror: a completed refund becomes Return with date_return, not collected', () => {
  const r = buildMirror(mapOrder({ ...detail, status: 'COMPLETED' }).row,
    { ownerUserId: 'OWNER', hqIdstaff: 'PO-HQ', bundleCostBySku: {}, returnCompleted: true, returnClosedAt: '2026-12-20T17:00:00Z', netSettlement: null });
  assert.equal(r!.delivery_status, 'Return');
  assert.equal(r!.date_return, '2026-12-21');
  assert.equal(r!.date_payment, null);
});

test('mapOrder: masked values (TikTok shipping) are never stored as PII; type fields are kept', () => {
  const masked = mapOrder({ ...detail, fulfillment_type: 'FULFILLMENT_BY_SELLER', shipping_type: 'TIKTOK',
    recipient_address: { ...detail.recipient_address, name: 'A***', phone_number: '(+60)12****000', full_address: 'No *** Jalan ***', address_detail: '***', postal_code: '50000' } });
  assert.equal(masked.pii, null);
  assert.equal(masked.masked, true);
  assert.equal(masked.row.fulfillment_type, 'FULFILLMENT_BY_SELLER');
  assert.equal(masked.row.shipping_type, 'TIKTOK');

  const partial = mapOrder({ ...detail, recipient_address: { ...detail.recipient_address, phone_number: '(+60)12****000' } });
  assert.equal(partial.masked, true);
  assert.equal(partial.pii!.name, 'Ali Test');
  assert.equal(partial.pii!.phone, undefined);

  const clear = mapOrder(detail);
  assert.equal(clear.masked, false);
});

// Owner via peer 12/12: show how many orders arrive with full vs masked buyer data. FLAGS ONLY.
test('buyerData: full / partial / masked / pending with per-field flags (true = masked or empty)', () => {
  const ra = { name: 'Ali Test', phone_number: '(+60)120000000', full_address: 'No 1 Jalan Ujian, 50000 KL' };
  assert.deepEqual(buyerData('AWAITING_SHIPMENT', ra),
    { status: 'full', fields: { name: false, phone: false, address: false } });
  assert.deepEqual(buyerData('IN_TRANSIT', { ...ra, phone_number: '(+60)12****000' }),
    { status: 'partial', fields: { name: false, phone: true, address: false } });
  assert.deepEqual(buyerData('AWAITING_SHIPMENT', { name: 'A***', phone_number: '(+60)12****000', full_address: '' }),
    { status: 'masked', fields: { name: true, phone: true, address: true } });
  assert.deepEqual(buyerData('COMPLETED', undefined),
    { status: 'masked', fields: { name: true, phone: true, address: true } });
  // address falls back to address_detail when full_address is absent
  assert.equal(buyerData('AWAITING_SHIPMENT', { name: 'Ali Test', phone_number: '0120000000', address_detail: 'No 1 Jalan Ujian' }).status, 'full');
  // TikTok returns no address while UNPAID / ON_HOLD: re-evaluated on a later sync
  assert.equal(buyerData('UNPAID', ra).status, 'pending');
  assert.equal(buyerData('ON_HOLD', undefined).status, 'pending');
});

test('mapOrder exposes buyer data status and never puts values in the flags', () => {
  const m = mapOrder({ ...detail, shipping_type: 'TIKTOK',
    recipient_address: { ...detail.recipient_address, name: 'A***', phone_number: '(+60)12****000', full_address: 'No *** Jalan ***' } });
  assert.equal(m.buyer.status, 'masked');
  assert.ok(!JSON.stringify(m.buyer).includes('***'));
  assert.equal(mapOrder(detail).buyer.status, 'full');
});

test('parseFinance: net, revenue, fees, commission, affiliate, SST summed over sku_transactions (signed as returned)', () => {
  const f = parseFinance({
    order_id: '1', currency: 'MYR', revenue_amount: '200', shipping_cost_amount: '-70', fee_and_tax_amount: '-30', settlement_amount: '130',
    sku_transactions: [
      { fee_tax_breakdown: { fee: { platform_commission_amount: '-10', affiliate_commission_amount: '-5', affiliate_ads_commission_amount: '-1', transaction_fee_amount: '-4' }, tax: { sst_amount: '-2' } } },
      { fee_tax_breakdown: { fee: { platform_commission_amount: '-6.5', affiliate_partner_commission_amount: '-0.5' }, tax: { sst_amount: '-1' } } },
    ],
  });
  assert.deepEqual(f, { net: 130, revenue: 200, shipping_cost: -70, fee_tax: -30, commission: -16.5, affiliate: -6.5, sst: -3 });
  // fee_tax_amount spelling (formula text) is accepted too
  assert.equal(parseFinance({ settlement_amount: '10', fee_tax_amount: '-1' })!.fee_tax, -1);
  // not settled yet / empty → null (retry later)
  assert.equal(parseFinance({}), null);
  assert.equal(parseFinance(null), null);
});
