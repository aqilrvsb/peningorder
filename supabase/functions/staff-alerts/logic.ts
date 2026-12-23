// Per-marketer problem alerts for AJWA + AL KAUSSAR (Susu Ajwa rules, 2026-12-06):
// customer issues -> the order's own marketer; sender/HQ issues, GANTI, Bizapp pending -> owner only.
// Marketers never see other marketers' orders, Bizapp ids/agents, HQ notes or finance.
import { ajwaSeos } from '../ajwa-keyin/report.ts';

export type Item = {
  key: string; staff: string; src: 'AJWA' | 'AL KAUSSAR';
  sale: string; nama: string; phone: string; trk: string; cod: number;
  problem: string; action: string; red: boolean;
  address?: string; remind?: boolean; reminder?: boolean; pospada?: boolean;
};
type Row = Record<string, any>;

const RISK = 'Risiko return — call HARI INI. ';
const DUPE_TAIL = 'Sahkan order kedua betul atau padam salah satu, kemudian beritahu owner.';
const ddmm = (ymd: string) => `${String(ymd).slice(8, 10)}/${String(ymd).slice(5, 7)}`;
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const str = (v: unknown) => String(v ?? '').trim();
const codOf = (r: Row) => (str(r.type_payment).toUpperCase() === 'CASH' ? 0 : Number(r.total_sale) || 0);
const base = (r: Row, src: Item['src']) => ({
  staff: str(r.marketer_id_staff), src, sale: str(r.id_sale), nama: str(r.name_customer),
  phone: str(r.phone_customer), trk: str(r.tracking_number), cod: codOf(r),
});
const addressOf = (r?: Row) => {
  if (!r) return '';
  const a = str(r.address_customer).replace(/\s+/g, ' '), pc = str(r.postcode_customer);
  return pc && !a.includes(pc) ? `${a} (poskod ${pc})` : a;
};
const dpOf = (s: string) => (/ - (DP .+?)\s*$/.exec(s) || [])[1] || '';

// One action line per customer reason (Susu Ajwa wording). nextTry 0 = no attempt number.
export function reasonAction(reason: string, nextTry: number, dp = ''): { action: string; address: boolean } {
  const r = str(reason), n = nextTry ? ` (cubaan ke-${nextTry})` : '';
  if (/alamat|address/i.test(r)) return { action: 'Dapatkan alamat penuh dari pelanggan, update dalam PeningOrder & beritahu owner.', address: true };
  if (/ambil|collect|kaunter|counter/i.test(r)) return { action: `Beritahu pelanggan ambil di ${dp || 'DP J&T'} secepat mungkin sebelum parcel return.`, address: false };
  if (/enggan|refus|tolak|reject|tidak mahu|tak mahu|batal|cancel/i.test(r)) return { action: 'Call pelanggan, sahkan masih nak. Kalau batal, beritahu owner.', address: false };
  if (/hubungi|dihubung|unreachable|no answer|tidak menjawab|tiada jawapan|tidak angkat|tak angkat/i.test(r)) return { action: 'Call/WhatsApp pelanggan, minta angkat call J&T atau beri no. lain.', address: false };
  if (/tiada di rumah|tidak ada di rumah|tiada orang|not at home|tutup|closed|premis/i.test(r)) return { action: 'Call pelanggan, minta ada orang terima / tukar masa.', address: false };
  if (/masa (yang )?lain|another time|reschedul|tukar (masa|tarikh)|hari lain|tarikh lain/i.test(r)) return { action: `Call pelanggan, sahkan masa sesuai. J&T akan cuba hantar semula${n}.`, address: false };
  return { action: `Call pelanggan, sahkan masih nak terima & minta J&T hantar semula${n}.`, address: false };
}

// J&T On Hold: only customer-side reasons go to the marketer; sender/HQ/hub/unknown stay with the owner.
const customerSide = (reason: string) =>
  !/pengirim|sender|shipper|pickup|pick up|hub|transit|delay|lewat/i.test(reason) &&
  /alamat|address|penerima|receiver|consignee|hubungi|unreachable|ambil|collect|kaunter|counter|tiada di rumah|not at home|enggan|refus/i.test(reason);

