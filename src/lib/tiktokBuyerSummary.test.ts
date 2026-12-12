// Customer TikTok: how many orders arrived with full vs masked buyer data (owner request via peer 12/12).
// Fake order ids only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeBuyerData, fulfillmentLabel } from './tiktokBuyerSummary.ts';

const o = (buyer_data_status: string | null, shipping_type: string | null, fulfillment_type: string | null) =>
  ({ buyer_data_status, shipping_type, fulfillment_type });

test('counts each status; % full excludes pending (TikTok sends no address yet)', () => {
  const s = summarizeBuyerData([
    o('full', 'SELLER', 'FULFILLMENT_BY_SELLER'), o('masked', 'TIKTOK', 'FULFILLMENT_BY_SELLER'),
    o('masked', 'TIKTOK', 'FULFILLMENT_BY_TIKTOK'), o('partial', 'TIKTOK', 'FULFILLMENT_BY_SELLER'),
    o('pending', null, null), o(null, null, null),
  ]);
  assert.deepEqual([s.full, s.partial, s.masked, s.pending, s.total], [1, 1, 2, 2, 6]);
  assert.equal(s.pctFull, 25); // 1 of 4 evaluated
});

test('breakdown by shipping type and fulfilment type (FBS / FBT)', () => {
  const s = summarizeBuyerData([
    o('full', 'SELLER', 'FULFILLMENT_BY_SELLER'), o('masked', 'TIKTOK', 'FULFILLMENT_BY_SELLER'),
    o('masked', 'TIKTOK', 'FULFILLMENT_BY_TIKTOK'),
  ]);
  assert.deepEqual(s.byShipping.TIKTOK, { full: 0, partial: 0, masked: 2, pending: 0 });
  assert.deepEqual(s.byShipping.SELLER, { full: 1, partial: 0, masked: 0, pending: 0 });
  assert.deepEqual(s.byFulfillment.FBS, { full: 1, partial: 0, masked: 1, pending: 0 });
  assert.deepEqual(s.byFulfillment.FBT, { full: 0, partial: 0, masked: 1, pending: 0 });
});

test('empty list: zeros and no percentage', () => {
  const s = summarizeBuyerData([]);
  assert.equal(s.total, 0);
  assert.equal(s.pctFull, null);
  assert.deepEqual(s.byShipping, {});
});

test('fulfillmentLabel', () => {
  assert.equal(fulfillmentLabel('FULFILLMENT_BY_SELLER'), 'FBS');
  assert.equal(fulfillmentLabel('FULFILLMENT_BY_TIKTOK'), 'FBT');
  assert.equal(fulfillmentLabel(null), '—');
  assert.equal(fulfillmentLabel('FULFILLMENT_BY_DILAYANI'), 'FULFILLMENT_BY_DILAYANI');
});
