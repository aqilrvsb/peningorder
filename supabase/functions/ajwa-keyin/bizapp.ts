// Bizapp web form API + the owner's WhatsApp, shared by ajwa-keyin and ajwa-cancel.
// The Bizapp login lives only in platform_secrets (bizapp_ajwa) — never in code, logs or replies.
import { PID } from "./logic.ts";

export const WA_SEND = "https://dev-muse-automaton-production.up.railway.app/api/send";

const BZ_URL = (api: string) => `https://web.bizapp.my/jomtrack_web/www/jomtrack/examples/inline-pages/apigeneratorweb.php?api_name=${api}&TX=${Math.random()}`;
export async function bz(api: string, body: Record<string, string>, timeoutMs = 30_000): Promise<any> {
  const r = await fetch(BZ_URL(api), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=UTF-8", "x-requested-with": "XMLHttpRequest" },
    body: new URLSearchParams(body).toString(), signal: AbortSignal.timeout(timeoutMs),
  });
  const t = (await r.text()).replace(/^\uFEFF/, "").trim();
  if (!r.ok) throw new Error(`${api} HTTP ${r.status}`);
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
  doneBy: (keyword: string) => Promise<any[]>;
  pendingList: () => Promise<any[]>;
};

// Login once per run (the token changes on every login).
export async function bzLogin(cred: { username?: string; password?: string }): Promise<BzSession> {
  const login = await bz("TRACK_LOGIN", { DOMAIN: "", username: cred.username || "", password: cred.password || "", platform: "BROWSER", regid: "null" });
  const L = Array.isArray(login) ? login[0] : login;
  if (!L || L.STATUS !== "1" || !L.MYTOKEN) throw new Error("Bizapp login gagal");
  const TOKEN = String(L.MYTOKEN), TOKEN2 = String(L.MYTOKEN2 || "");
  return {
    TOKEN, TOKEN2,
    doneBy: async (keyword: string) => asList("DONE", await bz("TRACK_LIST_DONETRACKINGNO_BYKEYWORD", { DOMAIN: "", pid: PID, keyword, TOKEN })),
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
