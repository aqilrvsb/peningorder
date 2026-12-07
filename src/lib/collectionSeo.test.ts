// Run: node --test src/lib/collectionSeo.test.ts  (fake data only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editSeo, dashboardCollected } from './collectionSeo.ts';

// Susu Ajwa 07/12: ON-00003231 edited COD -> CASH kept seo NULL, so Dashboard Total Collection missed it.
// The edit form follows the key-in rule: CASH / Pickup = paid = "Successful Delivery".
test('editSeo: CASH and Pickup are collected at once', () => {
  assert.equal(editSeo('CASH', 'Shipped'), 'Successful Delivery');
  assert.equal(editSeo('Pickup', 'Pending'), 'Successful Delivery');
});

test('editSeo: an undelivered COD is not collected (an edited CASH -> COD loses it)', () => {
  assert.equal(editSeo('COD', 'Shipped'), null);
  assert.equal(editSeo('COD', 'Pending'), null);
});

test('editSeo: a delivered COD keeps whatever seo it has (undefined = leave the column alone)', () => {
  assert.equal(editSeo('COD', 'Success'), undefined);
});

// Susu Ajwa 07/12: a Rejected order (ON-00000428, CASH) still carried seo and counted as collected.
test('dashboardCollected: Successful Delivery, unless the order is Rejected or Cancelled', () => {
  assert.equal(dashboardCollected({ seo: 'Successful Delivery', delivery_status: 'Success' }), true);
  assert.equal(dashboardCollected({ seo: 'Successful Delivery', delivery_status: 'Shipped' }), true, 'CASH in transit = paid');
  assert.equal(dashboardCollected({ seo: 'Successful Delivery', delivery_status: 'Rejected' }), false);
  assert.equal(dashboardCollected({ seo: 'Successful Delivery', delivery_status: 'Cancelled' }), false);
  assert.equal(dashboardCollected({ seo: null, delivery_status: 'Success' }), false);
});
