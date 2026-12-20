// jnt-track-sync scheduling (owner 07/12: 100% tracking.my, try again a minute later when it refuses;
// Susu Ajwa's design). Pure functions, tested in logic.test.ts.

export const BATCH = 5;                         // parcels per minute run (~9 s each incl. the gap)
export const RECHECK_MS = 4 * 3600_000;         // a Shipped parcel is read again every 4 h
export const RETRY_MS = 10 * 60_000;            // a parcel whose read failed: next try in 10 min
export const BACKOFF_MIN = [1, 2, 4, 8, 15, 30]; // tracking.my refused: wait, then the next step

// tracking.my refused the request (rate limit) — the whole run stops and backs off.
export function isLimited(why: string): boolean {
  return /too_many_requests|HTTP 429/i.test(why || '');
}

// The cooldown after a refusal at backoff step `step` (0-based), and the step for the next refusal.
export function nextCooldown(step: number, nowMs: number): { until: string; step: number } {
  const i = Math.min(Math.max(step, 0), BACKOFF_MIN.length - 1);
  return { until: new Date(nowMs + BACKOFF_MIN[i] * 60_000).toISOString(), step: Math.min(i + 1, BACKOFF_MIN.length - 1) };
}

// Gap between two parcels: 3–6 s (about 5 s, jittered) — the pace Susu Ajwa ran for months without a refusal.
export function gapMs(rand: number): number {
  return 3000 + Math.floor(rand * 3000);
}

// Due: never read or read more than 4 h ago, and not tried in the last 10 min.
export function isDue(r: { jnt_ok_at?: string | null; jnt_try_at?: string | null }, nowMs: number): boolean {
  const ok = r.jnt_ok_at ? Date.parse(r.jnt_ok_at) : 0;
  const tried = r.jnt_try_at ? Date.parse(r.jnt_try_at) : 0;
  return nowMs - ok > RECHECK_MS && nowMs - tried > RETRY_MS;
}

// ---- J&T event classification (moved from index.ts so it is tested) ----
// The stamp_problem_at trigger regex: a seos text written here must not match it unless it IS a problem.
export const PROBLEM_RE = /problem|failed|gagal|unsuccess|unable|reject|reschedul|not available|no answer|wrong address|attempt|tidak dapat|return/i;

export type Ev = { ts: number; s: string; l: string };

// Unix seconds -> Kuala Lumpur date parts.
export const klYmd = (ts: number) => new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 10);
export const ddmm = (ts: number) => { const y = klYmd(ts); return `${y.slice(8, 10)}/${y.slice(5, 7)}`; };
export const dp = (l: string) => (l || "").replace(/^Drop Point /i, "DP ").replace(/\s+-\s+.*$/, "").trim();
// J&T sometimes base64-encodes the reason ("Returned - UGVuZXJpbWEgU2VuZGlyaQ==").
export const unb64 = (s: string) => {
  if (!/^[A-Za-z0-9+/]{8,}={0,2}$/.test(s)) return s;
  try { const t = atob(s); return /^[\x20-\x7E]+$/.test(t) ? t : s; } catch { return s; }
};
export const reasonOf = (e?: Ev) => (e ? unb64(e.s.replace(/^(On Hold|Return Confirm|Returned|Return)\s*-\s*/i, "").trim()) : "");

export type Verdict =
  | { kind: "success"; date: string; note: string; who: string }
  | { kind: "return"; date: string; reason: string }
  | { kind: "seos"; seos: string }
  | { kind: "skip"; note: string };

