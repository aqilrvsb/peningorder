// Report helpers for AJWA + AL KAUSSAR (Susu Ajwa report cadence, runbook Part C).
// Every 5-h run sends news only (index.ts); one full daily report after the 23:00 run (buildDaily).

export type Who = { sale: string; nama: string; staff: string };
export type Seos = { kind: 'call' | 'hq' | 'transit' | 'none'; fails: number; today: boolean; text: string };

// AJWA status as written by jnt-track-sync into seos.
export function ajwaSeos(seosIn: string): Seos {
  const s = String(seosIn || '').trim();
  const f = /Failed delivery attempt (\d+)x: (.*?)(?: \(\d\d\/\d\d.*)?$/.exec(s);
  if (/^J&T: (Failed delivery attempt|On Delivery hari ini)/.test(s) && f) {
    return { kind: 'call', fails: Number(f[1]), today: /^J&T: On Delivery hari ini/.test(s), text: f[2].trim() };
  }
  if (/^J&T: (Menunggu pickup|Problem -)/.test(s)) return { kind: 'hq', fails: 0, today: false, text: s.replace(/^J&T: /, '') };
  if (/^J&T: /.test(s)) return { kind: 'transit', fails: 0, today: false, text: s.replace(/^J&T: /, '') };
  return { kind: 'none', fails: 0, today: false, text: s };
}

// A hold/flag is news only if the previous run did not report the same thing.
export function fresh<T extends { sale: string; why: string }>(prev: { sale: string; why: string }[] | undefined, cur: T[]): T[] {
  const seen = new Set((prev || []).map((x) => `${x.sale}|${x.why}`));
  return cur.filter((x) => !seen.has(`${x.sale}|${x.why}`));
}

// KAUSSAR remits grouped by remit time (one ParcelDaily batch = one bank credit).
export function remitBatches(remits: { at: string; jualan: number }[]): { at: string; n: number; total: number }[] {
  const m = new Map<string, { at: string; n: number; total: number }>();
  for (const r of remits) {
    const b = m.get(r.at) || { at: r.at, n: 0, total: 0 };
    b.n++; b.total += Number(r.jualan) || 0;
    m.set(r.at, b);
  }
  const key = (at: string) => at.replace(/^(\d\d)\/(\d\d)\/(\d{4})/, '$3$2$1');
  return [...m.values()].sort((a, b) => (key(a.at) < key(b.at) ? -1 : 1));
}

export type DailyData = {
  title: string; since: string; names: Record<string, string>;
  holds: (Who & { why: string })[]; locked: (Who & { why: string })[]; changed: (Who & { why: string })[];
  call: (Who & { phone: string; trk: string; cod: number; text: string; fails: number; today: boolean })[];
  keyed: (Who & { bizId: string; mix: string; combo: string; note: string; jenis: string; price: number; trk: string })[];
  tracking: (Who & { trk: string; bizId: string })[];
  success: (Who & { trk: string })[];
  returns: (Who & { trk: string; why: string; cash?: boolean })[];
  returnDelivered?: (Who & { trk: string })[]; // Return, but J&T later showed Delivered (jnt-track-sync jnt_final)
  // Latest run's Bizapp bulk compare (logic.ts bzCompare): AWB changed / CBS after tracking, orphan parcels.
  bzChanged?: (Who & { trk: string; bizId: string; why: string })[];
  orphans?: { trk: string; bizId: string; date: string; status: string; po: string }[];
  transit: (Who & { trk: string; bizId: string })[];
  hq: (Who & { trk: string; bizId: string; why: string })[];
  pospada: { sale: string; nama: string; date: string; overdue: boolean; isNew: boolean }[];
  k: null | {
    at: string; call: (Who & { phone: string; trk: string; cod: number; J: string })[];
    remits: { at: string; n: number; total: number }[]; delivered: number; newRows: number; transit: number;
    tunggu: { n: number; rm: number };
    box: null | { ok: boolean; total: number; collection: number; returned: number; remaining: number; customers: number };
    orphans?: string[]; // sheet rows whose tracking has no live (non-cancelled) order
  };
  errors?: RunErr[]; // automation errors since the last daily (no longer WhatsApped per run)
  openErrors?: RunErr[]; // only those the latest AJWA / KAUSSAR run still had (a retry may have fixed the rest)
  // jnt-track-sync (Susu Ajwa 07/12): Shipped AJWA parcels tracking.my has not read for > 12 h, and its cooldown.
  jntStale?: (Who & { trk: string; last: string })[];
  jntCooldown?: string;
};

export type RunErr = { job: string; at: string; msg: string };

// A Shipped J&T parcel tracking.my could not read: last good read > 12 h ago, or tried but never read.
export function jntStale(r: { tracking_number?: string | null; jnt_ok_at?: string | null; jnt_try_at?: string | null }, nowMs: number): boolean {
  if (!/^63\d{10}$/.test(String(r.tracking_number || '').trim())) return false;
  return r.jnt_ok_at ? nowMs - Date.parse(r.jnt_ok_at) > 12 * 36e5 : !!r.jnt_try_at;
}

// Susu Ajwa 07/12 #4 (owner report only): a Shipped J&T parcel tracking.my read fine but that does not move.
// No event at all 3+ days after key-in = HQ has not handed it to J&T; no new event for > 5 days = maybe lost.
export function stuckWhy(r: { tracking_number?: string | null; jnt_ok_at?: string | null; jnt_last_ev_at?: string | null; date_processed?: string | null },
  nowMs: number, today: string): string | null {
  if (!/^63\d{10}$/.test(String(r.tracking_number || '').trim()) || !r.jnt_ok_at) return null;
  const dm = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;
  if (!r.jnt_last_ev_at) {
    const dp = String(r.date_processed || '').slice(0, 10);
    const days = dp ? (Date.parse(today) - Date.parse(dp)) / 864e5 : 0;
    return days >= 3 ? `tiada event J&T sejak key-in ${dm(dp)} — HQ belum serah ke J&T` : null;
  }
  if (nowMs - Date.parse(r.jnt_last_ev_at) <= 5 * 864e5) return null;
  const last = new Date(Date.parse(r.jnt_last_ev_at) + 8 * 36e5).toISOString().slice(0, 10);
  return `tiada event J&T baru sejak ${dm(last)} (>5 hari) — mungkin hilang, tuntut J&T`;
}

// Owner 2026-12-06: per-run error alerts are not sent any more, so the daily report lists them.
// Same job + same error is one line with a count and the last time it happened.
export function errorLines(errs: RunErr[]): string[] {
  const m = new Map<string, { job: string; msg: string; n: number; last: string }>();
  for (const e of errs) {
    const k = `${e.job}|${e.msg}`;
    const g = m.get(k) || { job: e.job, msg: e.msg, n: 0, last: e.at };
    g.n++;
    g.last = e.at;
    m.set(k, g);
  }
  const cut = (s: string) => (s.length > 150 ? `${s.slice(0, 150)}…` : s);
  return [...m.values()].slice(0, 10)
    .map((g) => `• ${g.job}${g.last ? ` ${g.last}` : ''} — ${cut(g.msg)}${g.n > 1 ? ` (${g.n}x)` : ''}`);
}

const rm = (n: number) => `RM${Number(n || 0).toFixed(2)}`;
const rm0 = (n: number) => `RM${Number(n || 0).toFixed(0)}`;
const dm = (ymd: string) => `${String(ymd).slice(8, 10)}/${String(ymd).slice(5, 7)}`;

export function buildDaily(d: DailyData): string {
  const who = (x: Who) => `${x.sale} ${x.nama} (${d.names[x.staff] || x.staff || '-'})`;
  // Susu Ajwa: every AJWA customer named gets id_sale + name + tracking, or the Bizapp # if not tracked yet.
  const where = (x: { trk?: string; bizId?: string }) => (x.trk ? x.trk : x.bizId ? `#${x.bizId} — tunggu tracking HQ` : '-');
  const pay = (cod: number) => (cod > 0 ? `COD ${rm0(cod)}` : 'POS');
  const L: string[] = [`📋 *Laporan harian AJWA + AL KAUSSAR* ${d.title}`, `(sejak ${d.since})`];

  const errs = errorLines(d.errors || []);
  if (errs.length) L.push('', `❗ *Ralat automation* (${errs.length})`, ...errs);

  const stale = d.jntStale || [];
  if (stale.length || d.jntCooldown) {
    L.push('', `⏳ *J&T (tracking.my) tak dapat disemak >12 jam* (${stale.length})`);
    for (const x of stale) L.push(`• ${who(x)} — ${x.trk} — ${x.last ? `terakhir berjaya ${x.last}` : 'belum pernah berjaya'}`);
    if (d.jntCooldown) L.push(`tracking.my menolak permintaan — cuba semula selepas ${d.jntCooldown}`);
  }

  const need = [...d.changed, ...d.locked, ...d.holds].map((x) => `• ${who(x)} — ${x.why}`);
  // Susu Ajwa 07/12 #7: a CASH customer already paid — send again or refund (owner, not just a call list).
  for (const x of d.returns.filter((r) => r.cash)) need.push(`• ${who(x)} — CASH Return ${x.trk} — pelanggan dah bayar: hantar semula (Reprocess di Logistic → Return) atau refund`);
  // Susu Ajwa 07/12 #1: never changed automatically; listed every day until someone decides.
  for (const x of d.bzChanged || []) need.push(`• ${who(x)} — ${x.why}`);
  for (const x of d.returnDelivered || []) need.push(`• ${who(x)} — Return tapi J&T tunjuk Delivered (${x.trk}) — semak dengan pelanggan; jika diterima, tekan Successful Delivery di Logistic → Return`);
  if (need.length) L.push('', '⚠️ *Perlu tindakan*', ...need);

  L.push('', '━━ *AJWA* ━━');
  const call = [...d.call].sort((a, b) => b.fails - a.fails);
  L.push('', `📞 *Perlu call* (${call.length})`);
  if (!call.length) L.push('• Tiada');
  for (const c of call) {
    L.push(`${c.fails >= 2 ? '🔴' : '•'} ${who(c)} ${c.phone} — ${c.trk} — ${pay(c.cod)} — Gagal ${c.fails}x: ${c.text}` +
      ` — Tindakan: ${c.today ? 'J&T cuba lagi hari ini, call pelanggan' : 'call pelanggan, minta J&T hantar semula'}`);
  }
  if (d.keyed.length) {
    L.push('', `🆕 *Dah key in Bizapp* (${d.keyed.length})`);
    for (const k of d.keyed) L.push(`• ${who(k)} #${k.bizId} — ${k.mix} → ${k.combo}${k.note ? ` + nota "${k.note}"` : ''} — ${k.jenis} ${rm0(k.price)}`);
  }
  if (d.tracking.length) L.push('', `🚚 *Tracking HQ ditulis* (${d.tracking.length})`, ...d.tracking.map((x) => `• ${who(x)} #${x.bizId} → ${x.trk}`));
  if (d.success.length) L.push('', `✅ *Berjaya sampai* (${d.success.length})`, ...d.success.map((x) => `• ${who(x)} ${x.trk}`));
  if (d.returns.length) L.push('', `↩️ *Return* (${d.returns.length})`, ...d.returns.map((x) => `• ${who(x)} ${x.trk} — ${x.why}`));
  if (d.transit.length) L.push('', `🛻 *Dalam perjalanan* (${d.transit.length})`, ...d.transit.map((x) => `• ${who(x)} ${where(x)}`));
  if (d.hq.length) L.push('', `🏭 *Isu HQ / J&T* (${d.hq.length})`, ...d.hq.map((x) => `• ${who(x)} ${where(x)} — ${x.why}`));
  const orph = d.orphans || [];
  if (orph.length) {
    L.push('', `❔ *Parcel USERAJWA tiada order hidup dalam PeningOrder* (${orph.length})`);
    for (const o of orph) L.push(`• ${o.trk} #${o.bizId} (${o.date}) — ${o.status || 'status Bizapp belum ada'} — ${o.po ? `order ${o.po}` : 'tiada order'}`);
  }
  if (d.pospada.length) {
    L.push('', `📅 *Pospada* (${d.pospada.length})`);
    for (const p of d.pospada) L.push(`• ${p.sale} ${p.nama} — ${dm(p.date)} — ${p.overdue ? 'LEWAT, tekan Process' : p.isNew ? 'baru' : 'sampai tarikh hari ini, tekan Process'}`);
  }

  L.push('', '━━ *AL KAUSSAR* ━━');
  const k = d.k;
  if (!k) {
    L.push('• tiada run sheet sejak laporan lepas — semak kaussar-sheet-sync');
  } else {
    L.push(`(sheet dikemas kini ${k.at})`);
    L.push('', `📞 *Perlu call* (${k.call.length})`);
    if (!k.call.length) L.push('• Tiada');
    for (const c of k.call) L.push(`• ${who(c)} ${c.phone} — ${c.trk} — ${pay(c.cod)} — ${c.J}`);
    if (k.remits.length) L.push('', '💰 *COD diremit*', ...k.remits.map((b) => `• ${b.at} — ${b.n} order — ${rm(b.total)}`));
    L.push('', `✅ Sampai: ${k.delivered} · 🛻 Dalam perjalanan: ${k.transit} · ➕ Baris baru: ${k.newRows}`);
    L.push(`⏳ Tunggu remit: ${k.tunggu.n} order, ${rm(k.tunggu.rm)}`);
    if (k.box) {
      L.push(`📦 Kotak: Jualan ${rm(k.box.total)} | Collection ${rm(k.box.collection)} | Return ${rm(k.box.returned)} | Remaining ${rm(k.box.remaining)} | Customer ${k.box.customers}` +
        (k.box.ok ? ' ✅' : ' ⚠️ tak sama dengan baris'));
    }
    if (k.orphans?.length) L.push('', `❔ *Dalam sheet tapi tiada / dibatalkan dalam PeningOrder* (${k.orphans.length}): ${k.orphans.slice(0, 10).join(', ')} — jika belum pickup (B kosong), padam baris sendiri`);
    L.push('🔒 Kolum Finance tidak disentuh.');
  }
  return L.join('\n');
}

// ---- Owner's WhatsApp per run (2026-12-06, owner via Susu Ajwa) ------------------------------------
// The owner gets the AJWA orders keyed into Bizapp; problem parcels go to the marketers (staff-alerts)
// and the 23:20 daily report.
const rmP = (n: number) => { const v = Number(n) || 0; return `RM${Number.isInteger(v) ? v : v.toFixed(2)}`; };
const staffOf = (names: Record<string, string>, staff: string) => names[staff] || staff || '-';

export function keyedMessage(keyed: (Who & { combo: string; price: number; jenis: string; bizId: string; rekeyOf?: string; check?: string })[], names: Record<string, string>): string | null {
  if (!keyed.length) return null;
  return [`✅ AJWA siap key-in Bizapp (${keyed.length} order)`,
    ...keyed.map((k) => `${k.sale} ${k.nama} (${staffOf(names, k.staff)}) — ${k.combo} — ${rmP(k.price)} ${k.jenis} — #${k.bizId}` +
      (k.rekeyOf ? ` — key in semula (ganti #${k.rekeyOf})` : '') + (k.check ? ` — ⚠️ semak Bizapp: ${k.check}` : ''))].join('\n');
}

// Owner 29/12: a run that could not work at all (Bizapp login refused, a list Bizapp would not give) is WhatsApped
// at once — from 26/12 to 29/12 no order was keyed and the only sign was "Ralat automation" in the daily summary.
export function runFailAlert(o: { at: string; stage: string; why: string; waiting: number | null; streak: number }): string {
  const L = [`🚨 *Robot AJWA gagal* ${o.at}`,
    o.stage === 'login' ? `Tak boleh login Bizapp: ${o.why}` : `Run terhenti (${o.stage}): ${o.why}`,
    o.waiting === null ? 'Tiada order di-key in pada run ini.' : o.waiting > 0 ? `Tiada order di-key in pada run ini — ${o.waiting} order menunggu key-in.` : 'Tiada order menunggu key-in buat masa ini.'];
  if (o.streak > 1) L.push(`Sudah gagal ${o.streak} run berturut-turut.`);
  L.push('Run seterusnya cuba semula sendiri. Kalau mesej ini berulang, Bizapp perlu disemak.');
  return L.join('\n');
}

// Owner-only decisions (mix/price changed after key-in, unclear saves, holds incl. GANTI, flags) and errors.
type Why = Who & { why: string };
export function ajwaAlert(o: { at: string; dry: boolean; changed: (Who & { bizId: string; was: string; now: string })[]; locked: Why[]; held: Why[]; flags: Why[]; errors: string[] },
  names: Record<string, string>): string | null {
  const who = (x: Who) => `${x.sale} ${x.nama} (${staffOf(names, x.staff)})`;
  const need = [...o.changed.map((x) => `• ${who(x)} — mix/harga berubah selepas key-in #${x.bizId}: ${x.was} → ${x.now}`),
    ...[...o.locked, ...o.held, ...o.flags].map((x) => `• ${who(x)} — ${x.why}`)];
  if (!need.length && !o.errors.length) return null;
  const L = [`🤖 *AJWA auto key-in* ${o.at}${o.dry ? '\n🧪 *UJIAN — tiada order disimpan ke Bizapp*' : ''}`];
  if (need.length) L.push('', '⚠️ *Perlu keputusan / semak*', ...need);
  if (o.errors.length) L.push('', '❗ *Ralat*', ...o.errors.slice(0, 8).map((e) => `• ${e}`));
  return L.join('\n');
}

// ---- Owner 07/12: the daily WhatsApp is ONLY this summary of today (MYT), per brand ----------------
// The full report (buildDaily) is still built and kept in ops_automation_log, but not sent.
export type DayRow = { date_order: string | null; total_sale: number | string | null; delivery_status: string | null;
  pospada_date?: string | null; status_changed_at?: string | null; problem_at?: string | null };
export type BrandDay = { sales: number; orders: number; keyIn: number; success: number; problem: number; ret: number };

// Sales follow the Dashboard: total_sale of orders dated today, no open Pospada booking, no Rejected.
// Success / Return = status changed today (status_changed_at, trigger). Problem = flagged today
// (problem_at, trigger on seos) and still Shipped, so a solved or returned parcel is not counted twice.
export function brandDay(rows: DayRow[], today: string, startMs: number): Omit<BrandDay, 'keyIn'> {
  const since = (iso?: string | null) => !!iso && Date.parse(iso) >= startMs;
  const d = { sales: 0, orders: 0, success: 0, problem: 0, ret: 0 };
  for (const r of rows) {
    const st = r.delivery_status || 'Pending';
    if (r.date_order === today && !(r.pospada_date && st === 'Pending') && st !== 'Rejected') { d.orders++; d.sales += Number(r.total_sale) || 0; }
    if (st === 'Success' && since(r.status_changed_at)) d.success++;
    if (st === 'Return' && since(r.status_changed_at)) d.ret++;
    if (st === 'Shipped' && since(r.problem_at)) d.problem++;
  }
  d.sales = Math.round(d.sales * 100) / 100;
  return d;
}

const rmc = (n: number) => `RM${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export type Action = { sale: string; why: string };

// Owner 09/12: the summary ends with ONE "Perlu tindakan" line (count + orders) taken from the full report,
// so stuck cases are not missed. Only what needs the owner / a person: not ordinary 1-2x failed calls
// (staff-alerts send those to the marketer). One entry per order, first reason wins.
export function actionItems(d: DailyData): Action[] {
  const out: Action[] = [];
  const seen = new Set<string>();
  const add = (sale: string, why: string) => { if (sale && !seen.has(sale)) { seen.add(sale); out.push({ sale, why }); } };
  const errs = errorLines(d.openErrors ?? d.errors ?? []).length; // open = still failing in the latest run
  if (errs) add('Ralat automation', `${errs} jenis`);
  for (const x of [...d.changed, ...d.locked, ...d.holds]) add(x.sale, 'hold');
  for (const x of d.returns.filter((r) => r.cash)) add(x.sale, 'CASH return');
  for (const x of d.bzChanged || []) add(x.sale, 'Bizapp berubah selepas tracking');
  for (const x of d.returnDelivered || []) add(x.sale, 'Return tapi J&T Delivered');
  for (const x of d.jntStale || []) add(x.sale, 'J&T tak dapat disemak');
  for (const c of [...d.call].sort((p, q) => q.fails - p.fails)) if (c.fails >= 3) add(c.sale, `gagal ${c.fails}x`);
  for (const x of d.hq) add(x.sale, 'isu HQ/J&T');
  for (const o of d.orphans || []) add(o.trk, 'parcel Bizapp tiada order');
  for (const p of d.pospada) if (p.overdue) add(p.sale, 'Pospada lewat');
  if (!d.k) { add('Sheet KAUSSAR', 'tiada run'); return out; }
  for (const c of d.k.call) {
    const n = Number((/Gagal hantar (\d+)x/i.exec(c.J) || [])[1] || 0);
    if (n >= 3) add(c.sale, `gagal ${n}x`);
  }
  if (d.k.box && !d.k.box.ok) add('Sheet KAUSSAR', 'kotak tak sama');
  for (const t of d.k.orphans || []) add(t, 'baris sheet tiada order');
  return out;
}

// actions: the list above; null = the full report failed, so it could not be worked out; omitted = no line.
export function buildSummary(date: string, a: BrandDay, k: BrandDay, actions?: Action[] | null): string {
  const block = (name: string, keyLabel: string, b: BrandDay) => [`*${name}*`, `Total Sales: ${rmc(b.sales)} (${b.orders} order)`,
    `${keyLabel}: ${b.keyIn}`, `Total Success: ${b.success}`, `Total Problem Order: ${b.problem}`, `Total Return: ${b.ret}`];
  const L = [`📊 *Ringkasan hari ini* ${date}`, '', ...block('AJWA', 'Total Key In Order', a), '', ...block('AL KAUSSAR', 'Total Key In Sheet', k)];
  if (actions === null) L.push('', '⚠️ Perlu tindakan: tak dapat dikira (laporan penuh gagal) — semak log');
  else if (actions && !actions.length) L.push('', '✅ Perlu tindakan: 0');
  else if (actions) {
    const shown = actions.slice(0, 6).map((x) => `${x.sale} ${x.why}`);
    if (actions.length > 6) shown.push(`+${actions.length - 6} lagi`);
    L.push('', `⚠️ *Perlu tindakan: ${actions.length}* — ${shown.join(' · ')}`);
  }
  return L.join('\n');
}
