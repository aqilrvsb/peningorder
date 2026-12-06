// Pure AL KAUSSAR sheet rules (PROCESS_RUNBOOK Part B + Susu Ajwa session 2026-12-06).
// Erasable TypeScript only: Deno runs it in the edge function, `node --test` runs the tests.
// Times: webhook_logs.created_at / remittedAt, shown in Malaysia time (UTC+8).

export type Ev = { sg: string; st: string; at: Date }; // STATUS_UPDATED webhook rows
export type Remit = { at: Date };
export type Fail = { reason: string; dp: string } | null; // latest failed attempt from tracking.my
export type ParcelState = { B: string; J: string; K: string; L: string; M: string };
export type Block = { row: number; col: number; values: string[][] };
export type AddrRow = { address_customer?: string | null; postcode_customer?: string | null; city_customer?: string | null; state_customer?: string | null };
export type KOrder = AddrRow & {
  date_order: string; tracking_number: string; type_payment: string; total_sale: number;
  name_customer: string; phone_customer: string; receipt_payment_url: string | null;
};

export const FIRST_DATA_ROW = 7;
export const K_VALUES = ['Sampai', 'Dalam perjalanan', 'Gagal hantar', 'Menunggu pickup', 'Return'];

const myt = (d: Date) => new Date(d.getTime() + 8 * 3600_000).toISOString(); // "YYYY-MM-DDTHH:MM..."
const ddmm = (d: Date) => { const s = myt(d); return `${s.slice(8, 10)}/${s.slice(5, 7)}`; };
const ddmmyyyy = (d: Date) => { const s = myt(d); return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`; };
const hhmm = (d: Date) => myt(d).slice(11, 16);
const hub = (st: string) => (/hub\s+([A-Z0-9]+)/i.exec(st || '') || [])[1] || '';

export function parcelState(evIn: Ev[], remit: Remit | null, fail: Fail, payment: string): ParcelState {
  const ev = [...evIn].sort((a, b) => a.at.getTime() - b.at.getTime());
  const pick = ev.find((e) => e.sg === 'Picked up');
  const ret = ev.find((e) => /return/i.test(e.sg) || /return/i.test(e.st));
  const delivered = ev.find((e) => e.sg === 'Delivered' && !(ret && ret.at <= e.at));
  const fails = ev.filter((e) => e.sg === 'Problematic Processing' && (!delivered || e.at < delivered.at));
  const last = ev[ev.length - 1];
  const dates = fails.map((e) => ddmm(e.at)).join(', ');
  const failText = `Gagal hantar ${fails.length}x${fail?.reason ? `: ${fail.reason}` : ''} (${dates})${fail?.dp ? ` - ${fail.dp}` : ''}`;

  let J: string, K: string;
  if (ret && !delivered) {
    K = 'Return';
    J = `Return ${ddmm(ret.at)}: ${fail?.reason || ret.st}`;
  } else if (delivered) {
    K = 'Sampai';
    J = `Sampai ${ddmm(delivered.at)} (${hhmm(delivered.at)})` + (fails.length ? ` - selepas gagal hantar ${fails.length}x (${dates})` : '');
  } else if (fails.length) {
    K = 'Gagal hantar';
    const lastFail = fails[fails.length - 1];
    J = last.sg === 'On Delivery' && last.at > lastFail.at
      ? `Sedang dihantar hari ini ${ddmm(last.at)} (cubaan ke-${fails.length + 1}). ${failText}`
      : failText;
  } else if (last) {
    K = 'Dalam perjalanan';
    const when = `${ddmm(last.at)} ${hhmm(last.at)}`;
    if (last.sg === 'On Delivery') J = `Sedang dihantar hari ini ${ddmm(last.at)} (${hhmm(last.at)})`;
    else if (last.sg === 'Picked up') J = hub(last.st) ? `Diambil J&T - hub ${hub(last.st)} (${when})` : `Diambil J&T (${when})`;
    else if (/arrived hub/i.test(last.st) && hub(last.st)) J = `Sampai di hub ${hub(last.st)} (${when})`;
    else if (/departed to hub/i.test(last.st) && hub(last.st)) J = `Dalam perjalanan - ke hub ${hub(last.st)} (${when})`;
    else J = `Dalam perjalanan (${when})`;
  } else {
    K = 'Menunggu pickup';
    J = 'Menunggu pickup J&T';
  }

  let L = '', M = '';
  if (String(payment).toUpperCase() === 'CASH') { L = '✔ CASH'; M = 'Rujuk Resit'; }
  else if (remit) { L = '✔ COD'; M = `${ddmmyyyy(remit.at)} ${hhmm(remit.at)}`; }
  else if (K === 'Sampai') L = 'Tunggu remit';
  else if (K === 'Return') L = '-';

  return { B: pick ? ddmmyyyy(pick.at) : '', J, K, L, M };
}

const cleanName = (s: string) => String(s || '').trim().replace(/\s+/g, ' ');
function sheetPhone(s: string): string {
  let d = String(s || '').replace(/\D/g, '');
  if (d.startsWith('0')) d = '6' + d;
  else if (d.startsWith('1')) d = '60' + d;
  return d;
}

// A..M for a new sheet row (N/O are never written).
export function newRow(o: KOrder, s: ParcelState): (string | number)[] {
  const [y, m, d] = String(o.date_order).slice(0, 10).split('-');
  const cash = String(o.type_payment).toUpperCase() === 'CASH';
  return [`${d}/${m}/${y}`, s.B, String(o.tracking_number).trim(), cash ? 'CASH' : 'COD', Number(o.total_sale),
    cleanName(o.name_customer), sheetPhone(o.phone_customer), sheetAddress(o),
    cash ? (o.receipt_payment_url || '-') : '-', s.J, s.K, s.L, s.M];
}

// Patches for an existing row (current = display values A..O). B only when blank; J of a row
// that is already final (Sampai/Return, unchanged) is left as written; never N/O; never rows 1-6.
export function cellPatches(rowNo: number, current: string[], want: ParcelState): Block[] {
  if (!(rowNo >= FIRST_DATA_ROW)) throw new Error(`row ${rowNo} is protected`);
  const cur = (i: number) => String(current[i] ?? '');
  const frozenJ = (cur(10) === 'Sampai' || cur(10) === 'Return') && cur(10) === want.K;
  const desired: Record<number, string> = {
    2: cur(1) === '' ? want.B : cur(1),
    10: frozenJ ? cur(9) : want.J,
    11: want.K, 12: want.L, 13: want.M,
  };
  const changed = Object.keys(desired).map(Number).filter((c) => desired[c] !== cur(c - 1)).sort((a, b) => a - b);
  const blocks: Block[] = [];
  for (const c of changed) {
    const lastBlock = blocks[blocks.length - 1];
    if (lastBlock && lastBlock.col + lastBlock.values[0].length === c) lastBlock.values[0].push(desired[c]);
    else blocks.push({ row: rowNo, col: c, values: [[desired[c]]] });
  }
  return blocks;
}

// Address tidy — keep IDENTICAL to bzAddress in ../ajwa-keyin/logic.ts (functions deploy self-contained).
export const sheetAddress = (r: AddrRow) => bzAddress(r);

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
function bzAddress(r: AddrRow): string {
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

