import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bzUrl } from './bizapp.ts';

// Bizapp renamed its web API file on 23/12/2026; the old apigeneratorweb.php now answers 403 "Access denied.".
test('bzUrl points at the current Bizapp API file', () => {
  const u = bzUrl('TRACK_LOGIN');
  assert.match(u, /^https:\/\/web\.bizapp\.my\/jomtrack_web\/www\/jomtrack\/examples\/inline-pages\/apigeneratorweb0_000_182SECURE3\.php\?api_name=TRACK_LOGIN&TX=0\.\d+$/);
});

test('bzUrl uses another file name when one is given (Bizapp renames it)', () => {
  assert.match(bzUrl('TRACK_LOGIN', 'apigeneratorwebNEXT.php'), /\/inline-pages\/apigeneratorwebNEXT\.php\?api_name=TRACK_LOGIN&TX=/);
});

test('bzUrl ignores a file name that is not a plain .php file name', () => {
  for (const bad of ['', '../x.php', 'https://evil.example/x.php', 'a b.php', 'x.txt']) {
    assert.match(bzUrl('TRACK_LOGIN', bad), /\/inline-pages\/apigeneratorweb0_000_182SECURE3\.php\?/);
  }
});

// Since 23/12/2026 the Bizapp page gives every visitor a session cookie and a security token in its <head>,
// and its own calls send both. The robot now does the same (fake values below).
import { csrfFrom, cookieFrom, bzHeaders, loginFailWhy } from './bizapp.ts';

test('csrfFrom reads the token from the page head', () => {
  const html = '<html>\n <head>\n <meta charset="utf-8">\n <meta name="csrf-token" content="' + 'ab12'.repeat(16) + '">\n <meta name="viewport" content="x">';
  assert.equal(csrfFrom(html), 'ab12'.repeat(16));
  assert.equal(csrfFrom("<meta content='tok_1' name='csrf-token'>"), 'tok_1');
  assert.equal(csrfFrom('<html><head><title>x</title>'), '');
});

test('cookieFrom keeps only name=value of each cookie, the newest value winning', () => {
  assert.equal(cookieFrom(['PHPSESSID=aaa111; path=/; samesite=Lax; secure; HttpOnly']), 'PHPSESSID=aaa111');
  assert.equal(cookieFrom(['PHPSESSID=old; path=/', 'lang=bm; path=/', 'PHPSESSID=new; path=/']), 'PHPSESSID=new; lang=bm');
  assert.equal(cookieFrom([]), '');
  assert.equal(cookieFrom(['garbage', '=x; path=/']), '');
});

test('bzHeaders sends what the Bizapp page sends: form post, session cookie, token, same-site origin', () => {
  const h = bzHeaders({ cookie: 'PHPSESSID=aaa111', csrf: 'tok_1' });
  assert.equal(h['content-type'], 'application/x-www-form-urlencoded; charset=UTF-8');
  assert.equal(h['x-requested-with'], 'XMLHttpRequest');
  assert.equal(h['cookie'], 'PHPSESSID=aaa111');
  assert.equal(h['x-csrf-token'], 'tok_1');
  assert.equal(h['origin'], 'https://web.bizapp.my');
  assert.match(h['referer'], /^https:\/\/web\.bizapp\.my\/jomtrack_web\/www\/jomtrack\/examples\/inline-pages\/indexJOMTRACK\.php/);
  assert.match(h['user-agent'], /Mozilla\/5\.0/);
});

test('bzHeaders leaves out the cookie and token when there is no session', () => {
  const h = bzHeaders({ cookie: '', csrf: '' });
  assert.equal('cookie' in h, false);
  assert.equal('x-csrf-token' in h, false);
});

test('loginFailWhy describes a refused login without repeating any value from the reply', () => {
  assert.equal(loginFailWhy(200, ''), 'HTTP 200, respons kosong');
  assert.equal(loginFailWhy(200, '[{"STATUS":"0","MYTOKEN":"secretsecretsecret","NAMA":"x"}]'), 'HTTP 200, STATUS=0, medan: STATUS,MYTOKEN,NAMA');
  assert.equal(loginFailWhy(200, '{"error":"abc"}'), 'HTTP 200, STATUS=tiada, medan: error');
  const w = loginFailWhy(200, '<html>Access token secretsecretsecret</html>');
  assert.equal(w, 'HTTP 200, bukan JSON (44 aksara)');
  assert.doesNotMatch(w, /secret/);
});

// Bizapp gives a NEW session cookie in its reply to the login; calls that keep the old one get empty replies.
import { mergeCookie } from './bizapp.ts';

test('mergeCookie replaces a cookie the server re-issued and keeps the others', () => {
  assert.equal(mergeCookie('PHPSESSID=before; lang=bm', ['PHPSESSID=after; path=/; samesite=Lax; secure; HttpOnly']), 'PHPSESSID=after; lang=bm');
  assert.equal(mergeCookie('PHPSESSID=before', []), 'PHPSESSID=before');
  assert.equal(mergeCookie('', ['PHPSESSID=first; path=/']), 'PHPSESSID=first');
  assert.equal(mergeCookie('PHPSESSID=before', ['other=1; path=/']), 'PHPSESSID=before; other=1');
});
