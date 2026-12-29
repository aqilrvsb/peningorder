// Run: node --test supabase/functions/ajwa-keyin/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMix, planCombo, bzName, bzPhone, phoneKey, bzAddress as bzAddr, makeGaz, tierOk, saveForm, dupeHits, bzProducts, notaMix, a5Track, poDupe, rekeyOf, bzOrderState, keyChange, cancelTarget, batalForm, UPDATE_KEYS } from './logic.ts';
import type { AddrRow } from './logic.ts';
import fs from 'node:fs';
// The address tidy runs with the postcode table in production (my_postcodes = this public dataset).
const G = JSON.parse(fs.readFileSync(new URL('../../data/malaysia-postcodes.json', import.meta.url), 'utf8'));
const gaz = makeGaz(G.state.flatMap((s: any) => s.city.flatMap((c: any) => c.postcode.map((p: string) => ({ postcode: p, town: c.name, state: s.name })))));
const bzAddress = (r: AddrRow) => bzAddr(r, gaz);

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

// Susu Ajwa 29/12/2026 (owner: "combo baru", bundle AJWA 2 ORIGINAL 6 COKLAT): the rest of the 8-box table.
// COMBO F + AT-K2-COCO is physically 3 susu 5 coco, so 3/5 needs no note and the others carry the real mix.
test('planCombo: 8 boxes with more coco than susu', () => {
  assert.deepEqual(planCombo({ susu: 3, coco: 5 }), { products: [F, K2C], note: '' });
  assert.deepEqual(planCombo({ susu: 2, coco: 6 }), { products: [F, K2C], note: '2susu 6coco' });
  assert.deepEqual(planCombo({ susu: 1, coco: 7 }), { products: [F, K2C], note: '1susu 7coco' });
});

test('planCombo: mixes outside the table are null', () => {
  assert.equal(planCombo({ susu: 2, coco: 5 }), null);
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
    'NO 1 BLOK Z X, JALAN Y, 31000 BATU GAJAH, PERAK'); // R7
  assert.equal(
    bzAddress({ address_customer: 'PT 1 TAMAN X KAMPUNG Q 16450 KETEREH KELANTAN', postcode_customer: '16450', city_customer: 'Ketereh', state_customer: 'KELANTAN' }),
    'PT 1 TAMAN X, KAMPUNG Q, 16450 KETEREH, KELANTAN'); // R7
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
    bzAddress({ address_customer: 'NO 3 JALAN C, 11900 BAYAN LEPAS, PULAU PINANG', postcode_customer: '11900', city_customer: 'Bayan Lepas', state_customer: 'PULAU PINANG' }),
    'NO 3 JALAN C, 11900 BAYAN LEPAS, PULAU PINANG');
});

// Rules proven by the 2026-12-06 regression against 120 orders the Susu Ajwa session keyed in Bizapp.
test('bzAddress: a KUALA city named after the state still ends with ", STATE"', () => {
  assert.equal(
    bzAddress({ address_customer: 'NO 2 JALAN B, 20400 KUALA TERENGGANU', postcode_customer: '20400', city_customer: 'Kuala Terengganu', state_customer: 'TERENGGANU' }),
    'NO 2 JALAN B, 20400 KUALA TERENGGANU, TERENGGANU');
});

test('bzAddress: state typed into the city field gets its own ", STATE"', () => {
  assert.equal(
    bzAddress({ address_customer: 'NO 1 3A JALAN R 36000 TELUK INTAN PERAK', postcode_customer: '36000', city_customer: 'Teluk Intan Perak', state_customer: 'PERAK' }),
    'NO 1 3A JALAN R, 36000 TELUK INTAN, PERAK');
});

test('bzAddress: no comma between postcode and city', () => {
  assert.equal(
    bzAddress({ address_customer: 'NO 9 JALAN A, TAMAN B, 17700, JELI, KELANTAN', postcode_customer: '17700', city_customer: 'Jeli', state_customer: 'KELANTAN' }),
    'NO 9 JALAN A, TAMAN B, 17700 JELI, KELANTAN');
});

test('bzAddress: a short state name at the end becomes the full state name', () => {
  assert.equal(
    bzAddress({ address_customer: 'KG A JALAN B 71150 LINGGI N SEMBILAN.', postcode_customer: '71150', city_customer: 'Linggi', state_customer: 'NEGERI SEMBILAN' }),
    'KG A, JALAN B, 71150 LINGGI, NEGERI SEMBILAN'); // R7
  assert.equal(
    bzAddress({ address_customer: 'NO 3 JALAN C, 11900 BAYAN LEPAS, PENANG', postcode_customer: '11900', city_customer: 'Bayan Lepas', state_customer: 'PULAU PINANG' }),
    'NO 3 JALAN C, 11900 BAYAN LEPAS, PULAU PINANG');
});