// Port of jtsync2.js classification.
export function classify(ev: Ev[]): Verdict {
  if (!ev.length) return { kind: "skip", note: "no tracking.my events" };
  const old = [...ev].reverse(); // oldest first
  const ret = old.find((e) => /^Return/i.test(e.s));
  const delivered = ev.find((e) => /^Delivered/i.test(e.s));
  // failed delivery attempts = an On Hold right after an On Delivery
  const fails: Ev[] = [];
  let onDel = false;
  for (const e of old) {
    if (/^On Delivery/i.test(e.s)) onDel = true;
    else if (/^On Hold/i.test(e.s)) { if (onDel) fails.push(e); onDel = false; }
    else if (!/^Arrived/i.test(e.s)) onDel = false;
  }
  // A "Delivered" that comes after a Return event is the parcel reaching the sender -> Return.
  if (delivered && !(ret && ret.ts <= delivered.ts)) {
    return { kind: "success", date: klYmd(delivered.ts), note: `${delivered.s} @ ${dp(delivered.l)}`, who: unb64(delivered.s.replace(/^Delivered\s*-?\s*/i, "").trim()) };
  }
  if (ret) {
    const why = [reasonOf(ret), fails.length ? reasonOf(fails[fails.length - 1]) : ""].filter(Boolean);
    return { kind: "return", date: klYmd(ret.ts), reason: [...new Set(why)].join(" / ") || "Return" };
  }
  const last = ev[0];
  const pickedUp = ev.some((e) => /^(Picked Up|Departure|Arrived|On Delivery)/i.test(e.s));
  if (fails.length) {
    const f = fails[fails.length - 1];
    let s = `J&T: Failed delivery attempt ${fails.length}x: ${reasonOf(f)} (${fails.map((x) => ddmm(x.ts)).join(", ")}) - ${dp(f.l)}`;
    if (/^On Delivery/i.test(last.s) && last !== f) s = `J&T: On Delivery hari ini (cubaan ke-${fails.length + 1}) - ` + s.slice(5);
    return { kind: "seos", seos: s };
  }
  if (!pickedUp && /^On Hold/i.test(last.s)) {
    let s = `J&T: Menunggu pickup J&T di ${dp(last.l)} (isu HQ: ${reasonOf(last)})`;
    if (PROBLEM_RE.test(s)) s = `J&T: Menunggu pickup J&T di ${dp(last.l)} (isu HQ)`;
    return { kind: "seos", seos: s };
  }
  if (/^On Hold/i.test(last.s) && /sedang diatur|being arranged|arrived at (the )?DP/i.test(last.s)) {
    return { kind: "seos", seos: `J&T: Sampai di DP, sedang diatur untuk penghantaran (${ddmm(last.ts)}) - ${dp(last.l)}` };
  }
  if (/^On Hold/i.test(last.s)) {
    return { kind: "seos", seos: `J&T: Problem - ${last.s} (${ddmm(last.ts)}) - ${dp(last.l)}` };
  }
  let s = `J&T: ${last.s} - ${dp(last.l)}`;
  if (PROBLEM_RE.test(s)) s = `J&T: ${last.s.split(" - ")[0]} - ${dp(last.l)}`;
  return { kind: "seos", seos: s };
}

// The order patch for a delivered parcel. Owner 07/12: Success = "Successful Delivery" in seo (Dashboard Total
// Collection counts seo) AND seos (Parcel Status), like the ParcelDaily webhook and the manual button.
// COD not collected yet: date_payment = delivery date + cod_remit_manual (J&T remits to HQ, not to us).
// Susu Ajwa #11: received by someone else (neighbour, guard) -> " | DLV dd/mm: diterima <who>" in nota_staff.
export function successPatch(r: { type_payment?: string | null; kurier?: string | null; date_payment?: string | null; nota_staff?: string | null },
  date: string, who: string): Record<string, any> {
  const patch: Record<string, any> = { delivery_status: "Success", seo: "Successful Delivery", seos: "Successful Delivery" };
  const isCod = r.type_payment === "COD" || /COD/i.test(r.kurier || "");
  if (isCod && !r.date_payment) { patch.date_payment = date; patch.cod_remit_manual = true; }
  const w = (who || "").trim();
  if (w && !/^penerima sendiri$/i.test(w)) patch.nota_staff = `${r.nota_staff || ""} | DLV ${date.slice(8, 10)}/${date.slice(5, 7)}: diterima ${w}`;
  return patch;
}

