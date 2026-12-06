// Address tidy for the AJWA Bizapp key-in and the AL KAUSSAR sheet (column H): one uppercase line
// "street, segments, POSTCODE TOWN[, DISTRICT], STATE", following the Susu Ajwa AI's key-in habits
// (rules R1-R10, (b) missing postcode, (c) lot numbers in the postcode column, (d) delivery
// instructions -> AWB note, R6 postcode decides the state; 2026-12-06).
// KEEP BYTE-IDENTICAL with ../kaussar-sheet-sync/address.ts (drift test) — edge functions deploy self-contained.

export type AddrRow = { address_customer?: string | null; postcode_customer?: string | null; city_customer?: string | null; state_customer?: string | null };
export type GazRow = { postcode: string; town: string; state: string };
// Postcode -> post-office towns (MIT dataset AsyrafHussin/malaysia-postcodes, table my_postcodes).
export type Gaz = { byPc: Map<string, GazRow[]>; places: Map<string, Set<string>>; prefix: Map<string, string> };
export type Tidy = { address: string; postcode: string; note: string; stateFix: { from: string; to: string } | null };

const STATES: Record<string, string[]> = {
  'JOHOR': ['JOHOR', 'JOHORE'], 'KEDAH': ['KEDAH'], 'KELANTAN': ['KELANTAN'], 'MELAKA': ['MELAKA', 'MALACCA'],
  'NEGERI SEMBILAN': ['NEGERI SEMBILAN', 'N SEMBILAN', 'NS'], 'PAHANG': ['PAHANG'],
  'PULAU PINANG': ['PULAU PINANG', 'PULAU PINAG', 'P PINANG', 'PENANG'], 'PERAK': ['PERAK'], 'PERLIS': ['PERLIS'],
  'SABAH': ['SABAH'], 'SARAWAK': ['SARAWAK'], 'SELANGOR': ['SELANGOR'], 'TERENGGANU': ['TERENGGANU', 'TRENGGANU'],
  'KUALA LUMPUR': ['WP KUALA LUMPUR', 'KUALA LUMPUR', 'KL'], 'PUTRAJAYA': ['WP PUTRAJAYA', 'PUTRAJAYA'], 'LABUAN': ['WP LABUAN', 'LABUAN'],
};
// What the address ends with for each state (Putrajaya: the town says it all).
const STATE_OUT: Record<string, string> = { 'PUTRAJAYA': '', 'LABUAN': 'WILAYAH PERSEKUTUAN LABUAN' };
const ALIAS: [string[], string][] = Object.entries(STATES).flatMap(([st, as]) => as.map((a) => [a.split(' '), st] as [string[], string]))
  .sort((a, b) => b[0].length - a[0].length);
export const canonState = (x: string | null | undefined): string => {
  const s = String(x || '').toUpperCase().replace(/[^A-Z ]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(WILAYAH PERSEKUTUAN|W P|WP) /, 'WP ');
  for (const [w, st] of ALIAS) if (w.join(' ') === s) return st;
  return s.replace(/^WP /, '');
};

