// Report helpers (Susu Ajwa report cadence + Part C checklist). Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ajwaSeos, fresh, remitBatches, buildDaily, keyedMessage, ajwaAlert, errorLines, jntStale, stuckWhy, brandDay, buildSummary, actionItems, type DailyData } from './report.ts';

test('ajwaSeos: failed attempts are a call, with the count', () => {
  const s = ajwaSeos('J&T: Failed delivery attempt 2x: Customer not at home (03/12, 04/12) - DP KOTA X');
  assert.equal(s.kind, 'call');
  assert.equal(s.fails, 2);
  assert.match(s.text, /Customer not at home/);
});

test('ajwaSeos: on delivery again today after a failure is a call', () => {
  const s = ajwaSeos('J&T: On Delivery hari ini (cubaan ke-2) - Failed delivery attempt 1x: No answer (05/12) - DP KOTA X');
  assert.equal(s.kind, 'call');
  assert.equal(s.fails, 1);
  assert.equal(s.today, true);
});

test('ajwaSeos: waiting for J&T pickup and on-hold problems are HQ issues', () => {
  assert.equal(ajwaSeos('J&T: Menunggu pickup J&T di DP KOTA X (isu HQ)').kind, 'hq');
  assert.equal(ajwaSeos('J&T: Problem - On Hold - parcel damaged (04/12) - DP KOTA X').kind, 'hq');
});

test('ajwaSeos: any other J&T status is in transit; a key-in note is not tracked yet', () => {
  assert.equal(ajwaSeos('J&T: Departure - KOTA Y Gateway').kind, 'transit');
  assert.equal(ajwaSeos('J&T: Sampai di DP, sedang diatur untuk penghantaran (05/12) - DP KOTA X').kind, 'transit');
  assert.equal(ajwaSeos('Dah key in Bizapp #123 - tunggu tracking HQ').kind, 'none');
  assert.equal(ajwaSeos('').kind, 'none');
});

test('fresh: only holds not reported by the previous run are news', () => {
  const prev = [{ sale: 'ON-1', why: 'A' }, { sale: 'ON-2', why: 'B' }];
  const cur = [{ sale: 'ON-1', why: 'A' }, { sale: 'ON-2', why: 'C' }, { sale: 'ON-3', why: 'A' }];
  assert.deepEqual(fresh(prev, cur).map((x) => x.sale), ['ON-2', 'ON-3']);
  assert.equal(fresh(undefined, cur).length, 3);
});

test('remitBatches: grouped by remit time with count and total', () => {
  const b = remitBatches([{ at: '05/12/2026 14:43', jualan: 299 }, { at: '04/12/2026 14:10', jualan: 150 }, { at: '05/12/2026 14:43', jualan: 299 }]);
  assert.deepEqual(b, [{ at: '04/12/2026 14:10', n: 1, total: 150 }, { at: '05/12/2026 14:43', n: 2, total: 598 }]);
});

const W = (sale: string, extra: Record<string, unknown> = {}) => ({ sale, nama: `NAMA ${sale}`, staff: 'S1', ...extra });
const base = (): DailyData => ({
  title: '06/12 23:20', since: '05/12 23:20', names: { S1: 'Ali' },
  holds: [], locked: [], changed: [], call: [], keyed: [], tracking: [], success: [], returns: [], transit: [], hq: [], pospada: [],
  k: null,
});

test('buildDaily: call list puts 2x+ failures first with a red mark, phone and COD', () => {
  const d = base();
  d.call = [W('ON-1', { phone: '0111', trk: '630000000001', cod: 150, text: 'No answer', fails: 1, today: false }),
    W('ON-2', { phone: '0112', trk: '630000000002', cod: 0, text: 'Not at home', fails: 3, today: false })] as any;
  const r = buildDaily(d);
  const i2 = r.indexOf('ON-2'), i1 = r.indexOf('ON-1');
  assert.ok(i2 > 0 && i2 < i1, 'ON-2 (3x) before ON-1');
  assert.match(r, /🔴 ON-2 NAMA ON-2 \(Ali\) 0112 — 630000000002 — POS — Gagal 3x: Not at home/);
  assert.match(r, /• ON-1 NAMA ON-1 \(Ali\) 0111 — 630000000001 — COD RM150 — Gagal 1x: No answer/);
});

