// TikTok buyer PII encryption at rest: AES-256-GCM via WebCrypto (works in Deno and Node).
// Key = Edge secret TIKTOK_PII_KEY (base64 of 32 random bytes). The key never touches the DB or logs.
// The order id is bound in as GCM additional data, so a ciphertext cannot be copied onto another order.

const b64 = {
  enc(bytes: Uint8Array): string {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  },
  dec(text: string): Uint8Array {
    const s = atob(text);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  },
};

async function importKey(keyB64: string): Promise<CryptoKey> {
  const raw = b64.dec(keyB64.trim());
  if (raw.length !== 32) throw new Error("TIKTOK_PII_KEY must be a base64 32-byte key");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export type Pii = Record<string, string>;

export async function encryptPii(pii: Pii, keyB64: string, orderId: string): Promise<{ ciphertext: string; iv: string }> {
  const key = await importKey(keyB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(pii));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(orderId) }, key, data,
  );
  return { ciphertext: b64.enc(new Uint8Array(ct)), iv: b64.enc(iv) };
}

export async function decryptPii(ciphertext: string, ivB64: string, keyB64: string, orderId: string): Promise<Pii> {
  const key = await importKey(keyB64);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64.dec(ivB64), additionalData: new TextEncoder().encode(orderId) },
    key, b64.dec(ciphertext),
  );
  return JSON.parse(new TextDecoder().decode(pt));
}
