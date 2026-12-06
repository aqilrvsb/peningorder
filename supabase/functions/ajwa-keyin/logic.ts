// Pure AJWA key-in rules (PROCESS_RUNBOOK Part A + Susu Ajwa session 2026-12-06).
// Erasable TypeScript only: Deno runs it in the edge function, `node --test` runs the tests.

export type Mix = { susu: number; coco: number };
export type Plan = { products: string[]; note: string };
export type AddrRow = { address_customer?: string | null; postcode_customer?: string | null; city_customer?: string | null; state_customer?: string | null };
export type BzOrder = {
  id: string; customername: string; hpno: string; transactiondate: string; trackingno: string;
  productid: string; productid2: string; productname: string; createdbypenggunaid: string; noteonawb: string;
};
export type SaveInput = {
  name: string; address: string; hpno: string; products: string[]; note: string; price: number;
  cod: boolean; agent: number; weight: number; date: string; token: string; rand: string;
};

export const PID = '2305002';
export const OWN_AGENT = 'USERAJWA';
export const P = { A: '16573902', C: '16675224', D: '16675720', F: '16675227', K2: '16573882', K2C: '16573885' };

const NUM_WORDS: Record<string, number> = { SATU: 1, DUA: 2, TIGA: 3, EMPAT: 4, LIMA: 5, ENAM: 6, TUJUH: 7, LAPAN: 8 };
const SUSU = new Set(['ASLI', 'ORIGINAL', 'ORI']);
const COCO = new Set(['COKLAT', 'COCO']);

