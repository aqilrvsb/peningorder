// Which packages the Billing page offers. A client the owner pinned to one plan
// (app_settings plan_lock, owner 31/12/2026) sees only that plan: renew it or stop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visiblePlans } from './billingPlans.ts';

const ORDER = ['starter', 'growth', 'scale', 'byoc'] as const;
const plans = {
  growth: { price: 100 },
  byoc: { price: 300, active: true },
  scale: { price: 500, active: false },
};

test('a client who is not pinned sees every plan on sale', () => {
  assert.deepEqual(visiblePlans(ORDER, plans, 'growth', null), ['growth', 'byoc']);
});

test('a switched-off plan still shows for the client who is on it', () => {
  assert.deepEqual(visiblePlans(ORDER, plans, 'scale', null), ['growth', 'scale', 'byoc']);
});

test('a client pinned to byoc sees only byoc', () => {
  assert.deepEqual(visiblePlans(ORDER, plans, 'byoc', 'byoc'), ['byoc']);
});

test('a pinned client sees their plan even if it is switched off or they sit on another plan', () => {
  const off = { ...plans, byoc: { price: 300, active: false } };
  assert.deepEqual(visiblePlans(ORDER, off, 'growth', 'byoc'), ['byoc']);
});

test('a lock naming a plan that does not exist falls back to the normal list', () => {
  assert.deepEqual(visiblePlans(ORDER, plans, 'growth', 'ghost'), ['growth', 'byoc']);
});
