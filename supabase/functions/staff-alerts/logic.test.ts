// Per-marketer problem alerts (Susu Ajwa rules, 2026-12-06). Fake data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reasonAction, ajwaItems, kaussarItems, heldItems, changedItems, pospadaItems, pickNew, staffMessages, dupeOthers, staffPhone, phoneChanges, ownerPhoneMessage, type Item } from './logic.ts';

test('staffPhone: the marketer\'s own Profile number wins (they can change it); owner-given number is the fallback', () => {
  assert.equal(staffPhone('60120000009', '60110000001'), '60120000009');
  assert.equal(staffPhone('012-000 0009', '60110000001'), '60120000009');
  assert.equal(staffPhone('+60 11-0000 0009', ''), '601100000009');
  assert.equal(staffPhone('', '60110000001'), '60110000001');
  assert.equal(staffPhone(null, '0110000001'), '60110000001');
  assert.equal(staffPhone('123', '60110000001'), '60110000001');
  assert.equal(staffPhone('', ''), '');
});

test('phoneChanges: owner is told when a marketer\'s alert number changes (Susu Ajwa guard); first run = baseline only', () => {
  assert.deepEqual(phoneChanges(undefined, { 'S-1': '60110000001' }), []);
  assert.deepEqual(phoneChanges({ 'S-1': '60110000001', 'S-2': '60110000002' }, { 'S-1': '60110000001', 'S-2': '60110000009', 'S-3': '60110000003' }),
    [{ staff: 'S-2', from: '60110000002', to: '60110000009' }]);
  const m = ownerPhoneMessage([{ staff: 'S-2', from: '60110000002', to: '60110000009' }, { staff: 'S-4', from: '60110000004', to: '' }], new Map([['S-2', 'Arif']]));
  assert.equal(m, [
    'ℹ️ *No. WhatsApp alert marketer ditukar*',
    '',
    '• Arif: 60110000002 → 60110000009',
    '• S-4: 60110000004 → (tiada nombor sah)',
    '',
    'Alert order bermasalah kini dihantar ke nombor baru.',
  ].join('\n'));
});

const TODAY = '2026-12-06';
const o = (x: Record<string, unknown>) => ({
  id_sale: 'ON-1', name_customer: 'PELANGGAN SATU', marketer_id_staff: 'S-1', phone_customer: '60120000001',
  tracking_number: '630000000001', total_sale: 150, type_payment: 'COD', delivery_status: 'Shipped', ...x,
}) as any;

test('reasonAction: one action line per customer reason', () => {
  assert.match(reasonAction('Penerima minta hantar pada masa yang lain', 3).action, /^Call pelanggan, sahkan masa sesuai\. J&T akan cuba hantar semula \(cubaan ke-3\)\.$/);
  assert.match(reasonAction('Tidak Berjaya Menghubungi Penerima', 2).action, /^Call\/WhatsApp pelanggan, minta angkat call J&T atau beri no\. lain\.$/);
  assert.match(reasonAction('Penerima/Pengirim enggan menerima bungkusan', 2).action, /^Call pelanggan, sahkan masih nak\. Kalau batal, beritahu owner\.$/);
  const a = reasonAction('Alamat tidak lengkap', 2);
  assert.equal(a.address, true);
  assert.match(a.action, /^Dapatkan alamat penuh dari pelanggan, update dalam PeningOrder & beritahu owner\.$/);
  assert.match(reasonAction('Penerima tiada di rumah', 2).action, /^Call pelanggan, minta ada orang terima \/ tukar masa\.$/);
  assert.match(reasonAction('Pelanggan akan ambil sendiri', 2, 'DP TEST 1').action, /^Beritahu pelanggan ambil di DP TEST 1 secepat mungkin sebelum parcel return\.$/);
  assert.equal(reasonAction('Penerima minta hantar pada masa yang lain', 2).address, false);
});

