// Pure AL KAUSSAR sheet rules (PROCESS_RUNBOOK Part B + Susu Ajwa session 2026-12-06).
// Erasable TypeScript only: Deno runs it in the edge function, `node --test` runs the tests.
// Times: webhook_logs.created_at / remittedAt, shown in Malaysia time (UTC+8).

export type Ev = { sg: string; st: string; at: Date }; // STATUS_UPDATED webhook rows
export type Remit = { at: Date };
export type Fail = { reason: string; dp: string } | null; // latest failed attempt from tracking.my
export type ParcelState = { B: string; J: string; K: string; L: string; M: string };
export type Block = { row: number; col: number; values: string[][] };
import { tidyAddress, type AddrRow, type Gaz } from './address.ts';
export { makeGaz } from './address.ts';
export type { AddrRow, Gaz } from './address.ts';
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
export function newRow(o: KOrder, s: ParcelState, gaz?: Gaz): (string | number)[] {
  const [y, m, d] = String(o.date_order).slice(0, 10).split('-');
  const cash = String(o.type_payment).toUpperCase() === 'CASH';
  return [`${d}/${m}/${y}`, s.B, String(o.tracking_number).trim(), cash ? 'CASH' : 'COD', Number(o.total_sale),
    cleanName(o.name_customer), sheetPhone(o.phone_customer), sheetAddress(o, gaz),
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

// Address tidy: ./address.ts is a byte-identical copy of ../ajwa-keyin/address.ts (drift test). The sheet has no
// note column, so a delivery instruction stays at the end of column H in brackets (never dropped).
export const sheetAddress = (r: AddrRow, gaz?: Gaz) => { const t = tidyAddress(r, gaz); return t.note ? `${t.address} (${t.note})` : t.address; };

// ---- Report helpers (Susu Ajwa cadence: each run sends news only; the daily report has the full picture) ----
// Data rows' status counts and Tunggu remit (count + RM of column E) — for the daily report.
export function sheetStats(values: string[][]) {
  const byK: Record<string, number> = {};
  let n = 0, rm = 0;
  for (let i = FIRST_DATA_ROW - 1; i < values.length; i++) {
    const c = values[i] || [];
    if (!String(c[2] ?? '').trim()) continue;
    const k = String(c[10] ?? '').trim() || '-';
    byK[k] = (byK[k] || 0) + 1;
    if (String(c[11] ?? '').trim() === 'Tunggu remit') { n++; rm += money(c[4]); }
  }
  return { byK, tunggu: { n, rm: Math.round(rm * 100) / 100 } };
}

// News this run: parcels that just became Gagal hantar (call) or Return.
export function kNews<F extends { sale: string }>(changes: { sale: string; to: string }[], appended: { sale: string; K: string }[], fails: F[]) {
  const newFail = new Set([...changes.filter((c) => c.to === 'Gagal hantar'), ...appended.filter((a) => a.K === 'Gagal hantar')].map((x) => x.sale));
  return {
    fails: fails.filter((f) => newFail.has(f.sale)),
    returns: [...changes.filter((c) => c.to === 'Return'), ...appended.filter((a) => a.K === 'Return')],
  };
}

// One line per ParcelDaily remit batch (same remit time = one bank credit).
export function remitGroups(remits: { at: string; jualan: number }[]) {
  const m = new Map<string, { at: string; n: number; total: number }>();
  for (const r of remits) { const b = m.get(r.at) || { at: r.at, n: 0, total: 0 }; b.n++; b.total += Number(r.jualan) || 0; m.set(r.at, b); }
  return [...m.values()];
}

// Owner's WhatsApp per run (2026-12-06, owner: "bila masuk new order update dekat sheet... saya xnk recent
// perubahan tu"): only the NEW rows added to the sheet this run.
export function sheetUpdateMessage(appended: { row: number | string; sale: string; nama: string; K: string }[]): string | null {
  if (!appended.length) return null;
  const rows = [...appended].sort((a, b) => Number(a.row) - Number(b.row));
  return [`📄 AL KAUSSAR sheet dikemas kini (${rows.length} baris)`, ...rows.map((a) => `Baris ${a.row} ${a.sale} ${a.nama} — baru ditambah (${a.K})`)].join(NL);
}
const NL = String.fromCharCode(10);

// Owner 2026-12-06: "untuk kausar semua trigger berlaku selepas di shipped manual". An order enters / is
// updated in the sheet only after Logistic has shipped it (Pending with a booked tracking = not yet).
export function sheetReady(status: string | null | undefined): boolean {
  return status === 'Shipped' || status === 'Success' || status === 'Return';
}

// Owner 10/12 (away a week): the retry cron (20 and 40 min after each slot) re-runs only when the latest
// live run failed (e.g. the Google Sheet proxy timed out) or no live run happened in the last 3 h.
export function retryNeeded(last: { created_at: string; summary?: { errors?: unknown[] } | null } | null, nowMs: number): boolean {
  if (!last || nowMs - Date.parse(last.created_at) > 3 * 36e5) return true;
  return (last.summary?.errors || []).length > 0;
}
