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
  else if (remit && K === 'Sampai') { L = '✔ COD'; M = `${ddmmyyyy(remit.at)} ${hhmm(remit.at)}`; } // ✔ only once Sampai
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

// The box (row 2) recomputed from the data rows with the owner's formulas: Total = SUM(E);
// Collection = CASH (any K) + COD Sampai; Return = K Return (any payment); Remaining = COD not Sampai/Return.
const money = (s: unknown) => Number(String(s ?? '').replace(/[^0-9.\-]/g, '')) || 0;
export function boxCalc(values: string[][]) {
  const data = values.slice(FIRST_DATA_ROW - 1).filter((r) => String(r?.[2] ?? '').trim());
  const sum = (f: (r: string[]) => boolean) => Math.round(data.filter(f).reduce((s, r) => s + money(r[4]), 0) * 100) / 100;
  return {
    total: sum(() => true),
    collection: sum((r) => r[3] === 'CASH' || (r[3] === 'COD' && r[10] === 'Sampai')),
    returned: sum((r) => r[10] === 'Return'),
    remaining: sum((r) => r[3] === 'COD' && r[10] !== 'Sampai' && r[10] !== 'Return'),
    orders: data.length,
  };
}

// After a live append, on a fresh read: the Table must end at the last data row and every appended
// tracking must be in column C of the row the proxy reported.
export function appendCheck(read: { values: string[][]; tableEnd: number; lastDataRow: number }, appended: { row: number; trk: string }[]): string[] {
  const errs: string[] = [];
  if (read.tableEnd !== read.lastDataRow) errs.push(`Table berakhir di baris ${read.tableEnd} tapi data di baris ${read.lastDataRow} — semak filter sheet`);
  for (const a of appended) {
    if (String(read.values[a.row - 1]?.[2] ?? '').trim() !== a.trk) errs.push(`Baris baru ${a.trk} tiada di baris ${a.row} selepas ditambah — semak sheet`);
  }
  return errs;
}

// Address tidy — keep IDENTICAL to bzAddress in ../ajwa-keyin/logic.ts (functions deploy self-contained).
export const sheetAddress = (r: AddrRow) => bzAddress(r);

