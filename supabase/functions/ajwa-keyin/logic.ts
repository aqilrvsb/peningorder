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
  // Susu Ajwa 29/12/2026 (owner: bundle "AJWA 2 ORIGINAL 6 COKLAT" is a new combo): COMBO F + AT-K2-COCO is
  // physically 3 susu 5 coco, so 3/5 is exact and 2/6, 1/7 carry the real mix in the AWB note.
  '3/5': [[P.F, P.K2C], false], '2/6': [[P.F, P.K2C], true], '1/7': [[P.F, P.K2C], true],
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
// A "CBS" row (HQ cancelled it) is not a sale and never counts (Susu Ajwa 07/12 rule 6).
export function dupeHits(list: BzOrder[], phone: string, _products: string[], now: Date): BzOrder[] {
  const key = phoneKey(phone);
  return list.filter((o) => {
    if (/^cbs$/i.test(String(o.trackingno || '').trim())) return false;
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
// skipId = the OLD Bizapp order of a Reprocess: the only order its bypass covers (Susu Ajwa 07/12 rule 2).
// dead = Bizapp ids of our PeningOrder orders that are no longer alive (Return / Cancelled / Rejected):
// PeningOrder decides (owner 23/12 "100% follow order PeningOrder"), the same as poDupes (Susu Ajwa (a)(ii)).
export function splitDupes(list: BzOrder[], phone: string, mine: Pack, now: Date, skipId = '', dead: ReadonlySet<string> = new Set()): { same: BzOrder[]; other: BzOrder[] } {
  const hits = dupeHits(list.filter((o) => String(o.id) !== skipId && !dead.has(String(o.id))), phone, mine.products, now);
  const same = hits.filter((o) => samePack(mine, { products: bzProducts(o), mix: bzMix(o) }));
  return { same, other: hits.filter((o) => !same.includes(o)) };
}
// The `dead` set for splitDupes: Bizapp ids whose every linked PeningOrder order is no longer alive.
const ALIVE = new Set(['Pending', 'Shipped', 'Success']);
export function deadBizIds(rows: { bizapp_order_id?: string | null; delivery_status?: string | null }[]): Set<string> {
  const alive = new Set<string>(), seen = new Set<string>();
  for (const r of rows) {
    const id = String(r.bizapp_order_id || '');
    if (!/^\d+$/.test(id)) continue;
    seen.add(id);
    if (ALIVE.has(String(r.delivery_status || ''))) alive.add(id);
  }
  return new Set([...seen].filter((id) => !alive.has(id)));
}

// PeningOrder orders keyed in the last 7 days (Pending/Shipped/Success only), plus this run's key-ins:
// same pack -> held; another pack -> keyed, reported as a repeat customer; but two orders of one run with
// another pack to the SAME address -> the newer is held (Susu Ajwa (a)(ii)/(iii)).
// cbs = its Bizapp order was cancelled by HQ: not a sale, never a dupe. skipBiz = the OLD id of a Reprocess.
export type PoKeyed = { phone: string; sale: string; at: string; pack: Pack; bizId: string; bundle: string; address?: string; thisRun?: boolean; cbs?: boolean };
export function poDupes(phone: string, keyed: PoKeyed[], mine: Pack & { address: string }, now: Date, skipBiz = ''): { hold: PoKeyed | null; repeat: PoKeyed[] } {
  const key = phoneKey(phone);
  const norm = (a: string | undefined) => String(a || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const recent = !key ? [] : keyed.filter((k) => !k.cbs && !(skipBiz && k.bizId === skipBiz) && String(k.phone || '').replace(/\D/g, '').endsWith(key) &&
    now.getTime() - new Date(k.at).getTime() <= DUPE_DAYS * 86400000);
  const hold = recent.find((k) => samePack(mine, k.pack)) || recent.find((k) => k.thisRun && norm(k.address) === norm(mine.address)) || null;
  return { hold, repeat: hold ? [] : recent };
}

// Owner 2026-12-07: the Reprocess button on an AJWA order in Logistic → Pending = key it into Bizapp again as a NEW
// order, with no duplicate checks. ajwa-cancel releases the order (releaseForRekey: bizapp_order_id cleared, the
// old Bizapp id kept in bizapp_keyin.rekey_of) and runs ajwa-keyin?only=<order> at once.
// Owner 29/12/2026: an order held as a possible duplicate (same customer and pack within 7 days, ours or another
// agent's) is keyed in once the owner releases it: bizapp_keyin.dupe_ok = true on the un-keyed order. The safety
// holds stay (already pending in Bizapp, an old order that shipped, an unclear save).
export function dupeReleased(keyin: { dupe_ok?: unknown } | null | undefined): boolean {
  return keyin?.dupe_ok === true;
}

export function rekeyOf(r: { bizapp_order_id?: string | null; bizapp_keyin?: { rekey_of?: unknown } | null }): string {
  if (r.bizapp_order_id) return '';
  const v = r.bizapp_keyin?.rekey_of;
  return v === undefined || v === null || v === '' ? '' : String(v);
}

// ---- Owner 07/12: Cancel button (Logistic > Pending, AJWA, no tracking yet) --------------------------
// Bizapp state of one order, read fresh: the done-list hit (by id) first, then the pending list.
// CBS = HQ cancelled it (Susu Ajwa: trackingno "CBS", reason4cancel "BATAL").
export type BzState = { state: 'tracked'; trk: string } | { state: 'cancelled' } | { state: 'pending' } | { state: 'other'; why: string } | { state: 'missing' };
export function bzOrderState(done: BzOrder | undefined, inPending: boolean, phone: string): BzState {
  const t = String(done?.trackingno || '').trim();
  if (done && /^cbs$/i.test(t)) return { state: 'cancelled' };
  if (done && t) {
    const a = a5Track(done, phone);
    if (a && 'trk' in a) return { state: 'tracked', trk: a.trk };
    return { state: 'other', why: a && 'flag' in a ? a.flag : `Bizapp #${done.id} dalam senarai selesai` };
  }
  if (inPending) return { state: 'pending' };
  if (done) return { state: 'other', why: `Bizapp #${done.id} dalam senarai selesai tanpa tracking` };
  return { state: 'missing' };
}

// The Bizapp order the Cancel button acts on: the keyed id, the id in the parcel status, or the old id of an
// order released for re-key (bizapp_order_id cleared, bizapp_keyin.rekey_of kept). Never a LOCK claim.
export function cancelTarget(r: { bizapp_order_id?: string | null; seos?: string | null; bizapp_keyin?: { rekey_of?: unknown } | null }): string {
  const id = String(r.bizapp_order_id || '');
  if (/^\d+$/.test(id)) return id;
  if (id) return '';
  const m = /Dah key in Bizapp #(\d+)/i.exec(String(r.seos || ''));
  if (m) return m[1];
  return rekeyOf(r);
}

// ---- Owner 07/12: Reprocess button (Logistic > Pending, AJWA, no tracking) -------------------------------
// Reprocess = key in a NEW Bizapp order now and put its id on this order; the automation takes over (tracking).
// Valid for three only (owner 07/12): the old Bizapp order has the BATAL note (Cancel pressed), HQ cancelled it
// (CBS), or the order was returned (isReturn: sent again whatever the old order shows). An old order still
// active in Bizapp -> Cancel first; shipped -> no reprocess (tracking written).
export function reprocessStep(st: BzState, alreadyNoted: boolean, isReturn = false): { go: 'key' } | { stop: string } {
  if (isReturn) return { go: 'key' };
  if (st.state === 'tracked') return { stop: 'tracked' };
  if (st.state === 'cancelled') return { go: 'key' };
  if (st.state === 'pending') {
    return alreadyNoted ? { go: 'key' } : { stop: 'Order Bizapp lama masih aktif (belum dibatalkan) — tekan Cancel dulu untuk tulis nota BATAL, kemudian Reprocess.' };
  }
  if (st.state === 'other') return { stop: st.why };
  return { stop: 'Order Bizapp lama tidak dijumpai dalam senarai pending atau selesai — semak Bizapp' };
}

// The order released for the key-in (rekeyOf): no Bizapp id / tracking, the old id kept in bizapp_keyin.
// A returned order (ret) goes back to Pending for the key-in; its return tracking/date are kept to undo it.
export function releaseForRekey(k: Record<string, unknown> | null | undefined, old: string, nowIso: string, cancel: unknown,
  ret?: { trk: string; date: string | null }) {
  return {
    bizapp_order_id: null as string | null,
    tracking_number: '',
    seos: `REPROCESS — key in semula (ganti #${old})`,
    ...(ret ? { delivery_status: 'Pending', date_return: null } : {}),
    bizapp_keyin: { ...(k || {}), rekey_of: old, rekey_at: nowIso, ...(cancel ? { cancel } : {}),
      ...(ret ? { rekey_why: 'return', return_trk: ret.trk, return_date: ret.date } : {}) },
  };
}

// Bizapp PENDING order for the same customer (phone or exact name) -> always held. skip = orders this run
// created + the OLD id of a Reprocess (Susu Ajwa 07/12 rule 2: any other pending order still holds).
export function pendHit(pend: BzOrder[], key: string, name: string, skip: Set<string>): BzOrder | undefined {
  return pend.find((x) => !skip.has(String(x.id)) && (String(x.hpno || '').replace(/[^0-9]/g, '').endsWith(key) || bzName(x.customername) === name));
}

// ---- Read-back after a save (Susu Ajwa 29/12) -----------------------------------------------------
// What Bizapp stored for the order just keyed, against what was sent. Kept with the key-in (bizapp_keyin.readback)
// so it can be checked later without a Bizapp login. Only letters and digits are compared (Bizapp may change case,
// spacing or punctuation). A name, phone or address that differs is named without its value (no customer data in
// the log); a field Bizapp did not send is "unseen", never a difference.
export type RbDiff = { field: 'nama' | 'telefon' | 'alamat' | 'produk' | 'nota' | 'harga' | 'jenis'; want?: string; got?: string };
export type ReadBack = { ok: boolean; diff: RbDiff[]; unseen: string[]; stored: { products: string[]; price: number | null; jenis: string; note: string } };
export function readBack(row: Record<string, unknown>, want: { name: string; hpno: string; address: string; products: string[]; note: string; price: number; jenis: string }): ReadBack {
  const an = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const seen = (k: string) => row[k] !== undefined;
  const diff: RbDiff[] = [], unseen: string[] = [];
  const cmp = (field: RbDiff['field'], ok: boolean, same: boolean, vals?: { want: string; got: string }) => {
    if (!ok) unseen.push(field); else if (!same) diff.push({ field, ...(vals || {}) });
  };
  const products = bzProducts(row as { productid?: string; productid2?: string }).sort();
  const wantP = [...want.products].sort();
  const priceSeen = seen('actualsellingprice') && row.actualsellingprice !== null && String(row.actualsellingprice).trim() !== '';
  const price = priceSeen ? Number(row.actualsellingprice) : null;
  const jenis = String(row.jenispenghantaran ?? '').trim();
  const note = String(row.noteonawb ?? '').trim();
  cmp('nama', seen('customername'), an(bzName(String(row.customername ?? ''))) === an(want.name));
  cmp('telefon', seen('hpno'), String(row.hpno ?? '').replace(/\D/g, '') === String(want.hpno).replace(/\D/g, ''));
  cmp('alamat', seen('address'), an(row.address) === an(want.address));
  cmp('produk', seen('productid'), products.join(',') === wantP.join(','), { want: wantP.join(','), got: products.join(',') });
  cmp('nota', seen('noteonawb'), an(note) === an(want.note), { want: want.note, got: note });
  cmp('harga', priceSeen, price === Number(want.price), { want: String(Number(want.price)), got: String(price) });
  cmp('jenis', seen('jenispenghantaran'), jenis === want.jenis, { want: want.jenis, got: jenis });
  return { ok: diff.length === 0, diff, unseen, stored: { products, price, jenis, note } };
}

// The OLD order of a Reprocess already has a real tracking (HQ shipped it): a new key-in would be a 2nd parcel.
export function oldShipped(list: BzOrder[], oldId: string): string {
  const o = oldId ? list.find((x) => String(x.id) === oldId) : undefined;
  const t = String(o?.trackingno || '').trim();
  return t && !/^cbs$/i.test(t) ? t : '';
}

// ---- Cancel = "BATAL - JANGAN PROSES" note on the untracked Bizapp order --------------------------
// USERAJWA cannot cancel/delete in Bizapp (the buttons fake success); only HQ can. Proven path (Susu Ajwa,
// 25/10 + 26/11): edit the order's NOTA + NOTA DI AWB via Kemaskini Tempahan, HQ then cancels it (CBS).
// TRACK_UPDATE_ORDER_MULTIPLE_NEW body, captured 07/12 (78 fields, in order): every value is copied from
// TRACK_GET_ORDER_DETAILS; only note + noteawb change. [form field, details key | null = constant as captured]
const UPD: [string, string | null, string?][] = [
  ['DOMAIN', null, ''], ['pid', null, PID], ['orderid', 'id'], ['name', 'customername'], ['address', 'address'], ['hpno', 'hpno'],
  ['email', 'email'], ['linkorderid', 'linkorderid'], ['productid1', 'productid'],
  ...Array.from({ length: 19 }, (_, i) => [`productid${i + 2}`, `productid${i + 2}`] as [string, string]),
  ['sellingprice', 'actualsellingprice'], ['actualpaidtostockistprice', 'shouldpayingprice'], ['quantity1', 'quantity'],
  ...Array.from({ length: 19 }, (_, i) => [`quantity${i + 2}`, `quantity${i + 2}`] as [string, string]),
  ['hargakospos', null, ''], ['hargakospos_id', null, '0'], ['note', null], ['noteawb', null],
  ['extra1', 'extra1'], ['extra2', 'extra2'], ['extra3', 'extra3'], ['extra4', 'extra4'], ['jenispenghantaran', 'jenispenghantaran'],
  ['kempenid', null, ''], ['fpxkey', 'fpxkey'], ['kiplekey', null, ''], ['reasonpayless', 'reasonpayless'], ['shouldpayingprice', 'shouldpayingprice'],
  ['namaservisterbuka', null, ''], ['kosservisterbuka', null, ''], ['tarikhsubmit', 'transactiondate_notime'],
  ['kosposaddtosellingprice_checkbox', 'kosposaddtosellingprice_checkbox'], ['filesattachment', null, ''], ['filesattachmentII', null, ''],
  ['filesattachmentIII', null, ''], ['kupon_id', 'kupon_id'], ['totalweight', 'totalweight'], ['typeofpayment', 'typeofpayment'],
  ['koscodkaddtosellingprice_checkbox', 'koscodkaddtosellingprice_checkbox'], ['codkprice', 'codkprice'], ['productidbundledtls', null, ''], ['TOKEN', null],
];
export const UPDATE_KEYS = UPD.map((u) => u[0]);
const MUST = ['id', 'customername', 'address', 'hpno', 'productid', 'actualsellingprice', 'shouldpayingprice', 'quantity', 'jenispenghantaran', 'transactiondate_notime', 'totalweight'];

export function batalForm(d: Record<string, unknown>, bizId: string, note: string, noteawb: string, token: string): { form: Record<string, string> } | { error: string } {
  const trk = String(d.trackingno ?? '').trim();
  if (/^cbs$/i.test(trk)) return { error: `Bizapp #${bizId} sudah dibatalkan HQ (CBS)` };
  if (trk) return { error: `Bizapp #${bizId} sudah ada tracking ${trk} — terlambat untuk batal` };
  if (String(d.id ?? '') !== bizId) return { error: `Butiran Bizapp bukan order #${bizId}` };
  if (String(d.createdby ?? '') !== PID) return { error: `Bizapp #${bizId} bukan order agen kita` };
  const empty = MUST.filter((k) => !String(d[k] ?? '').trim());
  if (empty.length) return { error: `Butiran Bizapp #${bizId} tidak lengkap (${empty.join(', ')})` };
  const form: Record<string, string> = {};
  for (const [field, key, constant] of UPD) {
    if (field === 'note') form.note = note;
    else if (field === 'noteawb') form.noteawb = noteawb;
    else if (field === 'TOKEN') form.TOKEN = token;
    else if (key === null) form[field] = constant ?? '';
    else {
      const v = d[key];
      if (v === undefined || v === null) return { error: `Butiran Bizapp #${bizId} tiada medan ${key} — tidak diubah` };
      form[field] = String(v);
    }
  }
  return { form };
}

// Bundle, price or payment type changed after the robot keyed it -> the new key (reported once), else null.
// A snapshot from before jenis was kept compares bundle + price only.
export function keyChange(k: { bundle_id?: string; price?: unknown; jenis?: string }, r: { bundle_id?: string; total_sale?: unknown; type_payment?: string | null }): string | null {
  const jenis = String(r.type_payment || '').toUpperCase() !== 'CASH' ? 'CODK' : 'POS';
  const same = k.bundle_id === r.bundle_id && Number(k.price) === Number(r.total_sale) && (!k.jenis || k.jenis === jenis);
  return same ? null : `${r.bundle_id}|${Number(r.total_sale)}|${jenis}`;
}


// The return reason jnt-track-sync wrote in nota_staff ("... | RTS 03/12: <reason>"), or ''.
const RTS_REASON = new RegExp('RTS [0-9]{2}/[0-9]{2}: ([^|]*)$');
export function returnReason(nota: string | null | undefined): string {
  const m = RTS_REASON.exec(String(nota || '').trim());
  return m ? m[1].trim() : '';
}

// A5 found HQ's J&T tracking in Bizapp: the order update. The Parcel Status says the tracking is out (owner 07/12:
// "tunggu tracking HQ" on a tracked order looked like no tracking); jnt-track-sync replaces it at J&T's first scan.
// Must never match the problem-parcel regex (stamp_problem_at trigger).
export function a5Patch(trk: string, bizId: string, dateProcessed: string | null | undefined, today: string) {
  return {
    tracking_number: trk, delivery_status: 'Shipped', bizapp_order_id: bizId,
    seos: 'J&T: Tracking dah keluar — tunggu status J&T',
    ...(dateProcessed ? {} : { date_processed: today }),
  };
}

// ---- Susu Ajwa 07/12 #5 / #6 / #12: the Bizapp done list (bulk) against PeningOrder ----------------------
// #5  an order still moving (Pending/Shipped) whose Bizapp order is now CBS or carries another AWB after we
//     wrote its tracking -> flagged for the owner, never rewritten automatically;
// #6  a USERAJWA J&T parcel no PeningOrder order carries (tracking, or the old tracking of a reprocessed
//     Return) -> orphan (a dupe that went out, an old GANTI parcel);
// #12 the same when the order carrying it is cancelled/rejected in PeningOrder but HQ shipped it anyway.
// Listed in the 23:20 report until J&T's final event; a final one older than 14 days drops off.
export type BzDoneRow = { id: string; trackingno: string; createdbypenggunaid: string; transactiondate: string; laststatusjntdelivery?: string | null };
export type PoTrk = { sale: string; nama: string; staff: string; status: string; trk: string; bizId: string; returnTrk: string };
const LIVE = new Set(['Pending', 'Shipped', 'Success', 'Return']);
const bzDate = (s: string) => { const m = /^(\d\d)\/(\d\d)\/(\d{4})/.exec(String(s || '')); return m ? Date.parse(`${m[3]}-${m[2]}-${m[1]}T00:00:00+08:00`) : NaN; };
export function bzCompare(rows: BzDoneRow[], orders: PoTrk[], ignore: string[], nowMs: number) {
  const changed: { sale: string; nama: string; staff: string; trk: string; bizId: string; why: string }[] = [];
  const orphans: { trk: string; bizId: string; date: string; status: string; po: string }[] = [];
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  for (const o of orders) {
    if (!(o.status === 'Pending' || o.status === 'Shipped') || !o.trk || !o.bizId) continue;
    const r = byId.get(o.bizId);
    if (!r) continue;
    const t = String(r.trackingno || '').trim();
    const w = { sale: o.sale, nama: o.nama, staff: o.staff, trk: o.trk, bizId: o.bizId };
    if (/^cbs$/i.test(t)) changed.push({ ...w, why: `Bizapp #${o.bizId} dibatalkan HQ (CBS) selepas tracking ${o.trk} ditulis — semak parcel, jangan key in semula tanpa semak` });
    else if (/^63\d{10}$/.test(t) && t !== o.trk) changed.push({ ...w, why: `Bizapp #${o.bizId} kini tracking ${t}, PO masih ${o.trk} — semak (tidak ditukar automatik)` });
  }
  const skip = new Set(ignore);
  for (const r of rows) {
    const t = String(r.trackingno || '').trim();
    if (r.createdbypenggunaid !== OWN_AGENT || !/^63\d{10}$/.test(t) || skip.has(t)) continue;
    // By tracking, else by Bizapp id: HQ may give the tracking after the run looked for it (29/12), and an AWB that
    // changed is already in `changed` above.
    const hit = orders.find((o) => o.trk === t || o.returnTrk === t) || orders.find((o) => !!o.bizId && o.bizId === String(r.id));
    if (hit && LIVE.has(hit.status)) continue;
    const status = String(r.laststatusjntdelivery || '').trim();
    if (/^(Delivered|Returned)/i.test(status) && nowMs - bzDate(r.transactiondate) > 14 * 864e5) continue;
    orphans.push({ trk: t, bizId: String(r.id), date: String(r.transactiondate || '').slice(0, 10), status, po: hit ? `${hit.sale} ${hit.status}` : '' });
  }
  return { changed, orphans };
}

// ---- 29/12/2026: the bulk check reads a part per run ------------------------------------------------
// Since Bizapp's 23/12 change one read of the whole "6322" range (1,300+ rows of every agent) takes ~50 s and
// times out. The done list is read by 6-digit J&T prefix instead (~50 rows, ~3 s each), as many as the run has
// time left for, and what a run could not read is carried over from the last run.
const pre6 = (t: string) => (/^63\d{10}$/.test(String(t || '').trim()) ? String(t).trim().slice(0, 6) : '');
// Prefixes worth reading: orders still moving, orders of the last days (sinceYmd), parcels already listed as
// orphans. Order: the newest four, the next two after the newest (a new range starts there before PeningOrder
// has any tracking in it), then the rest — those the last run did not read first.
export function bulkPrefixes(orders: { status: string; trk: string; date: string }[], carryTrks: string[], lastRead: string[], sinceYmd: string): { list: string[]; known: string[] } {
  const known = new Set<string>(), want = new Set<string>();
  for (const o of orders) {
    const p = pre6(o.trk);
    if (!p) continue;
    known.add(p);
    if (o.status === 'Pending' || o.status === 'Shipped' || String(o.date || '') >= sinceYmd) want.add(p);
  }
  for (const t of carryTrks) { const p = pre6(t); if (p) want.add(p); }
  if (!known.size) return { list: [], known: [] };
  const desc = [...want].sort().reverse();
  const top = Number([...known].sort().pop());
  const head = desc.slice(0, 4), rest = desc.slice(4);
  const last = new Set(lastRead);
  const list = [...head, String(top + 1), String(top + 2), ...rest.filter((p) => !last.has(p)), ...rest.filter((p) => last.has(p))];
  return { list: [...new Set(list)], known: [...known] };
}
// Orders still moving whose prefix was read but whose Bizapp order was not among the rows: its tracking there is no
// longer the one PeningOrder has (CBS, or another AWB) — looked up one by one by Bizapp id, a few per run.
export function bulkMissing(orders: PoTrk[], read: string[], seenBiz: Set<string>, max: number): string[] {
  const got = new Set(read);
  return orders.filter((o) => (o.status === 'Pending' || o.status === 'Shipped') && o.bizId && got.has(pre6(o.trk)) && !seenBiz.has(o.bizId))
    .map((o) => o.bizId).slice(0, max);
}
type BzFound = ReturnType<typeof bzCompare>;
// This run's findings plus the last run's for what this run did not read: an orphan whose prefix was not read (and
// that no live order carries now), a changed order whose Bizapp row was not seen (and that is still moving).
export function bzCarry(prev: { changed?: BzFound['changed']; orphans?: BzFound['orphans'] } | null, now: BzFound, read: string[], seenBiz: Set<string>, orders: PoTrk[]): BzFound & { carried: number } {
  const got = new Set(read);
  const keepC = (prev?.changed || []).filter((c) => !seenBiz.has(String(c.bizId)) && !now.changed.some((n) => n.sale === c.sale) &&
    orders.some((o) => o.sale === c.sale && o.trk === c.trk && o.bizId === c.bizId && (o.status === 'Pending' || o.status === 'Shipped')));
  const keepO = (prev?.orphans || []).filter((x) => !got.has(pre6(x.trk)) && !now.orphans.some((n) => n.trk === x.trk) &&
    !orders.some((o) => (o.trk === x.trk || o.returnTrk === x.trk) && LIVE.has(o.status)));
  return { changed: [...now.changed, ...keepC], orphans: [...now.orphans, ...keepO], carried: keepC.length + keepO.length };
}