const DISTRICTS: Record<string, string[]> = {
  'JOHOR': ['BATU PAHAT', 'JOHOR BAHRU', 'KLUANG', 'KOTA TINGGI', 'KULAI', 'MERSING', 'MUAR', 'PONTIAN', 'SEGAMAT', 'TANGKAK'],
  'KEDAH': ['BALING', 'BANDAR BAHARU', 'KOTA SETAR', 'KUALA MUDA', 'KUBANG PASU', 'KULIM', 'LANGKAWI', 'PADANG TERAP', 'PENDANG', 'POKOK SENA', 'SIK', 'YAN'],
  'KELANTAN': ['BACHOK', 'GUA MUSANG', 'JELI', 'KOTA BHARU', 'KUALA KRAI', 'MACHANG', 'PASIR MAS', 'PASIR PUTEH', 'TANAH MERAH', 'TUMPAT', 'LOJING'],
  'MELAKA': ['ALOR GAJAH', 'JASIN', 'MELAKA TENGAH'],
  'NEGERI SEMBILAN': ['JELEBU', 'JEMPOL', 'KUALA PILAH', 'PORT DICKSON', 'REMBAU', 'SEREMBAN', 'TAMPIN'],
  'PAHANG': ['BENTONG', 'BERA', 'CAMERON HIGHLANDS', 'JERANTUT', 'KUANTAN', 'LIPIS', 'MARAN', 'PEKAN', 'RAUB', 'ROMPIN', 'TEMERLOH'],
  'PERAK': ['BAGAN DATUK', 'BATANG PADANG', 'HILIR PERAK', 'HULU PERAK', 'KAMPAR', 'KERIAN', 'KINTA', 'KUALA KANGSAR', 'LARUT MATANG', 'MANJUNG', 'MUALLIM', 'PERAK TENGAH'],
  'PULAU PINANG': ['BARAT DAYA', 'SEBERANG PERAI', 'SEBERANG PERAI SELATAN', 'SEBERANG PERAI TENGAH', 'SEBERANG PERAI UTARA', 'TIMUR LAUT'],
  'SABAH': ['BEAUFORT', 'BELURAN', 'KENINGAU', 'KINABATANGAN', 'KOTA BELUD', 'KOTA KINABALU', 'KOTA MARUDU', 'KUDAT', 'KUNAK', 'LAHAD DATU', 'PAPAR', 'PENAMPANG', 'PITAS', 'PUTATAN', 'RANAU', 'SANDAKAN', 'SEMPORNA', 'SIPITANG', 'TAWAU', 'TENOM', 'TUARAN', 'TAMBUNAN', 'NABAWAN', 'TONGOD', 'KUALA PENYU', 'TELUPID', 'KALABAKAN'],
  'SARAWAK': ['KUCHING', 'MIRI', 'SIBU', 'BINTULU', 'SAMARAHAN', 'SRI AMAN', 'KAPIT', 'SARIKEI', 'LIMBANG', 'MUKAH', 'BETONG', 'SERIAN', 'BAU', 'LUNDU', 'LAWAS', 'MARUDI', 'SARATOK', 'DARO', 'DALAT', 'MATU', 'KANOWIT', 'SONG', 'BELAGA', 'JULAU', 'PAKAN', 'SIMUNJAN', 'ASAJAYA', 'TATAU', 'SELANGAU', 'LUBOK ANTU', 'TEBEDU'],
  'SELANGOR': ['GOMBAK', 'HULU LANGAT', 'HULU SELANGOR', 'KLANG', 'KUALA LANGAT', 'KUALA SELANGOR', 'PETALING', 'SABAK BERNAM', 'SEPANG'],
  'TERENGGANU': ['BESUT', 'DUNGUN', 'HULU TERENGGANU', 'KEMAMAN', 'KUALA NERUS', 'KUALA TERENGGANU', 'MARANG', 'SETIU'],
};

// Match key for place names: abbreviations expanded and known spelling variants ("JERTIH" = "JERTEH", "ALOR STAR" = "ALOR SETAR").
const MATCH_ABBR: Record<string, string> = { SG: 'SUNGAI', TG: 'TANJUNG', BKT: 'BUKIT', KMN: 'KEMAMAN', KG: 'KAMPUNG', KPG: 'KAMPUNG', KAMPONG: 'KAMPUNG', BDR: 'BANDAR', SRI: 'SERI', BT: 'BATU',
  JERTIH: 'JERTEH', STAR: 'SETAR', TANJONG: 'TANJUNG', LUBOK: 'LUBUK', BHARU: 'BARU', BAHARU: 'BARU', CHUKAI: 'CUKAI', AYER: 'AIR', KELANG: 'KLANG', TRENGGANU: 'TERENGGANU' };
const pkey = (words: string[]) => words.map((w) => MATCH_ABBR[w] || w).join(' ');
// Written out in the town/district part only (R5); street words (JLN, KG, TMN...) stay as typed.
const OUT_ABBR: Record<string, string> = { SG: 'SUNGAI', TG: 'TANJUNG', BKT: 'BUKIT', KMN: 'KEMAMAN' };
const outPlace = (words: string[]) => words.map((w) => OUT_ABBR[w] || w).join(' ');

export function makeGaz(rows: GazRow[]): Gaz {
  const byPc = new Map<string, GazRow[]>(), places = new Map<string, Set<string>>();
  const pre3 = new Map<string, Set<string>>(), pre2 = new Map<string, Set<string>>();
  for (const r0 of rows) {
    const r = { postcode: String(r0.postcode), town: String(r0.town).toUpperCase().trim(), state: canonState(r0.state) };
    if (!/^\d{5}$/.test(r.postcode) || !r.town) continue;
    byPc.set(r.postcode, [...(byPc.get(r.postcode) || []), r]);
    if (!places.has(r.state)) places.set(r.state, new Set());
    places.get(r.state)!.add(pkey(r.town.split(' ')));
    for (const [m, n] of [[pre3, 3], [pre2, 2]] as const) {
      const p = r.postcode.slice(0, n);
      if (!m.has(p)) m.set(p, new Set());
      m.get(p)!.add(r.state);
    }
  }
  const prefix = new Map<string, string>();
  for (const [m] of [[pre2], [pre3]] as const) for (const [p, s] of m) if (s.size === 1) prefix.set(p, [...s][0]);
  return { byPc, places, prefix };
}
// State of a postcode, only when unambiguous (R6): the listed postcode, else its 3- or 2-digit prefix.
export function pcState(pc: string, gaz?: Gaz): string {
  if (!gaz || !/^\d{5}$/.test(pc)) return '';
  const hit = gaz.byPc.get(pc);
  if (hit?.length) { const s = new Set(hit.map((h) => h.state)); return s.size === 1 ? hit[0].state : ''; }
  return gaz.prefix.get(pc.slice(0, 3)) || gaz.prefix.get(pc.slice(0, 2)) || '';
}