// Bundle name -> box mix. ASLI/ORIGINAL = susu, COKLAT = coco. Names come as
// "<n> [KOTAK] <flavour> ..." or "<flavour> <n> [KOTAK] ...". Anything else is null (held).
export function parseMix(name: string): Mix | null {
  const toks = String(name || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (toks[0] !== 'AJWA') return null;
  const t = toks.slice(1).filter((w) => w !== 'KOTAK');
  const isNum = (w: string) => /^\d+$/.test(w) || w in NUM_WORDS;
  const flav = (w: string) => (SUSU.has(w) ? 's' : COCO.has(w) ? 'c' : '');
  if (!t.length || t.length % 2) return null;
  const numFirst = isNum(t[0]);
  const mix: Mix = { susu: 0, coco: 0 };
  const seen = new Set<string>();
  for (let i = 0; i < t.length; i += 2) {
    const n = numFirst ? t[i] : t[i + 1];
    const f = flav(numFirst ? t[i + 1] : t[i]);
    if (!isNum(n) || !f || seen.has(f)) return null;
    seen.add(f);
    const v = /^\d+$/.test(n) ? Number(n) : NUM_WORDS[n];
    if (f === 's') mix.susu = v; else mix.coco = v;
  }
  return mix.susu + mix.coco > 0 ? mix : null;
}

// Runbook A2 table. [products, needsNote]. 6 susu 2 coco needs no note: COMBO D (6 susu)
// + AT-K2-COCO (2 coco) is already exact (Susu Ajwa 2026-12-06; never keyed with a note).
const PLAN: Record<string, [string[], boolean]> = {
  '4/0': [[P.A], false], '2/2': [[P.C], false], '3/1': [[P.C], true], '1/3': [[P.C], true], '0/4': [[P.C], true],
  '6/0': [[P.D], false], '3/3': [[P.F], false], '5/1': [[P.D], true], '4/2': [[P.F], true], '2/4': [[P.F], true], '0/6': [[P.F], true],
  '8/0': [[P.D, P.K2], false], '7/1': [[P.D, P.K2], true], '6/2': [[P.D, P.K2C], false],
  '5/3': [[P.F, P.K2], true], '4/4': [[P.F, P.K2C], true], '0/8': [[P.F, P.K2C], true],
};

export function planCombo(mix: Mix): Plan | null {
  const row = PLAN[`${mix.susu}/${mix.coco}`];
  if (!row) return null;
  const note = !row[1] ? '' : mix.susu === 0 ? `${mix.coco} coco` : `${mix.susu}susu ${mix.coco}coco`;
  return { products: [...row[0]], note };
}

// nota_staff -> the mix written there (runbook notation SK = susu, EC = coco; also ORI/ORIGINAL/CHOCO/
// COKLAT). extra = the note says anything else (an instruction, a date...) -> the owner must read it.
const NOTA_SUSU = new Set(['SK', 'SUSU', 'ORI', 'ORIGINAL', 'ASLI']);
const NOTA_COCO = new Set(['EC', 'COCO', 'CHOCO', 'CHOC', 'COKLAT', 'COKELAT', 'CHOCOLATE']);
const NOTA_SKIP = new Set(['KOTAK', 'KTK', 'BOX', 'DAN']);
export function notaMix(nota: string | null | undefined): { mix: Mix | null; extra: boolean } {
  const toks = String(nota ?? '').toUpperCase().replace(/(\d)([A-Z])/g, '$1 $2').replace(/([A-Z])(\d)/g, '$1 $2')
    .split(/[^A-Z0-9]+/).filter((t) => t && !NOTA_SKIP.has(t));
  const flav = (w: string | undefined) => (!w ? '' : NOTA_SUSU.has(w) ? 's' : NOTA_COCO.has(w) ? 'c' : '');
  const isN = (w: string | undefined) => !!w && /^\d+$/.test(w);
  const mix: Mix = { susu: 0, coco: 0 };
  const seen = new Set<string>();
  let extra = false;
  for (let i = 0; i < toks.length; i++) {
    let f = '', n = 0;
    if (isN(toks[i]) && flav(toks[i + 1])) { n = Number(toks[i]); f = flav(toks[i + 1]); }
    else if (flav(toks[i]) && isN(toks[i + 1])) { n = Number(toks[i + 1]); f = flav(toks[i]); }
    if (!f || seen.has(f)) { extra = true; continue; }
    seen.add(f);
    if (f === 's') mix.susu = n; else mix.coco = n;
    i++;
  }
  return { mix: seen.size ? mix : null, extra };
}

const TIER: Record<number, number> = { 4: 100, 6: 150, 8: 200 };
export function tierOk(mix: Mix, price: number): boolean {
  const want = TIER[mix.susu + mix.coco];
  return want !== undefined && Math.round(Number(price) * 100) === want * 100;
}

export function bzName(s: string): string {
  return String(s || '').toUpperCase().trim().replace(/\s+/g, ' ');
}

export function bzPhone(s: string): string | null {
  let d = String(s || '').replace(/\D/g, '');
  if (d.startsWith('0')) d = '6' + d;
  else if (d.startsWith('1')) d = '60' + d;
  return /^60\d{8,10}$/.test(d) ? d : null;
}

// Bizapp search keyword: phone without 60/0 (other agents save 0..., ours 60...).
export function phoneKey(s: string): string {
  return String(s || '').replace(/\D/g, '').replace(/^60/, '').replace(/^0/, '');
}

// Address tidy lives in ./address.ts (shared byte-identical with kaussar-sheet-sync).
export { bzAddress, tidyAddress, makeGaz } from './address.ts';
export type { Gaz, GazRow, Tidy } from './address.ts';

const money = (n: number) => (Math.round(Number(n) * 100) / 100).toFixed(2);

// TRACK_SAVE_ORDER_MULTIPLE_NEW body, field-for-field as captured from Bizapp's own form (2026-12-06).
export function saveForm(o: SaveInput): Record<string, string> {
  const f: Record<string, string> = {
    DOMAIN: '', pid: PID, name: o.name, address: o.address, hpno: o.hpno, email: '', linkorderid: '',
    RANDOMBATCHSUBMISSION: `${PID}_${o.rand}`,
  };
  for (let i = 1; i <= 20; i++) f[`productid${i}`] = o.products[i - 1] || '';
  f.sellingprice = money(o.price);
  f.actualpaidtostockistprice = money(o.agent);
  for (let i = 1; i <= 20; i++) f[`quantity${i}`] = o.products[i - 1] ? '1' : '';
  Object.assign(f, {
    hargakospos: '', hargakospos_id: '', note: '', noteawb: o.note || '', extra1: '', extra2: '', extra3: '', extra4: '',
    jenispenghantaran: o.cod ? 'CODK' : 'POS', kempenid: '', fpxkey: '', kiplekey: '', reasonpayless: '',
    shouldpayingprice: money(o.agent), namaservisterbuka: '', kosservisterbuka: '', tarikhsubmit: o.date,
    kosposaddtosellingprice_checkbox: o.cod ? '1' : '0', filesattachment: '', filesattachmentII: '', filesattachmentIII: '',
    kupon_id: '', totalweight: String(Math.round(o.weight)), typeofpayment: '0', leadsid: '',
    koscodkaddtosellingprice_checkbox: '0', codkprice: '0', productidbundledtls: '', TOKEN: o.token,
  });
  return f;
}

// "06/12/2026 11:58 AM" (Malaysia time) -> epoch ms, or null.
export function bzTime(s: string): number | null {
  const m = /(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*(AM|PM)?)?/i.exec(String(s || ''));
  if (!m) return null;
  let h = Number(m[4] || 0);
  const ap = (m[6] || '').toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), h - 8, Number(m[5] || 0));
}