test('ajwaItems: failed delivery -> marketer item keyed by attempt count; 2x+ is red with risk line', () => {
  const rows = [
    o({ id_sale: 'ON-1', seos: 'J&T: Failed delivery attempt 1x: Penerima minta hantar pada masa yang lain (05/12) - DP TEST 1' }),
    o({ id_sale: 'ON-2', seos: 'J&T: Failed delivery attempt 2x: Tidak Berjaya Menghubungi Penerima (04/12, 05/12) - DP TEST 2' }),
  ];
  const [a, b] = ajwaItems(rows, TODAY);
  assert.equal(a.key, 'A|ON-1|fail|1');
  assert.equal(a.red, false);
  assert.match(a.problem, /Gagal hantar 1x — Penerima minta hantar pada masa yang lain/);
  assert.match(a.action, /cubaan ke-2/);
  assert.equal(b.key, 'A|ON-2|fail|2');
  assert.equal(b.red, true);
  assert.equal(b.remind, true);
  assert.match(b.action, /^Risiko return — call HARI INI\. Call\/WhatsApp pelanggan/);
  assert.equal(a.src, 'AJWA');
  assert.equal(a.cod, 150);
});

test('ajwaItems: J&T trying again today keeps the same attempt key', () => {
  const [a] = ajwaItems([o({ seos: 'J&T: On Delivery hari ini (cubaan ke-3) - Failed delivery attempt 2x: Penerima minta hantar pada masa yang lain (04/12, 05/12) - DP TEST 1' })], TODAY);
  assert.equal(a.key, 'A|ON-1|fail|2');
  assert.match(a.problem, /J&T cuba hantar semula hari ini/);
});

test('ajwaItems: On Hold split — customer side to marketer, sender/HQ side owner only', () => {
  const items = ajwaItems([
    o({ id_sale: 'ON-3', seos: 'J&T: Problem - On Hold - Alamat tidak lengkap (06/12) - DP TEST 3', address_customer: 'NO 1 JALAN CONTOH', postcode_customer: '12345' }),
    o({ id_sale: 'ON-4', seos: 'J&T: Problem - On Hold - Tidak Berjaya Menghubungi Pengirim (06/12) - DP TEST 4' }),
    o({ id_sale: 'ON-5', seos: 'J&T: Menunggu pickup J&T di DP (isu HQ)' }),
    o({ id_sale: 'ON-6', seos: 'J&T: Sampai di DP, sedang diatur untuk penghantaran (06/12) - DP TEST 6' }),
  ], TODAY);
  assert.deepEqual(items.map((x) => x.sale), ['ON-3']);
  assert.equal(items[0].key, 'A|ON-3|problem|ALAMAT TIDAK LENGKAP');
  assert.match(items[0].address || '', /NO 1 JALAN CONTOH/);
});

test('ajwaItems: recent Return with RTS reason; old Return ignored', () => {
  const items = ajwaItems([
    o({ id_sale: 'ON-7', delivery_status: 'Return', date_return: '2026-12-05', nota_staff: 'nota | RTS 05/12: Penerima enggan terima' }),
    o({ id_sale: 'ON-8', delivery_status: 'Return', date_return: '2026-11-20', nota_staff: 'x | RTS 20/11: lama' }),
  ], TODAY);
  assert.equal(items.length, 1);
  assert.equal(items[0].key, 'A|ON-7|return');
  assert.match(items[0].action, /^Parcel RETURN \(Penerima enggan terima\)\. Call pelanggan: tanya sebab; kalau masih nak, buat order baru\.$/);
});