// (d) Delivery instructions (not locators) leave the address for the AWB note.
const INSTR = /\b(HANTAR|CALL|PANGGIL|TELEFON|TEL|HUBUNGI|WHATSAPP|WASAP|WS|JANGAN|TOLONG|SEBELUM|SELEPAS|PETANG|PAGI|MALAM)\b|\bLEPAS\s+\d|\b\d{1,2}(?:[.:]\d{2})?\s*(?:AM|PM)\b/;
const LOCATOR = /\b(RUMAH|DEPAN|BELAKANG|SEBELAH|DEKAT|BERHAMPIRAN|OPPOSITE|KEDAI|PEJABAT|PONDOK|PENGAWAL|TINGGAL|LETAK)\b/;
const isInstr = (x: string) => INSTR.test(x) && !LOCATOR.test(x);
const noteText = (x: string) => x.replace(/\bJ\s*N\s*T\b|\bJ\s*&\s*T\b/g, 'J&T').replace(/\s+/g, ' ').replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, '');

// R8 dots: "JLN.BUKIT" -> "JLN BUKIT", "MELATI.KG" -> "MELATI, KG", "NO 4. JLN" -> "NO 4, JLN", "TMN. A" -> "TMN A";
// kept: "NO.5", "NO. 23", "KG. AIR", decimals "8.5".
const KEEP_DOT = new Set(['NO', 'KG']);
const DROP_DOT = new Set(['JLN', 'TMN', 'LRG', 'LOR', 'KPG', 'BDR', 'RPT', 'PRSN', 'SEK', 'BT', 'SG', 'TG', 'BKT', 'HJ', 'ST', 'DR', 'LEB', 'PSN', 'KAW', 'PEJ']);
function fixDots(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '.') { out += s[i]; continue; }
    while (s[i + 1] === '.') i++;
    const prev = (/[A-Z0-9'/-]*$/.exec(out) || [''])[0];
    const next = s[i + 1] || '';
    if (/\d$/.test(prev) && /\d/.test(next)) { out += '.'; continue; } // 8.5
    if (!prev) continue;
    if (next === ' ' || next === ',' || next === '' || next === ')') {
      if (KEEP_DOT.has(prev) && next === ' ') out += '.';
      else if (!DROP_DOT.has(prev) && !KEEP_DOT.has(prev) && next === ' ') out += ',';
      continue;
    }
    if (KEEP_DOT.has(prev) && /\d/.test(next)) { out += '.'; continue; } // NO.5
    out += KEEP_DOT.has(prev) || DROP_DOT.has(prev) ? ' ' : ', ';
  }
  return out;
}

