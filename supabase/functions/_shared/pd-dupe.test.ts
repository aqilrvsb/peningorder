// ParcelDaily duplicate-booking guard + orphan sweep decisions (2026-12-06). Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bookingFingerprint, rowGuard, inFlight, orphanCandidates, resolveOrphans, sweepAction, cancelOutcome, cancelVerdict, toMsisdn, orphanReport,
  IN_FLIGHT_MS, type LedgerEntry,
} from './pd-dupe.ts';

const base = { courier: 'jnt', phone: '60110000001', postcode: '15100', address: 'No 1, Jalan Ujian', price: 120, paymentMethod: 'COD' };
const T0 = Date.parse('2026-12-06T03:00:00Z');
const at = (msAgo: number) => new Date(T0 - msAgo).toISOString();
const entry = (id: number, msAgo: number, s: Record<string, unknown>): LedgerEntry =>
  ({ id, created_at: at(msAgo), summary: { owner: 'o1', idSale: 'ON-1', fp: 'fpA', ...s } });

test('bookingFingerprint: same parcel despite spacing / case / phone format; differs when courier, address, price or COD differ', () => {
  const fp = bookingFingerprint(base);
  assert.equal(fp, bookingFingerprint({ ...base, phone: '011-000 0001', address: '  no 1,  JALAN ujian ', price: '120.00', courier: 'JNT', paymentMethod: 'cod' }));
  assert.notEqual(fp, bookingFingerprint({ ...base, courier: 'poslaju' }));
  assert.notEqual(fp, bookingFingerprint({ ...base, address: 'No 2, Jalan Ujian' }));
  assert.notEqual(fp, bookingFingerprint({ ...base, price: 130 }));
  assert.notEqual(fp, bookingFingerprint({ ...base, paymentMethod: 'CASH' }));
  assert.notEqual(fp, bookingFingerprint({ ...base, postcode: '15200' }));
  assert.ok(!fp.includes('Jalan') && !fp.includes('0110000001'), 'no customer data in clear');
});

test('rowGuard: an order that already has a live tracking is never booked again', () => {
  assert.deepEqual(rowGuard({ tracking_number: '6322000001', pd_order_id: 'AbC123', delivery_status: 'Pending' }), { orderId: 'AbC123', trackingNumber: '6322000001' });
  assert.deepEqual(rowGuard({ tracking_number: '6322000001', pd_order_id: null, delivery_status: 'Shipped' }), { orderId: '6322000001', trackingNumber: '6322000001' });
  assert.equal(rowGuard({ tracking_number: '', pd_order_id: null, delivery_status: 'Pending' }), null);
  assert.equal(rowGuard({ tracking_number: '  ', pd_order_id: null, delivery_status: 'Pending' }), null);
  assert.equal(rowGuard({ tracking_number: '6322000001', pd_order_id: 'AbC123', delivery_status: 'Cancelled' }), null);
  assert.equal(rowGuard(null), null);
});

test('rowGuard: same ID Sale but another customer\'s phone = never hand over their tracking', () => {
  const row = { tracking_number: '6322000001', pd_order_id: 'AbC123', delivery_status: 'Pending', phone_customer: '60110000001' };
  assert.deepEqual(rowGuard(row, '011-000 0001'), { orderId: 'AbC123', trackingNumber: '6322000001' });
  assert.deepEqual(rowGuard(row, '60120000002'), { conflict: true });
  assert.deepEqual(rowGuard({ ...row, phone_customer: '' }, '60120000002'), { orderId: 'AbC123', trackingNumber: '6322000001' }, 'no phone on the order = cannot tell, keep the safe answer (no new booking)');
});

test('inFlight: an earlier booking of the same order still running (< IN_FLIGHT_MS) blocks; the later request backs off', () => {
  const mine = 50;
  assert.equal(inFlight([entry(40, 30_000, {})], mine, T0), true);
  assert.equal(inFlight([entry(40, 30_000, { done: true })], mine, T0), false);
  assert.equal(inFlight([entry(40, 30_000, { cancelledAt: at(1000) })], mine, T0), false);
  assert.equal(inFlight([entry(40, IN_FLIGHT_MS + 1000, {})], mine, T0), false, 'stale (killed) run no longer blocks');
  assert.equal(inFlight([entry(60, 1000, {})], mine, T0), false, 'a LATER request backs off for me, not the other way round');
  assert.equal(inFlight([entry(mine, 0, {})], mine, T0), false, 'my own row');
});

test('orphanCandidates: earlier bookings of this order that reached ParcelDaily and were not cancelled', () => {
  const list = [
    entry(10, 9e5, { orderId: 'Ord1', connote: '6322000001', done: true }),
    entry(11, 8e5, { orderId: 'Ord2', done: true, error: 'checkout failed' }),
    entry(12, 7e5, { orderId: 'Ord3', done: true, cancelledAt: at(1) }),
    entry(13, 6e5, { done: true, error: 'quote failed' }),
    entry(14, 5e5, { done: true, reused: 'Ord1' }),
    entry(50, 0, {}),
  ];
  assert.deepEqual(orphanCandidates(list, 50).map((c) => c.orderId), ['Ord1', 'Ord2']);
});

