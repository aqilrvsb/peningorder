// TikTok order lifecycle rules: mirror status, purge timing, reveal gate, log redaction. Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mirrorStatus, purgeAfter, isPurgeDue, canReveal, redactPayload, isTestShop } from './tiktok-logic.ts';

const DAY = 864e5;

test('mirrorStatus: unpaid/on-hold orders are not sales yet', () => {
  assert.equal(mirrorStatus('UNPAID', false), null);
  assert.equal(mirrorStatus('ON_HOLD', false), null);
});

test('mirrorStatus: paid and moving = Shipped (never Pending, so it can never be booked with a courier)', () => {
  for (const s of ['AWAITING_SHIPMENT', 'PARTIALLY_SHIPPING', 'AWAITING_COLLECTION', 'IN_TRANSIT']) {
    assert.equal(mirrorStatus(s, false), 'Shipped', s);
  }
});

test('mirrorStatus: delivered/completed = Success, cancelled = Rejected, completed return = Return', () => {
  assert.equal(mirrorStatus('DELIVERED', false), 'Success');
  assert.equal(mirrorStatus('COMPLETED', false), 'Success');
  assert.equal(mirrorStatus('CANCELLED', false), 'Rejected');
  assert.equal(mirrorStatus('COMPLETED', true), 'Return');
  assert.equal(mirrorStatus('DELIVERED', true), 'Return');
});

test('purgeAfter: only terminal orders with no open return get a purge date', () => {
  const t = new Date('2026-12-01T00:00:00Z');
  assert.equal(purgeAfter({ status: 'DELIVERED', terminalAt: t, returnOpen: false, windowDays: 15 }), null);
  assert.equal(purgeAfter({ status: 'COMPLETED', terminalAt: t, returnOpen: true, windowDays: 15 }), null);
  assert.equal(purgeAfter({ status: 'COMPLETED', terminalAt: null, returnOpen: false, windowDays: 15 }), null);
  assert.equal(purgeAfter({ status: 'COMPLETED', terminalAt: t, returnOpen: false, windowDays: 15 })?.toISOString(),
    new Date(t.getTime() + 15 * DAY).toISOString());
  assert.equal(purgeAfter({ status: 'CANCELLED', terminalAt: t, returnOpen: false, windowDays: 30 })?.toISOString(),
    new Date(t.getTime() + 30 * DAY).toISOString());
});

test('purgeAfter: a return that closed later pushes the date forward', () => {
  const t = new Date('2026-12-01T00:00:00Z');
  const closed = new Date('2026-12-10T00:00:00Z');
  assert.equal(purgeAfter({ status: 'COMPLETED', terminalAt: t, returnOpen: false, returnClosedAt: closed, windowDays: 15 })?.toISOString(),
    new Date(closed.getTime() + 15 * DAY).toISOString());
});

test('isPurgeDue: due only when the date passed and the PII is still there', () => {
  const now = new Date('2026-12-20T00:00:00Z');
  assert.equal(isPurgeDue({ purge_after: '2026-12-19T00:00:00Z', pii_purged_at: null }, now), true);
  assert.equal(isPurgeDue({ purge_after: '2026-12-21T00:00:00Z', pii_purged_at: null }, now), false);
  assert.equal(isPurgeDue({ purge_after: null, pii_purged_at: null }, now), false);
  assert.equal(isPurgeDue({ purge_after: '2026-12-19T00:00:00Z', pii_purged_at: '2026-12-19T01:00:00Z' }, now), false);
});

test('canReveal: active orders with PII only', () => {
  assert.equal(canReveal({ status: 'AWAITING_SHIPMENT', pii_purged_at: null, has_pii: true }), true);
  assert.equal(canReveal({ status: 'IN_TRANSIT', pii_purged_at: null, has_pii: true }), true);
  assert.equal(canReveal({ status: 'DELIVERED', pii_purged_at: null, has_pii: true }), true);
  assert.equal(canReveal({ status: 'COMPLETED', pii_purged_at: null, has_pii: true }), false);
  assert.equal(canReveal({ status: 'CANCELLED', pii_purged_at: null, has_pii: true }), false);
  assert.equal(canReveal({ status: 'UNPAID', pii_purged_at: null, has_pii: true }), false);
  assert.equal(canReveal({ status: 'IN_TRANSIT', pii_purged_at: '2026-12-01T00:00:00Z', has_pii: false }), false);
});