// A 5-digit number after these is a lot/house number, not the postcode ("LOT 60341", "TS 10986").
const LOT_WORDS = new Set(['LOT', 'PT', 'PTD', 'NO', 'NO.', 'TS', 'HS', 'UNIT', 'BLOK', 'BLOCK', 'BLK', 'SURAT', 'BOX', 'GERAN']);
// R7: a new segment starts at these words (never right after the house number).
const SEG_WORDS = new Set(['TAMAN', 'TMN', 'TMN.', 'KAMPUNG', 'KAMPONG', 'KG', 'KG.', 'KPG', 'FELDA', 'BANDAR', 'DESA', 'SEKSYEN', 'OFF', 'PRESINT', 'RPT']);
const ROAD_WORDS = new Set(['JALAN', 'JLN', 'LORONG', 'LRG', 'LOR']);
const PREFIX_WORDS = new Set([...SEG_WORDS, ...ROAD_WORDS, 'PERSIARAN', 'LEBUH', 'LEBUHRAYA', 'PRSN', 'MASJID', 'SEKOLAH', 'PERUMAHAN', 'BLOK', 'BLOCK', 'BLK', 'NO', 'NO.', 'LOT', 'PT', 'UNIT', 'BATU', 'KM', 'PETI', 'SURAT', 'APARTMENT', 'PANGSAPURI', 'FLAT', 'SIMPANG', 'KUALA', 'SUNGAI', 'SG', 'BUKIT', 'BKT', 'PULAU', 'TANJUNG', 'TG', 'TELUK', 'PASIR', 'AYER', 'AIR', 'SERI', 'SRI', 'PEKAN', 'PARIT', 'BAGAN', 'BATANG', 'KOTA', 'LUBUK', 'LUBOK', 'PADANG', 'PENGKALAN', 'ALOR', 'TANAH']);
const STREET_PREFIX = new Set(['JALAN', 'JLN', 'LORONG', 'LRG', 'LOR', 'TAMAN', 'TMN', 'KAMPUNG', 'KAMPONG', 'KG', 'KG.', 'KPG', 'PERSIARAN', 'LEBUH', 'LEBUHRAYA', 'FELDA', 'DESA', 'PRSN', 'RPT', 'SEKOLAH', 'MASJID', 'PERUMAHAN', 'BLOK', 'FLAT', 'APARTMENT', 'PANGSAPURI', 'OFF']);
// No new segment right after a word that needs its name ("JALAN KAMPUNG BARU", "OFF JALAN X", "NO 5").
const NO_SPLIT_AFTER = new Set([...STREET_PREFIX, 'NO', 'NO.', 'LOT', 'PT', 'UNIT', 'BLOK', 'BLOCK', 'BLK', 'PETI', 'SURAT', 'SIMPANG', 'BATU', 'KM', 'BT', 'KUALA', 'KOTA', 'BANDAR', 'SG', 'SUNGAI', 'TG', 'TANJUNG', 'BKT', 'BUKIT', 'SRI', 'SERI']);
NO_SPLIT_AFTER.delete('MASJID'); // "BELAKANG MASJID, KAMPUNG X"
const TOWN_PREFIX = new Set(['BANDAR', 'SRI', 'SERI', 'KUALA', 'KOTA', 'PEKAN', 'TAMAN', 'BUKIT', 'BKT', 'SUNGAI', 'SG', 'TANJUNG', 'TG', 'TELUK', 'PULAU', 'PASIR', 'AYER', 'AIR', 'BATU', 'SIMPANG', 'PADANG', 'LUBUK', 'LUBOK', 'ALOR', 'PENGKALAN', 'KAMPUNG', 'KG', 'PORT', 'BAGAN', 'TANAH', 'PARIT', 'BATANG', 'BARU', 'BHARU', 'JAYA']);
const isHouse = (ws: string[]) => {
  const x = ws.join(' ');
  return /^((NO\.?|LOT|PT|PTD|HS|T\/LH|UNIT|RUMAH NO\.?)\s*)?[A-Z]?\d[\dA-Z/-]*( [A-Z])?$/.test(x) || /^[A-Z] \d[\d/-]*[A-Z]?$/.test(x) || /^NO\.\d[\dA-Z/-]*$/.test(x);
};
const isNum = (w: string) => /\d/.test(w);

// A segment naming an institution keeps its place words ("SEKOLAH KEBANGSAAN FELDA X").
const INSTITUTION = /^(SEKOLAH|SK|SMK|SJK|SJKC|SJKT|SRA|MASJID|SURAU|KLINIK|HOSPITAL|BALAI|KOLEJ|UNIVERSITI|INSTITUT|KEM|PEJABAT|POLITEKNIK|MAKTAB)$/;
function segmentStreet(seg: string): string {
  const w = seg.split(' ');
  const out: string[] = [];
  let start = 0; // first word of the current output segment
  for (let k = 0; k < w.length; k++) {
    const cur = w[k], prev = w[k - 1] || '', next = w[k + 1] || '';
    let split = false;
    if (k > start) {
      const before = w.slice(start, k);
      const afterBatuKm = /(^| )(BATU|KM|BT) \d[\d./]*( \d+\/\d+)?$/.test(before.join(' ')); // "BATU 38 1/2 KG X" is one part
      const ok = !isHouse(before) && !afterBatuKm && !NO_SPLIT_AFTER.has(prev);
      if (ok && SEG_WORDS.has(cur) && !INSTITUTION.test(w[start])) split = true;
      else if (ok && cur === 'PETI' && next === 'SURAT') split = true;
      else if (ok && (cur === 'BATU' || cur === 'BT') && /^\d/.test(next) && !/^\d{5}$/.test(next)) split = true;
      else if (ok && (ROAD_WORDS.has(cur) || (cur === 'LOT' && /^\d/.test(next))) && /^[A-Z]+$/.test(prev)) split = true;
    }
    if (split) {
      out[out.length - 1] += ',';
      start = k;
      out.push(cur === 'KG.' || cur === 'TMN.' ? cur.slice(0, -1) : cur);
    } else out.push(cur);
  }
  return out.join(' ');
}

