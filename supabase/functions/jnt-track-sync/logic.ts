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
