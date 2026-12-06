// Report helpers (Susu Ajwa report cadence + Part C checklist). Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ajwaSeos, fresh, remitBatches, buildDaily, type DailyData } from './report.ts';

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

test('buildDaily: without KAUSSAR data it says so instead of inventing numbers', () => {
  assert.match(buildDaily(base()), /AL KAUSSAR.*tiada run sheet/s);
});
