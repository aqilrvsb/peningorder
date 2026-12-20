// J&T Malaysia "blibli" API (the one Olive Jardin books with in production): form POST
// data_param + data_sign, data_sign = base64(md5 HEX of data_param + signing key). Field order of
// the order detail is fixed (it changes the md5). Fake values only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  jntLegacySign, resolveJntLegacyCreds, jntLegacyOrderDetail, jntLegacyOrderId, jntLegacyForm,
  parseJntLegacyOrder, parseJntLegacyCancel, jntLegacyCancelDetail, jntLegacyLabelForm, jntLegacyKeyCheck,
  jntLegacyCheckDetail,
  jntBookingAllowed,
} from './jnt-legacy.ts';

const creds = { username: 'USERX', apiKey: 'APIKEYX', signingKey: 'SIGNKEYX', cuscode: 'JTMY000001' };
const sender = { name: 'Kedai Ujian', phone: '60123456789', line1: 'No 1 Jalan Ujian', line2: 'Taman Contoh', city: 'Shah Alam', postcode: '40000', state: 'Selangor', isDropoff: true };
const order = {
  idSale: 'PO-AB12-0001', customerName: 'Pelanggan Ujian', phone: '60198765432',
  address: 'No 9 Jalan Palsu', postcode: '50000', city: 'Kuala Lumpur', state: 'WP Kuala Lumpur',
  isCOD: false, codAmount: 0, description: 'SKU1 - 1, PO-AB12, 2026-12-20', weightKg: 0.5,
};

test('data_sign = base64 of the md5 HEX string (Olive production), not the raw bytes', () => {
  const dp = '{"detail":[{"username":"USERX"}]}';
  const hex = createHash('md5').update(dp + 'SIGNKEYX', 'utf8').digest('hex');
  assert.equal(jntLegacySign(dp, 'SIGNKEYX'), Buffer.from(hex, 'utf8').toString('base64'));
  // unicode in the payload signs over its UTF-8 bytes
  const u = '{"detail":[{"receiver_name":"Siti — 吉隆坡"}]}';
  assert.equal(jntLegacySign(u, 'k'), Buffer.from(createHash('md5').update(u + 'k', 'utf8').digest('hex')).toString('base64'));
});

test('creds: client gives Username + Cuscode, PeningOrder partner key fills API Key + Signing Key', () => {
  const cfg = { api_account: ' USERX ', customer_code: 'JTMY000001', password: '', private_key: null };
  assert.deepEqual(resolveJntLegacyCreds(cfg, { api_key: 'PARTNERAPI', signing_key: 'PARTNERSIGN' }),
    { username: 'USERX', apiKey: 'PARTNERAPI', signingKey: 'PARTNERSIGN', cuscode: 'JTMY000001' });
  // a client with its own keys overrides the partner key
  const own = { api_account: 'USERX', customer_code: 'JTMY000001', password: 'OWNAPI', private_key: 'OWNSIGN' };
  assert.deepEqual(resolveJntLegacyCreds(own, { api_key: 'PARTNERAPI', signing_key: 'PARTNERSIGN' }),
    { username: 'USERX', apiKey: 'OWNAPI', signingKey: 'OWNSIGN', cuscode: 'JTMY000001' });
});

test('creds: missing pieces are named in Malay', () => {
  assert.throws(() => resolveJntLegacyCreds({ api_account: '', customer_code: '', password: '', private_key: '' }, null),
    /Username.*Customer Code.*API Key.*Signing Key/);
  assert.throws(() => resolveJntLegacyCreds({ api_account: 'U', customer_code: 'C', password: '', private_key: '' }, { api_key: 'A' }),
    /Signing Key/);
});

test('order detail: CASH keys in the exact Olive order, no cod', () => {
  const d = jntLegacyOrderDetail(creds, sender, order, 'PO-AB12-0001-X1');
  assert.deepEqual(Object.keys(d), [
    'username', 'api_key', 'orderid', 'shipper_name', 'shipper_addr', 'shipper_contact', 'shipper_phone', 'sender_zip',
    'receiver_name', 'receiver_addr', 'receiver_zip', 'receiver_phone', 'qty', 'weight',
    'servicetype', 'item_name', 'goodsdesc', 'goodsType', 'payType', 'cuscode',
  ]);
  assert.equal(d.username, 'USERX');
  assert.equal(d.api_key, 'APIKEYX');
  assert.equal(d.cuscode, 'JTMY000001');
  assert.equal(d.shipper_contact, 'Kedai Ujian');
  assert.equal(d.shipper_addr, 'No 1 Jalan Ujian, Taman Contoh, Shah Alam, Selangor');
  assert.equal(d.receiver_addr, 'No 9 Jalan Palsu, Kuala Lumpur, WP Kuala Lumpur');
  assert.equal(d.servicetype, '6'); // drop-off
  assert.equal(d.goodsType, 'PARCEL');
  assert.equal(d.payType, 'PP_PM');
  assert.equal(d.goodsdesc, order.description);
  assert.equal(d.qty, 1);
  assert.equal(d.weight, 0.5);
});