// Product ids of a Bizapp list item. Bizapp sends productid2 "0" when there is no second product.
export function bzProducts(o: { productid?: string; productid2?: string }): string[] {
  return [o.productid, o.productid2].map((x) => String(x ?? '').trim()).filter((x) => x && x !== '0');
}

const DUPE_DAYS = 7;
// Done-list orders that block a key-in: same phone within 7 days, by any agent, whatever the products
// (final review #1: a hand-keyed order whose mix was corrected later must still block).
// An unreadable date counts as recent (hold, never guess). `_products` kept for the callers' signature.
export function dupeHits(list: BzOrder[], phone: string, _products: string[], now: Date): BzOrder[] {
  const key = phoneKey(phone);
  return list.filter((o) => {
    if (!key || !String(o.hpno || '').replace(/\D/g, '').endsWith(key)) return false;
    const t = bzTime(o.transactiondate);
    return !(t !== null && now.getTime() - t > DUPE_DAYS * 86400000);
  });
}

// A5: the tracking HQ gave our Bizapp order. Written only from our own USERAJWA row, with J&T's
// 12 digits starting 63 and the same phone; anything else is a flag for the owner, never written.
export function a5Track(hit: BzOrder | undefined, phone: string): { trk: string } | { flag: string } | null {
  const trk = String(hit?.trackingno || '').trim();
  if (!hit || !trk) return null;
  if (hit.createdbypenggunaid !== OWN_AGENT) return { flag: `Bizapp #${hit.id} tracking ${trk} bukan USERAJWA (${hit.createdbypenggunaid}) — tidak ditulis, semak` };
  if (!String(hit.hpno || '').replace(/\D/g, '').endsWith(phoneKey(phone))) return { flag: `Bizapp #${hit.id} ada tracking ${trk} tapi no telefon lain — semak` };
  if (!/^63\d{10}$/.test(trk)) return { flag: `Bizapp #${hit.id} tracking ${trk} bukan format J&T — tidak ditulis, semak` };
  return { trk };
}

// The same customer already keyed from PeningOrder within 7 days (Susu Ajwa rule 3c) -> hold.
export function poDupe(phone: string, keyed: { phone: string; sale: string; at: string }[], now: Date): { sale: string } | null {
  const key = phoneKey(phone);
  if (!key) return null;
  const hit = keyed.find((k) => String(k.phone || '').replace(/\D/g, '').endsWith(key) &&
    now.getTime() - new Date(k.at).getTime() <= DUPE_DAYS * 86400000);
  return hit ? { sale: hit.sale } : null;
}

