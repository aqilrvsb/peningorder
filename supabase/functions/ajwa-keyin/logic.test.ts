// Run: node --test supabase/functions/ajwa-keyin/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMix, planCombo, bzName, bzPhone, phoneKey, bzAddress, tierOk, saveForm, dupeHits } from './logic.ts';

const A = '16573902', C = '16675224', D = '16675720', F = '16675227', K2 = '16573882', K2C = '16573885';

test('parseMix: number-first names, either flavour first', () => {
  assert.deepEqual(parseMix('AJWA 4 KOTAK ASLI 2 KOTAK COKLAT'), { susu: 4, coco: 2 });
  assert.deepEqual(parseMix('AJWA 4 KOTAK COKLAT 2 KOTAK ASLI'), { susu: 2, coco: 4 });
  assert.deepEqual(parseMix('AJWA 5 ORIGINAL 3 COKLAT'), { susu: 5, coco: 3 });
  assert.deepEqual(parseMix('AJWA 3 KOTAK ASLI 1 KOTAK COKLAT'), { susu: 3, coco: 1 });
});

test('parseMix: flavour-first names and Malay number words', () => {
  assert.deepEqual(parseMix('AJWA ORIGINAL 6 KOTAK COKLAT 2 KOTAK'), { susu: 6, coco: 2 });
  assert.deepEqual(parseMix('AJWA ORIGINAL 2 KOTAK COKLAT 2 KOTAK'), { susu: 2, coco: 2 });
  assert.deepEqual(parseMix('AJWA COKLAT EMPAT KOTAK'), { susu: 0, coco: 4 });
  assert.deepEqual(parseMix('AJWA ORIGINAL ENAM KOTAK'), { susu: 6, coco: 0 });
  assert.deepEqual(parseMix('AJWA ORIGINAL LAPAN KOTAK'), { susu: 8, coco: 0 });
});

test('parseMix: anything unclear is null (held, never guessed)', () => {
  assert.equal(parseMix('AJWA SPECIAL'), null);
  assert.equal(parseMix('AJWA 4 KOTAK'), null);
  assert.equal(parseMix('AJWA ASLI COKLAT 4'), null);
  assert.equal(parseMix('AL KAUSSAR PRO 4'), null);
});

test('planCombo: 4 boxes', () => {
  assert.deepEqual(planCombo({ susu: 4, coco: 0 }), { products: [A], note: '' });
  assert.deepEqual(planCombo({ susu: 2, coco: 2 }), { products: [C], note: '' });
  assert.deepEqual(planCombo({ susu: 3, coco: 1 }), { products: [C], note: '3susu 1coco' });
  assert.deepEqual(planCombo({ susu: 1, coco: 3 }), { products: [C], note: '1susu 3coco' });
  assert.deepEqual(planCombo({ susu: 0, coco: 4 }), { products: [C], note: '4 coco' });
});

test('planCombo: 6 boxes', () => {
  assert.deepEqual(planCombo({ susu: 6, coco: 0 }), { products: [D], note: '' });
  assert.deepEqual(planCombo({ susu: 3, coco: 3 }), { products: [F], note: '' });
  assert.deepEqual(planCombo({ susu: 5, coco: 1 }), { products: [D], note: '5susu 1coco' });
  assert.deepEqual(planCombo({ susu: 4, coco: 2 }), { products: [F], note: '4susu 2coco' });
  assert.deepEqual(planCombo({ susu: 2, coco: 4 }), { products: [F], note: '2susu 4coco' });
  assert.deepEqual(planCombo({ susu: 0, coco: 6 }), { products: [F], note: '6 coco' });
});

test('planCombo: 8 boxes', () => {
  assert.deepEqual(planCombo({ susu: 8, coco: 0 }), { products: [D, K2], note: '' });
  assert.deepEqual(planCombo({ susu: 7, coco: 1 }), { products: [D, K2], note: '7susu 1coco' });
  assert.deepEqual(planCombo({ susu: 6, coco: 2 }), { products: [D, K2C], note: '' });
  assert.deepEqual(planCombo({ susu: 5, coco: 3 }), { products: [F, K2], note: '5susu 3coco' });
  assert.deepEqual(planCombo({ susu: 4, coco: 4 }), { products: [F, K2C], note: '4susu 4coco' });
  assert.deepEqual(planCombo({ susu: 0, coco: 8 }), { products: [F, K2C], note: '8 coco' });
});

test('planCombo: mixes outside the table are null', () => {
  assert.equal(planCombo({ susu: 3, coco: 5 }), null);
  assert.equal(planCombo({ susu: 2, coco: 0 }), null);
  assert.equal(planCombo({ susu: 5, coco: 0 }), null);
});