export function tidyAddress(r: AddrRow, gaz?: Gaz): Tidy {
  const notes: string[] = [];
  let t = String(r.address_customer || '').toUpperCase().replace(/\r/g, '').replace(/\t/g, ' ').replace(/\[/g, '(').replace(/\]/g, ')');
  t = t.replace(/\(([^()]*)\)/g, (m, inner: string) => (isInstr(inner) ? (notes.push(noteText(inner)), ' ') : m));
  const lines = t.split('\n').map((x) => x.trim()).filter(Boolean);
  const tailNotes: string[] = [];
  while (lines.length > 1 && isInstr(lines[lines.length - 1]) && !/\b\d{5}\b/.test(lines[lines.length - 1])) tailNotes.unshift(noteText(lines.pop()!));
  notes.push(...tailNotes);

  // R1 one line; state spellings with dots; "|" junk
  let s = lines.join(', ').replace(/\|/g, ' ').replace(/\s+/g, ' ')
    .replace(/\bW\s*\.\s*P\s*\.?(?=[\s,]|$)/g, 'WP').replace(/\bWILAYAH PERSEKUTUAN\b/g, 'WILAYAH-PERSEKUTUAN')
    .replace(/\bP\s*\.\s*PINANG\b/g, 'P PINANG').replace(/\bN\s*\.\s*SEMBILAN\b/g, 'N SEMBILAN')
    .replace(/(JOHOR|KEDAH|KELANTAN|MELAKA|SEMBILAN|PAHANG|PINANG|PERAK|PERLIS|SABAH|SARAWAK|SELANGOR|TERENGGANU)[\s,.]*(?:D(?:ARUL)?\s*\.?\s*(?:MAKMUR|KHUSUS|AMAN|TAKZIM|TA'ZIM|TAZIM|RIDZUAN|NAIM|IMAN|EHSAN|SALAM)|(?:TAKZIM|TA'ZIM|TAZIM|MAKMUR|KHUSUS|RIDZUAN|EHSAN|NAIM)|INDERA KAYANGAN)(?=[\s,.]|$)/g, '$1')
    .replace(/\bN0\b/g, 'NO').replace(/(^|[\s,])F\.(?=[A-Z])/g, '$1FELDA '); // "N0 16", "F.KEMAHANG" = FELDA
  // glued numbers: "NO97" -> "NO 97", "11- 097" -> "11-097"
  s = s.replace(/\b(NO|LOT|PT|BLOK|BLOCK|BLK|LORONG|LRG|LOR|JALAN|JLN|UNIT|TINGKAT|BATU|KM|MK)(\d)/g, '$1 $2').replace(/(\d)\s*-\s*(\d)/g, '$1-$2')
    .replace(/(\d)([A-Z]{3,})\b/g, '$1 $2'); // "19JALAN", "AB19JALAN", "10KAMPUNG"
  s = fixDots(s);
  // R10 a bracket repeating text already there goes; other brackets get a space before "("
  s = s.replace(/\s*\(([^()]*)\)/g, (_m, inner: string, off: number, all: string) => {
    const k = (x: string) => x.replace(/\bKG\b|\bKPG\b/g, 'KAMPUNG').replace(/\bJLN\b/g, 'JALAN').replace(/\bTMN\b/g, 'TAMAN').replace(/\bLRG\b/g, 'LORONG').replace(/[^A-Z0-9]/g, '');
    return k(inner) && k(all.slice(0, off)).includes(k(inner)) ? ' ' : ` (${inner.trim()})`;
  });
  s = s.replace(/(^|[\s,])MALAYSIA(?=[\s,.]|$)/g, '$1');

  const colPc = String(r.postcode_customer || '').replace(/\D/g, '');
  const cityRaw = String(r.city_customer || '').toUpperCase();
  const city = cityRaw.replace(/[.,]+$/g, '').replace(/\s+/g, ' ').trim();
  const colState = canonState(r.state_customer);

  // "NO,20 LORONG,17" -> "NO 20, LORONG 17," — the number belongs to its word; not a postcode ("LORONG,27000 JERANTUT").
  const townAfter = (n: string, rest: string) => {
    const r2 = rest.replace(/^[\s,]+/, '');
    return (gaz?.byPc.get(n) || []).some((g) => r2.startsWith(g.town)) || ALIAS.some(([aw]) => r2.startsWith(aw.join(' ')));
  };
  s = s.replace(/(^|[^A-Z0-9])(NO|LOT|PT|BLOK|BLOCK|BLK|LORONG|LRG|LOR|JALAN|JLN|UNIT|TINGKAT|BATU|KM|MK)\s*,\s*(\d[0-9A-Z/-]*)(?=[\s,]|$)(?!\s+\d+\/\d)/g,
    (m, a: string, w: string, n: string, off: number, all: string) =>
      (/^\d{5}$/.test(n) && (n === colPc || townAfter(n, all.slice(off + m.length))) ? m : `${a}${w} ${n},`));
  s = s.replace(/\s+/g, ' ').replace(/\s*,[\s,]*/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '');

  // R9 a lone "KG" / "TAMAN" segment joins the next one ("KG, PT X" -> "KG PT X"); "(JALAN X)" as a whole part loses its brackets
  let segs = s.split(', ').flatMap((x) => { const m = /^\(([^()]*)\)\s*(.*)$/.exec(x.trim()); return m ? [m[1].trim(), m[2]] : [x.trim()]; }).filter(Boolean);
  for (let i = 0; i < segs.length - 1; i++) {
    if (/^(KG\.?|KAMPUNG|KPG|TAMAN|TMN)$/.test(segs[i]) && !SEG_WORDS.has(segs[i + 1].split(' ')[0]) && !ROAD_WORDS.has(segs[i + 1].split(' ')[0])) {
      segs.splice(i, 2, `${segs[i]} ${segs[i + 1]}`);
    }
  }

  // tokens with segment starts
  const W: string[] = [], C: boolean[] = [];
  for (const seg of segs) seg.split(' ').forEach((w, i) => { W.push(w); C.push(i === 0); });

  // postcode (c): the last 5-digit number that is not a lot/house number; else the column (if sane).
  const lotLike = (i: number) => !C[i] && LOT_WORDS.has(W[i - 1]);
  const pcAt = (i: number) => /^\d{5}$/.test(W[i]) && (!gaz || !!pcState(W[i], gaz));
  let pi = -1;
  for (let i = W.length - 1; i >= 0; i--) {
    if (!pcAt(i)) continue;
    if (lotLike(i) && !(W[i] === colPc && i === W.length - 1)) continue;
    pi = i; break;
  }
  const inTextAsLot = W.some((w, i) => w === colPc && lotLike(i));
  const P = pi >= 0 ? W[pi] : (/^\d{5}$/.test(colPc) && !inTextAsLot ? colPc : '');
  const pState = pcState(P, gaz);

  // state (R6): the postcode decides when unambiguous; else what the address / column says
  const stateAt = (end: number): [number, string] | null => { // alias ending at W[end-1]
    for (const [aw, st] of ALIAS) {
      const n = aw.length;
      if (end - n < 0) continue;
      const before = C[end - n] ? '' : (W[end - n - 1] || ''); // "KUALA TERENGGANU", "JALAN KUALA KEDAH": a place name, not the state
      if (aw.every((x, k) => W[end - n + k] === x) && !/^(KUALA|KOTA|BANDAR|PULAU|JALAN|JLN|TAMAN|TMN|KG|KAMPUNG|SUNGAI|SG|LORONG|LRG)$/.test(before)) return [n, st];
    }
    return null;
  };
  let textState = '';
  let wp = false;
  let weakTown = false;

  // places known for this postcode / state
  const st0 = pState || colState;
  const placeSet = gaz?.places.get(st0) || new Set<string>();
  const pcTowns = new Set((gaz?.byPc.get(P) || []).map((g) => pkey(g.town.split(' '))));
  const districts = new Set((DISTRICTS[st0] || []).map((d) => pkey(d.split(' '))));
  const cityHasState = ALIAS.some(([aw]) => new RegExp(`(^|[^A-Z])${aw.join(' ')}($|[^A-Z])`).test(city) && !new RegExp(`(KUALA|KOTA|BANDAR) ${aw.join(' ')}`).test(city));
  const cityClean = !!city && !/\d/.test(city) && !/\n/.test(cityRaw) && !cityHasState ? city : '';
  const cityKey = cityClean ? pkey(cityClean.split(' ')) : '';
  const isPlace = (ws: string[]) => { const k = pkey(ws); return placeSet.has(k) || pcTowns.has(k) || districts.has(k) || k === cityKey; };
  const isDistrict = (ws: string[]) => districts.has(pkey(ws));
  const placeEnding = (end: number, min: number): number => { // longest known place ending at W[end-1], within one segment
    for (let n = Math.min(4, end - min); n >= 1; n--) {
      const a = end - n;
      if (W.slice(a, end).some((w) => /\d/.test(w)) || C.slice(a + 1, end).some(Boolean)) continue;
      if (!C[a] && STREET_PREFIX.has(W[a - 1])) continue; // "JALAN KUALA KEDAH" is a street
      if (isPlace(W.slice(a, end))) return n;
    }
    return 0;
  };

  // after the postcode: town[, district] (+ state / MALAYSIA / repeats to drop)
  const afterParts: string[][] = [];
  if (pi >= 0) {
    let cur: string[] = [];
    const flush = () => { if (cur.length) afterParts.push(cur); cur = []; };
    for (let i = pi + 1; i < W.length;) {
      if (C[i]) flush();
      if (W[i] === 'WILAYAH-PERSEKUTUAN' || W[i] === 'WP') { wp = true; i++; continue; }
      if (W[i] === P) { i++; continue; }
      let hit: [number, string] | null = null;
      for (const [aw, st] of ALIAS) if (aw.every((x, k) => W[i + k] === x)) { hit = [aw.length, st]; break; }
      // "KUALA TERENGGANU", "JOHOR BAHRU", "PERAK TENGAH": a town that holds the state's name
      const kualaTown = hit && ((cur.length && /^(KUALA|KOTA|BANDAR|PULAU)$/.test(cur[cur.length - 1])) ||
        (i + hit[0] < W.length && !C[i + hit[0]] && /^(BAHRU|BAHARU|BARU|TENGAH|LAMA|JAYA|TUA)$/.test(W[i + hit[0]])));
      if (hit && !kualaTown) {
        textState = hit[1];
        // "56000 KUALA LUMPUR", "62300 PUTRAJAYA", "75400 MELAKA": the state name is the town (first thing after the postcode)
        const name = W.slice(i, i + hit[0]).filter((x) => x !== 'WP').join(' ');
        const special = ['KUALA LUMPUR', 'PUTRAJAYA', 'LABUAN', 'MELAKA'].includes(hit[1]) && (!pState || pState === hit[1]);
        const townToo = (gaz?.byPc.get(P) || []).some((g) => g.town === name) || special;
        if (!afterParts.length && !cur.length && townToo) {
          cur.push(...(special ? hit[1] : name).split(' ')); flush();
          weakTown = hit[1] === 'MELAKA'; // "KG PULAU MASJID TANAH 78400 MELAKA": a town typed before still wins
        }
        i += hit[0]; continue;
      }
      cur.push(W[i]); i++;
    }
    flush();
  }
  let parts = afterParts.map((p) => p.join(' '));
  parts = parts.filter((p, i) => parts.indexOf(p) === i);
  // "PARIT RAJA BATU PAHAT" -> "PARIT RAJA", "BATU PAHAT"; "JERTEH BESUT" -> "JERTEH", "BESUT"
  parts = parts.flatMap((p) => {
    const ws = p.split(' ');
    for (let n = Math.min(3, ws.length - 1); n >= 1; n--) {
      const head = ws.slice(0, ws.length - n), tail = ws.slice(ws.length - n);
      if (isDistrict(tail) && (isPlace(head) || (!isPlace(ws) && !TOWN_PREFIX.has(head[head.length - 1])))) return [head.join(' '), tail.join(' ')];
    }
    return [p];
  });
  // "PULAU LANGKAWI, LANGKAWI": a district already inside the town is not repeated
  parts = parts.filter((p, i) => parts.indexOf(p) === i && !(i > 0 && ` ${parts[0]} `.includes(` ${p} `)));

  // before the postcode: drop repeats at its end; move a town typed before the postcode (R4)
  let j = pi >= 0 ? pi : W.length;
  const moved: string[][] = [];
  const partKeys = new Set(parts.map((p) => pkey(p.split(' '))));
  while (j > 0) {
    if (W[j - 1] === 'WILAYAH-PERSEKUTUAN' || W[j - 1] === 'WP') { wp = true; j--; continue; }
    const sa = stateAt(j);
    if (sa) { if (!textState) textState = sa[1]; j -= sa[0]; continue; }
    if (P && W[j - 1] === P) { j--; if (moved.length) break; continue; }
    // "... 1 06010 CHANGLUN [KEDAH] 06010 KEDAH": the words after an earlier postcode are the town
    if (pi >= 0 && (!parts.length || weakTown) && !moved.length) {
      let k = j - 1;
      while (k >= 0 && j - k <= 5 && W[k] !== P && !/\d/.test(W[k]) && !C[k + 1 < j ? k + 1 : k]) k--;
      if (k >= 0 && W[k] === P && j - k >= 2 && j - k <= 5 && !lotLike(k) && !C.slice(k + 1, j).some(Boolean)) {
        moved.unshift(W.slice(k + 1, j)); j = k; break;
      }
    }
    const n = placeEnding(j, 0);
    if (!n) break;
    const ws = W.slice(j - n, j);
    const whole = C[j - n] && (j === W.length || C[j] || j === pi);
    if (parts.length && !weakTown) {
      if (whole && partKeys.has(pkey(ws))) { j -= n; continue; } // "BELURAN, 90100 BELURAN"
      if (P && W[j - n - 1] === P && partKeys.has(pkey(ws))) { j -= n + 1; break; } // "51200 KUALA LUMPUR. 51200 KUALA LUMPUR"
      break;
    }
    if (moved.length && whole && pkey(moved[0]) === pkey(ws)) { j -= n; continue; } // "KUALA LIPIS, PAHANG, KUALA LIPIS"
    if (!moved.length) { moved.unshift(ws); j -= n; continue; }
    if (moved.length === 1 && isDistrict(moved[0]) && pcTowns.has(pkey(ws))) { moved.unshift(ws); j -= n; continue; }
    break;
  }
  // "SERI A KULAI JOHOR 81000 KULAI JOHOR": the "town state" repeat before the postcode goes too
  if (moved.length && P && W[j] === P) {
    const sa = stateAt(j);
    const k = sa ? j - sa[0] : j;
    const n = sa ? placeEnding(k, 0) : 0;
    if (n && pkey(W.slice(k - n, k)) === pkey(moved[moved.length - 1])) j = k - n;
  }
  // a town moved from before the postcode that is not the postcode's town yields to a city column that is
  // ("BANDAR BARU BANGI, KAJANG" + 43650 + city BANDAR BARU BANGI)
  if (moved.length && cityClean && pcTowns.has(cityKey) && !moved.some((m) => pcTowns.has(pkey(m)))) moved.splice(0, moved.length, cityClean.split(' '));
  if (!parts.length || (weakTown && moved.length)) parts = moved.map(outPlace);
  else parts = parts.map((p) => outPlace(p.split(' ')));
  // a cut-off town ("08000 SUNGAI") is completed from the postcode's only town ("SUNGAI PETANI")
  const only = gaz?.byPc.get(P);
  if (parts.length && only?.length === 1 && only[0].town.startsWith(parts[0] + ' ')) parts[0] = only[0].town;

  const STATE = pState || textState || colState;
  // town from the city column when the address has none (clean column only, not already in the address)
  const inText = (x: string) => new RegExp(`(^|[^A-Z0-9])${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Z0-9])`).test(W.join(' '));
  if (!parts.length && cityClean && !inText(cityClean) && P) parts = [outPlace(cityClean.split(' '))];
  else if (parts.length === 1 && cityClean && isDistrict(parts[0].split(' ')) && pkey(cityClean.split(' ')) !== pkey(parts[0].split(' ')) &&
    !placeSet.has(pkey(parts[0].split(' '))) && !inText(cityClean) && (!gaz?.byPc.get(P)?.length || pcTowns.has(cityKey))) {
    parts = [outPlace(cityClean.split(' ')), parts[0]]; // "24000 KMN" + city CUKAI: a district that is no post town gets the town
  }

  // street part: segments (R7), trailing junk
  const headSegs: string[] = [];
  let cur: string[] = [];
  for (let i = 0; i < j; i++) { if (C[i] && cur.length) { headSegs.push(cur.join(' ')); cur = []; } cur.push(W[i]); }
  if (cur.length) headSegs.push(cur.join(' '));
  const street = headSegs.map((x) => x.replace(/^[\s,.-]+|[\s,.-]+$/g, '')).filter(Boolean)
    .filter((x, i, a) => a.indexOf(x) === i || x.length < 4).map(segmentStreet).join(', ').replace(/WILAYAH-PERSEKUTUAN/g, 'WILAYAH PERSEKUTUAN');

  const town = parts[0] || '';
  const out: string[] = street ? [street] : [];
  const stOut = STATE in STATE_OUT ? STATE_OUT[STATE] : STATE;
  const townIsState = !!town && (town === STATE || town === stOut);
  if (P) out.push(town ? `${P} ${town}` : (stOut && !townIsState ? `${P} ${stOut}` : P));
  else if (town) out.push(town);
  out.push(...parts.slice(1));
  if (stOut && !townIsState && (town || !P)) out.push(stOut);
  if (wp && STATE === 'KUALA LUMPUR') out.push('WILAYAH PERSEKUTUAN');

  const said = textState || colState;
  const stateFix = pState && said && said !== pState && STATES[said] ? { from: said, to: pState } : null;
  return { address: out.join(', ').replace(/\s+/g, ' ').trim(), postcode: P, note: notes.filter(Boolean).join(' - '), stateFix };
}

export const bzAddress = (r: AddrRow, gaz?: Gaz): string => tidyAddress(r, gaz).address;