test('kaussarItems: Gagal hantar J parsed (count, reason, DP); returns with reason', () => {
  const who = { sale: 'ON-9', nama: 'PELANGGAN K', staff: 'S-2', trk: '630000000009', phone: '60120000009', cod: 199 };
  const items = kaussarItems(
    [{ ...who, J: 'Gagal hantar 2x: Pelanggan akan ambil sendiri (05/12, 06/12) - DP TEST 9' },
     { ...who, sale: 'ON-10', J: 'Sedang dihantar hari ini 06/12 (cubaan ke-2). Gagal hantar 1x: Penerima minta hantar pada masa yang lain (05/12) - DP TEST 10' }],
    [{ ...who, sale: 'ON-11', to: 'Return', J: 'Return 06/12: Penerima enggan terima' }, { ...who, sale: 'ON-12', K: 'Return' }],
  );
  assert.deepEqual(items.map((x) => x.key), ['K|ON-9|fail|2', 'K|ON-10|fail|1', 'K|ON-11|return', 'K|ON-12|return']);
  assert.equal(items[0].src, 'AL KAUSSAR');
  assert.match(items[0].action, /ambil di DP TEST 9/);
  assert.equal(items[0].red, true);
  assert.match(items[1].problem, /J&T cuba hantar semula hari ini/);
  assert.match(items[2].action, /Parcel RETURN \(Penerima enggan terima\)/);
  assert.match(items[3].action, /^Parcel RETURN\. Call pelanggan/);
});

test('heldItems: data problems + Self Pickup FYI -> marketer; GANTI / Bizapp pending / deferred -> owner only', () => {
  const orders = new Map([['ON-20', o({ id_sale: 'ON-20', address_customer: 'LOT 5 KAMPUNG CONTOH', postcode_customer: '' })]]);
  const held = [
    { sale: 'ON-20', nama: 'A', staff: 'S-1', why: 'Alamat tiada poskod sah (dalam alamat & kolum poskod) — semak' },
    { sale: 'ON-21', nama: 'B', staff: 'S-1', why: 'No telefon tidak sah: 123' },
    { sale: 'ON-22', nama: 'C', staff: 'S-1', why: 'Harga luar jadual: RM120 untuk 6 kotak' },
    { sale: 'ON-23', nama: 'D', staff: 'S-1', why: 'Order GANTI 630000000023 — keputusan owner (cadangan nota AWB "GANTI 630000000023 - DAH BAYAR")' },
    { sale: 'ON-24', nama: 'E', staff: 'S-1', why: 'Sudah ada dalam pending Bizapp #999 (E)' },
    { sale: 'ON-25', nama: 'F', staff: 'S-1', why: 'Ditangguh ke run seterusnya (had masa/bilangan)' },
    { sale: 'ON-26', nama: 'G', staff: 'S-1', why: 'Self Pickup — AJWA dihantar HQ, semak' },
  ];
  const items = heldItems(held, orders, new Map());
  assert.deepEqual(items.map((x) => x.key), ['A|ON-20|held|postcode', 'A|ON-21|held|phone', 'A|ON-22|held|price', 'A|ON-26|held|selfpickup']);
  // Susu Ajwa 2026-12-06: Self Pickup is often a wrong courier pick — marketer gets an FYI, owner still decides.
  assert.equal(items[3].action, 'Kurier dipilih Self Pickup — kalau silap, tukar kurier dalam PeningOrder (robot key pada run seterusnya). Kalau betul pelanggan ambil sendiri, maklumkan owner.');
  assert.equal(items[3].address, undefined);
  assert.match(items[0].action, /^Order BELUM di-key: Alamat tiada poskod sah \(dalam alamat & kolum poskod\)\. Betulkan alamat & poskod dalam PeningOrder — robot key pada run seterusnya\.$/);
  assert.match(items[0].address || '', /LOT 5 KAMPUNG CONTOH/);
  assert.equal(items[1].address, undefined);
});

