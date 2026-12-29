// Bizapp web form API + the owner's WhatsApp, shared by ajwa-keyin and ajwa-cancel.
// The Bizapp login lives only in platform_secrets (bizapp_ajwa) — never in code, logs or replies.
import { PID } from "./logic.ts";

export const WA_SEND = "https://dev-muse-automaton-production.up.railway.app/api/send";

// Bizapp's web API file. Bizapp renamed it on 23/12/2026 (the old apigeneratorweb.php now answers 403 "Access denied.",
// which stopped every key-in from 26/12). If it is renamed again, set platform_secrets bizapp_ajwa.api_file to the new
// name (the one the Bizapp web page calls) and the next run uses it, with no redeploy.
const BZ_FILE = "apigeneratorweb0_000_182SECURE3.php";
let bzFile = BZ_FILE;
export function bzUrl(api: string, file: string = bzFile): string {
  const f = /^[A-Za-z0-9_.-]+\.php$/.test(file) && !file.includes("..") ? file : BZ_FILE;
  return `https://web.bizapp.my/jomtrack_web/www/jomtrack/examples/inline-pages/${f}?api_name=${api}&TX=${Math.random()}`;
}
// Since 23/12/2026 Bizapp answers only a caller that looks like its own page: a fresh session cookie plus the
// security token from the page <head>, sent on every call (a call without them gets an empty reply, so the login
// "fails"). A session goes stale within minutes, so every run opens its own (bzLogin).
const BZ_ORIGIN = "https://web.bizapp.my";
const BZ_PAGE = `${BZ_ORIGIN}/jomtrack_web/www/jomtrack/examples/inline-pages/indexJOMTRACK.php`;
const BZ_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
export type BzWebSession = { cookie: string; csrf: string };
let bzSess: BzWebSession = { cookie: "", csrf: "" };