const STATE_ALIASES: Record<string, string[]> = {
  'PULAU PINANG': ['PULAU PINANG', 'P. PINANG', 'P.PINANG', 'PENANG'],
  'KUALA LUMPUR': ['WILAYAH PERSEKUTUAN KUALA LUMPUR', 'W.P. KUALA LUMPUR', 'WP KUALA LUMPUR', 'KUALA LUMPUR'],
  'NEGERI SEMBILAN': ['NEGERI SEMBILAN', 'N. SEMBILAN', 'N.SEMBILAN', 'N SEMBILAN', 'NS'],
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
  const trimTail = (x: string) => {
    let prev = '';
    while (prev !== x) { prev = x; x = x.replace(/[\s,.|]+$/, '').replace(/(,\s*|\s+)MALAYSIA$/, ''); }
    return x === 'MALAYSIA' ? '' : x;
  };
  let s = String(r.address_customer || '').toUpperCase().replace(/\r?\n+/g, ', ').replace(/\s+/g, ' ');
  s = trimTail(s.replace(/\s*,[\s,]*/g, ', ').replace(/^[\s,]+/, ''));

  const pc = String(r.postcode_customer || '').replace(/\D/g, '');
  const city = String(r.city_customer || '').toUpperCase().replace(/\s+/g, ' ').trim();
  const st = String(r.state_customer || '').toUpperCase().replace(/\s+/g, ' ').trim();
  const aliases = STATE_ALIASES[st] || (st ? [st] : []);

  const alt = aliases.map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  // "PAHANG D.MAKMUR", "NEGERI SEMBILAN DARUL KHUSUS": the state's title is dropped.
  if (alt) s = trimTail(s.replace(new RegExp(`(^|[^A-Z0-9])(${alt})[\\s,.]*(?:D(?:ARUL)?\\.?\\s*(?:MAKMUR|KHUSUS|AMAN|TAKZIM|TA'ZIM|RIDZUAN|NAIM|IMAN|EHSAN)|INDERA KAYANGAN)$`), '$1$2'));

  // "... 81000 KULAI JOHOR 81000 JOHOR": the order form often repeats "postcode STATE" at the end.
  if (pc && aliases.length) {
    const m = new RegExp(`[\\s,.]+${pc},?\\s*(?:${alt})$`).exec(s);
    if (m && lastWordIdx(s.slice(0, m.index), pc) >= 0) s = trimTail(s.slice(0, m.index));
  }
  const canon = STATE_ALIASES[st] ? st : ''; // full state name to write for a short alias
  const join = (a: string, b: string) => (a ? a.replace(/[\s,]+$/, '') + ', ' + b : b);
  // "KUALA TERENGGANU", "JALAN KUALA KEDAH": the state word ends a place name, it is not the state part.
  const kualaBefore = (b: string) => /(^|[\s,])KUALA$/.test(b.replace(/\s+$/, ''));

  // A "city" / "state" segment repeated later (often the address typed twice) is kept once, at the end.
  const segs = s.split(', ');
  const later = (i: number) => segs.slice(i + 1).map((x) => x.replace(/^\d{5}\s+/, ''));
  s = segs.filter((seg, i) => !((seg === city || aliases.includes(seg)) && later(i).includes(seg))).join(', ');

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
    else if (a && !kualaBefore(s.slice(0, s.length - a.length))) s = join(join(s.slice(0, s.length - a.length), city ? `${pc} ${city}` : pc), a);
    else s = join(s, city ? `${pc} ${city}` : pc);
  }
  // "17700, JELI" / "91207., TAWAU" -> "17700 JELI"
  if (pc) s = s.replace(new RegExp(`(^|[^0-9])${pc}[.,]+\\s*(?=[A-Z])`), `$1${pc} `);

  // A bare postcode (nothing or only the state after it) gets the city: moved from the end of the part
  // before it ("TAMAN B KAJANG, 43000 SELANGOR" -> "TAMAN B, 43000 KAJANG, SELANGOR"), else added when the
  // city is not in the address ("24000, TERENGGANU" -> "24000 KEMAMAN, TERENGGANU"). Clean city field only;
  // never for the federal territories ("56000 KUALA LUMPUR" stays). Susu Ajwa regression 2026-12-06.
  const cleanCity = !!city && !/\d/.test(city) && !aliases.includes(city) &&
    !aliases.some((a) => { const i = lastWordIdx(city, a); return i >= 0 && !kualaBefore(city.slice(0, i)); });
  if (pc && cleanCity && !['KUALA LUMPUR', 'PUTRAJAYA', 'LABUAN'].includes(canon || st)) {
    const p = lastWordIdx(s, pc);
    const after = p >= 0 ? s.slice(p + pc.length).replace(/^[\s,.]+/, '') : '';
    if (p >= 0 && (!after || aliases.includes(after))) {
      let head = s.slice(0, p).replace(/[\s,]+$/, '');
      let town = city;
      const moved = head.endsWith(city) && !isWordChar(head[head.length - city.length - 1]);
      if (moved) {
        head = head.slice(0, head.length - city.length).replace(/\s+$/, '');
        // "PELABUHAN KLANG", "SG BULOH": a town prefix travels with the city
        const pre = /(^|[\s,])((?:PELABUHAN|BANDAR|KUALA|SUNGAI|SG|BUKIT|BKT|BATU|PULAU|TANJUNG|TG|KOTA|TELUK|PASIR|AYER|AIR|SIMPANG|ALOR|LUBUK|PENGKALAN|PEKAN|PORT)\.?)$/.exec(head);
        if (pre) { town = `${pre[2]} ${city}`; head = head.slice(0, head.length - pre[2].length); }
        head = head.replace(/[\s,]+$/, '');
      }
      if (moved || lastWordIdx(s, city) < 0) s = `${head ? head + ', ' : ''}${pc} ${town}${after ? ', ' + after : ''}`;
    }
  }

  // State: always the last part, as ", STATE" (full name). Not split off when it is the city itself
  // right after the postcode ("56000 KUALA LUMPUR"); appended after a KUALA place name.
  if (aliases.length) {
    const p2 = pc ? lastWordIdx(s, pc) : -1;
    const tail = p2 >= 0 ? s.slice(p2) : s;
    const a = aliases.some((x) => lastWordIdx(tail, x) >= 0) ? endAlias(s, aliases) : undefined;
    if (a) {
      const before = s.slice(0, s.length - a.length).replace(/\s+$/, '');
      const full = canon || a;
      if (kualaBefore(before)) s = `${s}, ${full}`;
      else if (!before) s = full;
      else if (before.endsWith(',') || (pc && before.endsWith(pc))) s = `${before} ${full}`;
      else s = `${before}, ${full}`;
    } else if (!aliases.some((x) => lastWordIdx(tail, x) >= 0)) {
      s = join(s, st);
    }
  }
  return s;
}

