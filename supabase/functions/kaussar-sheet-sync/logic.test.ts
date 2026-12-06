// Run: node --test supabase/functions/kaussar-sheet-sync/logic.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parcelState, newRow, cellPatches, sheetAddress, appendCheck, boxCalc } from './logic.ts';

// MYT = UTC+8, so '2026-12-06T01:56:00Z' is 06/12 09:56 MYT.
const ev = (sg: string, st: string, iso: string) => ({ sg, st, at: new Date(iso) });
const pick = ev('Picked up', 'Parcel has been picked up by J&T, hub SGR497', '2026-12-05T10:30:00Z');

test('no webhook yet: waiting for J&T pickup', () => {
  assert.deepEqual(parcelState([], null, null, 'COD'), { B: '', J: 'Menunggu pickup J&T', K: 'Menunggu pickup', L: '', M: '' });
});

test('picked up: B gets the pickup date, J names the hub', () => {
  const s = parcelState([pick], null, null, 'COD');
  assert.equal(s.B, '05/12/2026');
  assert.equal(s.J, 'Diambil J&T - hub SGR497 (05/12 18:30)');
  assert.equal(s.K, 'Dalam perjalanan');
});

test('in transit: arrived / departed hub', () => {
  assert.equal(parcelState([pick, ev('In transit', 'Parcel has arrived hub JHR7438', '2026-12-05T23:11:00Z')], null, null, 'COD').J,
    'Sampai di hub JHR7438 (06/12 07:11)');
  const d = parcelState([pick, ev('In transit', 'Parcel has departed to hub SGR293', '2026-12-05T23:09:00Z')], null, null, 'COD');
  assert.equal(d.J, 'Dalam perjalanan - ke hub SGR293 (06/12 07:09)');
  assert.equal(d.K, 'Dalam perjalanan');
  assert.equal(parcelState([pick, ev('In transit', 'Parcel has departed to hub ', '2026-12-05T23:09:00Z')], null, null, 'COD').J,
    'Dalam perjalanan (06/12 07:09)');
});

test('on delivery today', () => {
  const s = parcelState([pick, ev('On Delivery', 'Parcel on its way for delivery', '2026-12-06T01:15:00Z')], null, null, 'COD');
  assert.equal(s.J, 'Sedang dihantar hari ini 06/12 (09:15)');
  assert.equal(s.K, 'Dalam perjalanan');
});

test('delivered COD: Sampai + Tunggu remit', () => {
  const s = parcelState([pick, ev('Delivered', 'Parcel has been received', '2026-12-06T01:56:00Z')], null, null, 'COD');
  assert.deepEqual(s, { B: '05/12/2026', J: 'Sampai 06/12 (09:56)', K: 'Sampai', L: 'Tunggu remit', M: '' });
});

test('delivered after a failed attempt keeps the history', () => {
  const s = parcelState([pick,
    ev('Problematic Processing', 'Failed delivery attempt, pending another delivery', '2026-12-02T06:00:00Z'),
    ev('On Delivery', 'Parcel on its way for delivery', '2026-12-03T02:00:00Z'),
    ev('Delivered', 'Parcel has been received', '2026-12-03T11:19:00Z')], null, { reason: 'x', dp: 'DP Y' }, 'COD');
  assert.equal(s.J, 'Sampai 03/12 (19:19) - selepas gagal hantar 1x (02/12)');
  assert.equal(s.K, 'Sampai');
});

const fail1 = ev('Problematic Processing', 'Failed delivery attempt, pending another delivery', '2026-12-06T06:00:00Z');
const why = { reason: 'Penerima minta hantar pada masa yang lain', dp: 'DP CDC LARKIN 334' };

test('failed attempt: reason + DP from tracking.my', () => {
  const s = parcelState([pick, fail1], null, why, 'COD');
  assert.equal(s.J, 'Gagal hantar 1x: Penerima minta hantar pada masa yang lain (06/12) - DP CDC LARKIN 334');
  assert.equal(s.K, 'Gagal hantar');
  assert.equal(s.L, '');
});

test('failed attempt without a reason still reports the count and dates', () => {
  assert.equal(parcelState([pick, fail1], null, null, 'COD').J, 'Gagal hantar 1x (06/12)');
});