const failItem = (b: ReturnType<typeof base>, key: string, n: number, reason: string, today: boolean, dp: string, r?: Row): Item => {
  const ra = reasonAction(reason, n + 1, dp);
  const red = n >= 2;
  return {
    ...b, key, red, remind: red,
    problem: `Gagal hantar ${n}x — ${reason || 'tiada sebab dari J&T'}${today ? ' (J&T cuba hantar semula hari ini)' : ''}`,
    action: (red ? RISK : '') + ra.action,
    ...(ra.address ? { address: addressOf(r) } : {}),
  };
};
const returnItem = (b: ReturnType<typeof base>, key: string, reason: string): Item => ({
  ...b, key, red: false,
  problem: `Parcel RETURN${reason ? ` — ${reason}` : ''}`,
  action: `Parcel RETURN${reason ? ` (${reason})` : ''}. Call pelanggan: tanya sebab; kalau masih nak, buat order baru.`,
});

// AJWA delivery state written by jnt-track-sync (Shipped seos; Return = first return event, reason in nota "RTS dd/mm: …").
export function ajwaItems(rows: Row[], todayYmd: string): Item[] {
  const out: Item[] = [];
  const since = addDays(todayYmd, -3);
  for (const r of rows) {
    const b = base(r, 'AJWA');
    if (r.delivery_status === 'Return') {
      if (str(r.date_return) < since) continue;
      const why = ((/RTS \d\d\/\d\d: ([^|]*)$/.exec(str(r.nota_staff)) || [])[1] || '').trim();
      out.push(returnItem(b, `A|${b.sale}|return`, why));
      continue;
    }
    if (r.delivery_status !== 'Shipped' || !b.trk) continue;
    const seos = str(r.seos), s = ajwaSeos(seos);
    if (s.kind === 'call') { out.push(failItem(b, `A|${b.sale}|fail|${s.fails}`, s.fails, s.text, s.today, dpOf(seos), r)); continue; }
    if (s.kind === 'hq' && /^Problem - /.test(s.text)) {
      const reason = s.text.replace(/^Problem - /, '').replace(/^(On Hold|Return Confirm|Returned|Return)\s*-\s*/i, '').replace(/ \(\d\d\/\d\d.*$/, '').trim();
      if (!customerSide(reason)) continue;
      const ra = reasonAction(reason, 0, dpOf(seos));
      out.push({ ...b, key: `A|${b.sale}|problem|${reason.toUpperCase()}`, red: false, problem: `J&T On Hold — ${reason}`, action: ra.action, ...(ra.address ? { address: addressOf(r) } : {}) });
    }
  }
  return out;
}

// AL KAUSSAR: current "Gagal hantar" rows (latest live log) + rows that turned Return (recent live logs).
export function kaussarItems(fails: Row[], returns: Row[]): Item[] {
  const b = (x: Row) => ({ staff: str(x.staff), src: 'AL KAUSSAR' as const, sale: str(x.sale), nama: str(x.nama), phone: str(x.phone), trk: str(x.trk), cod: Number(x.cod) || 0 });
  const out: Item[] = [];
  for (const f of fails) {
    const J = str(f.J);
    const m = /Gagal hantar (\d+)x(?:: (.*?))? \(([^)]*)\)(?: - (.+))?$/.exec(J);
    if (!m) continue;
    const n = Number(m[1]);
    out.push(failItem(b(f), `K|${str(f.sale)}|fail|${n}`, n, str(m[2]), /^Sedang dihantar hari ini/.test(J), str(m[4])));
  }
  for (const r of returns) out.push(returnItem(b(r), `K|${str(r.sale)}|return`, ((/^Return \d\d\/\d\d: (.*)$/.exec(str(r.J)) || [])[1] || '').trim()));
  return out;
}

// Number to WhatsApp a marketer: their own Profile "No. WhatsApp" (they can change it) wins; the owner-given
// platform_secrets number is the fallback. Malaysian mobiles only: 01x… / 1x… / +60 → 60…; anything else = no number.
const msisdn = (v: unknown) => {
  let d = String(v ?? '').replace(/\D/g, '');
  if (d.startsWith('0')) d = '6' + d;
  else if (d.startsWith('1')) d = '60' + d;
  return /^601\d{8,9}$/.test(d) ? d : '';
};
export const staffPhone = (profileNumber: unknown, fallback: unknown) => msisdn(profileNumber) || msisdn(fallback);

// Susu Ajwa guard: alerts carry customer data, so the owner is told whenever a marketer's alert number changes.
// prev = numbers used by the last live run (undefined on the first run = baseline only, nothing to report).
export function phoneChanges(prev: Record<string, string> | undefined, now: Record<string, string>) {
  if (!prev) return [];
  return Object.keys(now).filter((s) => s in prev && prev[s] !== now[s]).map((s) => ({ staff: s, from: prev[s], to: now[s] }));
}
export const ownerPhoneMessage = (changes: { staff: string; from: string; to: string }[], names: Map<string, string>) =>
  ['ℹ️ *No. WhatsApp alert marketer ditukar*', '',
    ...changes.map((c) => `• ${names.get(c.staff) || c.staff}: ${c.from || '(tiada)'} → ${c.to || '(tiada nombor sah)'}`),
    '', 'Alert order bermasalah kini dihantar ke nombor baru.'].join('\n');