test('buildDaily: keyed table shows Bizapp #, mix -> combo + AWB note, payment', () => {
  const d = base();
  d.keyed = [W('ON-3', { bizId: '999', mix: '4 susu 2 coco', combo: 'COMBO D + COMBO F', note: '4susu 2coco', jenis: 'CODK', price: 150, trk: '' })] as any;
  assert.match(buildDaily(d), /ON-3 NAMA ON-3 \(Ali\) #999 — 4 susu 2 coco → COMBO D \+ COMBO F \+ nota "4susu 2coco" — CODK RM150/);
});

test('buildDaily: a customer not tracked yet is named with the Bizapp #', () => {
  const d = base();
  d.transit = [W('ON-4', { trk: '', bizId: '777' }), W('ON-5', { trk: '630000000005', bizId: '778' })] as any;
  const r = buildDaily(d);
  assert.match(r, /ON-4 NAMA ON-4 \(Ali\) #777 — tunggu tracking HQ/);
  assert.match(r, /ON-5 NAMA ON-5 \(Ali\) 630000000005/);
});

test('buildDaily: pospada overdue and new are both listed', () => {
  const d = base();
  d.pospada = [{ sale: 'ON-6', nama: 'NAMA ON-6', date: '2026-11-15', overdue: true, isNew: false }, { sale: 'ON-7', nama: 'NAMA ON-7', date: '2026-12-20', overdue: false, isNew: true }];
  const r = buildDaily(d);
  assert.match(r, /ON-6 NAMA ON-6 — 15\/11 — LEWAT, tekan Process/);
  assert.match(r, /ON-7 NAMA ON-7 — 20\/12 — baru/);
});

test('buildDaily: KAUSSAR part has remit batches, Tunggu remit, box and the Finance line', () => {
  const d = base();
  d.k = { at: '06/12 20:30', call: [], remits: [{ at: '05/12/2026 14:43', n: 2, total: 598 }], delivered: 3, newRows: 2, transit: 7,
    tunggu: { n: 4, rm: 1196 }, box: { ok: true, total: 11763, collection: 9442, returned: 0, remaining: 2321, customers: 54 } };
  const r = buildDaily(d);
  assert.match(r, /💰 \*COD diremit\*/);
  assert.match(r, /05\/12\/2026 14:43 — 2 order — RM598\.00/);
  assert.match(r, /Tunggu remit: 4 order, RM1196\.00/);
  assert.match(r, /Jualan RM11763\.00 \| Collection RM9442\.00 \| Return RM0\.00 \| Remaining RM2321\.00 \| Customer 54/);
  assert.match(r, /Kolum Finance tidak disentuh/);
});

// Susu Ajwa rule (2026-12-06): a sheet row whose order is cancelled / not in PeningOrder is never deleted
// automatically; the owner is told (daily report) and deletes it by hand if it was never picked up.
test('buildDaily: KAUSSAR sheet rows with no live PeningOrder order are flagged; none = no line', () => {
  const d = base();
  d.k = { at: '06/12 20:30', call: [], remits: [], delivered: 0, newRows: 0, transit: 0, tunggu: { n: 0, rm: 0 }, box: null,
    orphans: ['632200000001 (baris 58)'] };
  assert.match(buildDaily(d), /❔ \*Dalam sheet tapi tiada \/ dibatalkan dalam PeningOrder\* \(1\): 632200000001 \(baris 58\) — jika belum pickup \(B kosong\), padam baris sendiri/);
  d.k.orphans = [];
  assert.doesNotMatch(buildDaily(d), /Dalam sheet tapi tiada/);
});

// Owner 2026-12-06: per-run error alerts are no longer WhatsApped, so the daily report must carry them.
test('errorLines: same job+error grouped with a count and the last time; capped at 10; long text cut', () => {
  const lines = errorLines([
    { job: 'AJWA', at: '06/12 18:00', msg: 'Bizapp login gagal' },
    { job: 'KAUSSAR', at: '06/12 20:30', msg: 'proxy read: gagal' },
    { job: 'AJWA', at: '06/12 23:00', msg: 'Bizapp login gagal' },
  ]);
  assert.deepEqual(lines, ['• AJWA 06/12 23:00 — Bizapp login gagal (2x)', '• KAUSSAR 06/12 20:30 — proxy read: gagal']);
  assert.equal(errorLines(Array.from({ length: 15 }, (_, i) => ({ job: 'AJWA', at: '', msg: `ralat ${i}` }))).length, 10);
  assert.equal(errorLines([{ job: 'AJWA', at: '', msg: 'tiada run' }])[0], '• AJWA — tiada run');
  assert.ok(errorLines([{ job: 'AJWA', at: '', msg: 'x'.repeat(400) }])[0].length < 200);
});

test('buildDaily: automation errors get their own section at the top; none = no section', () => {
  const d = base();
  d.errors = [{ job: 'AJWA', at: '06/12 18:00', msg: 'Bizapp login gagal' }];
  const r = buildDaily(d);
  assert.match(r, /❗ \*Ralat automation\* \(1\)\n• AJWA 06\/12 18:00 — Bizapp login gagal/);
  assert.ok(r.indexOf('Ralat automation') < r.indexOf('━━ *AJWA* ━━'));
  assert.doesNotMatch(buildDaily(base()), /Ralat automation/);
});

test('buildDaily: without KAUSSAR data it says so instead of inventing numbers', () => {
  assert.match(buildDaily(base()), /AL KAUSSAR.*tiada run sheet/s);
});

// Owner's WhatsApp per run (2026-12-06, owner via Susu Ajwa): only the orders keyed into Bizapp.
test('keyedMessage: header + one line per keyed order in the owner format; nothing when none keyed', () => {
  const names = { 'PO-1': 'Ali' };
  const m = keyedMessage([
    { sale: 'ON-1', nama: 'SITI UJIAN', staff: 'PO-1', combo: 'Susu 2 + Coco 1 + nota "AWB X"', price: 120, jenis: 'CODK', bizId: '555' },
    { sale: 'ON-2', nama: 'ALI UJIAN', staff: 'PO-9', combo: 'Susu 1', price: 89.9, jenis: 'POS', bizId: '556' },
    { sale: 'ON-3', nama: 'ABU UJIAN', staff: '', combo: 'Coco 1', price: 60, jenis: 'POS', bizId: '557' },
  ], names);
  assert.equal(m, [
    '✅ AJWA siap key-in Bizapp (3 order)',
    'ON-1 SITI UJIAN (Ali) — Susu 2 + Coco 1 + nota "AWB X" — RM120 CODK — #555',
    'ON-2 ALI UJIAN (PO-9) — Susu 1 — RM89.90 POS — #556',
    'ON-3 ABU UJIAN (-) — Coco 1 — RM60 POS — #557',
  ].join('\n'));
  assert.equal(keyedMessage([], names), null);
});

test('keyedMessage: a re-keyed order says which old Bizapp order it replaces', () => {
  const m = keyedMessage([{ sale: 'ON-4', nama: 'SITI UJIAN', staff: 'PO-1', combo: 'COMBO D', price: 150, jenis: 'POS', bizId: '558', rekeyOf: '151000001' }], { 'PO-1': 'Ali' });
  assert.equal(m, ['✅ AJWA siap key-in Bizapp (1 order)', 'ON-4 SITI UJIAN (Ali) — COMBO D — RM150 POS — #558 — key in semula (ganti #151000001)'].join('\n'));
});

// Owner-only decisions stay as before (still open with the owner); fails/returns/tracking go to the team + daily report.
test('ajwaAlert: only decision items and errors; nothing when there are none', () => {
  const names = { 'PO-1': 'Ali' };
  const w = { sale: 'ON-1', nama: 'SITI UJIAN', staff: 'PO-1' };
  const base = { at: '06/12 15:00', dry: false, changed: [], locked: [], held: [], flags: [], errors: [] as string[] };
  assert.equal(ajwaAlert(base, names), null);
  const m = ajwaAlert({ ...base, held: [{ ...w, why: 'GANTI — key in manual' }], changed: [{ ...w, bizId: '555', was: '2 susu', now: '3 susu' }], errors: ['Bizapp login gagal'] }, names)!;
  assert.ok(m.startsWith('🤖 *AJWA auto key-in* 06/12 15:00'));
  assert.ok(m.includes('⚠️ *Perlu keputusan / semak*'));
  assert.ok(m.includes('• ON-1 SITI UJIAN (Ali) — mix/harga berubah selepas key-in #555: 2 susu → 3 susu'));
  assert.ok(m.includes('• ON-1 SITI UJIAN (Ali) — GANTI — key in manual'));
  assert.ok(m.includes('❗ *Ralat*\n• Bizapp login gagal'));
  assert.ok(!m.includes('key in Bizapp*'), 'keyed orders are their own message');
  assert.match(ajwaAlert({ ...base, dry: true, errors: ['x'] }, names)!, /UJIAN — tiada order disimpan/);
});

// Susu Ajwa (07/12, tracking.my every minute): a long tracking.my block must not be silent — the daily lists
// parcels not read for > 12 h and an active cooldown.
test('buildDaily: J&T parcels not read for over 12 h and an active tracking.my cooldown are listed', () => {
  const d = base();
  d.jntStale = [W('ON-7', { trk: '630000000007', last: '06/12 08:00' }), W('ON-8', { trk: '630000000008', last: '' })] as any;
  d.jntCooldown = '07/12 23:45';
  const r = buildDaily(d);
  assert.match(r, /⏳ \*J&T \(tracking\.my\) tak dapat disemak >12 jam\* \(2\)/);
  assert.match(r, /• ON-7 NAMA ON-7 \(Ali\) — 630000000007 — terakhir berjaya 06\/12 08:00/);
  assert.match(r, /• ON-8 NAMA ON-8 \(Ali\) — 630000000008 — belum pernah berjaya/);
  assert.match(r, /tracking\.my menolak permintaan — cuba semula selepas 07\/12 23:45/);
});

test('buildDaily: no J&T section when every parcel was read in time', () => {
  assert.doesNotMatch(buildDaily(base()), /tracking\.my/);
});

test('jntStale: a 63 tracking not read for over 12 h, or tried but never read; never-tried and fresh are fine', () => {
  const now = Date.parse('2026-12-07T15:20:00Z');
  const h = (n: number) => new Date(now - n * 36e5).toISOString();
  assert.equal(jntStale({ tracking_number: '630000000001', jnt_ok_at: h(13), jnt_try_at: h(0.1) }, now), true);
  assert.equal(jntStale({ tracking_number: '630000000001', jnt_ok_at: h(11), jnt_try_at: h(0.1) }, now), false);
  assert.equal(jntStale({ tracking_number: '630000000001', jnt_ok_at: null, jnt_try_at: h(1) }, now), true);
  assert.equal(jntStale({ tracking_number: '630000000001', jnt_ok_at: null, jnt_try_at: null }, now), false);
  assert.equal(jntStale({ tracking_number: '', jnt_ok_at: h(20), jnt_try_at: null }, now), false);
});

// Susu Ajwa 07/12 #4: stuck parcels are for the owner (daily), not the marketer.
test('stuckWhy: tracking out but no J&T event for 3+ days = HQ has not handed it to J&T', () => {
  const now = Date.parse('2026-12-07T15:20:00Z');
  const r = { tracking_number: '630000000001', jnt_ok_at: '2026-12-07T15:00:00Z', jnt_last_ev_at: null, date_processed: '2026-12-04' };
  assert.match(stuckWhy(r, now, '2026-12-07')!, /tiada event J&T sejak key-in 04\/12 — HQ belum serah ke J&T/);
  assert.equal(stuckWhy({ ...r, date_processed: '2026-12-05' }, now, '2026-12-07'), null);
  assert.equal(stuckWhy({ ...r, jnt_ok_at: null }, now, '2026-12-07'), null, 'never read: not known to be stuck');
});

test('stuckWhy: no new J&T event for more than 5 days = maybe lost, claim from J&T', () => {
  const now = Date.parse('2026-12-07T15:20:00Z');
  const r = { tracking_number: '630000000001', jnt_ok_at: '2026-12-07T15:00:00Z', jnt_last_ev_at: '2026-12-02T03:00:00Z', date_processed: '2026-11-30' };
  assert.match(stuckWhy(r, now, '2026-12-07')!, /tiada event J&T baru sejak 02\/12 \(>5 hari\) — mungkin hilang, tuntut J&T/);
  assert.equal(stuckWhy({ ...r, jnt_last_ev_at: '2026-12-03T03:00:00Z' }, now, '2026-12-07'), null);
});

// Susu Ajwa 07/12 #7 + #1: owner decisions go under "Perlu tindakan".
test('buildDaily: a CASH Return and a Return J&T shows as Delivered are owner actions', () => {
  const d = base();
  d.returns = [W('ON-5', { trk: '630000000005', why: 'Penerima enggan', cash: true }), W('ON-6', { trk: '630000000006', why: 'x' })] as any;
  d.returnDelivered = [W('ON-9', { trk: '630000000009' })] as any;
  const r = buildDaily(d);
  const need = r.slice(r.indexOf('⚠️ *Perlu tindakan*'), r.indexOf('━━ *AJWA* ━━'));
  assert.match(need, /• ON-5 NAMA ON-5 \(Ali\) — CASH Return 630000000005 — pelanggan dah bayar: hantar semula \(Reprocess di Logistic → Return\) atau refund/);
  assert.doesNotMatch(need, /ON-6/);
  assert.match(need, /• ON-9 NAMA ON-9 \(Ali\) — Return tapi J&T tunjuk Delivered \(630000000009\) — semak dengan pelanggan; jika diterima, tekan Successful Delivery di Logistic → Return/);
});

// Susu Ajwa 07/12 #5/#6/#12: Bizapp bulk compare from the latest run.
test('buildDaily: AWB changed / CBS after tracking is an owner action; orphan USERAJWA parcels are listed', () => {
  const d = base();
  d.bzChanged = [W('ON-3', { trk: '630000000003', bizId: '151000003', why: 'Bizapp #151000003 dibatalkan HQ (CBS) selepas tracking 630000000003 ditulis — semak parcel' })] as any;
  d.orphans = [{ trk: '630000000010', bizId: '151000010', date: '05/12/2026', status: 'On Delivery [KOTA]', po: '' },
    { trk: '630000000011', bizId: '151000011', date: '04/12/2026', status: '', po: 'ON-11 Cancelled' }];
  const r = buildDaily(d);
  const need = r.slice(r.indexOf('⚠️ *Perlu tindakan*'), r.indexOf('━━ *AJWA* ━━'));
  assert.match(need, /• ON-3 NAMA ON-3 \(Ali\) — Bizapp #151000003 dibatalkan HQ \(CBS\) selepas tracking 630000000003 ditulis/);
  assert.match(r, /❔ \*Parcel USERAJWA tiada order hidup dalam PeningOrder\* \(2\)/);
  assert.match(r, /• 630000000010 #151000010 \(05\/12\/2026\) — On Delivery \[KOTA\] — tiada order/);
  assert.match(r, /• 630000000011 #151000011 \(04\/12\/2026\) — status Bizapp belum ada — order ON-11 Cancelled/);
});

// Owner 07/12: the daily WhatsApp is a short summary of TODAY only, per brand.
const START = Date.parse('2026-12-06T16:00:00Z'); // 07/12 00:00 MYT
test('brandDay: sales = orders dated today, without open Pospada bookings or Rejected', () => {
  const d = brandDay([
    { date_order: '2026-12-07', total_sale: 100, delivery_status: 'Pending' },
    { date_order: '2026-12-07', total_sale: '50.5', delivery_status: 'Shipped' },
    { date_order: '2026-12-07', total_sale: 70, delivery_status: 'Pending', pospada_date: '2026-12-20' }, // booking
    { date_order: '2026-12-07', total_sale: 80, delivery_status: 'Rejected' },
    { date_order: '2026-12-06', total_sale: 999, delivery_status: 'Pending' },
  ], '2026-12-07', START);
  assert.equal(d.sales, 150.5);
  assert.equal(d.orders, 2);
});

test('brandDay: success / return = status changed today; problem = flagged today and still Shipped', () => {
  const d = brandDay([
    { date_order: '2026-12-03', total_sale: 1, delivery_status: 'Success', status_changed_at: '2026-12-07T02:00:00Z' },
    { date_order: '2026-12-03', total_sale: 1, delivery_status: 'Success', status_changed_at: '2026-12-06T15:59:00Z' }, // yesterday MYT
    { date_order: '2026-12-02', total_sale: 1, delivery_status: 'Return', status_changed_at: '2026-12-07T05:00:00Z', problem_at: '2026-12-07T05:00:00Z' },
    { date_order: '2026-12-04', total_sale: 1, delivery_status: 'Shipped', problem_at: '2026-12-07T03:00:00Z' },
    { date_order: '2026-12-04', total_sale: 1, delivery_status: 'Success', status_changed_at: '2026-12-07T09:00:00Z', problem_at: '2026-12-07T01:00:00Z' }, // solved
    { date_order: '2026-12-04', total_sale: 1, delivery_status: 'Shipped', problem_at: '2026-12-05T03:00:00Z' }, // older problem
  ], '2026-12-07', START);
  assert.deepEqual({ success: d.success, ret: d.ret, problem: d.problem, orders: d.orders }, { success: 2, ret: 1, problem: 1, orders: 0 });
});

test('buildSummary: the five lines per brand the owner asked for, nothing else', () => {
  const r = buildSummary('07/12',
    { sales: 1234.5, orders: 12, keyIn: 10, success: 8, problem: 1, ret: 0 },
    { sales: 567, orders: 5, keyIn: 4, success: 3, problem: 0, ret: 1 });
  assert.equal(r, [
    '📊 *Ringkasan hari ini* 07/12',
    '',
    '*AJWA*',
    'Total Sales: RM1,234.50 (12 order)',
    'Total Key In Order: 10',
    'Total Success: 8',
    'Total Problem Order: 1',
    'Total Return: 0',
    '',
    '*AL KAUSSAR*',
    'Total Sales: RM567.00 (5 order)',
    'Total Key In Sheet: 4',
    'Total Success: 3',
    'Total Problem Order: 0',
    'Total Return: 1',
  ].join('\n'));
});

// Owner 09/12 ("boleh"): one "Perlu tindakan" line in the summary so stuck cases are not missed.
const w0 = (sale: string) => ({ sale, nama: 'NAMA UJIAN', staff: 'S1' });
test('actionItems: what the owner must act on, one entry per order', () => {
  const d = base();
  d.call = [
    { ...w0('ON-1'), phone: '60100000001', trk: '630000000001', cod: 150, text: 'Penerima enggan membayar', fails: 8, today: false },
    { ...w0('ON-2'), phone: '60100000002', trk: '630000000002', cod: 150, text: 'Tiada orang', fails: 2, today: false }, // normal, staff-alerts
  ];
  d.pospada = [
    { sale: 'ON-3', nama: 'X', date: '2026-11-15', overdue: true, isNew: false },
    { sale: 'ON-4', nama: 'X', date: '2026-12-25', overdue: false, isNew: true },
  ];
  d.holds = [{ ...w0('ON-5'), why: 'GANTI — key in manual' }];
  d.returns = [{ ...w0('ON-6'), trk: '630000000006', why: 'RTS', cash: true }, { ...w0('ON-7'), trk: '630000000007', why: 'RTS', cash: false }];
  d.hq = [{ ...w0('ON-8'), trk: '', bizId: '151000008', why: 'tracking HQ belum keluar lebih 2 hari' }];
  d.jntStale = [{ ...w0('ON-9'), trk: '630000000009', last: '' }];
  d.errors = [{ job: 'AJWA', at: '08/12 12:00', msg: 'Bizapp login gagal' }];
  d.k = { at: '08/12 18:01', call: [
      { ...w0('ON-10'), phone: '60100000010', trk: '630000000010', cod: 199, J: 'Gagal hantar 3x: Penerima tiada (06/12, 07/12, 08/12) - DP X' },
      { ...w0('ON-11'), phone: '60100000011', trk: '630000000011', cod: 199, J: 'Gagal hantar 1x: Penerima tiada (08/12) - DP X' },
    ], remits: [], delivered: 0, newRows: 0, transit: 0, tunggu: { n: 0, rm: 0 },
    box: { ok: false, total: 1, collection: 1, returned: 0, remaining: 0, customers: 1 }, orphans: ['630000000012'] };
  assert.deepEqual(actionItems(d), [
    { sale: 'Ralat automation', why: '1 jenis' },
    { sale: 'ON-5', why: 'hold' },
    { sale: 'ON-6', why: 'CASH return' },
    { sale: 'ON-9', why: 'J&T tak dapat disemak' },
    { sale: 'ON-1', why: 'gagal 8x' },
    { sale: 'ON-8', why: 'isu HQ/J&T' },
    { sale: 'ON-3', why: 'Pospada lewat' },
    { sale: 'ON-10', why: 'gagal 3x' },
    { sale: 'Sheet KAUSSAR', why: 'kotak tak sama' },
    { sale: '630000000012', why: 'baris sheet tiada order' },
  ]);
});

test('actionItems: nothing stuck = empty; a missing KAUSSAR run is an item', () => {
  assert.deepEqual(actionItems({ ...base(), k: { at: '', call: [], remits: [], delivered: 0, newRows: 0, transit: 0, tunggu: { n: 0, rm: 0 }, box: null } }), []);
  assert.deepEqual(actionItems(base()), [{ sale: 'Sheet KAUSSAR', why: 'tiada run' }]);
});

test('buildSummary: Perlu tindakan line — count + orders, capped, 0, or not computable', () => {
  const z = { sales: 0, orders: 0, keyIn: 0, success: 0, problem: 0, ret: 0 };
  const last = (acts: { sale: string; why: string }[] | null) => buildSummary('09/12', z, z, acts).split('\n').slice(-2);
  assert.deepEqual(last([{ sale: 'ON-1', why: 'gagal 8x' }, { sale: 'ON-3', why: 'Pospada lewat' }]),
    ['', '⚠️ *Perlu tindakan: 2* — ON-1 gagal 8x · ON-3 Pospada lewat']);
  assert.deepEqual(last([]), ['', '✅ Perlu tindakan: 0']);
  const many = Array.from({ length: 8 }, (_, i) => ({ sale: `ON-${i + 1}`, why: 'hold' }));
  assert.equal(last(many)[1], '⚠️ *Perlu tindakan: 8* — ON-1 hold · ON-2 hold · ON-3 hold · ON-4 hold · ON-5 hold · ON-6 hold · +2 lagi');
  assert.deepEqual(last(null), ['', '⚠️ Perlu tindakan: tak dapat dikira (laporan penuh gagal) — semak log']);
});

// Owner 10/12: an error a later run already got past (e.g. a retry after Google was slow) is not "Perlu tindakan".
test('actionItems: only errors still open in the latest run count', () => {
  const k = { at: '', call: [], remits: [], delivered: 0, newRows: 0, transit: 0, tunggu: { n: 0, rm: 0 }, box: null };
  const d = { ...base(), k, errors: [{ job: 'KAUSSAR', at: '10/12 18:02', msg: 'Signal timed out.' }] };
  assert.deepEqual(actionItems({ ...d, openErrors: [] }), []);
  assert.deepEqual(actionItems({ ...d, openErrors: [{ job: 'KAUSSAR', at: '10/12 18:40', msg: 'Signal timed out.' }] }), [{ sale: 'Ralat automation', why: '1 jenis' }]);
  assert.deepEqual(actionItems(d), [{ sale: 'Ralat automation', why: '1 jenis' }]); // no openErrors = old behaviour
});

// ---- Owner 29/12: a run that could not work is WhatsApped at once (26-29/12 went unseen for three days) ----
import { runFailAlert } from './report.ts';
test('runFailAlert: login refused -> says so, with the orders waiting and the streak', () => {
  const t = runFailAlert({ at: '29/12 18:00', stage: 'login', why: 'TRACK_LOGIN HTTP 403', waiting: 12, streak: 3 });
  assert.match(t, /^🚨 \*Robot AJWA gagal\* 29\/12 18:00/);
  assert.match(t, /Tak boleh login Bizapp: TRACK_LOGIN HTTP 403/);
  assert.match(t, /12 order menunggu key-in/);
  assert.match(t, /3 run berturut-turut/);
});
test('runFailAlert: first failure has no streak line; another stage is named', () => {
  const t = runFailAlert({ at: '29/12 18:00', stage: 'senarai pending Bizapp', why: 'PENDING: respons bukan senarai', waiting: 0, streak: 1 });
  assert.doesNotMatch(t, /berturut-turut/);
  assert.match(t, /Run terhenti \(senarai pending Bizapp\): PENDING: respons bukan senarai/);
  assert.match(t, /Tiada order menunggu key-in/);
});
test('keyedMessage: an order Bizapp stored differently is marked for a check', () => {
  const m = keyedMessage([{ sale: 'ON-1', nama: 'A', staff: 'S1', combo: 'COMBO A', price: 100, jenis: 'CODK', bizId: '9', check: 'harga RM90 (order RM100)' }], {});
  assert.match(m!, /#9 — ⚠️ semak Bizapp: harga RM90 \(order RM100\)/);
});
