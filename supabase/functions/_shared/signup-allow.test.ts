import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowSignup, revokeSignup, planGivesAccess } from './signup-allow.ts';

function fakeAdmin(error: { message: string } | null = null) {
  const calls: Array<{ table: string; op: string; arg: unknown }> = [];
  const admin = {
    from(table: string) {
      return {
        upsert(row: unknown) { calls.push({ table, op: 'upsert', arg: row }); return Promise.resolve({ error }); },
        delete() { return { eq(col: string, val: unknown) { calls.push({ table, op: 'delete', arg: { [col]: val } }); return Promise.resolve({ error }); } }; },
      };
    },
  };
  return { admin, calls };
}

test('allowSignup records the email, trimmed and lower-cased, for the new-user trigger', async () => {
  const { admin, calls } = fakeAdmin();
  await allowSignup(admin, '  Ali@Kedai.COM ');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].table, 'signup_allow');
  assert.equal(calls[0].op, 'upsert');
  assert.equal((calls[0].arg as { email: string }).email, 'ali@kedai.com');
});

test('allowSignup fails loudly when the record cannot be written', async () => {
  const { admin } = fakeAdmin({ message: 'boom' });
  await assert.rejects(() => allowSignup(admin, 'a@b.com'), /signup_allow_failed: boom/);
});

test('revokeSignup removes the same email and never throws', async () => {
  const { admin, calls } = fakeAdmin({ message: 'boom' });
  await revokeSignup(admin, ' A@B.com');
  assert.deepEqual(calls[0], { table: 'signup_allow', op: 'delete', arg: { email: 'a@b.com' } });
});

// Owner 31/12/2026: no trial. Nobody, not even an admin, creates an account on a plan that was never paid.
test('trial and unpaid are not plans an account can be given access on', () => {
  assert.equal(planGivesAccess('growth'), true);
  assert.equal(planGivesAccess('byoc'), true);
  assert.equal(planGivesAccess('trial'), false);
  assert.equal(planGivesAccess('Unpaid'), false);
  assert.equal(planGivesAccess(''), false);
});