test('out for delivery again after a failure: K stays Gagal hantar', () => {
  const s = parcelState([pick, fail1, ev('On Delivery', 'Parcel on its way for delivery', '2026-12-07T01:00:00Z')], null, why, 'COD');
  assert.equal(s.J, 'Sedang dihantar hari ini 07/12 (cubaan ke-2). Gagal hantar 1x: Penerima minta hantar pada masa yang lain (06/12) - DP CDC LARKIN 334');
  assert.equal(s.K, 'Gagal hantar');
});

test('COD remitted: tick + remit time in MYT', () => {
  const s = parcelState([pick, ev('Delivered', 'Parcel has been received', '2026-12-02T06:22:00Z')], { at: new Date('2026-12-04T06:43:00Z') }, null, 'COD');
  assert.equal(s.L, '✔ COD');
  assert.equal(s.M, '04/12/2026 14:43');
});

// Susu Ajwa 2d: ✔ COD only on a Sampai row (a remit seen before the Delivered event waits for it).
test('COD remit without a Delivered event yet: no tick until K is Sampai', () => {
  const s = parcelState([pick], { at: new Date('2026-12-04T06:43:00Z') }, null, 'COD');
  assert.equal(s.K, 'Dalam perjalanan');
  assert.equal(s.L, '');
  assert.equal(s.M, '');
});

// Susu Ajwa 2e: a CASH parcel that comes back keeps ✔ CASH / Rujuk Resit (the money was received).
test('CASH return keeps ✔ CASH + Rujuk Resit, only J/K change', () => {
  const s = parcelState([pick, ev('Returned', 'Parcel returned to sender', '2026-12-08T03:00:00Z')], null, null, 'CASH');
  assert.equal(s.K, 'Return');
  assert.equal(s.L, '✔ CASH');
  assert.equal(s.M, 'Rujuk Resit');
});

test('CASH rows are ticked from the start', () => {
  const s = parcelState([], null, null, 'CASH');
  assert.equal(s.L, '✔ CASH');
  assert.equal(s.M, 'Rujuk Resit');
});

test('return: K Return, COD L "-", M blank', () => {
  const s = parcelState([pick, fail1, ev('Returned', 'Parcel returned to sender', '2026-12-08T03:00:00Z')], null, why, 'COD');
  assert.equal(s.K, 'Return');
  assert.equal(s.L, '-');
  assert.equal(s.M, '');
  assert.equal(s.J, 'Return 08/12: Penerima minta hantar pada masa yang lain');
});

const row = (o: Partial<Record<string, string>>) => {
  const r = ['06/12/2026', '06/12/2026', '632200000001', 'COD', 'RM299.00', 'A', '60123456789', 'X', '-', 'Sampai 06/12 (09:56)', 'Sampai', 'Tunggu remit', '', 'FINANCE', ''];
  const idx: Record<string, number> = { B: 1, J: 9, K: 10, L: 11, M: 12 };
  for (const [k, v] of Object.entries(o)) r[idx[k]] = v as string;
  return r;
};

test('cellPatches: an up-to-date row needs nothing', () => {
  assert.deepEqual(cellPatches(20, row({}), { B: '06/12/2026', J: 'Sampai 06/12 (09:56)', K: 'Sampai', L: 'Tunggu remit', M: '' }), []);
});

test('cellPatches: a final row keeps its old-format J, only L/M change', () => {
  const cur = row({ J: 'Sampai 26/11 - Penerima sendiri (DP PRK388)' });
  assert.deepEqual(cellPatches(9, cur, { B: '06/12/2026', J: 'Sampai 26/11 (10:00)', K: 'Sampai', L: '✔ COD', M: '30/11/2026 14:32' }),
    [{ row: 9, col: 12, values: [['✔ COD', '30/11/2026 14:32']] }]);
});

test('cellPatches: B is filled only when blank, never overwritten', () => {
  const want = { B: '05/12/2026', J: 'Sampai 06/12 (09:56)', K: 'Sampai', L: 'Tunggu remit', M: '' };
  assert.deepEqual(cellPatches(20, row({ B: '' }), want), [{ row: 20, col: 2, values: [['05/12/2026']] }]);
  assert.deepEqual(cellPatches(20, row({ B: '04/12/2026' }), want), []);
});