test('order detail: COD puts cod right after weight and goodsdesc = "COD AMOUNT<n>"', () => {
  const d = jntLegacyOrderDetail(creds, { ...sender, isDropoff: false }, { ...order, isCOD: true, codAmount: 129.6 }, 'O1');
  const keys = Object.keys(d);
  assert.equal(keys[keys.indexOf('weight') + 1], 'cod');
  assert.equal(d.cod, 130);
  assert.equal(d.goodsdesc, 'COD AMOUNT130');
  assert.equal(d.servicetype, '1'); // pickup
});

test('order detail: address keeps city/state once, phones digits only, item_name max 50', () => {
  const d = jntLegacyOrderDetail(creds, sender, {
    ...order, address: 'No 9 Jalan Palsu, 50000 Kuala Lumpur', phone: '+60 19-876 5432', description: 'x'.repeat(80),
  }, 'O1');
  assert.equal(d.receiver_addr, 'No 9 Jalan Palsu, 50000 Kuala Lumpur, WP Kuala Lumpur');
  assert.equal(d.receiver_phone, '60198765432');
  assert.equal(String(d.item_name).length, 50);
  assert.equal(String(d.goodsdesc).length, 40);
});

test('orderid: ID Sale + short suffix, <= 20 chars, safe charset, new each booking', () => {
  const a = jntLegacyOrderId('PO-AB12-0001', new Date('2026-12-20T01:00:00Z'));
  const b = jntLegacyOrderId('PO-AB12-0001', new Date('2026-12-20T01:00:05Z'));
  assert.match(a, /^PO-AB12-0001-[A-Z0-9]+$/);
  assert.ok(a.length <= 20);
  assert.notEqual(a, b);
  const long = jntLegacyOrderId('PO/VERY LONG ID SALE 123456', new Date());
  assert.ok(long.length <= 20);
  assert.match(long, /^[A-Za-z0-9-]+$/);
});

test('form: data_param is {"detail":[...]} and data_sign is signed with the signing key', () => {
  const { dataParam, body } = jntLegacyForm({ a: 1 }, 'SIGNKEYX');
  assert.equal(dataParam, '{"detail":[{"a":1}]}');
  const p = new URLSearchParams(body);
  assert.equal(p.get('data_param'), dataParam);
  assert.equal(p.get('data_sign'), jntLegacySign(dataParam, 'SIGNKEYX'));
});

test('parse order: details[0].awb_no is the tracking', () => {
  assert.deepEqual(parseJntLegacyOrder({ details: [{ orderid: 'O1', awb_no: '630012345678', status: 'success' }] }),
    { ok: true, awb: '630012345678' });
});

test('parse order: S02 (key/signature rejected) and per-order reasons read in Malay', () => {
  const s02 = parseJntLegacyOrder({ logisticproviderid: 'JT', responseitems: [{ code: '', mailno: '', reason: 'S02', success: false, txlogisticid: '' }] });
  assert.equal(s02.ok, false);
  assert.match((s02 as { reason: string }).reason, /S02/);
  assert.match((s02 as { reason: string }).reason, /Username|API Key|Signing Key/);
  const r = parseJntLegacyOrder({ details: [{ orderid: 'O1', awb_no: '', status: 'fail', reason: 'receiver_zip is wrong' }] });
  assert.deepEqual(r, { ok: false, reason: 'receiver_zip is wrong' });
  assert.equal(parseJntLegacyOrder(null).ok, false);
  assert.equal(parseJntLegacyOrder({ responseitems: [{ mailno: '630099999999', success: true }] }).ok, true);
});

test('cancel detail: username, api_key, orderid, remark (official doc)', () => {
  assert.deepEqual(jntLegacyCancelDetail(creds, 'PO-AB12-0001-X1', 'Edit order'),
    { username: 'USERX', api_key: 'APIKEYX', orderid: 'PO-AB12-0001-X1', remark: 'Edit order' });
});

