// J&T Malaysia Open Platform signing (official doc "API简介"): form POST with headers apiAccount /
// digest / timestamp; digest = base64(md5 BYTES of (bizContent JSON + privateKey)). Business
// "password" = the signing-tool cipher = UPPER(md5(plain + "jadada369t3")). Fake values only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { md5Bytes, jntDigest, jntPasswordVariants, jntTraceBody } from './jnt.ts';

const nodeMd5 = (s: string) => createHash('md5').update(s, 'utf8').digest();

test('md5Bytes matches node crypto (ascii, empty, unicode, long)', () => {
  for (const s of ['', 'abc', '{"customerCode":"ITTEST0001"}', 'Kuala Lumpur — 吉隆坡 ✅', 'x'.repeat(1000)]) {
    assert.deepEqual(Buffer.from(md5Bytes(s)), nodeMd5(s), s.slice(0, 20));
  }
});

test('digest = base64 of the raw md5 bytes of json + privateKey (not of the hex string)', () => {
  const json = '{"customerCode":"TEST01","billCode":"630000000001"}';
  const key = 'fakeprivatekey123';
  assert.equal(jntDigest(json, key), nodeMd5(json + key).toString('base64'));
  assert.equal(jntDigest(json, key).length, 24); // 16 bytes -> 24 base64 chars
});

test('password variants: a 32-hex cipher is used as-is (upper), else salted then plain md5', () => {
  assert.deepEqual(jntPasswordVariants('9c75439fb1fd01eb01861670dd1b949c'), [
    { variant: 'as_is', value: '9C75439FB1FD01EB01861670DD1B949C' },
  ]);
  const plain = 'Fake1234';
  assert.deepEqual(jntPasswordVariants(plain), [
    { variant: 'salted', value: nodeMd5(plain + 'jadada369t3').toString('hex').toUpperCase() },
    { variant: 'plain_md5', value: nodeMd5(plain).toString('hex').toUpperCase() },
  ]);
  assert.deepEqual(jntPasswordVariants(''), []);
});

test('trace body is a form with bizContent; digest signs exactly that JSON', () => {
  const { body, bizJson } = jntTraceBody({ customerCode: 'TEST01', password: 'ABC', billCode: '630000000001' });
  assert.equal(bizJson, '{"customerCode":"TEST01","password":"ABC","billCode":"630000000001"}');
  assert.equal(new URLSearchParams(body).get('bizContent'), bizJson);
});