test('heldItems: dupes go to the newer order, with no Bizapp # and no agent ID', () => {
  const others = new Map([['ON-30', o({ id_sale: 'ON-30', date_order: '2026-12-04' })]]);
  const held = [
    { sale: 'ON-31', nama: 'H', staff: 'S-1', why: 'No telefon sama dengan ON-30 #123456 (AJWA 6 KOTAK ORIGINAL) dalam 7 hari — pek sama: mungkin order berganda' },
    { sale: 'ON-32', nama: 'I', staff: 'S-1', why: 'Dupe (pek sama): AGENTX 03/12/2026 (P.RAMADAN)(COMBO D) #777' },
    { sale: 'ON-33', nama: 'J', staff: 'S-1', why: 'Dupe (pek sama): USERAJWA 05/12/2026 (P.RAMADAN)(COMBO D) #888' },
  ];
  assert.deepEqual(dupeOthers(held), ['ON-30']);
  const [a, b, c] = heldItems(held, new Map(), others);
  assert.equal(a.key, 'A|ON-31|held|dupe|ON-30');
  assert.equal(a.action, 'No. telefon sama dengan ON-30 (04/12, AJWA 6 KOTAK ORIGINAL). Sahkan order kedua betul atau padam salah satu, kemudian beritahu owner.');
  // Owner 23/12: another agent's order cannot be deleted by our marketer -> ask the customer, then owner or delete ours.
  assert.equal(b.action, 'Pelanggan ini dah beli pek sama melalui agen lain (03/12, COMBO D). Tanya pelanggan sama ada dia betul nak order kedua: kalau ya, beritahu owner; kalau tidak, padam order ini dalam PeningOrder.');
  assert.equal(c.action, 'No. telefon sama dengan order AJWA lain (05/12, COMBO D). Sahkan order kedua betul atau padam salah satu, kemudian beritahu owner.');
  for (const x of [a, b, c]) assert.doesNotMatch(x.action + x.problem, /#|AGENTX|USERAJWA|123456|777|888/);
});

test('changedItems + pospadaItems', () => {
  const [c] = changedItems([{ sale: 'ON-40', nama: 'J', staff: 'S-1', bizId: '555', was: 'AJWA 6 KOTAK ORIGINAL RM150', now: 'AJWA 4 KOTAK ORIGINAL RM100' }], new Map());
  assert.equal(c.key, 'A|ON-40|changed|AJWA 4 KOTAK ORIGINAL RM100');
  assert.equal(c.action, 'Pek ditukar selepas key-in (AJWA 6 KOTAK ORIGINAL RM150 → AJWA 4 KOTAK ORIGINAL RM100). Bizapp masih pek lama — maklumkan owner.');
  assert.doesNotMatch(c.action, /555/);
  const p = pospadaItems([
    { ...o({ id_sale: 'ON-41', delivery_status: 'Pending', tracking_number: null, pospada_date: '2026-11-15' }), src: 'AJWA' },
    { ...o({ id_sale: 'ON-42', delivery_status: 'Pending', tracking_number: null, pospada_date: TODAY }), src: 'AJWA' },
  ], TODAY);
  assert.deepEqual(p.map((x) => x.key), ['A|ON-41|pospada|2026-11-15']);
  assert.equal(p[0].action, 'Tarikh pospada 15/11 dah lepas — tekan Process atau tukar tarikh.');
  assert.equal(p[0].pospada, true);
});

const it = (x: Partial<Item>): Item => ({ key: 'k', staff: 'S-1', src: 'AJWA', sale: 'ON-1', nama: 'N', phone: '', trk: '', cod: 0, problem: 'p', action: 'a', red: false, ...x });

test('pickNew: only staff with a phone, each event once, red first', () => {
  const items = [it({ key: 'a', red: false }), it({ key: 'b', red: true }), it({ key: 'c', staff: 'S-9' }), it({ key: 'd' }), it({ key: 'a' })];
  const per = pickNew(items, { 'S-1': '60120000001' }, new Map([['d', '2026-12-05']]), TODAY, false);
  assert.deepEqual([...per.keys()], ['S-1']);
  assert.deepEqual(per.get('S-1')!.map((x) => x.key), ['b', 'a']);
});

test('pickNew: 2x+ failure reminder once a day, mornings only, not on the day it was first sent', () => {
  const r = it({ key: 'A|ON-2|fail|2', red: true, remind: true });
  const old = new Map([['A|ON-2|fail|2', '2026-12-05']]);
  assert.deepEqual(pickNew([r], { 'S-1': '6012' }, old, TODAY, true).get('S-1')!.map((x) => [x.key, x.reminder]), [['A|ON-2|fail|2|remind|2026-12-06', true]]);
  assert.equal(pickNew([r], { 'S-1': '6012' }, old, TODAY, false).size, 0);
  assert.equal(pickNew([r], { 'S-1': '6012' }, new Map([...old, ['A|ON-2|fail|2|remind|2026-12-06', TODAY]]), TODAY, true).size, 0);
  assert.equal(pickNew([r], { 'S-1': '6012' }, new Map([['A|ON-2|fail|2', TODAY]]), TODAY, true).size, 0);
});

test('staffMessages: one message per product (AJWA, then AL KAUSSAR), each with its own overdue pospada (owner 2026-12-06)', () => {
  const msgs = staffMessages('Khai', [
    it({ red: true, sale: 'ON-2', nama: 'PELANGGAN DUA', trk: '630000000002', cod: 150, phone: '60120000002', problem: 'Gagal hantar 2x — x', action: 'Risiko return — call HARI INI. y' }),
    it({ sale: 'ON-4', nama: 'PELANGGAN EMPAT', src: 'AL KAUSSAR', trk: '630000000004', cod: 199, problem: 'q', action: 'w' }),
    it({ sale: 'ON-3', nama: 'PELANGGAN TIGA', problem: 'J&T On Hold — Alamat tidak lengkap', action: 'z', address: 'NO 1 JALAN CONTOH', reminder: true }),
    it({ sale: 'ON-5', nama: 'PELANGGAN LIMA', src: 'AL KAUSSAR', cod: 100, phone: '60120000005', pospada: true, problem: 'Pospada 15/11 dah lepas', action: 'Tarikh pospada 15/11 dah lepas — tekan Process atau tukar tarikh.' }),
  ], '06/12 08:50');
  assert.deepEqual(msgs.map((m) => [m.product, m.items.map((x) => x.sale)]), [['AJWA', ['ON-2', 'ON-3']], ['AL KAUSSAR', ['ON-4', 'ON-5']]]);
  assert.equal(msgs[0].msg, [
    '⚠️ *Order bermasalah AJWA — Khai* (06/12 08:50)',
    '',
    '2 Order AJWA',
    '',
    '━━━ *AJWA* ━━━',
    '',
    '1. 🔴 ON-2 PELANGGAN DUA',
    'Tracking 630000000002 · COD RM150',
    'Tel: 60120000002',
    'Gagal hantar 2x — x',
    '👉 Risiko return — call HARI INI. y',
    '',
    '2. ON-3 PELANGGAN TIGA',
    'Sudah bayar',
    '🔔 Peringatan: J&T On Hold — Alamat tidak lengkap',
    'Alamat sekarang: NO 1 JALAN CONTOH',
    '👉 z',
  ].join('\n'));
  assert.equal(msgs[1].msg, [
    '⚠️ *Order bermasalah AL KAUSSAR — Khai* (06/12 08:50)',
    '',
    '1 Order AL KAUSSAR',
    '1 Order Pospada Dah Lepas',
    '',
    '━━━ *AL KAUSSAR* ━━━',
    '',
    '1. ON-4 PELANGGAN EMPAT',
    'Tracking 630000000004 · COD RM199',
    'q',
    '👉 w',
    '',
    '━━━ *POSPADA DAH LEPAS* ━━━',
    '',
    '1. ON-5 PELANGGAN LIMA',
    'COD RM100',
    'Tel: 60120000005',
    '👉 Tarikh pospada 15/11 dah lepas — tekan Process atau tukar tarikh.',
  ].join('\n'));
  for (const m of msgs) assert.doesNotMatch(m.msg, /remit|Collection|Bizapp #|komisen/i);
});

test('staffMessages: a product with no problem orders gets no message', () => {
  const msgs = staffMessages('Madi', [it({ sale: 'ON-6', nama: 'P', src: 'AJWA', pospada: true, problem: 'p', action: 'a' })], '06/12 09:50');
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].product, 'AJWA');
  assert.ok(msgs[0].msg.startsWith(['⚠️ *Order bermasalah AJWA — Madi* (06/12 09:50)', '', '1 Order Pospada Dah Lepas', '', '━━━ *POSPADA DAH LEPAS* ━━━', ''].join('\n')));
  assert.ok(!msgs[0].msg.includes('AL KAUSSAR') && !msgs[0].msg.includes('━━━ *AJWA* ━━━'));
});
