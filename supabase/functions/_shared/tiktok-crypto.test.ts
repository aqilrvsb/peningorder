// TikTok buyer PII encryption (AES-256-GCM). Fake data + a throwaway random key only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encryptPii, decryptPii } from './tiktok-crypto.ts';

const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
const pii = { name: 'Ali Test', phone: '60120000000', full_address: 'No 1 Jalan Ujian', postal_code: '50000' };

test('round-trips PII for the same order id', async () => {
  const enc = await encryptPii(pii, key, 'ORDER-1');
  assert.ok(enc.ciphertext && enc.iv);
  assert.ok(!enc.ciphertext.includes('Ali'));
  assert.deepEqual(await decryptPii(enc.ciphertext, enc.iv, key, 'ORDER-1'), pii);
});

test('a fresh IV every time, so equal PII gives different ciphertext', async () => {
  const a = await encryptPii(pii, key, 'ORDER-1');
  const b = await encryptPii(pii, key, 'ORDER-1');
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ciphertext, b.ciphertext);
});

test('ciphertext is bound to its order id (cannot be moved to another order)', async () => {
  const enc = await encryptPii(pii, key, 'ORDER-1');
  await assert.rejects(decryptPii(enc.ciphertext, enc.iv, key, 'ORDER-2'));
});

test('a wrong key fails instead of returning garbage', async () => {
  const enc = await encryptPii(pii, key, 'ORDER-1');
  const other = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
  await assert.rejects(decryptPii(enc.ciphertext, enc.iv, other, 'ORDER-1'));
});

test('rejects a key that is not 32 bytes', async () => {
  await assert.rejects(encryptPii(pii, Buffer.from('short').toString('base64'), 'ORDER-1'), /32-byte/);
});
