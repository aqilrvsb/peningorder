// Run: node --test supabase/functions/jnt-track-sync/
// Owner 07/12: 100% tracking.my; when it refuses (too many requests) try again a minute later.
// Susu Ajwa's design: small batches every minute, ~5 s jittered gap, backoff 1→2→4→8→15→30 min on a refusal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextCooldown, isLimited, gapMs, isDue, BATCH } from './logic.ts';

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