test('redactPayload: strips recipient/buyer/address/phone/email/name at any depth, keeps ids and statuses', () => {
  const body = {
    type: 1, shop_id: 'S1', timestamp: 1765500000,
    data: {
      order_id: 'O1', order_status: 'AWAITING_SHIPMENT', buyer_user_id: 'B1',
      recipient_address: { name: 'Ali', phone_number: '+60120000000', full_address: 'No 1' },
      buyer_email: 'x@example.com', buyer_message: 'tolong cepat',
      packages: [{ id: 'P1', receiver_name: 'Ali' }],
    },
  };
  const r = redactPayload(body) as any;
  assert.equal(r.type, 1);
  assert.equal(r.shop_id, 'S1');
  assert.equal(r.data.order_id, 'O1');
  assert.equal(r.data.order_status, 'AWAITING_SHIPMENT');
  assert.equal(r.data.buyer_user_id, 'B1');
  assert.equal(r.data.recipient_address, '[redacted]');
  assert.equal(r.data.buyer_email, '[redacted]');
  assert.equal(r.data.buyer_message, '[redacted]');
  assert.equal(r.data.packages[0].id, 'P1');
  assert.equal(r.data.packages[0].receiver_name, '[redacted]');
  assert.ok(!JSON.stringify(r).includes('Ali'));
  assert.ok(!JSON.stringify(r).includes('6012'));
});

test('mirrorStatus: the webhook spelling CANCEL is the same as CANCELLED', () => {
  assert.equal(mirrorStatus('CANCEL', false), 'Rejected');
  assert.equal(mirrorStatus('cancelled', false), 'Rejected');
});

test('returnEvent: refund completed closes the case as a Return; cancel/reject close it; others keep it open', async () => {
  const { returnEvent } = await import('./tiktok-logic.ts');
  assert.deepEqual(returnEvent('RETURN_OR_REFUND_REQUEST_PENDING', 'RETURN_AND_REFUND'), { open: true, completed: false });
  assert.deepEqual(returnEvent('AWAITING_BUYER_SHIP', 'RETURN_AND_REFUND'), { open: true, completed: false });
  assert.deepEqual(returnEvent('RETURN_OR_REFUND_REQUEST_COMPLETE', 'RETURN_AND_REFUND'), { open: false, completed: true });
  assert.deepEqual(returnEvent('RETURN_OR_REFUND_REQUEST_COMPLETE', 'REFUND'), { open: false, completed: true });
  assert.deepEqual(returnEvent('RETURN_OR_REFUND_REQUEST_CANCEL', 'REFUND'), { open: false, completed: false });
  assert.deepEqual(returnEvent('REFUND_OR_RETURN_REQUEST_REJECT', 'REFUND'), { open: false, completed: false });
  assert.deepEqual(returnEvent('REPLACEMENT_REQUEST_COMPLETE', 'REPLACEMENT'), { open: false, completed: false });
  assert.deepEqual(returnEvent('', ''), { open: true, completed: false });
});

// Test shops (e.g. the TikTok Development Shop) must never reach the tenant's real sales reports.
test('isTestShop: by shop id or exact name (case/space-insensitive); empty config = none', () => {
  const cfg = { shop_ids: ['111'], names: ['PeningOrder Test Shop'] };
  assert.equal(isTestShop({ shop_id: '111', shop_name: 'Anything' }, cfg), true);
  assert.equal(isTestShop({ shop_id: '222', shop_name: '  peningorder test shop ' }, cfg), true);
  assert.equal(isTestShop({ shop_id: '222', shop_name: 'COSRX Official' }, cfg), false);
  assert.equal(isTestShop({ shop_id: '222', shop_name: 'My Test Shop Ltd' }, cfg), false); // no partial match
  assert.equal(isTestShop({ shop_id: '111', shop_name: null }, null), false);
  assert.equal(isTestShop({ shop_id: '111', shop_name: null }, {}), false);
});

test('isTestShop: TikTok sandbox shops (name starts with "SANDBOX_") are always test shops, even without config', () => {
  assert.equal(isTestShop({ shop_id: '999', shop_name: 'SANDBOX_MY0000000000000000001' }, null), true);
  assert.equal(isTestShop({ shop_id: '999', shop_name: 'sandbox_my0000000000000000001' }, {}), true);
  assert.equal(isTestShop({ shop_id: '999', shop_name: 'My SANDBOX_ Shop' }, null), false); // prefix only
});