test('cellPatches: an in-flight row gets J..M rewritten as one block, never N/O', () => {
  const cur = row({ J: 'Menunggu pickup J&T', K: 'Menunggu pickup', L: '' });
  const p = cellPatches(30, cur, { B: '06/12/2026', J: 'Dalam perjalanan - ke hub X (06/12 07:09)', K: 'Dalam perjalanan', L: '', M: '' });
  assert.deepEqual(p, [{ row: 30, col: 10, values: [['Dalam perjalanan - ke hub X (06/12 07:09)', 'Dalam perjalanan']] }]);
  assert.ok(p.every((b) => b.col + b.values[0].length - 1 <= 13));
});

test('cellPatches: rows 1-6 are refused', () => {
  assert.throws(() => cellPatches(3, row({}), { B: '', J: 'x', K: 'Sampai', L: '', M: '' }));
});

test('newRow: 13 cells A..M with text phone and numeric Jualan', () => {
  const s = { B: '', J: 'Menunggu pickup J&T', K: 'Menunggu pickup', L: '', M: '' };
  const r = newRow({ date_order: '2026-12-06', tracking_number: '632200000012', type_payment: 'COD', total_sale: 299,
    name_customer: ' PELANGGAN  UJIAN ', phone_customer: '0104000002', receipt_payment_url: null,
    address_customer: '18 JALAN P,43800 DENGKIL', postcode_customer: '43800', city_customer: 'Dengkil', state_customer: 'SELANGOR' }, s);
  assert.deepEqual(r, ['06/12/2026', '', '632200000012', 'COD', 299, 'PELANGGAN UJIAN', '60104000002',
    '18 JALAN P, 43800 DENGKIL, SELANGOR', '-', 'Menunggu pickup J&T', 'Menunggu pickup', '', '']);
});

test('newRow: CASH carries the receipt URL in I', () => {
  const s = { B: '', J: 'Menunggu pickup J&T', K: 'Menunggu pickup', L: '✔ CASH', M: 'Rujuk Resit' };
  const r = newRow({ date_order: '2026-12-01', tracking_number: '632200000002', type_payment: 'CASH', total_sale: 199,
    name_customer: 'B', phone_customer: '60123456789', receipt_payment_url: 'https://x/r.jpg',
    address_customer: 'A, 11900 BAYAN LEPAS, PENANG', postcode_customer: '11900', city_customer: 'Bayan Lepas', state_customer: 'PULAU PINANG' }, s);
  assert.equal(r[3], 'CASH');
  assert.equal(r[8], 'https://x/r.jpg');
  assert.equal(r[11], '✔ CASH');
  assert.equal(r[12], 'Rujuk Resit');
});

// Box row 2 = the owner's formulas (Susu Ajwa 2026-12-06): Collection = SUMIFS(E,D,"CASH") +
// SUMIFS(E,D,"COD",K,"Sampai"); Return = SUMIFS(E,K,"Return"); Remaining = COD not Sampai/Return.
// A CASH Return therefore counts in BOTH Collection and Return.
test('boxCalc follows the sheet formulas, CASH Return in both Collection and Return', () => {
  const r = (d: string, e: string, k: string) => ['', '', 'T' + Math.random(), d, e, '', '', '', '', '', k, '', '', '', ''];
  const values: string[][] = [[], ['RM0.00'], [], [], [], [],
    r('COD', 'RM299.00', 'Sampai'), r('COD', 'RM199.00', 'Dalam perjalanan'), r('COD', 'RM130.00', 'Return'),
    r('CASH', 'RM199.00', 'Sampai'), r('CASH', 'RM99.00', 'Return'), ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '']];
  assert.deepEqual(boxCalc(values), { total: 926, collection: 597, returned: 229, remaining: 199, orders: 5 });
});

