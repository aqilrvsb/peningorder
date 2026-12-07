// Run: node --test src/lib/parcelStatus.test.ts  (fake data only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parcelStatusEdit, ajwaCancelTarget } from './parcelStatus.ts';

const NOW = '2026-12-07T10:00:00.000Z';

test('typed text is saved as the parcel status; nothing else changes', () => {
  const r = parcelStatusEdit({ seos: 'old', bizapp_order_id: '151000001' }, '  Customer minta tunda  ', NOW);
  assert.deepEqual(r, { patch: { seos: 'Customer minta tunda' }, rekeyOf: null });
});

// Owner 2026-12-07: clearing the parcel status of an order already keyed into Bizapp = key it in again as a NEW
// order. The order is released (Bizapp id + old tracking cleared) and the old Bizapp id is kept in bizapp_keyin.
test('clearing a keyed order releases it for re-key and keeps the old Bizapp id', () => {
  const r = parcelStatusEdit({ seos: 'Dah key in Bizapp #151000001 - tunggu tracking HQ', bizapp_order_id: '151000001', tracking_number: '', bizapp_keyin: { price: 150, jenis: 'CODK' } }, '', NOW);
  assert.equal(r.rekeyOf, '151000001');
  assert.deepEqual(r.patch, {
    seos: null, bizapp_order_id: null, tracking_number: '',
    bizapp_keyin: { price: 150, jenis: 'CODK', rekey_of: '151000001', rekey_at: NOW },
  });
});

test('an order keyed by hand (Bizapp id only in the parcel status) can also be re-keyed', () => {
  const r = parcelStatusEdit({ seos: 'Dah key in Bizapp #151000009 - tunggu tracking HQ', bizapp_order_id: null, bizapp_keyin: null }, '   ', NOW);
  assert.equal(r.rekeyOf, '151000009');
  assert.deepEqual(r.patch.bizapp_keyin, { rekey_of: '151000009', rekey_at: NOW });
});

test('clearing an order never keyed into Bizapp only clears the text', () => {
  assert.deepEqual(parcelStatusEdit({ seos: 'Pickup Success', bizapp_order_id: null }, '', NOW), { patch: { seos: null }, rekeyOf: null });
});

test('an order being keyed in right now cannot be edited', () => {
  const r = parcelStatusEdit({ seos: null, bizapp_order_id: 'LOCK:ab12cd34' }, '', NOW);
  assert.ok(r.blocked && /sedang di-key in/.test(r.blocked));
  assert.deepEqual(r.patch, {});
});

// Owner 07/12: the Cancel button shows only for AJWA, Pending, no tracking yet, and a Bizapp order to cancel.
const ajwa = { bundle: { name: 'AJWA ORIGINAL ENAM KOTAK' }, delivery_status: 'Pending', tracking_number: '' };
test('ajwaCancelTarget: keyed AJWA order with no tracking -> its Bizapp id', () => {
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: '151000001', seos: 'Dah key in Bizapp #151000001 - tunggu tracking HQ' }), '151000001');
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: null, seos: 'Dah key in Bizapp #151000002 - tunggu tracking HQ' }), '151000002');
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: null, seos: null, bizapp_keyin: { rekey_of: '151000003' } }), '151000003');
});
test('ajwaCancelTarget: no button with tracking, not AJWA, not Pending, not keyed, or being keyed', () => {
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: '151000001', tracking_number: '632200000001' }), '');
  assert.equal(ajwaCancelTarget({ ...ajwa, bundle: { name: 'AL KAUSSAR 1 BOTOL' }, bizapp_order_id: '151000001' }), '');
  assert.equal(ajwaCancelTarget({ ...ajwa, delivery_status: 'Shipped', bizapp_order_id: '151000001' }), '');
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: null, seos: 'Pending' }), '');
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: 'LOCK:ab12cd34' }), '');
});
