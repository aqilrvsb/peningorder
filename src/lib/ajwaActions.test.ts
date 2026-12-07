// Run: node --test src/lib/ajwaActions.test.ts  (fake data only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ajwaCancelTarget, ajwaReturnReprocess } from './ajwaActions.ts';

// Owner 07/12: Cancel + Reprocess show only for AJWA, Pending, no tracking yet, and a Bizapp order to act on.
const ajwa = { bundle: { name: 'AJWA ORIGINAL ENAM KOTAK' }, delivery_status: 'Pending', tracking_number: '' };
test('ajwaCancelTarget: keyed AJWA order with no tracking -> its Bizapp id', () => {
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: '151000001', seos: 'Dah key in Bizapp #151000001 - tunggu tracking HQ' }), '151000001');
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: null, seos: 'Dah key in Bizapp #151000002 - tunggu tracking HQ' }), '151000002');
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: '151000004', seos: 'Bizapp #151000004 dibatalkan HQ' }), '151000004');
});
test('ajwaCancelTarget: a Reprocess whose key-in is still to come -> the old Bizapp id (buttons stay to retry)', () => {
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: null, seos: 'REPROCESS — key in semula (ganti #151000003)', bizapp_keyin: { rekey_of: '151000003' } }), '151000003');
});
test('ajwaCancelTarget: no buttons with tracking, not AJWA, not Pending, not keyed, or being keyed', () => {
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: '151000001', tracking_number: '632200000001' }), '');
  assert.equal(ajwaCancelTarget({ ...ajwa, bundle: { name: 'AL KAUSSAR 1 BOTOL' }, bizapp_order_id: '151000001' }), '');
  assert.equal(ajwaCancelTarget({ ...ajwa, delivery_status: 'Shipped', bizapp_order_id: '151000001' }), '');
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: null, seos: 'Pending' }), '');
  assert.equal(ajwaCancelTarget({ ...ajwa, bizapp_order_id: 'LOCK:ab12cd34' }), '');
});

// Owner 07/12: a returned AJWA order can be reprocessed (sent again) from Logistic → Return.
test('ajwaReturnReprocess: AJWA orders in Return only', () => {
  assert.equal(ajwaReturnReprocess({ bundle: { name: 'AJWA ORIGINAL ENAM KOTAK' }, delivery_status: 'Return', tracking_number: '632200000001' }), true);
  assert.equal(ajwaReturnReprocess({ bundle: { name: 'AL KAUSSAR 1 BOTOL' }, delivery_status: 'Return' }), false);
  assert.equal(ajwaReturnReprocess({ bundle: { name: 'AJWA ORIGINAL ENAM KOTAK' }, delivery_status: 'Shipped' }), false);
});