// appendCheck runs on the re-read after a live append (the proxy's own post-append lastDataRow is stale:
// SpreadsheetApp still sees the sheet as it was before the Sheets-API append in the same execution).
const sheetOf = (rows: Record<number, string>, lastRow: number) => {
  const values: string[][] = [];
  for (let r = 1; r <= lastRow; r++) values.push(['', '', rows[r] ?? '']);
  return values;
};
test('appendCheck: appended rows read back at their rows, inside the Table -> no error', () => {
  const values = sheetOf({ 7: 'A1', 8: 'T1', 9: 'T2' }, 9);
  assert.deepEqual(appendCheck({ values, tableEnd: 9, lastDataRow: 9 }, [{ row: 8, trk: 'T1' }, { row: 9, trk: 'T2' }]), []);
});
test('appendCheck: the Table ending above the data is reported', () => {
  const values = sheetOf({ 7: 'A1', 8: 'T1' }, 8);
  assert.deepEqual(appendCheck({ values, tableEnd: 7, lastDataRow: 8 }, [{ row: 8, trk: 'T1' }]),
    ['Table berakhir di baris 7 tapi data di baris 8 — semak filter sheet']);
});
test('appendCheck: an appended tracking missing from its row is reported', () => {
  const values = sheetOf({ 7: 'A1', 8: 'X9' }, 8);
  assert.deepEqual(appendCheck({ values, tableEnd: 8, lastDataRow: 8 }, [{ row: 8, trk: 'T1' }]),
    ['Baris baru T1 tiada di baris 8 selepas ditambah — semak sheet']);
});

test('sheetAddress matches the AJWA tidy rules', () => {
  assert.equal(sheetAddress({ address_customer: 'PT 1 TAMAN X KAMPUNG Q 16450 KETEREH KELANTAN', postcode_customer: '16450', city_customer: 'Ketereh', state_customer: 'KELANTAN' }),
    'PT 1 TAMAN X KAMPUNG Q, 16450 KETEREH, KELANTAN');
});

// Test-only cross-import: the deployed functions are self-contained, so the address tidy is copied.
// This pins the copy to the AJWA original on every address fixture used by either test file.
import { bzAddress } from '../ajwa-keyin/logic.ts';
test('sheetAddress is identical to AJWA bzAddress (no drift between the two copies)', () => {
  const fixtures = [
    { address_customer: 'NO 2 JALAN B, 20400 KUALA TERENGGANU', postcode_customer: '20400', city_customer: 'Kuala Terengganu', state_customer: 'TERENGGANU' },
    { address_customer: 'NO 1 3A JALAN R 36000 TELUK INTAN PERAK', postcode_customer: '36000', city_customer: 'Teluk Intan Perak', state_customer: 'PERAK' },
    { address_customer: 'NO 9 JALAN A, TAMAN B, 17700, JELI, KELANTAN', postcode_customer: '17700', city_customer: 'Jeli', state_customer: 'KELANTAN' },
    { address_customer: 'KG A JALAN B 71150 LINGGI N SEMBILAN.', postcode_customer: '71150', city_customer: 'Linggi', state_customer: 'NEGERI SEMBILAN' },
    { address_customer: 'RUMAH A, LOT 3 JALAN B, KUALA LIPIS, PAHANG\nKUALA LIPIS,PAHANG,MALAYSIA', postcode_customer: '27200', city_customer: 'Kuala Lipis', state_customer: 'PAHANG' },
    { address_customer: 'RESIDENSI X 1, L08-02, JALAN Y, BANDAR TUN RAZAK, 56000 KUALA LUMPUR', postcode_customer: '56000', city_customer: 'Kuala Lumpur', state_customer: 'KUALA LUMPUR' },
    { address_customer: '23 TAMAN X,LORONG Y 3,JALAN KUALA KEDAH\nALOR SETAR,KEDAH,MALAYSIA', postcode_customer: '05400', city_customer: 'Alor Setar', state_customer: 'Kedah' },
    { address_customer: 'NO 3 JALAN C, 11900 BAYAN LEPAS, PENANG', postcode_customer: '11900', city_customer: 'Bayan Lepas', state_customer: 'PULAU PINANG' },
  ];
  for (const f of fixtures) assert.equal(sheetAddress(f), bzAddress(f), f.address_customer);
});