test('tierOk: RM100=4, RM150=6, RM200=8 boxes only', () => {
  assert.equal(tierOk({ susu: 6, coco: 2 }, 200), true);
  assert.equal(tierOk({ susu: 4, coco: 0 }, 100), true);
  assert.equal(tierOk({ susu: 3, coco: 3 }, 150), true);
  assert.equal(tierOk({ susu: 4, coco: 2 }, 100), false);
  assert.equal(tierOk({ susu: 6, coco: 0 }, 160), false);
  assert.equal(tierOk({ susu: 4, coco: 0 }, 0), false);
});

test('bzName: uppercase, trim, collapse spaces only', () => {
  assert.equal(bzName('  rokiyah   rohani '), 'ROKIYAH ROHANI');
  assert.equal(bzName("NOR'AINI BT. ALI"), "NOR'AINI BT. ALI");
});

test('bzPhone / phoneKey', () => {
  assert.equal(bzPhone('0123456789'), '60123456789');
  assert.equal(bzPhone('+60 12-345 6789'), '60123456789');
  assert.equal(bzPhone('60123000001'), '60123000001');
  assert.equal(bzPhone('123000001'), '60123000001');
  assert.equal(bzPhone('12345'), null);
  assert.equal(phoneKey('60123000001'), '123000001');
  assert.equal(phoneKey('0123000001'), '123000001');
});

test('bzAddress: Susu Ajwa examples', () => {
  assert.equal(
    bzAddress({ address_customer: '23 TAMAN X,LORONG Y 3,JALAN KUALA KEDAH\nALOR SETAR,KEDAH,MALAYSIA', postcode_customer: '05400', city_customer: 'Alor Setar', state_customer: 'Kedah' }),
    '23 TAMAN X, LORONG Y 3, JALAN KUALA KEDAH, 05400 ALOR SETAR, KEDAH');
  assert.equal(
    bzAddress({ address_customer: 'NO 1 BLOK Z X JALAN Y,31000 BATU GAJAH ,PERAK ', postcode_customer: '31000', city_customer: 'Batu Gajah', state_customer: 'PERAK' }),
    'NO 1 BLOK Z X JALAN Y, 31000 BATU GAJAH, PERAK');
  assert.equal(
    bzAddress({ address_customer: 'PT 1 TAMAN X KAMPUNG Q 16450 KETEREH KELANTAN', postcode_customer: '16450', city_customer: 'Ketereh', state_customer: 'KELANTAN' }),
    'PT 1 TAMAN X KAMPUNG Q, 16450 KETEREH, KELANTAN');
  assert.equal(
    bzAddress({ address_customer: 'RESIDENSI X 1, L08-02, JALAN Y, BANDAR TUN RAZAK, 56000 KUALA LUMPUR', postcode_customer: '56000', city_customer: 'Kuala Lumpur', state_customer: 'KUALA LUMPUR' }),
    'RESIDENSI X 1, L08-02, JALAN Y, BANDAR TUN RAZAK, 56000 KUALA LUMPUR');
});

test('bzAddress: adds missing parts, keeps city names that contain the state', () => {
  assert.equal(
    bzAddress({ address_customer: 'no 1 jalan a', postcode_customer: '43000', city_customer: 'Kajang', state_customer: 'Selangor' }),
    'NO 1 JALAN A, 43000 KAJANG, SELANGOR');
  assert.equal(
    bzAddress({ address_customer: 'NO 1 JALAN A, SELANGOR.', postcode_customer: '43000', city_customer: 'Kajang', state_customer: 'SELANGOR' }),
    'NO 1 JALAN A, 43000 KAJANG, SELANGOR');
  assert.equal(
    bzAddress({ address_customer: 'NO 2 JALAN B, 20400 KUALA TERENGGANU', postcode_customer: '20400', city_customer: 'Kuala Terengganu', state_customer: 'TERENGGANU' }),
    'NO 2 JALAN B, 20400 KUALA TERENGGANU');
  assert.equal(
    bzAddress({ address_customer: 'NO 3 JALAN C, 11900 BAYAN LEPAS, PENANG', postcode_customer: '11900', city_customer: 'Bayan Lepas', state_customer: 'PULAU PINANG' }),
    'NO 3 JALAN C, 11900 BAYAN LEPAS, PENANG');
});

