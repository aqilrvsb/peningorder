import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFrozen } from './planGate.ts';

const now = new Date('2026-12-31T12:00:00+08:00');
const future = '2027-01-12T10:11:00+08:00';
const past = '2026-12-01T00:00:00+08:00';

test('a paid plan that has not expired is let in', () => {
  assert.equal(isFrozen({ plan: 'growth', isActive: true, planExpiresAt: future }, now), false);
  assert.equal(isFrozen({ plan: 'byoc', isActive: true, planExpiresAt: future }, now), false);
});

test('an expired or switched-off client is frozen', () => {
  assert.equal(isFrozen({ plan: 'growth', isActive: true, planExpiresAt: past }, now), true);
  assert.equal(isFrozen({ plan: 'growth', isActive: false, planExpiresAt: future }, now), true);
});

// Owner 31/12/2026: there is no trial. An account that has never paid is not let in,
// even when its expiry date is still in the future (the old 14 free days).
test('a trial or unpaid account is frozen even with days left', () => {
  assert.equal(isFrozen({ plan: 'trial', isActive: true, planExpiresAt: future }, now), true);
  assert.equal(isFrozen({ plan: 'unpaid', isActive: true, planExpiresAt: future }, now), true);
  assert.equal(isFrozen({ plan: ' Trial ', isActive: true, planExpiresAt: future }, now), true);
});

test('an account with no plan at all is frozen; a paid plan with no expiry date is not', () => {
  assert.equal(isFrozen({ plan: null, isActive: true, planExpiresAt: future }, now), true);
  assert.equal(isFrozen({ plan: 'growth', isActive: true, planExpiresAt: null }, now), false);
});
