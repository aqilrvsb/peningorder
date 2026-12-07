// Run: node --test supabase/functions/jnt-track-sync/
// Owner 07/12: 100% tracking.my; when it refuses (too many requests) try again a minute later.
// Susu Ajwa's design: small batches every minute, ~5 s jittered gap, backoff 1→2→4→8→15→30 min on a refusal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextCooldown, isLimited, gapMs, isDue, BATCH, classify, successPatch, returnWatch, lastEvAt, PROBLEM_RE } from './logic.ts';

const T0 = Date.parse('2026-12-07T12:00:00Z');
const ago = (min: number) => new Date(T0 - min * 60_000).toISOString();

test('nextCooldown: backoff 1, 2, 4, 8, 15, 30 min, then stays at 30', () => {
  const mins: number[] = [];
  let step = 0;
  for (let i = 0; i < 8; i++) {
    const c = nextCooldown(step, T0);
    mins.push((Date.parse(c.until) - T0) / 60_000);
    step = c.step;
  }
  assert.deepEqual(mins, [1, 2, 4, 8, 15, 30, 30, 30]);
});

test('isLimited: a refusal is too_many_requests or HTTP 429, nothing else', () => {
  assert.equal(isLimited('no result: {"error":"too_many_requests"}'), true);
  assert.equal(isLimited('page HTTP 429'), true);
  assert.equal(isLimited('websocket timeout'), false);
  assert.equal(isLimited('page has no tracking payload'), false);
  assert.equal(isLimited(''), false);
});

test('gapMs: 3 to 6 s between parcels (about 5 s, jittered)', () => {
  assert.equal(gapMs(0), 3000);
  assert.equal(gapMs(0.5), 4500);
  assert.ok(gapMs(0.9999) < 6000);
});

test('BATCH: a minute run stays small (under the edge time limit at ~9 s per parcel)', () => {
  assert.ok(BATCH >= 3 && BATCH <= 8);
});

test('isDue: never read, or read more than 4 h ago, and not tried in the last 10 min', () => {
  assert.equal(isDue({ jnt_ok_at: null, jnt_try_at: null }, T0), true);
  assert.equal(isDue({ jnt_ok_at: ago(241), jnt_try_at: ago(241) }, T0), true);
  assert.equal(isDue({ jnt_ok_at: ago(239), jnt_try_at: ago(239) }, T0), false);
  // a parcel whose read failed is retried 10 min later, not every minute
  assert.equal(isDue({ jnt_ok_at: null, jnt_try_at: ago(5) }, T0), false);
  assert.equal(isDue({ jnt_ok_at: null, jnt_try_at: ago(11) }, T0), true);
  assert.equal(isDue({ jnt_ok_at: ago(300), jnt_try_at: ago(3) }, T0), false);
});

// ---- classification + order patches (fake trackings / DPs) ----
const E = (iso: string, s: string, l = 'Drop Point JHR999 - KOTA UJIAN') => ({ ts: Date.parse(iso) / 1000, s, l });
const evs = (...a: ReturnType<typeof E>[]) => a.sort((x, y) => y.ts - x.ts); // newest first, like fetchEvents

test('classify: Delivered -> success on the KL date, with who received it', () => {
  const v: any = classify(evs(E('2026-12-07T09:21:00Z', 'Delivered - Penerima Sendiri'), E('2026-12-07T04:15:00Z', 'On Delivery'),
    E('2026-12-05T05:36:00Z', 'Picked Up', 'Drop Point ECP UJIAN - KUALA M')));
  assert.equal(v.kind, 'success');
  assert.equal(v.date, '2026-12-07');
  assert.equal(v.who, 'Penerima Sendiri');
});

test('classify: a delivery at 07:30 MYT is dated that KL day, not the UTC day before', () => {
  const v: any = classify(evs(E('2026-12-06T23:30:00Z', 'Delivered - Penerima Sendiri')));
  assert.equal(v.date, '2026-12-07');
});