const capturedKeys = ['DOMAIN', 'pid', 'name', 'address', 'hpno', 'email', 'linkorderid', 'RANDOMBATCHSUBMISSION',
  ...Array.from({ length: 20 }, (_, i) => `productid${i + 1}`), 'sellingprice', 'actualpaidtostockistprice',
  ...Array.from({ length: 20 }, (_, i) => `quantity${i + 1}`), 'hargakospos', 'hargakospos_id', 'note', 'noteawb',
  'extra1', 'extra2', 'extra3', 'extra4', 'jenispenghantaran', 'kempenid', 'fpxkey', 'kiplekey', 'reasonpayless',
  'shouldpayingprice', 'namaservisterbuka', 'kosservisterbuka', 'tarikhsubmit', 'kosposaddtosellingprice_checkbox',
  'filesattachment', 'filesattachmentII', 'filesattachmentIII', 'kupon_id', 'totalweight', 'typeofpayment', 'leadsid',
  'koscodkaddtosellingprice_checkbox', 'codkprice', 'productidbundledtls', 'TOKEN'];

test('saveForm: COD two-product order matches the captured request', () => {
  const f = saveForm({ name: 'A B', address: 'X, 43000 KAJANG, SELANGOR', hpno: '60123456789', products: [D, K2], note: '',
    price: 200, cod: true, agent: 122, weight: 2300, date: '06/12/2026', token: 'T', rand: '0.5' });
  assert.deepEqual(Object.keys(f), capturedKeys);
  assert.equal(f.pid, '2305002');
  assert.equal(f.DOMAIN, '');
  assert.equal(f.jenispenghantaran, 'CODK');
  assert.equal(f.kosposaddtosellingprice_checkbox, '1');
  assert.equal(f.sellingprice, '200.00');
  assert.equal(f.actualpaidtostockistprice, '122.00');
  assert.equal(f.shouldpayingprice, '122.00');
  assert.equal(f.productid1, D);
  assert.equal(f.quantity1, '1');
  assert.equal(f.productid2, K2);
  assert.equal(f.quantity2, '1');
  assert.equal(f.productid3, '');
  assert.equal(f.quantity3, '');
  assert.equal(f.totalweight, '2300');
  assert.equal(f.RANDOMBATCHSUBMISSION, '2305002_0.5');
  assert.equal(f.tarikhsubmit, '06/12/2026');
  assert.equal(f.note, '');
  assert.equal(f.noteawb, '');
  assert.equal(f.typeofpayment, '0');
  assert.equal(f.koscodkaddtosellingprice_checkbox, '0');
  assert.equal(f.codkprice, '0');
  assert.equal(f.TOKEN, 'T');
});

test('saveForm: CASH is POS with no postage checkbox', () => {
  const f = saveForm({ name: 'A', address: 'X', hpno: '60123456789', products: [F], note: '4susu 2coco',
    price: 150, cod: false, agent: 91, weight: 1900, date: '06/12/2026', token: 'T', rand: '0.1' });
  assert.equal(f.jenispenghantaran, 'POS');
  assert.equal(f.kosposaddtosellingprice_checkbox, '0');
  assert.equal(f.noteawb, '4susu 2coco');
  assert.equal(f.sellingprice, '150.00');
  assert.equal(f.productid2, '');
});

const now = new Date('2026-12-06T04:00:00Z'); // 12:00 MYT
const bz = (o: Record<string, string>) => ({ id: '1', customername: 'X', hpno: '0123000001', transactiondate: '05/12/2026 10:00 AM',
  trackingno: '632200000000', productid: D, productid2: '', productname: '', createdbypenggunaid: 'USERAJWA', noteonawb: '', ...o });

test('dupeHits: another agent within 7 days is a hit, older is not', () => {
  const hits = dupeHits([bz({ id: 'a', createdbypenggunaid: 'KHATTABGLOBAL', transactiondate: '03/12/2026 10:00 AM' }),
    bz({ id: 'b', createdbypenggunaid: 'ANASOLEH', transactiondate: '26/11/2026 10:00 AM' })], '60123000001', [A], now);
  assert.deepEqual(hits.map((h) => h.id), ['a']);
});

test('dupeHits: own USERAJWA order counts only with the same products', () => {
  const hits = dupeHits([bz({ id: 'same', transactiondate: '04/12/2026 09:00 PM', productid: D, productid2: K2 }),
    bz({ id: 'diff', transactiondate: '05/12/2026 09:00 AM', productid: A })], '60123000001', [D, K2], now);
  assert.deepEqual(hits.map((h) => h.id), ['same']);
});

test('dupeHits: a different phone is never a hit', () => {
  const hits = dupeHits([bz({ hpno: '0199999999', createdbypenggunaid: 'KHATTABGLOBAL' })], '60123000001', [A], now);
  assert.deepEqual(hits, []);
});