export function csrfFrom(html: string): string {
  const tag = /<meta\b[^>]*name=["']csrf-token["'][^>]*>/i.exec(html)?.[0] || "";
  return /content=["']([^"']+)["']/i.exec(tag)?.[1] || "";
}
// Set-Cookie lines -> one Cookie header (name=value only; a later value replaces an earlier one).
export function cookieFrom(setCookies: string[]): string {
  const jar = new Map<string, string>();
  for (const line of setCookies) {
    const nv = String(line).split(";")[0];
    const i = nv.indexOf("=");
    const name = i > 0 ? nv.slice(0, i).trim() : "";
    if (name) jar.set(name, nv.slice(i + 1).trim());
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}
// Bizapp re-issues the session cookie in its reply to the login; a call that keeps the old one gets an empty reply.
export function mergeCookie(current: string, setCookies: string[]): string {
  return cookieFrom([...String(current || "").split(";").map((c) => c.trim()).filter(Boolean), ...setCookies]);
}
const setCookiesOf = (r: Response): string[] => {
  const h: any = r.headers;
  return typeof h.getSetCookie === "function" ? h.getSetCookie() : (r.headers.get("set-cookie") ? [r.headers.get("set-cookie")!] : []);
};
export function bzHeaders(sess: BzWebSession): Record<string, string> {
  return {
    "content-type": "application/x-www-form-urlencoded; charset=UTF-8", "x-requested-with": "XMLHttpRequest",
    "origin": BZ_ORIGIN, "referer": `${BZ_PAGE}?x=1`, "user-agent": BZ_UA,
    ...(sess.cookie ? { "cookie": sess.cookie } : {}), ...(sess.csrf ? { "x-csrf-token": sess.csrf } : {}),
  };
}
// Why a login was refused, for the run log: the shape of the reply only, never a value from it (it carries tokens).
export function loginFailWhy(status: number, text: string): string {
  const t = String(text || "").trim();
  if (t === "" || t === '""') return `HTTP ${status}, respons kosong`;
  try {
    const j = JSON.parse(t);
    const o = Array.isArray(j) ? j[0] : j;
    if (!o || typeof o !== "object") return `HTTP ${status}, bukan JSON (${t.length} aksara)`;
    return `HTTP ${status}, STATUS=${o.STATUS ?? "tiada"}, medan: ${Object.keys(o).slice(0, 12).join(",")}`;
  } catch { return `HTTP ${status}, bukan JSON (${t.length} aksara)`; }
}
// Open the page the way a browser does: the site root sets the cookie, the app page carries the token near its top
// (the page is ~16 MB, so stop reading as soon as the token is seen).
async function bzOpenSession(): Promise<BzWebSession> {
  const lines: string[] = [];
  const take = (r: Response) => { lines.push(...setCookiesOf(r)); };
  const r0 = await fetch(`${BZ_ORIGIN}/`, { headers: { "user-agent": BZ_UA }, signal: AbortSignal.timeout(20_000) });
  take(r0);
  await r0.body?.cancel().catch(() => {});
  const c0 = cookieFrom(lines);
  const r1 = await fetch(`${BZ_PAGE}?x=1&id=&regid=&TX=${Math.random()}&DOMAIN=&registerultimate=&registerultra=`, {
    headers: { "user-agent": BZ_UA, "referer": `${BZ_ORIGIN}/`, ...(c0 ? { "cookie": c0 } : {}) }, signal: AbortSignal.timeout(30_000),
  });
  take(r1);
  if (!r1.ok || !r1.body) { await r1.body?.cancel().catch(() => {}); throw new Error(`Bizapp halaman HTTP ${r1.status}`); }
  const reader = r1.body.getReader();
  const dec = new TextDecoder();
  let head = "", csrf = "";
  while (head.length < 200_000 && !csrf) {
    const { done, value } = await reader.read();
    if (done) break;
    head += dec.decode(value, { stream: true });
    csrf = csrfFrom(head);
  }
  await reader.cancel().catch(() => {});
  const cookie = cookieFrom(lines);
  if (!cookie || !csrf) throw new Error(`Bizapp sesi tidak lengkap (cookie ${cookie ? "ada" : "tiada"}, token ${csrf ? "ada" : "tiada"})`);
  return { cookie, csrf };
}

async function bzRaw(api: string, body: Record<string, string>, timeoutMs: number): Promise<{ ok: boolean; status: number; t: string }> {
  const r = await fetch(bzUrl(api), {
    method: "POST", headers: bzHeaders(bzSess),
    body: new URLSearchParams(body).toString(), signal: AbortSignal.timeout(timeoutMs),
  });
  bzSess = { ...bzSess, cookie: mergeCookie(bzSess.cookie, setCookiesOf(r)) };
  return { ok: r.ok, status: r.status, t: (await r.text()).replace(/^\uFEFF/, "").trim() };
}
export async function bz(api: string, body: Record<string, string>, timeoutMs = 30_000): Promise<any> {
  const { ok, status, t } = await bzRaw(api, body, timeoutMs);
  if (!ok) throw new Error(`${api} HTTP ${status}`);
  if (t === "" || t === '""') return [];
  try { return JSON.parse(t); } catch { return { __raw: t.slice(0, 300) }; }
}

// A list call that did not return a list is an error, never "nothing found" (that would skip the dupe check).
export function asList(api: string, v: any): any[] {
  if (!Array.isArray(v)) throw new Error(`${api}: respons bukan senarai ${JSON.stringify(v).slice(0, 120)}`);
  const items = v.filter((x) => x && typeof x === "object" && x.id);
  if (items.some((x) => x.hpno === undefined && x.customername === undefined)) throw new Error(`${api}: bentuk data tidak dikenali`);
  return items;
}

export type BzSession = {
  TOKEN: string; TOKEN2: string;
  doneBy: (keyword: string, timeoutMs?: number) => Promise<any[]>;
  pendingList: () => Promise<any[]>;
};

// Login once per run (the token changes on every login).
export async function bzLogin(cred: { username?: string; password?: string; api_file?: string }): Promise<BzSession> {
  bzFile = cred.api_file || BZ_FILE;
  bzSess = { cookie: "", csrf: "" };
  bzSess = await bzOpenSession();
  const raw = await bzRaw("TRACK_LOGIN", { DOMAIN: "", username: cred.username || "", password: cred.password || "", platform: "BROWSER", regid: "null" }, 30_000);
  if (!raw.ok) throw new Error(`TRACK_LOGIN HTTP ${raw.status}`);
  let login: any = null;
  try { login = JSON.parse(raw.t); } catch { /* described by loginFailWhy */ }
  const L = Array.isArray(login) ? login[0] : login;
  if (!L || L.STATUS !== "1" || !L.MYTOKEN) throw new Error(`Bizapp login gagal (${loginFailWhy(raw.status, raw.t)})`);
  const TOKEN = String(L.MYTOKEN), TOKEN2 = String(L.MYTOKEN2 || "");
  return {
    TOKEN, TOKEN2,
    doneBy: async (keyword: string, timeoutMs = 30_000) => asList("DONE", await bz("TRACK_LIST_DONETRACKINGNO_BYKEYWORD", { DOMAIN: "", pid: PID, keyword, TOKEN }, timeoutMs)),
    pendingList: async () => asList("PENDING", await bz("TRACK_LIST_PENDINGTRACKINGNO_1000RECORDS", { DOMAIN: "", pid: PID, tahuntahun: "", jenissort: "", keyword: "", TOKEN, TOKEN2 })),
  };
}

export async function sendWa(admin: any, phone: string, message: string): Promise<boolean> {
  if (!phone) return false;
  const { data } = await admin.from("admin_device").select("instance").eq("active", true).limit(1).maybeSingle();
  if (!data?.instance) return false;
  try {
    const r = await fetch(WA_SEND, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: data.instance, number: phone, message }) });
    const j = await r.json().catch(() => ({}));
    return r.ok && j?.status !== false;
  } catch { return false; }
}