// ---- Dupe scope by pack (Susu Ajwa 2026-12-06 (a)) ----------------------------------------------
// The box mix of a Bizapp order: its AWB note, else our combo table (rows keyed without a note), else
// another agent's product name ("(AT-K5) 5 SUSU + 1 SUSU", "COMBO B - 1 SUSU + 2 COCO",
// "SK AJWA TALBINAH 4 KOTAK", "COCO ... 2 KOTAK"). null = unknown.
const NO_NOTE_MIX = new Map<string, Mix>(Object.entries(PLAN).filter(([, [, note]]) => !note)
  .map(([k, [prods]]) => [[...prods].sort().join(','), { susu: Number(k.split('/')[0]), coco: Number(k.split('/')[1]) }]));
export function nameMix(name: string): Mix | null {
  const s = String(name || '').toUpperCase();
  const mix: Mix = { susu: 0, coco: 0 };
  let hit = false;
  for (const m of s.matchAll(/(\d+)\s*(SUSU|COCO)\b/g)) { hit = true; if (m[2] === 'SUSU') mix.susu += Number(m[1]); else mix.coco += Number(m[1]); }
  if (!hit) {
    const k = /(\d+)\s*KOTAK\b/.exec(s);
    if (k && /^\s*(\(.*?\)\s*)?SK\b/.test(s)) { mix.susu = Number(k[1]); hit = true; }
    else if (k && /^\s*(\(.*?\)\s*)?COCO\b/.test(s)) { mix.coco = Number(k[1]); hit = true; }
  }
  return hit && mix.susu + mix.coco > 0 ? mix : null;
}
export function bzMix(o: BzOrder): Mix | null {
  const n = notaMix(o.noteonawb).mix;
  if (n) return n;
  const prods = bzProducts(o);
  const t = NO_NOTE_MIX.get([...prods].sort().join(','));
  if (t && prods.every((p) => Object.values(P).includes(p))) return t;
  return nameMix(o.productname);
}
export type Pack = { products: string[]; mix: Mix | null };
// Same pack = same product ids, or the same total susu/coco mix. Unknown counts as the same (hold).
export function samePack(a: Pack, b: Pack): boolean {
  if ([...a.products].sort().join(',') === [...b.products].sort().join(',')) return true;
  if (!a.mix || !b.mix) return true;
  return a.mix.susu === b.mix.susu && a.mix.coco === b.mix.coco;
}
// Bizapp done-list, same phone, last 7 days: same pack -> held; another pack -> keyed, reported as a repeat customer.
export function splitDupes(list: BzOrder[], phone: string, mine: Pack, now: Date): { same: BzOrder[]; other: BzOrder[] } {
  const hits = dupeHits(list, phone, mine.products, now);
  const same = hits.filter((o) => samePack(mine, { products: bzProducts(o), mix: bzMix(o) }));
  return { same, other: hits.filter((o) => !same.includes(o)) };
}

// PeningOrder orders keyed in the last 7 days (Pending/Shipped/Success only), plus this run's key-ins:
// same pack -> held; another pack -> keyed, reported as a repeat customer; but two orders of one run with
// another pack to the SAME address -> the newer is held (Susu Ajwa (a)(ii)/(iii)).
export type PoKeyed = { phone: string; sale: string; at: string; pack: Pack; bizId: string; bundle: string; address?: string; thisRun?: boolean };
export function poDupes(phone: string, keyed: PoKeyed[], mine: Pack & { address: string }, now: Date): { hold: PoKeyed | null; repeat: PoKeyed[] } {
  const key = phoneKey(phone);
  const norm = (a: string | undefined) => String(a || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const recent = !key ? [] : keyed.filter((k) => String(k.phone || '').replace(/\D/g, '').endsWith(key) &&
    now.getTime() - new Date(k.at).getTime() <= DUPE_DAYS * 86400000);
  const hold = recent.find((k) => samePack(mine, k.pack)) || recent.find((k) => k.thisRun && norm(k.address) === norm(mine.address)) || null;
  return { hold, repeat: hold ? [] : recent };
}
