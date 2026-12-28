// Run: node --test src/lib/salaryBundle.test.ts  (fake data only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyBundleAgg, addBundleOrder, bundleCommission, bundleNettCommission, returnPostageRateFor } from './salaryBundle.ts';

// One Ajwa order: RM150, postage RM10, HQ pays the owner 35%, the team gets 30% -> owner margin 5%.
const order = (over: Partial<Parameters<typeof addBundleOrder>[1]> = {}) =>
  ({ sale: 150, postage: 10, collected: false, codReturn: false, ownerMarginPct: 5, ...over });
const HALF = 0.5; // akhirulnaim's team: a returned COD is charged half its postage

test('a collected order: 30% x collection - its postage; the owner keeps 5% + the postage', () => {
  const a = emptyBundleAgg();
  addBundleOrder(a, order({ collected: true }), HALF);
  assert.equal(bundleCommission(a, 30), 35);            // 45 - 10
  assert.equal(a.tax, 17.5);                             // 7.50 + 10
  assert.equal(bundleCommission(a, 30) + a.tax, 52.5);   // = 35% x 150, what HQ pays
  assert.deepEqual([a.coll, a.cnt, a.post, a.postReturn, a.cntReturn], [150, 1, 10, 0, 0]);
});

// Owner 2026-12-28: "return sepatutnya cas ... only cas half of postage" — a returned COD earns
// nothing, but half its postage is still charged: off the team's commission and into the owner's
// income. No 5%: the sale never happened.
test('a returned COD: no sale, but half its postage comes off the team and goes to the owner', () => {
  const a = emptyBundleAgg();
  addBundleOrder(a, order({ collected: true }), HALF);
  addBundleOrder(a, order({ codReturn: true }), HALF);
  assert.deepEqual([a.coll, a.ret, a.post, a.postReturn, a.cntReturn], [150, 150, 10, 5, 1]);
  assert.equal(bundleCommission(a, 30), 30);             // 45 - 10 - 5
  assert.equal(a.tax, 22.5);                             // 17.50 + 5
  assert.equal(bundleCommission(a, 30) + a.tax, 52.5);   // HQ still pays 35% x 150; the RM5 only moves
});

test('only returns: the team is charged half the postage even with no collection', () => {
  const a = emptyBundleAgg();
  addBundleOrder(a, order({ codReturn: true, postage: 15 }), HALF);
  assert.equal(bundleCommission(a, 30), -7.5);
  assert.equal(a.tax, 7.5);
});

test('an order still on the way: counted in sales only, nothing charged yet', () => {
  const a = emptyBundleAgg();
  addBundleOrder(a, order(), HALF);
  assert.deepEqual([a.sales, a.coll, a.post, a.postReturn, a.tax], [150, 0, 0, 0, 0]);
  assert.equal(bundleCommission(a, 30), 0);
});

test('a returned Cash order was paid, so it stays a collected sale at full postage', () => {
  const a = emptyBundleAgg();
  addBundleOrder(a, order({ collected: true, codReturn: false }), HALF);
  assert.deepEqual([a.coll, a.post, a.postReturn], [150, 10, 0]);
});

// "Commission Nett Sales" / "NETT TAX Combine": every order not returned counts as a sale, and
// the returned COD charge applies there too. `add` = open Pospada bookings.
test('nett: 30% x (sales - return) - postage of the sales - half the postage of the returns', () => {
  const a = emptyBundleAgg();
  addBundleOrder(a, order({ collected: true }), HALF);
  addBundleOrder(a, order(), HALF);                    // still shipping
  addBundleOrder(a, order({ codReturn: true }), HALF);
  assert.equal(a.postAll, 25);                   // 10 + 10 + 5 (return)
  assert.equal(bundleNettCommission(a, 30), 65); // 30% x 300 - 25
  assert.equal(a.taxAll, 40);                    // (7.5 + 10) x 2 + 5
  assert.equal(bundleNettCommission(a, 30, { sales: 150, post: 10 }), 100); // + one booking: 45 - 10
});

// The charge is a per-tenant rule (owner 2026-12-28: "for aqilzace1234 only"): at rate 0 a returned
// COD is simply left out, as before.
test('a tenant without the rule: a returned COD charges nothing', () => {
  const a = emptyBundleAgg();
  addBundleOrder(a, order({ collected: true }), 0);
  addBundleOrder(a, order({ codReturn: true }), 0);
  assert.deepEqual([a.coll, a.ret, a.post, a.postReturn, a.cntReturn, a.postAll], [150, 150, 10, 0, 0, 10]);
  assert.equal(bundleCommission(a, 30), 35);
  assert.equal(a.tax, 17.5);
  assert.equal(a.taxAll, 17.5);
});

// Owner 2026-12-28: "untuk December dan ke depan" — months already paid must not change.
test('returnPostageRateFor: the charge starts on the rule\'s first order date', () => {
  const rule = { rate: 0.5, from: '2026-12-01' };
  assert.equal(returnPostageRateFor(rule, '2026-11-30'), 0);
  assert.equal(returnPostageRateFor(rule, '2026-12-01'), 0.5);
  assert.equal(returnPostageRateFor(rule, '2027-01-15'), 0.5);
  assert.equal(returnPostageRateFor(rule, '2026-12-01T08:00:00+08:00'), 0.5); // a timestamp: its date part
  assert.equal(returnPostageRateFor(rule, null), 0);        // no order date: never charged
  assert.equal(returnPostageRateFor(undefined, '2026-12-05'), 0); // a tenant without the rule
});