test('resolveOrphans: a live booking with the same details is reused; live ones with other details are cancelled; dead ones ignored', () => {
  const c = [
    { id: 10, orderId: 'Ord1', connote: '6322000001', fp: 'fpA' },
    { id: 11, orderId: 'Ord2', connote: '6322000002', fp: 'fpA' },
    { id: 12, orderId: 'Ord3', connote: '6322000003', fp: 'fpB' },
    { id: 13, orderId: 'Ord4', connote: null, fp: 'fpA' },
  ];
  const st = [
    { orderId: 'Ord1', status: 'Waiting Pickup', consign_no: '6322000001' },
    { orderId: 'Ord2', status: 'Waiting Pickup', consign_no: '6322000002' },
    { orderId: 'Ord3', status: 'Waiting Pickup', consign_no: '6322000003' },
    { orderId: 'Ord4', status: 'Cancelled by User', consign_no: '6322000004' },
  ];
  const r = resolveOrphans(c, st, 'fpA');
  assert.deepEqual(r.attach, { id: 11, orderId: 'Ord2', trackingNumber: '6322000002' }, 'newest same-details booking');
  assert.deepEqual(r.cancel.map((x) => x.orderId).sort(), ['Ord1', 'Ord3']);
  const none = resolveOrphans(c, st, 'fpZ');
  assert.equal(none.attach, null);
  assert.deepEqual(none.cancel.map((x) => x.orderId).sort(), ['Ord1', 'Ord2', 'Ord3']);
  assert.deepEqual(resolveOrphans(c, [{ orderId: 'Ord1' }], 'fpA'), { attach: null, cancel: [] }, 'unknown / unpaid at ParcelDaily = nothing to do');
});

test('sweepAction: saved, dead or unpaid bookings are closed; an empty order gets the booking; anything else is cancelled', () => {
  const live = { orderId: 'Ord1', status: 'Waiting Pickup', consign_no: '6322000001' };
  assert.equal(sweepAction({ referenced: true, row: null, status: live }), 'saved');
  assert.equal(sweepAction({ referenced: false, row: null, status: undefined }), 'unpaid');
  assert.equal(sweepAction({ referenced: false, row: null, status: { orderId: 'Ord1' } }), 'unpaid');
  assert.equal(sweepAction({ referenced: false, row: null, status: { ...live, status: 'Cancelled by User' } }), 'cancelled');
  assert.equal(sweepAction({ referenced: false, row: null, status: { ...live, status: 'Refunded' } }), 'cancelled');
  assert.equal(sweepAction({ referenced: false, row: { tracking_number: '', delivery_status: 'Pending' }, status: live }), 'attach');
  assert.equal(sweepAction({ referenced: false, row: { tracking_number: null, delivery_status: 'Shipped' }, status: live }), 'attach');
  assert.equal(sweepAction({ referenced: false, row: { tracking_number: '6322000009', delivery_status: 'Pending' }, status: live }), 'cancel', 'order saved another booking = this one is the duplicate');
  assert.equal(sweepAction({ referenced: false, row: { tracking_number: '', delivery_status: 'Cancelled' }, status: live }), 'cancel');
  assert.equal(sweepAction({ referenced: false, row: null, status: live }), 'cancel', 'order never saved');
});

test('cancelOutcome: ParcelDaily cancel refused -> already cancelled / not ours = fine; still live = real failure', () => {
  assert.equal(cancelOutcome({ orderId: 'Ord1', status: 'Cancelled by User', consign_no: '6322000001' }), 'cancelled');
  assert.equal(cancelOutcome({ orderId: 'Ord1', status: 'Refunded', consign_no: '6322000001' }), 'cancelled');
  assert.equal(cancelOutcome({ orderId: 'Ord1' }), 'notFound');
  assert.equal(cancelOutcome({ consign_no: '6322000001' }), 'notFound', 'lookup by connote echoes the connote back with no status');
  assert.equal(cancelOutcome({ orderId: 'Ord1', status: 'Parcel has been picked up by J&T, hub X', consign_no: '6322000001' }), 'live');
  assert.equal(cancelOutcome(undefined), 'unknown');
});

test('cancelVerdict: orderId and tracking both checked — any live (or unreadable) booking keeps the cancel failed', () => {
  assert.equal(cancelVerdict(['cancelled', 'notFound']), 'cancelled');
  assert.equal(cancelVerdict(['notFound']), 'notFound');
  assert.equal(cancelVerdict(['cancelled', 'live']), 'live', 'stale orderId cancelled but the tracking itself is still live');
  assert.equal(cancelVerdict(['notFound', 'unknown']), 'unknown');
  assert.equal(cancelVerdict([]), 'unknown');
});

test('toMsisdn: Malaysian mobile to 601…, anything else empty', () => {
  assert.equal(toMsisdn('012-000 0009'), '60120000009');
  assert.equal(toMsisdn('+60 11-0000 0009'), '601100000009');
  assert.equal(toMsisdn('123'), '');
  assert.equal(toMsisdn(null), '');
});

test('orphanReport: one owner message listing bookings that could not be cancelled', () => {
  const m = orphanReport([{ idSale: 'ON-1', orderId: 'Ord1', connote: '6322000001', courier: 'jnt', reason: 'Parcel picked up' }]);
  assert.ok(m.startsWith('⚠️ *ParcelDaily: tempahan berganda tak dapat dibatalkan*'));
  assert.ok(m.includes('• ON-1 — JNT 6322000001 (Parcel picked up)'));
  assert.ok(m.includes('Semak di ParcelDaily'));
});