// A Return order is read until J&T's final event (Susu Ajwa #1): "Returned" = back at the sender. A Delivered
// with no "Returned" is never changed automatically — returned to the owner to check (Logistic → Return has
// "Successful Delivery" for a parcel the customer did take).
export function returnWatch(ev: Ev[]): { final: "Returned" | "Delivered" | null; note?: string } {
  const old = [...ev].reverse();
  const i = old.findIndex((e) => /^Return/i.test(e.s));
  const after = i < 0 ? old : old.slice(i);
  const end = after.find((e) => /^Returned/i.test(e.s) || /^Delivered/i.test(e.s));
  if (!end) return { final: null };
  if (/^Returned/i.test(end.s)) return { final: "Returned" };
  return { final: "Delivered", note: `${end.s} @ ${dp(end.l)} (${ddmm(end.ts)})` };
}

// Newest J&T event time (ISO) — the 23:20 report flags parcels with no new event for days (Susu Ajwa #4).
export function lastEvAt(ev: Ev[]): string | null {
  if (!ev.length) return null;
  return new Date(Math.max(...ev.map((e) => e.ts)) * 1000).toISOString();
}

// ---- BYOC J&T: a client's own J&T account (pd_order_id 'own:jnt:…'), owner 20/12 ----
// J&T's blibli API has no webhook, so this sync reads the parcel on tracking.my and posts the result to
// courier-webhook as the same ParcelDaily status group Ninja Van / Pos Laju BYOC send. courier-webhook then
// applies it exactly like theirs: Delivered → Success, Return → Return (reason after " — "), every other
// status only refreshes seos, the client's Track / Notify settings and the customer WhatsApp. COD collection
// stays manual, as for Ninja Van. final = no more reads needed (Delivered, or back at the sender).
export type OwnJntEvent = { group: string; detail: string; final: "Delivered" | "Returned" | null };

function seosGroup(seos: string, last: Ev): string {
  if (seos.startsWith("J&T: On Delivery hari ini")) return "On Delivery";
  if (seos.startsWith("J&T: Failed delivery attempt") || seos.startsWith("J&T: Problem")) return "Problematic Processing";
  if (seos.startsWith("J&T: Menunggu pickup")) return "Waiting Pickup";
  if (seos.startsWith("J&T: Sampai di DP")) return "In transit";
  if (/^On Delivery/i.test(last.s)) return "On Delivery";
  if (/^Picked Up/i.test(last.s)) return "Picked up";
  if (/^(Departure|Arrived)/i.test(last.s)) return "In transit";
  return "Processing";
}

export function ownJntEvent(ev: Ev[]): OwnJntEvent | null {
  const v = classify(ev);
  if (v.kind === "skip") return null;
  if (v.kind === "success") {
    const who = (v.who || "").trim();
    const detail = who && !/^penerima sendiri$/i.test(who) ? `Successful Delivery — diterima ${who}` : "Successful Delivery";
    return { group: "Delivered", detail, final: "Delivered" };
  }
  if (v.kind === "return") {
    const w = returnWatch(ev);
    if (w.final === "Returned") return { group: "Returned", detail: `Returned to Sender — ${v.reason}`, final: "Returned" };
    if (w.final === "Delivered") return { group: "Returned", detail: `Returned to Sender — ${v.reason} (J&T: ${w.note})`, final: "Delivered" };
    return { group: "Return in transit", detail: `Return in transit — ${v.reason}`, final: null };
  }
  return { group: seosGroup(v.seos, ev[0]), detail: v.seos, final: null };
}

// AJWA and BYOC parcels share one tracking.my budget: least recently read first (never read first), stable.
export function mergeDue<T extends { jnt_ok_at?: string | null }>(a: T[], b: T[]): T[] {
  const key = (r: T) => (r.jnt_ok_at ? Date.parse(r.jnt_ok_at) : -Infinity);
  return [...a, ...b].map((r, i) => ({ r, i })).sort((x, y) => key(x.r) - key(y.r) || x.i - y.i).map((x) => x.r);
}
