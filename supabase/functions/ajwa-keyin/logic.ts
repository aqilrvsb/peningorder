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

const STATE_ALIASES: Record<string, string[]> = {
  'PULAU PINANG': ['PULAU PINANG', 'P. PINANG', 'P.PINANG', 'PENANG'],
  'KUALA LUMPUR': ['WILAYAH PERSEKUTUAN KUALA LUMPUR', 'W.P. KUALA LUMPUR', 'WP KUALA LUMPUR', 'KUALA LUMPUR'],
  'NEGERI SEMBILAN': ['NEGERI SEMBILAN', 'N. SEMBILAN', 'N.SEMBILAN', 'N SEMBILAN'],
  'MELAKA': ['MELAKA', 'MALACCA'],
  'TERENGGANU': ['TERENGGANU', 'TRENGGANU'],
  'PUTRAJAYA': ['WP PUTRAJAYA', 'PUTRAJAYA'],
  'LABUAN': ['WP LABUAN', 'LABUAN'],
};
const isWordChar = (c: string | undefined) => !!c && /[A-Z0-9]/.test(c);

// Last index of w in s as a whole word, or -1.
function lastWordIdx(s: string, w: string): number {
  if (!w) return -1;
  let i = s.lastIndexOf(w);
  while (i >= 0) {
    if (!isWordChar(s[i - 1]) && !isWordChar(s[i + w.length])) return i;
    i = i === 0 ? -1 : s.lastIndexOf(w, i - 1);
  }
  return -1;
}
const endAlias = (s: string, aliases: string[]) => aliases.find((a) => s.endsWith(a) && !isWordChar(s[s.length - a.length - 1]));

// One uppercase line "street..., POSTCODE CITY, STATE". Keeps all content; adds postcode/city/state
// only when missing (Susu Ajwa 2026-12-06). Also used for the KAUSSAR sheet column H.
export function bzAddress(r: AddrRow): string {
  let s = String(r.address_customer || '').toUpperCase().replace(/\r?\n+/g, ', ').replace(/\s+/g, ' ');
  s = s.replace(/\s*,[\s,]*/g, ', ').replace(/^[\s,]+/, '');
  let prev = '';
  while (prev !== s) { prev = s; s = s.replace(/[\s,.]+$/, '').replace(/(,\s*|\s+)MALAYSIA$/, ''); }
  if (s === 'MALAYSIA') s = '';

  const pc = String(r.postcode_customer || '').replace(/\D/g, '');
  const city = String(r.city_customer || '').toUpperCase().replace(/\s+/g, ' ').trim();
  const st = String(r.state_customer || '').toUpperCase().replace(/\s+/g, ' ').trim();
  const aliases = STATE_ALIASES[st] || (st ? [st] : []);
  const join = (a: string, b: string) => (a ? a.replace(/[\s,]+$/, '') + ', ' + b : b);

  // Postcode: present -> make sure ", " precedes it; missing -> insert before the city,
  // else before a trailing state, else append.
  let pIdx = pc ? lastWordIdx(s, pc) : -1;
  if (pIdx < 0 && city) { const m = new RegExp(`(^|[^A-Z0-9])(\\d{5}) ${city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Z0-9])`).exec(s); if (m) pIdx = m.index + m[1].length; }
  if (pIdx > 0) {
    s = join(s.slice(0, pIdx), s.slice(pIdx));
  } else if (pIdx < 0 && pc) {
    const cIdx = city ? lastWordIdx(s, city) : -1;
    const a = endAlias(s, aliases);
    if (cIdx >= 0) s = join(s.slice(0, cIdx), pc + ' ' + s.slice(cIdx));
    else if (a) s = join(join(s.slice(0, s.length - a.length), city ? `${pc} ${city}` : pc), a);
    else s = join(s, city ? `${pc} ${city}` : pc);
  }

  // State: present after the postcode -> make sure a trailing state has ", " before it
  // (unless it is the tail of the city name, or the city itself right after the postcode).
  if (aliases.length) {
    const p2 = pc ? lastWordIdx(s, pc) : -1;
    const tail = p2 >= 0 ? s.slice(p2) : s;
    if (aliases.some((a) => lastWordIdx(tail, a) >= 0)) {
      const a = endAlias(s, aliases);
      if (a) {
        const before = s.slice(0, s.length - a.length).replace(/\s+$/, '');
        const cityTail = city && city !== a && city.endsWith(' ' + a) && s.endsWith(city);
        const afterPostcode = pc && before.endsWith(pc);
        if (before && !before.endsWith(',') && !cityTail && !afterPostcode) s = before + ', ' + a;
      }
    } else {
      s = join(s, st);
    }
  }
  return s;
}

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

const DUPE_DAYS = 7;
// Done-list orders that block a key-in: same phone within 7 days, by another agent (any pack),
// or by us (USERAJWA) with the same products. An unreadable date counts as recent (hold, never guess).
export function dupeHits(list: BzOrder[], phone: string, products: string[], now: Date): BzOrder[] {
  const key = phoneKey(phone);
  const want = [...products].sort().join(',');
  return list.filter((o) => {
    if (!key || !String(o.hpno || '').replace(/\D/g, '').endsWith(key)) return false;
    const t = bzTime(o.transactiondate);
    if (t !== null && now.getTime() - t > DUPE_DAYS * 86400000) return false;
    if (o.createdbypenggunaid !== OWN_AGENT) return true;
    return [o.productid, o.productid2].filter(Boolean).sort().join(',') === want;
  });
}