test('parse cancel: success shapes, already-cancelled counts as done, S02 is a key error', () => {
  assert.deepEqual(parseJntLegacyCancel({ details: [{ orderid: 'O1', status: 'success' }] }), { ok: true });
  assert.deepEqual(parseJntLegacyCancel({ responseitems: [{ success: true, reason: '' }] }), { ok: true });
  assert.deepEqual(parseJntLegacyCancel({ details: [{ status: 'fail', reason: 'Order already cancelled' }] }), { ok: true });
  const bad = parseJntLegacyCancel({ responseitems: [{ success: false, reason: 'S02' }] });
  assert.equal(bad.ok, false);
  assert.match((bad as { reason: string }).reason, /S02/);
});

// Live 20/12: with the right signing key J&T checks the account (S03 "非法的客户公司编号" when
// username / api_key / cuscode don't match) BEFORE the parcel fields, so a full order with an
// impossible weight proves the keys without booking.
test('key check detail: full order, weight 500 kg (cannot be booked), client keys + cuscode', () => {
  const d = jntLegacyCheckDetail(creds, 'CHK-1');
  assert.equal(d.username, 'USERX');
  assert.equal(d.api_key, 'APIKEYX');
  assert.equal(d.cuscode, 'JTMY000001');
  assert.equal(d.orderid, 'CHK-1');
  assert.equal(d.weight, 500);
  assert.ok(!('cod' in d));
  for (const k of ['receiver_name', 'receiver_addr', 'receiver_zip', 'receiver_phone', 'shipper_addr', 'sender_zip']) assert.ok(String(d[k]).length > 0, k);
});

test('key check: S02/S03 = rejected, any other reason = keys accepted, an AWB = must cancel', () => {
  const s03 = jntLegacyKeyCheck({ success: true, desc: 'success', details: [{ awb_no: '', orderid: 'CHK-1', status: 'Error', reason: 'S03', msg: '非法的客户公司编号' }] });
  assert.equal(s03.accepted, false);
  assert.match(s03.reason, /S03/);
  assert.equal(jntLegacyKeyCheck({ responseitems: [{ success: false, reason: 'S02' }] }).accepted, false);
  const weight = jntLegacyKeyCheck({ details: [{ awb_no: '', status: 'Error', reason: 'S28', msg: 'weight' }] });
  assert.deepEqual([weight.accepted, weight.awb], [true, '']);
  const booked = jntLegacyKeyCheck({ details: [{ awb_no: '630011112222', status: 'success' }] });
  assert.deepEqual([booked.accepted, booked.awb], [true, '630011112222']);
  assert.equal(jntLegacyKeyCheck(null).accepted, false);
});

test('reasons seen live read in Malay: S03 account, S14 order not found, S40 incomplete', () => {
  assert.match((parseJntLegacyOrder({ details: [{ status: 'Error', reason: 'S03' }] }) as { reason: string }).reason, /Username.*API Key.*Customer Code/);
  assert.match((parseJntLegacyCancel({ details: [{ status: 'Error', reason: 'S14' }] }) as { reason: string }).reason, /S14/);
  assert.match((parseJntLegacyOrder({ details: [{ status: 'Error', reason: 'S40' }] }) as { reason: string }).reason, /S40/);
});

test('label form: account = username, password = api key, customercode, billcode as digest', () => {
  const p = new URLSearchParams(jntLegacyLabelForm(creds, '630012345678'));
  assert.deepEqual(JSON.parse(p.get('logistics_interface')!), {
    billcode: '630012345678', account: 'USERX', password: 'APIKEYX', customercode: 'JTMY000001', Airwaybill: 'COD watermark',
  });
  assert.equal(p.get('msg_type'), '1');
  assert.equal(p.get('data_digest'), '630012345678');
});

// Plug and play (owner 20/12): a client's J&T books only after its own keys passed Test Connection —
// a client who changes a key goes back to "Belum test" (the form clears last_test_ok on save).
test('jntBookingAllowed: switched on AND last Test Connection passed', () => {
  assert.equal(jntBookingAllowed({ enabled: true, last_test_ok: true }), true);
  assert.equal(jntBookingAllowed({ enabled: true, last_test_ok: false }), false);
  assert.equal(jntBookingAllowed({ enabled: true, last_test_ok: null }), false);
  assert.equal(jntBookingAllowed({ enabled: true }), false);
  assert.equal(jntBookingAllowed({ enabled: false, last_test_ok: true }), false);
  assert.equal(jntBookingAllowed(null), false);
});
