// J&T Express Malaysia — Open Platform (ylopenapi), NOT the old blibli API Olive Jardin uses
// (that one has no cancel / tracking / webhook). Source: J&T's own API docs ("API简介", 轨迹查询),
// mirrored in github laraditz/courier-jt-express docs/j&t-api.
//
// Every call: POST application/x-www-form-urlencoded, one field `bizContent` = the business JSON.
// Headers: apiAccount, digest, timestamp (ms). digest = base64(md5 BYTES of (bizContent + privateKey)).
// The business JSON carries customerCode + password, where password is the cipher from J&T's
// signing tool = UPPER(md5(plain + "jadada369t3")). Pure TS md5 so this runs in Deno and node tests.

export const JNT_BASE = {
  production: 'https://ylopenapi.jtexpress.my/webopenplatformapi/api',
  sandbox: 'https://demoopenapi.jtexpress.my/webopenplatformapi/api',
} as const;

const S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

/** RFC 1321 MD5 of the UTF-8 bytes of `input`. */
export function md5Bytes(input: string | Uint8Array): Uint8Array {
  const msg = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const len = msg.length;
  const total = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(msg);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  const bitLen = len * 8;
  dv.setUint32(total - 8, bitLen >>> 0, true);
  dv.setUint32(total - 4, Math.floor(bitLen / 2 ** 32) >>> 0, true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Uint32Array(16);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number, g: number;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + M[g]) >>> 0;
      A = D; D = C; C = B;
      B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true); ov.setUint32(4, b0, true); ov.setUint32(8, c0, true); ov.setUint32(12, d0, true);
  return out;
}

const toBase64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const toHexUpper = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();

/** Header `digest`: base64 of the raw md5 bytes of (bizContent JSON + privateKey). */
export function jntDigest(bizJson: string, privateKey: string): string {
  return toBase64(md5Bytes(bizJson + privateKey));
}

export const JNT_PASSWORD_SALT = 'jadada369t3';

/**
 * Candidate business passwords for what the client typed. A 32-hex value is already the signing-tool
 * cipher → as-is. Otherwise the doc's UPPER(md5(plain + salt)) first, then UPPER(md5(plain)) (what
 * some libraries send) — the connection test reports which one J&T accepts.
 */
export function jntPasswordVariants(stored: string | null | undefined): { variant: 'as_is' | 'salted' | 'plain_md5'; value: string }[] {
  const p = String(stored ?? '').trim();
  if (!p) return [];
  if (/^[0-9a-f]{32}$/i.test(p)) return [{ variant: 'as_is', value: p.toUpperCase() }];
  return [
    { variant: 'salted', value: toHexUpper(md5Bytes(p + JNT_PASSWORD_SALT)) },
    { variant: 'plain_md5', value: toHexUpper(md5Bytes(p)) },
  ];
}

/** Form body for logistics/trace. Key order is fixed; the digest signs exactly bizJson. */
export function jntTraceBody(o: { customerCode: string; password: string; billCode: string }): { bizJson: string; body: string } {
  const bizJson = JSON.stringify({ customerCode: o.customerCode, password: o.password, billCode: o.billCode });
  return { bizJson, body: new URLSearchParams({ bizContent: bizJson }).toString() };
}

export type JntResult = { http: number; code: string | null; msg: string; data: unknown };

/** POST one Open Platform call. Never logs credentials. */
export async function jntPost(
  base: string, path: string, creds: { apiAccount: string; privateKey: string }, bizJson: string,
  fetchFn: typeof fetch = fetch,
): Promise<JntResult> {
  const res = await fetchFn(`${base}/${path.replace(/^\//, '')}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      apiAccount: creds.apiAccount,
      digest: jntDigest(bizJson, creds.privateKey),
      timestamp: String(Date.now()),
    },
    body: new URLSearchParams({ bizContent: bizJson }).toString(),
  });
  const text = await res.text();
  let j: any = null;
  try { j = JSON.parse(text); } catch { /* non-JSON error page */ }
  return { http: res.status, code: j?.code != null ? String(j.code) : null, msg: String(j?.msg ?? text).slice(0, 200), data: j?.data ?? null };
}