// AJWA orders the robot held (latest live ajwa-keyin log). Marketer gets data fixes + dupes + Self Pickup FYI; the rest is owner-only.
const DATA: [RegExp, string, string][] = [
  [/^No telefon tidak sah/, 'phone', 'no telefon pelanggan'],
  [/^Alamat tiada poskod sah/, 'postcode', 'alamat & poskod'],
  [/^Nama pelanggan kosong/, 'name', 'nama pelanggan'],
  [/^Harga luar jadual/, 'price', 'harga / bundle (4 kotak RM100, 6 kotak RM150, 8 kotak RM200)'],
  [/^Bundle tidak dikenali/, 'bundle', 'bundle'],
  [/^Mix luar jadual/, 'mix', 'bundle (mix susu/coco)'],
];
const SELF_PICKUP = 'Kurier dipilih Self Pickup — kalau silap, tukar kurier dalam PeningOrder (robot key pada run seterusnya). Kalau betul pelanggan ambil sendiri, maklumkan owner.';
const PO_DUPE = /^No telefon sama dengan (\S+?)(?: #\d+)? \((.*)\) dalam 7 hari/;
const BZ_DUPE = /^Dupe \(pek sama\): (\S+) (\d\d)\/(\d\d)\/\d{4}\S* (.*?) #\d+$/;

export const dupeOthers = (held: Row[]) => held.map((h) => (PO_DUPE.exec(str(h.why)) || [])[1]).filter(Boolean) as string[];

export function heldItems(held: Row[], orders: Map<string, Row>, others: Map<string, Row>): Item[] {
  const out: Item[] = [];
  for (const h of held) {
    const why = str(h.why), r = orders.get(str(h.sale));
    const b = r ? base(r, 'AJWA') : { staff: str(h.staff), src: 'AJWA' as const, sale: str(h.sale), nama: str(h.nama), phone: '', trk: '', cod: 0 };
    b.staff = str(h.staff) || b.staff;
    const d = DATA.find(([re]) => re.test(why));
    if (d) {
      out.push({
        ...b, key: `A|${b.sale}|held|${d[1]}`, red: false, problem: 'Order belum di-key in (robot tahan)',
        action: `Order BELUM di-key: ${why.replace(/ — semak$/, '')}. Betulkan ${d[2]} dalam PeningOrder — robot key pada run seterusnya.`,
        ...(d[1] === 'postcode' ? { address: addressOf(r) } : {}),
      });
      continue;
    }
    if (/^Self Pickup/.test(why)) { // Susu Ajwa: often a wrong courier pick — marketer FYI; owner still decides fulfilment
      out.push({ ...b, key: `A|${b.sale}|held|selfpickup`, red: false, problem: 'Order belum di-key in (robot tahan)', action: SELF_PICKUP });
      continue;
    }
    const p = PO_DUPE.exec(why);
    if (p) {
      const o = others.get(p[1]);
      const when = o ? ddmm(str(o.date_order) || new Date(Date.parse(str(o.created_at)) + 8 * 36e5).toISOString()) : '';
      out.push({ ...b, key: `A|${b.sale}|held|dupe|${p[1]}`, red: false, problem: 'Order belum di-key in — mungkin order berganda',
        action: `No. telefon sama dengan ${p[1]} (${[when, p[2]].filter(Boolean).join(', ')}). ${DUPE_TAIL}` });
      continue;
    }
    const z = BZ_DUPE.exec(why);
    if (z) {
      const pek = z[4].replace(/\(P\.RAMADAN\)/gi, ' ').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
      const when = `${z[2]}/${z[3]}, ${pek}`;
      // Owner 23/12: our marketer cannot delete another agent's Bizapp order -> ask the customer first.
      const action = z[1] === 'USERAJWA' ? `No. telefon sama dengan order AJWA lain (${when}). ${DUPE_TAIL}`
        : `Pelanggan ini dah beli pek sama melalui agen lain (${when}). Tanya pelanggan sama ada dia betul nak order kedua: kalau ya, beritahu owner; kalau tidak, padam order ini dalam PeningOrder.`;
      out.push({ ...b, key: `A|${b.sale}|held|dupe|bz${z[2]}${z[3]}`, red: false, problem: 'Order belum di-key in — mungkin order berganda', action });
    }
  }
  return out;
}

// Bundle/price edited after the Bizapp save (ajwa-keyin `changed`).
export function changedItems(changed: Row[], orders: Map<string, Row>): Item[] {
  return changed.map((c) => {
    const r = orders.get(str(c.sale));
    const b = r ? base(r, 'AJWA') : { staff: str(c.staff), src: 'AJWA' as const, sale: str(c.sale), nama: str(c.nama), phone: '', trk: '', cod: 0 };
    return { ...b, key: `A|${b.sale}|changed|${str(c.now)}`, red: false, problem: 'Pek ditukar selepas key-in',
      action: `Pek ditukar selepas key-in (${str(c.was)} → ${str(c.now)}). Bizapp masih pek lama — maklumkan owner.` };
  });
}

// Pospada bookings whose date has passed (still Pending, no tracking).
export function pospadaItems(rows: (Row & { src: Item['src'] })[], todayYmd: string): Item[] {
  return rows.filter((r) => r.delivery_status === 'Pending' && !str(r.tracking_number) && str(r.pospada_date) && str(r.pospada_date).slice(0, 10) < todayYmd)
    .map((r) => {
      const d = str(r.pospada_date).slice(0, 10);
      return { ...base(r, r.src), key: `${r.src === 'AJWA' ? 'A' : 'K'}|${str(r.id_sale)}|pospada|${d}`, red: false, pospada: true,
        problem: `Pospada ${ddmm(d)} dah lepas`, action: `Tarikh pospada ${ddmm(d)} dah lepas — tekan Process atau tukar tarikh.` };
    });
}

// New events only (sent = key -> MYT day first sent), for staff with a number; 2x+ failures get one
// morning reminder a day after the day they were first sent. Red first.
export function pickNew(items: Item[], phones: Record<string, string>, sent: Map<string, string>, todayYmd: string, morning: boolean): Map<string, Item[]> {
  const per = new Map<string, Item[]>(), seen = new Set<string>();
  for (const x of items) {
    if (!str(phones[x.staff]) || seen.has(x.key)) continue;
    seen.add(x.key);
    let pick: Item | null = null;
    if (!sent.has(x.key)) pick = x;
    else if (x.remind && morning && sent.get(x.key)! < todayYmd && !sent.has(`${x.key}|remind|${todayYmd}`)) pick = { ...x, key: `${x.key}|remind|${todayYmd}`, reminder: true };
    if (!pick) continue;
    if (!per.has(x.staff)) per.set(x.staff, []);
    per.get(x.staff)!.push(pick);
  }
  for (const l of per.values()) l.sort((a, b) => Number(b.red) - Number(a.red));
  return per;
}

// Owner format (2026-12-06): AJWA and AL KAUSSAR are SEPARATE messages (AJWA first). Each: counts first, then a
// section for the product's problem orders and one for its overdue pospada, orders numbered.
export function staffMessages(name: string, items: Item[], when: string): { product: Item['src']; items: Item[]; msg: string }[] {
  return (['AJWA', 'AL KAUSSAR'] as const)
    .map((product) => ({ product, items: items.filter((x) => x.src === product) }))
    .filter((m) => m.items.length)
    .map((m) => ({ ...m, msg: productMessage(name, m.product, m.items, when) }));
}

function productMessage(name: string, product: Item['src'], items: Item[], when: string): string {
  const groups = ([
    [`Order ${product}`, product, items.filter((x) => !x.pospada)],
    ['Order Pospada Dah Lepas', 'POSPADA DAH LEPAS', items.filter((x) => x.pospada)],
  ] as [string, string, Item[]][]).filter(([, , g]) => g.length);
  const L = [`⚠️ *Order bermasalah ${product} — ${name}* (${when})`, '', ...groups.map(([label, , g]) => `${g.length} ${label}`)];
  for (const [, head, g] of groups) {
    L.push('', `━━━ *${head}* ━━━`);
    g.forEach((x, i) => {
      L.push('', `${i + 1}. ${x.red ? '🔴 ' : ''}${x.sale} ${x.nama}`);
      L.push(`${x.trk ? `Tracking ${x.trk} · ` : ''}${x.cod > 0 ? `COD RM${x.cod.toFixed(0)}` : 'Sudah bayar'}`);
      if (x.phone) L.push(`Tel: ${x.phone}`);
      if (!x.pospada) L.push(`${x.reminder ? '🔔 Peringatan: ' : ''}${x.problem}`); // pospada: the 👉 line already says it
      if (x.address) L.push(`Alamat sekarang: ${x.address}`);
      L.push(`👉 ${x.action}`);
    });
  }
  return L.join('\n');
}