test('classify: a base64 recipient is decoded', () => {
  const v: any = classify(evs(E('2026-12-07T09:21:00Z', 'Delivered - UGVuZ2F3YWwgS2VzZWxhbWF0YW4=')));
  assert.equal(v.who, 'Pengawal Keselamatan');
});

// Owner 07/12: Success = "Successful Delivery" in BOTH seo (Dashboard Total Collection) and seos (Parcel Status).
test('successPatch: COD gets seo + seos Successful Delivery, date_payment = delivery date, remit manual', () => {
  assert.deepEqual(successPatch({ type_payment: 'COD', date_payment: null, nota_staff: 'x' }, '2026-12-07', 'Penerima Sendiri'),
    { delivery_status: 'Success', seo: 'Successful Delivery', seos: 'Successful Delivery', date_payment: '2026-12-07', cod_remit_manual: true });
});

test('successPatch: CASH and an already-collected COD keep their date_payment', () => {
  assert.equal('date_payment' in successPatch({ type_payment: 'CASH', date_payment: null }, '2026-12-07', ''), false);
  assert.equal('date_payment' in successPatch({ type_payment: 'COD', date_payment: '2026-12-01' }, '2026-12-07', ''), false);
  assert.equal(successPatch({ type_payment: 'CASH', kurier: 'JNT COD', date_payment: null }, '2026-12-07', '').date_payment, '2026-12-07');
});

// Susu Ajwa 07/12 #11: not received by the customer (neighbour, guard) -> a note the marketer reads; still Success.
test('successPatch: a parcel not received by the customer gets a DLV note in nota_staff', () => {
  const p = successPatch({ type_payment: 'COD', date_payment: null, nota_staff: 'nota lama' }, '2026-12-07', 'Jiran');
  assert.equal(p.nota_staff, 'nota lama | DLV 07/12: diterima Jiran');
  assert.equal(p.delivery_status, 'Success');
  assert.equal('nota_staff' in successPatch({ type_payment: 'COD', nota_staff: 'n' }, '2026-12-07', 'penerima sendiri'), false);
  assert.ok(!PROBLEM_RE.test(p.seos));
});

// Susu Ajwa 07/12 #1: a Return keeps being read until J&T's final event. "Returned" = back at the sender (final);
// a Delivered without "Returned" is NOT changed automatically (never seen in 6 J&T returns) — flagged to the owner.
test('returnWatch: Returned is final; still travelling back is not', () => {
  const back = [E('2026-12-03T02:05:00Z', 'Return Confirm - Receiver refuses to pay COD'), E('2026-12-05T09:07:00Z', 'Departure'),
    E('2026-12-06T06:30:00Z', 'On Delivery', 'Drop Point KDH999 - ASAL')];
  assert.deepEqual(returnWatch(evs(...back)), { final: null });
  assert.equal(returnWatch(evs(...back, E('2026-12-06T07:39:00Z', 'Returned - UGVuZXJpbWEgU2VuZGlyaQ==', 'Drop Point KDH999 - ASAL'))).final, 'Returned');
});

test('returnWatch: a Delivered after Return Confirm (no Returned) is flagged with where and when', () => {
  const w = returnWatch(evs(E('2026-12-03T02:05:00Z', 'Return Confirm - Receiver refuses to pay COD'),
    E('2026-12-04T05:00:00Z', 'Delivered - Penerima Sendiri', 'Drop Point JHR999 - KOTA UJIAN')));
  assert.equal(w.final, 'Delivered');
  assert.equal(w.note, 'Delivered - Penerima Sendiri @ DP JHR999 (04/12)');
});

test('lastEvAt: the newest event time, or null with no events', () => {
  assert.equal(lastEvAt(evs(E('2026-12-05T05:36:00Z', 'Picked Up'), E('2026-12-07T04:15:00Z', 'On Delivery'))), '2026-12-07T04:15:00.000Z');
  assert.equal(lastEvAt([]), null);
});
