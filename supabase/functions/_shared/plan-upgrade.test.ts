// Mid-term upgrade to a dearer plan (owner 19/12/2026): pay only the price difference,
// switch plan now, keep the current expiry. Normal purchases still add days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upgradeQuote, expiryAfterPayment, upgradeMessage, lockedPlan, planAllowed } from './plan-upgrade.ts';

const DAY = 864e5;
const now = new Date('2026-12-19T04:00:00Z');
const in20 = new Date(now.getTime() + 20 * DAY).toISOString();
const ago1 = new Date(now.getTime() - 1 * DAY).toISOString();

test('active Growth RM100 -> Custom RM300 costs the RM200 difference', () => {
  assert.deepEqual(
    upgradeQuote({ currentPlan: 'growth', currentPrice: 100, expiresAt: in20, targetPlan: 'byoc', targetPrice: 300, now }),
    { ok: true, amount: 200, expiresAt: in20 },
  );
});

test('expired plan cannot upgrade (must buy the full plan)', () => {
  assert.deepEqual(
    upgradeQuote({ currentPlan: 'growth', currentPrice: 100, expiresAt: ago1, targetPlan: 'byoc', targetPrice: 300, now }),
    { ok: false, reason: 'expired' },
  );
  assert.deepEqual(
    upgradeQuote({ currentPlan: 'growth', currentPrice: 100, expiresAt: null, targetPlan: 'byoc', targetPrice: 300, now }),
    { ok: false, reason: 'expired' },
  );
});

test('same plan, cheaper plan and trial are refused', () => {
  const base = { currentPrice: 100, expiresAt: in20, now };
  assert.deepEqual(upgradeQuote({ ...base, currentPlan: 'byoc', targetPlan: 'byoc', targetPrice: 300 }), { ok: false, reason: 'same_plan' });
  assert.deepEqual(upgradeQuote({ ...base, currentPlan: 'byoc', currentPrice: 300, targetPlan: 'growth', targetPrice: 100 }), { ok: false, reason: 'not_higher' });
  assert.deepEqual(upgradeQuote({ ...base, currentPlan: 'growth', currentPrice: 300, targetPlan: 'byoc', targetPrice: 300 }), { ok: false, reason: 'not_higher' });
  assert.deepEqual(upgradeQuote({ ...base, currentPlan: 'trial', currentPrice: 0, targetPlan: 'byoc', targetPrice: 300 }), { ok: false, reason: 'no_paid_plan' });
});

test('upgrade payment keeps the expiry; normal payment stacks days', () => {
  assert.equal(expiryAfterPayment({ current: in20, days: 30, upgrade: true, now }).toISOString(), in20);
  assert.equal(
    expiryAfterPayment({ current: in20, days: 30, upgrade: false, now }).toISOString(),
    new Date(new Date(in20).getTime() + 30 * DAY).toISOString(),
  );
  // expired (or none): normal payment counts from now
  assert.equal(
    expiryAfterPayment({ current: ago1, days: 30, upgrade: false, now }).toISOString(),
    new Date(now.getTime() + 30 * DAY).toISOString(),
  );
  assert.equal(
    expiryAfterPayment({ current: null, days: 30, upgrade: false, now }).toISOString(),
    new Date(now.getTime() + 30 * DAY).toISOString(),
  );
});

test('upgrade WhatsApp says the plan changed, keeps the date, and points Custom to Courier Settings', () => {
  const m = upgradeMessage({ name: 'Ali', planLabel: 'Guna Akaun Kurier Sendiri', plan: 'byoc', expires: '15/01/2027', loginUrl: 'https://example.test/login' });
  assert.match(m, /Dinaik Taraf/);
  assert.match(m, /Salam Ali/);
  assert.match(m, /Plan     : Guna Akaun Kurier Sendiri/);
  assert.match(m, /Sah hingga: 15\/01\/2027/);
  assert.match(m, /Courier Settings/);
  assert.doesNotMatch(upgradeMessage({ name: '', planLabel: 'Scale', plan: 'scale', expires: '1/1/2027', loginUrl: 'x' }), /Courier Settings/);
  assert.match(upgradeMessage({ name: '', planLabel: 'Scale', plan: 'scale', expires: '1/1/2027', loginUrl: 'x' }), /Salam pelanggan/);
});

// Plan lock (owner 31/12/2026): a client the owner has pinned to one plan (app_settings
// plan_lock = { "<owner user id>": "<plan>" }) can only renew that plan. Everyone else is free.
test('a client pinned to byoc can renew byoc but cannot buy growth', () => {
  const locks = { 'user-lav': 'byoc' };
  assert.equal(lockedPlan(locks, 'user-lav'), 'byoc');
  assert.equal(planAllowed(lockedPlan(locks, 'user-lav'), 'byoc'), true);
  assert.equal(planAllowed(lockedPlan(locks, 'user-lav'), 'growth'), false);
});

test('a client who is not pinned can buy any plan', () => {
  const locks = { 'user-lav': 'byoc' };
  assert.equal(lockedPlan(locks, 'user-other'), null);
  assert.equal(planAllowed(lockedPlan(locks, 'user-other'), 'growth'), true);
  assert.equal(planAllowed(lockedPlan(locks, 'user-other'), 'byoc'), true);
});

test('a missing or malformed plan_lock setting pins nobody', () => {
  for (const bad of [null, undefined, 'byoc', 42, [], { 'user-lav': 7 }, { 'user-lav': '' }]) {
    assert.equal(lockedPlan(bad, 'user-lav'), null);
  }
});