test('bzAddress: a repeated "city, state" chunk is kept once', () => {
  assert.equal(
    bzAddress({ address_customer: 'RUMAH A, LOT 3 JALAN B, KUALA LIPIS, PAHANG\nKUALA LIPIS,PAHANG,MALAYSIA', postcode_customer: '27200', city_customer: 'Kuala Lipis', state_customer: 'PAHANG' }),
    'RUMAH A, LOT 3 JALAN B, 27200 KUALA LIPIS, PAHANG');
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

// Final review #1: a hand-keyed order whose mix was corrected later (other products) is still a dupe.
test('dupeHits: any own USERAJWA order within 7 days is a hit, whatever the products; older is not', () => {
  const hits = dupeHits([bz({ id: 'same', transactiondate: '04/12/2026 09:00 PM', productid: D, productid2: K2 }),
    bz({ id: 'diff', transactiondate: '05/12/2026 09:00 AM', productid: A }),
    bz({ id: 'old', transactiondate: '25/11/2026 09:00 AM', productid: D, productid2: K2 })], '60123000001', [D, K2], now);
  assert.deepEqual(hits.map((h) => h.id), ['same', 'diff']);
});

// A5 (Susu Ajwa 2026-12-06): tracking only from our own USERAJWA row, J&T 12 digits starting 63, same phone.
test('a5Track: USERAJWA + 63xxxxxxxxxx + same phone -> tracking', () => {
  assert.deepEqual(a5Track(bz({ trackingno: '632200000011' }), '60123000001'), { trk: '632200000011' });
});
test('a5Track: no row or no tracking yet -> nothing', () => {
  assert.equal(a5Track(undefined, '60123000001'), null);
  assert.equal(a5Track(bz({ trackingno: '' }), '60123000001'), null);
});
test('a5Track: Ninja placeholder, non-63 number, other agent or other phone -> flag, never written', () => {
  assert.match(String(a5Track(bz({ trackingno: 'NVMYSRNEO0100000001' }), '60123000001')?.flag), /bukan format J&T/);
  assert.match(String(a5Track(bz({ trackingno: '123456789012' }), '60123000001')?.flag), /bukan format J&T/);
  assert.match(String(a5Track(bz({ trackingno: '632200000011', createdbypenggunaid: 'KHATTABGLOBAL' }), '60123000001')?.flag), /bukan USERAJWA/);
  assert.match(String(a5Track(bz({ trackingno: '632200000011', hpno: '0199999999' }), '60123000001')?.flag), /no telefon lain/);
});

// Susu Ajwa 3c: the same customer already keyed in PeningOrder within 7 days (or earlier in this run) is held.
test('poDupe: a PeningOrder AJWA order with this phone keyed within 7 days is a hit; older or another phone is not', () => {
  const keyed = [
    { phone: '0123000001', sale: 'ON-1', at: '2026-12-02T03:00:00Z' },
    { phone: '0123000001', sale: 'ON-0', at: '2026-11-20T03:00:00Z' },
    { phone: '0199999999', sale: 'ON-2', at: '2026-12-05T03:00:00Z' },
  ];
  assert.equal(poDupe('60123000001', keyed, now)?.sale, 'ON-1');
  assert.equal(poDupe('60123000001', keyed.slice(1), now), null);
  assert.equal(poDupe('60111111111', keyed, now), null);
});

test('dupeHits: Bizapp "0" in productid2 means no second product (regression 2026-12-06)', () => {
  const hits = dupeHits([bz({ id: 'same', productid: D, productid2: '0' })], '60123000001', [D], now);
  assert.deepEqual(hits.map((h) => h.id), ['same']);
});

test('bzProducts: drops empty and "0" product ids', () => {
  assert.deepEqual(bzProducts({ productid: D, productid2: '0' }), [D]);
  assert.deepEqual(bzProducts({ productid: D, productid2: K2 }), [D, K2]);
  assert.deepEqual(bzProducts({ productid: A, productid2: '' }), [A]);
});

test('dupeHits: a different phone is never a hit', () => {
  const hits = dupeHits([bz({ hpno: '0199999999', createdbypenggunaid: 'KHATTABGLOBAL' })], '60123000001', [A], now);
  assert.deepEqual(hits, []);
});

// nota_staff: marketers write the real mix there (runbook notation SK = susu, EC = coco), or instructions.
test('notaMix: mix notes in every format seen on AJWA orders', () => {
  assert.deepEqual(notaMix('6 KOTAK SK'), { mix: { susu: 6, coco: 0 }, extra: false });
  assert.deepEqual(notaMix('4SK + 2EC'), { mix: { susu: 4, coco: 2 }, extra: false });
  assert.deepEqual(notaMix('2SK+2EC'), { mix: { susu: 2, coco: 2 }, extra: false });
  assert.deepEqual(notaMix('7 ORIGINAL 1 CHOCO'), { mix: { susu: 7, coco: 1 }, extra: false });
  assert.deepEqual(notaMix('4 KOTAK ORI + 2 KOTAK CHOCO'), { mix: { susu: 4, coco: 2 }, extra: false });
  assert.deepEqual(notaMix('6 KOTAK ORIGINAL + 2 KOTAK COKLAT'), { mix: { susu: 6, coco: 2 }, extra: false });
  assert.deepEqual(notaMix('6EC'), { mix: { susu: 0, coco: 6 }, extra: false });
  assert.deepEqual(notaMix('4 kotak ec'), { mix: { susu: 0, coco: 4 }, extra: false });
});

test('notaMix: instructions are "extra" (held for the owner), empty is nothing', () => {
  assert.deepEqual(notaMix('6SK (REQ GUNA POSLAJU UNTUK PENGHANTARAN KE PULAU)'), { mix: { susu: 6, coco: 0 }, extra: true });
  assert.deepEqual(notaMix('PROCEED 30HB'), { mix: null, extra: true });
  assert.deepEqual(notaMix('  '), { mix: null, extra: false });
  assert.deepEqual(notaMix(null), { mix: null, extra: false });
});

test('bzAddress: a repeated "postcode STATE" at the end is dropped (order form repeats it)', () => {
  assert.equal(
    bzAddress({ address_customer: 'NO 1 JALAN A 1/1 TAMAN B 81000 KULAI JOHOR 81000 JOHOR', postcode_customer: '81000', city_customer: 'KULAI JOHOR 81000 JOHOR', state_customer: 'JOHOR' }),
    'NO 1 JALAN A 1/1, TAMAN B, 81000 KULAI, JOHOR'); // R7
  assert.equal(
    bzAddress({ address_customer: 'KG A, TAMAN B, 06300 KUALA NERANG, KEDAH. 06300, KEDAH', postcode_customer: '06300', city_customer: 'KEDAH. 06300', state_customer: 'KEDAH' }),
    'KG A, TAMAN B, 06300 KUALA NERANG, KEDAH');
  assert.equal(
    bzAddress({ address_customer: '9 JLN 2 TAMAN C 14400 BKT MERTAJAM PENANG. 14400 PULAU PINANG', postcode_customer: '14400', city_customer: 'BKT MERTAJAM PENANG. 14400 PULAU PINANG', state_customer: 'PULAU PINANG' }),
    '9 JLN 2, TAMAN C, 14400 BUKIT MERTAJAM, PULAU PINANG'); // R5, R7
});

test('bzAddress: NS is Negeri Sembilan', () => {
  assert.equal(
    bzAddress({ address_customer: 'NO 1 JALAN A, TAMAN B 70400 SEREMBAN, NS, 70400 NEGERI SEMBILAN', postcode_customer: '70400', city_customer: 'Seremban', state_customer: 'NEGERI SEMBILAN' }),
    'NO 1 JALAN A, TAMAN B, 70400 SEREMBAN, NEGERI SEMBILAN');
});

test('bzAddress: a bare postcode gets the city when the city is clean and not already in the address', () => {
  assert.equal(
    bzAddress({ address_customer: '67-2 JALAN A 1, KG. B C, 24000', postcode_customer: '24000', city_customer: 'Kemaman', state_customer: 'TERENGGANU' }),
    '67-2 JALAN A 1, KG. B C, 24000 KEMAMAN, TERENGGANU');
  assert.equal(
    bzAddress({ address_customer: 'NO 7 JALAN A, TAMAN B, 73400, NEGERI SEMBILAN', postcode_customer: '73400', city_customer: 'Gemas', state_customer: 'NEGERI SEMBILAN' }),
    'NO 7 JALAN A, TAMAN B, 73400 GEMAS, NEGERI SEMBILAN');
  // city field is garbage ("KULAI JOHOR 81000") -> nothing invented
  assert.equal(
    bzAddress({ address_customer: 'NO 1 JALAN A, 81000, JOHOR', postcode_customer: '81000', city_customer: 'KULAI JOHOR 81000', state_customer: 'JOHOR' }),
    'NO 1 JALAN A, 81000 JOHOR');
  assert.equal(
    bzAddress({ address_customer: 'NO 2 JALAN A, 81000, JOHOR', postcode_customer: '81000', city_customer: 'KULAI JOHOR', state_customer: 'JOHOR' }),
    'NO 2 JALAN A, 81000 JOHOR');
  // KUALA <state> is a real city
  assert.equal(
    bzAddress({ address_customer: 'NO 3 KG A, 21000, TERENGGANU', postcode_customer: '21000', city_customer: 'Kuala Terengganu', state_customer: 'TERENGGANU' }),
    'NO 3 KG A, 21000 KUALA TERENGGANU, TERENGGANU');
});

test('bzAddress: a city ending the part before a bare postcode moves after it (Susu Ajwa regression)', () => {
  assert.equal(
    bzAddress({ address_customer: 'NO 9 JALAN A, TAMAN SRI KAJANG, 43000 SELANGOR', postcode_customer: '43000', city_customer: 'Kajang', state_customer: 'SELANGOR' }),
    'NO 9 JALAN A, TAMAN SRI, 43000 KAJANG, SELANGOR');
  assert.equal(
    bzAddress({ address_customer: 'NO 5 JALAN A PULAU PANGKOR, 32300 PERAK', postcode_customer: '32300', city_customer: 'Pulau Pangkor', state_customer: 'PERAK' }),
    'NO 5 JALAN A, 32300 PULAU PANGKOR, PERAK');
  assert.equal(
    bzAddress({ address_customer: 'NO 27 JALAN A, KG B, PELABUHAN KLANG, 42000 SELANGOR', postcode_customer: '42000', city_customer: 'Pelabuhan Klang', state_customer: 'SELANGOR' }),
    'NO 27 JALAN A, KG B, 42000 PELABUHAN KLANG, SELANGOR');
  // a town prefix travels with the city ("PELABUHAN KLANG" is not split when the city field is "KLANG")
  assert.equal(
    bzAddress({ address_customer: 'NO 27 JALAN A, KG B, PELABUHAN KLANG, 42000 SELANGOR', postcode_customer: '42000', city_customer: 'Klang', state_customer: 'SELANGOR' }),
    'NO 27 JALAN A, KG B, 42000 PELABUHAN KLANG, SELANGOR');
  assert.equal(
    bzAddress({ address_customer: 'LOT 3 KG A SG BULOH, 47000 SELANGOR', postcode_customer: '47000', city_customer: 'Buloh', state_customer: 'SELANGOR' }),
    'LOT 3 KG A, 47000 SUNGAI BULOH, SELANGOR'); // R5
  // city inside the street part (not at its end) -> not moved, not repeated
  assert.equal(
    bzAddress({ address_customer: 'NO 1 JALAN KAJANG INDAH, TAMAN B, 43000 SELANGOR', postcode_customer: '43000', city_customer: 'Kajang', state_customer: 'SELANGOR' }),
    'NO 1 JALAN KAJANG INDAH, TAMAN B, 43000 SELANGOR');
  // Kuala Lumpur keeps "56000 KUALA LUMPUR" (the AI never moves the area there)
  assert.equal(
    bzAddress({ address_customer: 'NO 1 JALAN A, TAMAN B CHERAS, 56000 KUALA LUMPUR', postcode_customer: '56000', city_customer: 'Cheras', state_customer: 'KUALA LUMPUR' }),
    'NO 1 JALAN A, TAMAN B CHERAS, 56000 KUALA LUMPUR');
});

test('bzAddress: "91207., TAWAU", a trailing "|" and a state honorific are tidied', () => {
  assert.equal(
    bzAddress({ address_customer: 'LOT 3, TAMAN A, 91207., TAWAU, SABAH', postcode_customer: '91207', city_customer: 'Tawau', state_customer: 'SABAH' }),
    'LOT 3, TAMAN A, 91207 TAWAU, SABAH');
  assert.equal(
    bzAddress({ address_customer: 'NO 1, TAMAN A, 81900 KOTA TINGGI JOHOR |', postcode_customer: '81900', city_customer: 'Kota Tinggi', state_customer: 'JOHOR' }),
    'NO 1, TAMAN A, 81900 KOTA TINGGI, JOHOR');
  assert.equal(
    bzAddress({ address_customer: 'NO 9., KG A. JALAN 5., 27600 RAUB., PAHANG D.MAKMUR', postcode_customer: '27600', city_customer: 'Raub', state_customer: 'PAHANG' }),
    'NO 9, KG A, JALAN 5, 27600 RAUB, PAHANG'); // R8
  assert.equal(
    bzAddress({ address_customer: 'NO. 83, KG A, 72120 BANDAR SRI JEMPOL NEGERI SEMBILAN DARUL KHUSUS', postcode_customer: '72120', city_customer: 'Bandar Sri Jempol', state_customer: 'NEGERI SEMBILAN' }),
    'NO. 83, KG A, 72120 BANDAR SRI JEMPOL, NEGERI SEMBILAN');
  assert.equal(
    bzAddress({ address_customer: 'NO 4, TAMAN A, 43000 KAJANG, SELANGOR DARUL EHSAN.', postcode_customer: '43000', city_customer: 'Kajang', state_customer: 'SELANGOR' }),
    'NO 4, TAMAN A, 43000 KAJANG, SELANGOR');
});

test('bzAddress: "NO,20 LORONG,17" -> "NO 20, LORONG 17," (Susu Ajwa: number belongs to its word)', () => {
  assert.equal(
    bzAddress({ address_customer: 'NO,20 LORONG,17 TAMAN MEWAH KAMUNTING', postcode_customer: '34600', city_customer: 'TAIPING', state_customer: 'PERAK' }),
    'NO 20, LORONG 17, TAMAN MEWAH, 34600 KAMUNTING, PERAK'); // R4: 34600 is KAMUNTING
  assert.equal(
    bzAddress({ address_customer: 'LOT,12A JALAN,5/2 KG B', postcode_customer: '16450', city_customer: 'KETEREH', state_customer: 'KELANTAN' }),
    'LOT 12A, JALAN 5/2, KG B, 16450 KETEREH, KELANTAN');
  assert.equal( // no number after the comma: untouched
    bzAddress({ address_customer: 'NO 9, JALAN, TAMAN B', postcode_customer: '43000', city_customer: 'KAJANG', state_customer: 'SELANGOR' }),
    'NO 9, JALAN, TAMAN B, 43000 KAJANG, SELANGOR');
});

// ---- Dupe scope by pack (Susu Ajwa 2026-12-06 (a)) — fake phones/ids ----
import { bzMix, samePack, splitDupes } from './logic.ts';
const bzo = (o: Partial<import('./logic.ts').BzOrder>) => ({ id: '1', customername: 'X', hpno: '0123000001', transactiondate: '05/12/2026 10:00 AM', trackingno: '', productid: '', productid2: '0', productname: '', createdbypenggunaid: 'AGENT1', noteonawb: '', ...o });

test('bzMix: AWB note first, then our combo table, then other agents\' product names', () => {
  assert.deepEqual(bzMix(bzo({ productid: F, noteonawb: '4susu 2coco' })), { susu: 4, coco: 2 });
  assert.deepEqual(bzMix(bzo({ productid: D, productid2: K2C })), { susu: 6, coco: 2 });
  assert.deepEqual(bzMix(bzo({ productid: A })), { susu: 4, coco: 0 });
  assert.deepEqual(bzMix(bzo({ productid: '999', productname: '(AT-K5) 5 SUSU + 1 SUSU' })), { susu: 6, coco: 0 });
  assert.deepEqual(bzMix(bzo({ productid: '999', productname: '(AT-K3) 3 COCO + 1 SUSU' })), { susu: 1, coco: 3 });
  assert.deepEqual(bzMix(bzo({ productid: '999', productname: 'COMBO B - 1 SUSU + 2 COCO' })), { susu: 1, coco: 2 });
  assert.deepEqual(bzMix(bzo({ productid: '999', productname: 'SK AJWA TALBINAH 4 KOTAK' })), { susu: 4, coco: 0 });
  assert.deepEqual(bzMix(bzo({ productid: '999', productname: 'COCO AJWA TALBINAH 2 KOTAK' })), { susu: 0, coco: 2 });
  assert.equal(bzMix(bzo({ productid: '999', productname: 'PRODUK LAIN' })), null);
  assert.deepEqual(bzMix(bzo({ productid: F })), { susu: 3, coco: 3 }); // combo table: F with no note = 3/3
  assert.equal(bzMix(bzo({ productid: F, productid2: K2 })), null); // F+K2 is only keyed with a note -> unknown
});

test('samePack: same product ids or same total mix; unknown counts as same', () => {
  assert.equal(samePack({ products: [D, K2C], mix: { susu: 6, coco: 2 } }, { products: [K2C, D], mix: null }), true);
  assert.equal(samePack({ products: [A], mix: { susu: 4, coco: 0 } }, { products: ['999'], mix: { susu: 4, coco: 0 } }), true);
  assert.equal(samePack({ products: [A], mix: { susu: 4, coco: 0 } }, { products: [D], mix: { susu: 6, coco: 0 } }), false);
  assert.equal(samePack({ products: [A], mix: { susu: 4, coco: 0 } }, { products: ['999'], mix: null }), true);
});

test('splitDupes: Bizapp 7 days -> same pack holds, other pack is a repeat customer; older history ignored', () => {
  const now = new Date('2026-12-06T04:00:00Z');
  const mine = { products: [A], mix: { susu: 4, coco: 0 } };
  const list = [
    bzo({ id: '11', productid: A, transactiondate: '04/12/2026 10:00 AM' }),
    bzo({ id: '12', productid: D, transactiondate: '03/12/2026 10:00 AM' }),
    bzo({ id: '13', productid: A, transactiondate: '20/11/2026 10:00 AM' }),
    bzo({ id: '14', productid: A, hpno: '0199000002' }),
  ];
  const r = splitDupes(list, '60123000001', mine, now);
  assert.deepEqual(r.same.map((o) => o.id), ['11']);
  assert.deepEqual(r.other.map((o) => o.id), ['12']);
});

import { poDupes } from './logic.ts';
test('poDupes: PeningOrder 7 days -> same pack holds; other pack is a repeat; same run + other pack + same address holds', () => {
  const now = new Date('2026-12-06T04:00:00Z');
  const k = (sale: string, products: string[], mix: any, at: string, extra: any = {}) => ({ phone: '60123000001', sale, at, pack: { products, mix }, bizId: '9' + sale.slice(-2), bundle: 'B', ...extra });
  const mine = { products: [A], mix: { susu: 4, coco: 0 }, address: 'NO 1 JALAN X, 43000 KAJANG, SELANGOR' };
  assert.equal(poDupes('60123000001', [k('ON-01', [A], { susu: 4, coco: 0 }, '2026-12-04T00:00:00Z')], mine, now).hold?.sale, 'ON-01');
  const r = poDupes('60123000001', [k('ON-02', [D], { susu: 6, coco: 0 }, '2026-12-04T00:00:00Z'), k('ON-03', [A], { susu: 4, coco: 0 }, '2026-11-20T00:00:00Z')], mine, now);
  assert.equal(r.hold, null);
  assert.deepEqual(r.repeat.map((x) => x.sale), ['ON-02']);
  const sameAddr = poDupes('60123000001', [k('ON-04', [D], { susu: 6, coco: 0 }, '2026-12-06T03:00:00Z', { thisRun: true, address: 'NO 1 JALAN X, 43000 KAJANG, SELANGOR' })], mine, now);
  assert.equal(sameAddr.hold?.sale, 'ON-04');
  const otherAddr = poDupes('60123000001', [k('ON-05', [D], { susu: 6, coco: 0 }, '2026-12-06T03:00:00Z', { thisRun: true, address: 'NO 9 JALAN Y, 43000 KAJANG, SELANGOR' })], mine, now);
  assert.equal(otherAddr.hold, null);
  assert.deepEqual(otherAddr.repeat.map((x) => x.sale), ['ON-05']);
  assert.equal(poDupes('60199000009', [k('ON-06', [A], { susu: 4, coco: 0 }, '2026-12-05T00:00:00Z')], mine, now).hold, null);
});

// Owner 2026-12-07: the Reprocess button on an AJWA order in Logistic → Pending = key it into Bizapp again as a NEW
// order. ajwa-cancel releases the order (bizapp_order_id cleared) and keeps the old Bizapp id in bizapp_keyin.rekey_of.
test('rekeyOf: only a released order (no bizapp_order_id) carrying rekey_of is a re-key', () => {
  assert.equal(rekeyOf({ bizapp_order_id: null, bizapp_keyin: { rekey_of: '151000001', price: 150 } }), '151000001');
  assert.equal(rekeyOf({ bizapp_order_id: '', bizapp_keyin: { rekey_of: 151000001 } }), '151000001');
  assert.equal(rekeyOf({ bizapp_order_id: '151000002', bizapp_keyin: { rekey_of: '151000001' } }), '', 'already keyed again');
  assert.equal(rekeyOf({ bizapp_order_id: 'LOCK:ab12cd34', bizapp_keyin: { rekey_of: '151000001' } }), '', 'being keyed now');
  assert.equal(rekeyOf({ bizapp_order_id: null, bizapp_keyin: { price: 150 } }), '');
  assert.equal(rekeyOf({ bizapp_order_id: null, bizapp_keyin: null }), '');
  assert.equal(rekeyOf({}), '');
});

// Owner 07/12: no re-key note for HQ / logistics ("memeningkan logistik, logistik xnak tahu pon") — the NOTA stays
// empty on every key-in, a reprocess included; the AWB note goes to noteawb.
test('saveForm: the NOTA (note) is always empty; the AWB note goes to noteawb', () => {
  const f = saveForm({ name: 'A B', address: 'X', hpno: '60123456789', products: [D], note: '2susu 4coco',
    price: 150, cod: false, agent: 100, weight: 2000, date: '07/12/2026', token: 'T', rand: '0.5' });
  assert.equal(f.note, '');
  assert.equal(f.noteawb, '2susu 4coco');
  assert.deepEqual(Object.keys(f), capturedKeys);
});

// Owner 07/12: Cancel first asks Bizapp directly (the 6-hourly run may not have seen HQ's tracking yet).
const bzx = (o: Partial<Record<string, string>>) => ({ id: '151000001', customername: 'SITI UJIAN', hpno: '60123456789', transactiondate: '07/12/2026',
  trackingno: '', productid: D, productid2: '0', productname: 'COMBO D', createdbypenggunaid: 'USERAJWA', noteonawb: '', ...o });
test('bzOrderState: done-list tracking = tracked (cannot cancel)', () => {
  assert.deepEqual(bzOrderState(bzx({ trackingno: '632200000001' }), false, '0123456789'), { state: 'tracked', trk: '632200000001' });
});
test('bzOrderState: CBS = HQ already cancelled it', () => {
  assert.deepEqual(bzOrderState(bzx({ trackingno: 'CBS' }), false, '0123456789'), { state: 'cancelled' });
  assert.deepEqual(bzOrderState(bzx({ trackingno: ' cbs ' }), true, '0123456789'), { state: 'cancelled' });
});
test('bzOrderState: still in the pending list with no tracking = pending (can cancel)', () => {
  assert.deepEqual(bzOrderState(undefined, true, '0123456789'), { state: 'pending' });
});
test('bzOrderState: a tracking that is not ours / not J&T is never written and blocks the cancel', () => {
  const r = bzOrderState(bzx({ trackingno: '632200000001', createdbypenggunaid: 'OTHERAGENT' }), true, '0123456789');
  assert.equal(r.state, 'other');
});
test('bzOrderState: found nowhere = missing', () => {
  assert.deepEqual(bzOrderState(undefined, false, '0123456789'), { state: 'missing' });
});

// A COD -> CASH (or CASH -> COD) change after key-in is reported like a mix/price change.
test('keyChange: payment type change after key-in is a change', () => {
  const k = { bundle_id: 'b1', price: 150, jenis: 'CODK' };
  assert.equal(keyChange(k, { bundle_id: 'b1', total_sale: 150, type_payment: 'COD' }), null);
  assert.equal(keyChange(k, { bundle_id: 'b1', total_sale: 150, type_payment: 'CASH' }), 'b1|150|POS');
  assert.equal(keyChange(k, { bundle_id: 'b1', total_sale: 200, type_payment: 'COD' }), 'b1|200|CODK');
  assert.equal(keyChange(k, { bundle_id: 'b2', total_sale: 150, type_payment: 'COD' }), 'b2|150|CODK');
  // an old snapshot without jenis only compares bundle + price
  assert.equal(keyChange({ bundle_id: 'b1', price: 150 }, { bundle_id: 'b1', total_sale: 150, type_payment: 'CASH' }), null);
});

// Which Bizapp order the Cancel button acts on.
test('cancelTarget: keyed id, or the id in the parcel status, or the old id of a released re-key', () => {
  assert.equal(cancelTarget({ bizapp_order_id: '151000001', seos: null, bizapp_keyin: null }), '151000001');
  assert.equal(cancelTarget({ bizapp_order_id: null, seos: 'Dah key in Bizapp #151000002 - tunggu tracking HQ', bizapp_keyin: null }), '151000002');
  assert.equal(cancelTarget({ bizapp_order_id: null, seos: null, bizapp_keyin: { rekey_of: '151000003' } }), '151000003');
  assert.equal(cancelTarget({ bizapp_order_id: 'LOCK:ab12', seos: null, bizapp_keyin: null }), '');
  assert.equal(cancelTarget({ bizapp_order_id: null, seos: 'Pending', bizapp_keyin: null }), '');
});

// TRACK_UPDATE_ORDER_MULTIPLE_NEW, captured by Susu Ajwa 07/12 (Kemaskini Tempahan save, aborted — nothing saved).
const capturedUpdateKeys = ['DOMAIN', 'pid', 'orderid', 'name', 'address', 'hpno', 'email', 'linkorderid',
  ...Array.from({ length: 20 }, (_, i) => `productid${i + 1}`), 'sellingprice', 'actualpaidtostockistprice',
  ...Array.from({ length: 20 }, (_, i) => `quantity${i + 1}`), 'hargakospos', 'hargakospos_id', 'note', 'noteawb',
  'extra1', 'extra2', 'extra3', 'extra4', 'jenispenghantaran', 'kempenid', 'fpxkey', 'kiplekey', 'reasonpayless', 'shouldpayingprice',
  'namaservisterbuka', 'kosservisterbuka', 'tarikhsubmit', 'kosposaddtosellingprice_checkbox', 'filesattachment', 'filesattachmentII',
  'filesattachmentIII', 'kupon_id', 'totalweight', 'typeofpayment', 'koscodkaddtosellingprice_checkbox', 'codkprice', 'productidbundledtls', 'TOKEN'];
const details = (o: Record<string, unknown> = {}) => ({
  id: '151000001', createdby: '2305002', customername: 'SITI UJIAN', address: 'NO 1 JALAN UJIAN, 43000 KAJANG, SELANGOR', hpno: '60123456789',
  email: '', linkorderid: '', productid: D, ...Object.fromEntries(Array.from({ length: 19 }, (_, i) => [`productid${i + 2}`, ''])),
  actualsellingprice: '150.00', shouldpayingprice: '91.00', quantity: '1', ...Object.fromEntries(Array.from({ length: 19 }, (_, i) => [`quantity${i + 2}`, '0'])),
  note: '', noteonawb: '2susu 4coco', extra1: '', extra2: '', extra3: '', extra4: '', jenispenghantaran: 'CODK', fpxkey: '', reasonpayless: '',
  transactiondate_notime: '06/12/2026', kosposaddtosellingprice_checkbox: '1', kupon_id: '', totalweight: '1900', typeofpayment: '0',
  koscodkaddtosellingprice_checkbox: '0', codkprice: '0.00', trackingno: '', ...o,
});
const NOTE = 'BATAL - JANGAN PROSES. Order dibatalkan di PeningOrder (ON-4, staff Ali). Mohon HQ batalkan order ini.';

test('batalForm: copies every value from the order details and changes ONLY the two notes', () => {
  const r = batalForm(details(), '151000001', NOTE, 'BATAL - JANGAN PROSES', 'T');
  assert.ok('form' in r);
  const f = r.form;
  assert.deepEqual(Object.keys(f), capturedUpdateKeys);
  assert.deepEqual(UPDATE_KEYS, capturedUpdateKeys);
  assert.equal(f.orderid, '151000001');
  assert.equal(f.pid, '2305002');
  assert.equal(f.name, 'SITI UJIAN');
  assert.equal(f.hpno, '60123456789');
  assert.equal(f.productid1, D);
  assert.equal(f.productid2, '');
  assert.equal(f.quantity1, '1');
  assert.equal(f.quantity2, '0');
  assert.equal(f.sellingprice, '150.00');
  assert.equal(f.actualpaidtostockistprice, '91.00');
  assert.equal(f.shouldpayingprice, '91.00');
  assert.equal(f.jenispenghantaran, 'CODK');
  assert.equal(f.tarikhsubmit, '06/12/2026'); // the ORDER date, not today
  assert.equal(f.kosposaddtosellingprice_checkbox, '1');
  assert.equal(f.totalweight, '1900');
  assert.equal(f.codkprice, '0.00');
  assert.equal(f.hargakospos, '');
  assert.equal(f.hargakospos_id, '0');
  assert.equal(f.note, NOTE);
  assert.equal(f.noteawb, 'BATAL - JANGAN PROSES');
  assert.equal(f.TOKEN, 'T');
});

test('batalForm: refuses a tracked or already-cancelled order (too late / nothing to do)', () => {
  assert.ok('error' in batalForm(details({ trackingno: '632200000001' }), '151000001', NOTE, 'BATAL - JANGAN PROSES', 'T'));
  assert.ok('error' in batalForm(details({ trackingno: 'CBS' }), '151000001', NOTE, 'BATAL - JANGAN PROSES', 'T'));
});

test('batalForm: refuses another order, another agent, or details with a missing value (never guess)', () => {
  assert.ok('error' in batalForm(details({ id: '151000009' }), '151000001', NOTE, 'BATAL - JANGAN PROSES', 'T'));
  assert.ok('error' in batalForm(details({ createdby: '999' }), '151000001', NOTE, 'BATAL - JANGAN PROSES', 'T'));
  const d = details() as Record<string, unknown>;
  delete d.totalweight;
  assert.ok('error' in batalForm(d, '151000001', NOTE, 'BATAL - JANGAN PROSES', 'T'));
  assert.ok('error' in batalForm(details({ customername: '' }), '151000001', NOTE, 'BATAL - JANGAN PROSES', 'T'));
  assert.ok('error' in batalForm(details({ productid3: undefined }), '151000001', NOTE, 'BATAL - JANGAN PROSES', 'T'));
});

// ---- Owner 07/12: Reprocess button (Logistic > Pending, AJWA, no tracking) = key in a NEW Bizapp order now ----
import { reprocessStep, releaseForRekey } from './logic.ts';
test('reprocessStep: old order shipped -> stop (tracking written, no reprocess)', () => {
  assert.deepEqual(reprocessStep({ state: 'tracked', trk: '632200000001' }, false), { stop: 'tracked' });
});
test('reprocessStep: HQ already cancelled the old order -> key in the new one', () => {
  assert.deepEqual(reprocessStep({ state: 'cancelled' }, false), { go: 'key' });
});
// Owner 07/12: Reprocess is valid for three only — BATAL note written (Cancel pressed), HQ cancelled (CBS), Return.
test('reprocessStep: old order still active in Bizapp -> press Cancel first; with the BATAL note -> key in', () => {
  const m = reprocessStep({ state: 'pending' }, false);
  assert.ok('stop' in m && /tekan Cancel dulu/.test(m.stop));
  assert.deepEqual(reprocessStep({ state: 'pending' }, true), { go: 'key' });
});
test('reprocessStep: a returned order is keyed again whatever its old Bizapp order shows', () => {
  assert.deepEqual(reprocessStep({ state: 'tracked', trk: '632200000001' }, false, true), { go: 'key' });
  assert.deepEqual(reprocessStep({ state: 'missing' }, false, true), { go: 'key' });
});
test('reprocessStep: unclear old order -> stop with the reason', () => {
  assert.deepEqual(reprocessStep({ state: 'other', why: 'bukan format J&T' }, false), { stop: 'bukan format J&T' });
  const m = reprocessStep({ state: 'missing' }, false);
  assert.ok('stop' in m && /tidak dijumpai/.test(m.stop));
});
test('releaseForRekey: clears the Bizapp id + tracking, keeps the old id for the key-in (no dupe checks)', () => {
  const p = releaseForRekey({ price: 150, jenis: 'CODK', change_reported: 'x' }, '151000001', '2026-12-07T10:00:00.000Z', { biz: '151000001', at: 'A', by: 'u', note: true });
  assert.deepEqual(p, {
    bizapp_order_id: null, tracking_number: '', seos: 'REPROCESS — key in semula (ganti #151000001)',
    bizapp_keyin: { price: 150, jenis: 'CODK', change_reported: 'x', rekey_of: '151000001', rekey_at: '2026-12-07T10:00:00.000Z', cancel: { biz: '151000001', at: 'A', by: 'u', note: true } },
  });
  assert.equal(rekeyOf(p), '151000001');
  assert.equal(cancelTarget(p), '151000001');
  const q = releaseForRekey(null, '151000002', 'T', undefined);
  assert.deepEqual(q.bizapp_keyin, { rekey_of: '151000002', rekey_at: 'T' });
});

// ---- Susu Ajwa 07/12 rules for the buttons (fake phones/ids) ----
import { pendHit, oldShipped } from './logic.ts';
// Rule 6: a done-list row with trackingno "CBS" (HQ cancelled) is not a sale: never a dupe.
test('splitDupes: CBS rows never count; a re-key skips only its OLD Bizapp id', () => {
  const now = new Date('2026-12-07T04:00:00Z');
  const mine = { products: [A], mix: { susu: 4, coco: 0 } };
  const list = [
    bzo({ id: '21', productid: A, transactiondate: '06/12/2026 10:00 AM', trackingno: 'CBS' }),
    bzo({ id: '22', productid: A, transactiondate: '06/12/2026 11:00 AM', trackingno: 'cbs ' }),
    bzo({ id: '23', productid: A, transactiondate: '06/12/2026 12:00 PM' }),
  ];
  assert.deepEqual(splitDupes(list, '60123000001', mine, now).same.map((o) => o.id), ['23']);
  assert.deepEqual(splitDupes(list, '60123000001', mine, now, '23').same.map((o) => o.id), []);
  assert.deepEqual(splitDupes(list, '60123000001', mine, now, '99').same.map((o) => o.id), ['23']);
});
test('poDupes: a PeningOrder order whose Bizapp order HQ cancelled (CBS) never counts; a re-key skips its old id', () => {
  const now = new Date('2026-12-07T04:00:00Z');
  const k = (sale: string, bizId: string, extra: any = {}) => ({ phone: '60123000001', sale, at: '2026-12-06T00:00:00Z', pack: { products: [A], mix: { susu: 4, coco: 0 } }, bizId, bundle: 'B', ...extra });
  const mine = { products: [A], mix: { susu: 4, coco: 0 }, address: 'NO 1 JALAN X, 43000 KAJANG, SELANGOR' };
  assert.equal(poDupes('60123000001', [k('ON-11', '151000011', { cbs: true })], mine, now).hold, null);
  assert.equal(poDupes('60123000001', [k('ON-12', '151000012')], mine, now, '151000012').hold, null);
  assert.equal(poDupes('60123000001', [k('ON-12', '151000012')], mine, now, '151000099').hold?.sale, 'ON-12');
});
// Rule 2: the Reprocess bypass covers only the OLD #id: any other pending order for the phone still holds.
test('pendHit: pending Bizapp order for the same phone or name, except the skipped ids', () => {
  const pend = [bzo({ id: '31', hpno: '60123000001', customername: 'ALI' }), bzo({ id: '32', hpno: '0199000002', customername: 'SITI ABU' })];
  assert.equal(pendHit(pend, '123000001', 'X', new Set())?.id, '31');
  assert.equal(pendHit(pend, '123000001', 'X', new Set(['31'])), undefined);
  assert.equal(pendHit(pend, '177000007', 'SITI ABU', new Set())?.id, '32');
  assert.equal(pendHit(pend, '177000007', 'NOBODY', new Set()), undefined);
});
// The old order of a re-key got a real tracking before the new key-in: never key a second parcel.
test('oldShipped: the old Bizapp order in the done list with a real tracking (not CBS)', () => {
  const list = [bzo({ id: '41', trackingno: '632200000041' }), bzo({ id: '42', trackingno: 'CBS' }), bzo({ id: '43', trackingno: '' })];
  assert.equal(oldShipped(list, '41'), '632200000041');
  assert.equal(oldShipped(list, '42'), '');
  assert.equal(oldShipped(list, '43'), '');
  assert.equal(oldShipped(list, '44'), '');
  assert.equal(oldShipped(list, ''), '');
});

test('releaseForRekey: a returned order goes back to Pending for the key-in, the return kept in bizapp_keyin', () => {
  const p = releaseForRekey({ price: 150 }, '151000001', 'T', undefined, { trk: '632200000001', date: '2026-12-05' });
  assert.deepEqual(p, {
    bizapp_order_id: null, tracking_number: '', seos: 'REPROCESS — key in semula (ganti #151000001)',
    delivery_status: 'Pending', date_return: null,
    bizapp_keyin: { price: 150, rekey_of: '151000001', rekey_at: 'T', rekey_why: 'return', return_trk: '632200000001', return_date: '2026-12-05' },
  });
  assert.equal('delivery_status' in releaseForRekey({}, '151000002', 'T', undefined), false);
});

// A reprocess carries no note at all (owner 07/12: no NOTA for HQ, no "GANTI/DAH BAYAR" on the AWB) — it is keyed
// in like any order: NOTA empty (saveForm test above), AWB = the mix note.
import { returnReason } from './logic.ts';
test('returnReason: the RTS reason jnt-track-sync wrote in nota_staff', () => {
  assert.equal(returnReason('Nota lain | RTS 03/12: Alamat tidak lengkap'), 'Alamat tidak lengkap');
  assert.equal(returnReason('RTS 03/12: Customer refused'), 'Customer refused');
  assert.equal(returnReason(''), '');
  assert.equal(returnReason(null), '');
});

// Owner 07/12 ("update tak tracking ... mcm xde"): A5 wrote the tracking but left the Parcel Status at
// "Dah key in Bizapp #N - tunggu tracking HQ" until J&T's first scan, so a tracked order looked untracked.
import { a5Patch } from './logic.ts';
const PROBLEM = new RegExp('problem|failed|gagal|unsuccess|unable|reject|reschedul|not available|no answer|wrong address|attempt|tidak dapat|return', 'i');
test('a5Patch: writes the tracking, Shipped, the Bizapp id and a Parcel Status that says the tracking is out', () => {
  const p = a5Patch('632200000001', '151000001', '2026-12-07', '2026-12-08');
  assert.equal(p.tracking_number, '632200000001');
  assert.equal(p.delivery_status, 'Shipped');
  assert.equal(p.bizapp_order_id, '151000001');
  assert.equal(p.seos, 'J&T: Tracking dah keluar — tunggu status J&T'); // A5 cannot know if J&T picked it up yet
  assert.equal('date_processed' in p, false);
});
test('a5Patch: the Parcel Status no longer says "tunggu tracking" and never trips the problem-parcel alert', () => {
  const p = a5Patch('632200000001', '151000001', null, '2026-12-08');
  assert.equal(/tunggu tracking/i.test(p.seos), false);
  assert.equal(PROBLEM.test(p.seos), false);
  assert.equal(p.date_processed, '2026-12-08');
});

// ---- Susu Ajwa 07/12 #5 / #6 / #12: Bizapp bulk compare (fake ids / trackings) ----
import { bzCompare } from './logic.ts';
const NOW = Date.parse('2026-12-07T15:00:00Z');
const row = (o: Record<string, string>) => ({ id: '151000001', trackingno: '632200000001', createdbypenggunaid: 'USERAJWA', transactiondate: '05/12/2026 10:00 AM', laststatusjntdelivery: 'On Delivery [KOTA]', ...o });
const po = (o: Record<string, unknown>) => ({ sale: 'ON-1', nama: 'NAMA', staff: 'S1', status: 'Shipped', trk: '632200000001', bizId: '151000001', returnTrk: '', ...o });

test('bzCompare #5: HQ cancelled (CBS) or changed the AWB after we wrote the tracking -> flag, never rewrite', () => {
  const cbs = bzCompare([row({ trackingno: 'CBS' })], [po({})], [], NOW);
  assert.equal(cbs.changed.length, 1);
  assert.match(cbs.changed[0].why, /Bizapp #151000001 dibatalkan HQ \(CBS\) selepas tracking 632200000001 ditulis/);
  const other = bzCompare([row({ trackingno: '632200000099' })], [po({})], [], NOW);
  assert.match(other.changed[0].why, /Bizapp #151000001 kini tracking 632200000099, PO masih 632200000001 — semak \(tidak ditukar automatik\)/);
  assert.equal(bzCompare([row({})], [po({})], [], NOW).changed.length, 0, 'same tracking: nothing');
  assert.equal(bzCompare([row({ trackingno: 'CBS' })], [po({ status: 'Success' })], [], NOW).changed.length, 0, 'only orders still moving');
});

test('bzCompare #6: a USERAJWA parcel with no PeningOrder order is an orphan; ignore list and other agents skipped', () => {
  const rows = [row({ id: '151000002', trackingno: '632200000002' }), row({ id: '151000003', trackingno: '632200000003', createdbypenggunaid: 'OTHERAGENT' }),
    row({ id: '151000004', trackingno: '632200000004' })];
  const r = bzCompare(rows, [po({})], ['632200000004'], NOW);
  assert.deepEqual(r.orphans.map((o) => o.trk), ['632200000002']);
  assert.equal(r.orphans[0].status, 'On Delivery [KOTA]');
});

test('bzCompare #6: the old parcel of a reprocessed Return is not an orphan', () => {
  const r = bzCompare([row({ id: '151000005', trackingno: '632200000005' })], [po({ status: 'Pending', trk: '', returnTrk: '632200000005' })], [], NOW);
  assert.equal(r.orphans.length, 0);
});

test('bzCompare #12: an order cancelled/rejected in PeningOrder that HQ shipped anyway is listed with its order', () => {
  const r = bzCompare([row({ id: '151000006', trackingno: '632200000006' })], [po({ sale: 'ON-6', status: 'Cancelled', trk: '632200000006' })], [], NOW);
  assert.equal(r.orphans.length, 1);
  assert.equal(r.orphans[0].po, 'ON-6 Cancelled');
});

test('bzCompare: an orphan that reached its final J&T event more than 14 days ago drops off', () => {
  const old = row({ id: '151000007', trackingno: '632200000007', transactiondate: '10/11/2026 10:00 AM', laststatusjntdelivery: 'Returned [KUALA MUDA]' });
  assert.equal(bzCompare([old], [], [], NOW).orphans.length, 0);
  assert.equal(bzCompare([{ ...old, laststatusjntdelivery: 'On Hold [X]' }], [], [], NOW).orphans.length, 1, 'not final: stays listed');
});

// Owner 23/12 ("100% follow order PeningOrder"): our own Bizapp order whose PeningOrder order is no longer
// alive (Return / Cancelled / Rejected) is not a duplicate — a customer re-ordering after a return must be keyed.
test('splitDupes: a Bizapp order whose PeningOrder order is dead (Return) never holds', () => {
  const now = new Date('2026-12-21T10:00:00Z');
  const mine = { products: [A], mix: { susu: 4, coco: 0 } };
  const list = [
    bzo({ id: '31', productid: A, transactiondate: '17/12/2026 10:00 AM' }),
    bzo({ id: '32', productid: A, transactiondate: '18/12/2026 10:00 AM' }),
  ];
  const r = splitDupes(list, '60123000001', mine, now, '', new Set(['31']));
  assert.deepEqual(r.same.map((o) => o.id), ['32']);
  assert.deepEqual(splitDupes(list, '60123000001', mine, now, '', new Set(['31', '32'])).same, []);
});

import { deadBizIds } from './logic.ts';
test('deadBizIds: a Bizapp id is dead only when every PeningOrder order linked to it is not alive', () => {
  const rows = [
    { bizapp_order_id: '41', delivery_status: 'Return' },
    { bizapp_order_id: '42', delivery_status: 'Cancelled' },
    { bizapp_order_id: '43', delivery_status: 'Shipped' },
    { bizapp_order_id: '44', delivery_status: 'Return' },
    { bizapp_order_id: '44', delivery_status: 'Pending' },
    { bizapp_order_id: 'LOCK:x', delivery_status: 'Return' },
    { bizapp_order_id: null, delivery_status: 'Return' },
  ];
  assert.deepEqual([...deadBizIds(rows)].sort(), ['41', '42']);
  assert.deepEqual([...deadBizIds([])], []);
});

// Owner 29/12/2026: a held "possible duplicate" the customer really wants is released by the owner
// (bizapp_keyin.dupe_ok = true on the un-keyed order); the robot then keys it in.
import { dupeReleased } from './logic.ts';
test('dupeReleased: only an explicit owner release counts', () => {
  assert.equal(dupeReleased({ dupe_ok: true }), true);
  assert.equal(dupeReleased({ dupe_ok: true, dupe_ok_by: 'owner' }), true);
  assert.equal(dupeReleased({ dupe_ok: 'true' }), false);
  assert.equal(dupeReleased({ dupe_ok: false }), false);
  assert.equal(dupeReleased({ rekey_of: '123' }), false);
  assert.equal(dupeReleased({}), false);
  assert.equal(dupeReleased(null), false);
  assert.equal(dupeReleased(undefined), false);
});

// ---- Read-back after a save (Susu Ajwa 29/12): what Bizapp stored, against what the order says ----------
import { readBack } from './logic.ts';
const RB_WANT = { name: 'SITI CONTOH', hpno: '60123456789', address: 'NO 1, JALAN CONTOH 2, 43000 KAJANG, SELANGOR', products: [F, K2C], note: '2susu 6coco', price: 200, jenis: 'POS' };
const rbRow = (x: Record<string, unknown> = {}) => ({ id: '900001', customername: 'Siti Contoh', hpno: '60123456789', address: 'No 1, Jalan Contoh 2,  43000 Kajang, Selangor',
  productid: K2C, productid2: F, noteonawb: '2SUSU 6COCO', actualsellingprice: '200.00', jenispenghantaran: 'POS', ...x });

test('readBack: the same order in Bizapp is ok (case, spacing, punctuation and product order do not count)', () => {
  const r = readBack(rbRow(), RB_WANT);
  assert.equal(r.ok, true);
  assert.deepEqual(r.diff, []);
  assert.deepEqual(r.unseen, []);
  assert.deepEqual(r.stored, { products: [F, K2C].sort(), price: 200, jenis: 'POS', note: '2SUSU 6COCO' });
});

test('readBack: price, payment type, products and AWB note that differ are named with both values', () => {
  const r = readBack(rbRow({ actualsellingprice: '100.00', jenispenghantaran: 'CODK', productid2: '0', noteonawb: '' }), RB_WANT);
  assert.equal(r.ok, false);
  assert.deepEqual(r.diff.map((d) => d.field), ['produk', 'nota', 'harga', 'jenis']);
  assert.deepEqual(r.diff.find((d) => d.field === 'harga'), { field: 'harga', want: '200', got: '100' });
  assert.deepEqual(r.diff.find((d) => d.field === 'jenis'), { field: 'jenis', want: 'POS', got: 'CODK' });
});

test('readBack: a different name, phone or address is named without the customer data', () => {
  const r = readBack(rbRow({ customername: 'LAIN ORANG', hpno: '60199999999', address: 'NO 1, JALAN CONTOH 2' }), RB_WANT);
  assert.deepEqual(r.diff, [{ field: 'nama' }, { field: 'telefon' }, { field: 'alamat' }]);
});

test('readBack: a field Bizapp did not send is unseen, never a difference', () => {
  const { address: _a, noteonawb: _n, actualsellingprice: _p, ...rest } = rbRow();
  const r = readBack(rest, RB_WANT);
  assert.equal(r.ok, true);
  assert.deepEqual(r.diff, []);
  assert.deepEqual(r.unseen, ['alamat', 'nota', 'harga']);
  assert.equal(r.stored.price, null);
});

test('readBack: no AWB note wanted and none stored is ok', () => {
  assert.equal(readBack(rbRow({ noteonawb: '' }), { ...RB_WANT, note: '' }).ok, true);
});

// ---- 29/12: the bulk check reads Bizapp by 6-digit J&T prefix, a part per run (the 4-digit read now times out) ----
import { bulkPrefixes, bulkMissing, bzCarry } from './logic.ts';
const bo = (trk: string, status = 'Success', date = '2026-12-01') => ({ status, trk, date });

test('bulkPrefixes: moving orders, the last days and known orphans; newest first, then the next two prefixes', () => {
  const orders = [bo('632245000001', 'Shipped', '2026-12-28'), bo('632244000001', 'Success', '2026-12-27'), bo('632243000001', 'Success', '2026-12-26'),
    bo('632242000001', 'Success', '2026-12-25'), bo('632241000001', 'Success', '2026-12-24'), bo('632240000001', 'Success', '2026-12-23'),
    bo('632229000001', 'Shipped', '2026-12-05'), // old but still moving
    bo('632220000001', 'Success', '2026-12-02'), // old and final: not read
    bo('', 'Pending', '2026-12-29'), bo('NV123', 'Shipped', '2026-12-29')];
  const r = bulkPrefixes(orders, ['632210999999'], [], '2026-12-15');
  assert.deepEqual(r.list, ['632245', '632244', '632243', '632242', '632246', '632247', '632241', '632240', '632229', '632210']);
  assert.deepEqual(r.known.sort(), ['632220', '632229', '632240', '632241', '632242', '632243', '632244', '632245']);
});

test('bulkPrefixes: after the newest four, prefixes the last run did not read come first', () => {
  const orders = ['632245', '632244', '632243', '632242', '632241', '632240', '632239'].map((p) => bo(`${p}000001`, 'Shipped', '2026-12-28'));
  const r = bulkPrefixes(orders, [], ['632245', '632244', '632243', '632242', '632241', '632240'], '2026-12-15');
  assert.deepEqual(r.list, ['632245', '632244', '632243', '632242', '632246', '632247', '632239', '632241', '632240']);
});

test('bulkPrefixes: no J&T tracking at all -> nothing to read', () => {
  assert.deepEqual(bulkPrefixes([bo('', 'Pending')], [], [], '2026-12-15'), { list: [], known: [] });
});

test('bulkMissing: a moving order whose prefix was read but whose Bizapp order was not among the rows is looked up by id', () => {
  const orders = [po({ sale: 'ON-1', trk: '632245000001', bizId: '1' }), po({ sale: 'ON-2', trk: '632245000002', bizId: '2' }),
    po({ sale: 'ON-3', trk: '632240000003', bizId: '3' }), // its prefix was not read this run
    po({ sale: 'ON-4', trk: '632245000004', bizId: '4', status: 'Success' }), po({ sale: 'ON-5', trk: '632245000005', bizId: '' })];
  assert.deepEqual(bulkMissing(orders, ['632245'], new Set(['1']), 5), ['2']);
  assert.deepEqual(bulkMissing(orders, ['632245', '632240'], new Set<string>(), 2), ['1', '2'], 'capped');
});

test('bzCarry: findings of prefixes not read this run are kept from the last run; re-read ones are replaced', () => {
  const orders = [po({ sale: 'ON-1', trk: '632240000001', bizId: '1' }), po({ sale: 'ON-2', trk: '632245000002', bizId: '2' }),
    po({ sale: 'ON-9', trk: '632230000009', bizId: '9', status: 'Success' })];
  const prev = {
    changed: [{ sale: 'ON-1', nama: 'A', staff: 'S', trk: '632240000001', bizId: '1', why: 'lama' }, // not seen this run -> kept
      { sale: 'ON-2', nama: 'B', staff: 'S', trk: '632245000002', bizId: '2', why: 'lama' }, // seen this run and fine now -> dropped
      { sale: 'ON-9', nama: 'C', staff: 'S', trk: '632230000009', bizId: '9', why: 'lama' }], // order no longer moving -> dropped
    orphans: [{ trk: '632239000007', bizId: '7', date: '20/12/2026', status: '', po: '' }, // prefix not read -> kept
      { trk: '632245000008', bizId: '8', date: '28/12/2026', status: '', po: '' }, // prefix read, not found again -> dropped
      { trk: '632230000009', bizId: '9', date: '10/12/2026', status: '', po: '' }], // a live order carries it now -> dropped
  };
  const now = { changed: [], orphans: [{ trk: '632245000010', bizId: '10', date: '29/12/2026', status: '', po: '' }] };
  const r = bzCarry(prev, now, ['632245'], new Set(['2']), orders);
  assert.deepEqual(r.changed.map((c) => c.sale), ['ON-1']);
  assert.deepEqual(r.orphans.map((o) => o.trk), ['632245000010', '632239000007']);
  assert.equal(r.carried, 2);
});

test('bzCarry: no previous run -> this run as it is', () => {
  const now = { changed: [], orphans: [] };
  assert.deepEqual(bzCarry(null, now, [], new Set<string>(), []), { changed: [], orphans: [], carried: 0 });
});

test('bzCompare #6: a parcel whose Bizapp order belongs to a live order is not an orphan, even before its tracking is written', () => {
  // HQ gave the tracking after this run looked for it (or the run had no time): the order has the Bizapp id, no tracking yet.
  const waiting = bzCompare([row({ id: '151000009', trackingno: '632200000009' })], [po({ sale: 'ON-9', trk: '', bizId: '151000009' })], [], NOW);
  assert.deepEqual(waiting.orphans, []);
  // AWB changed: reported once as changed, not again as an orphan.
  const moved = bzCompare([row({ trackingno: '632200000099' })], [po({})], [], NOW);
  assert.equal(moved.changed.length, 1);
  assert.deepEqual(moved.orphans, []);
  // The order was cancelled in PeningOrder but HQ shipped it: still listed, with the order named.
  const dead = bzCompare([row({ id: '151000009', trackingno: '632200000009' })], [po({ sale: 'ON-9', trk: '', bizId: '151000009', status: 'Cancelled' })], [], NOW);
  assert.equal(dead.orphans.length, 1);
  assert.equal(dead.orphans[0].po, 'ON-9 Cancelled');
});
