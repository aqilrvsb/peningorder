// Plan pricing rules shared by billing-subscribe, billing-webhook and admin-payment-action.
//
// Mid-term upgrade (owner 19/12/2026): a client on an active paid plan can move to a dearer plan
// (e.g. Growth RM100 -> Custom RM300) by paying only the price difference. The plan switches now
// and the expiry date stays the same. A normal purchase still adds the plan's days.
// Billing.tsx mirrors the button rule (active paid plan, dearer target) — keep the two in sync.

export type UpgradeQuote =
  | { ok: true; amount: number; expiresAt: string }
  | { ok: false; reason: 'expired' | 'same_plan' | 'not_higher' | 'no_paid_plan' };

export function upgradeQuote(o: {
  currentPlan: string | null;
  currentPrice: number;
  expiresAt: string | null;
  targetPlan: string;
  targetPrice: number;
  now: Date;
}): UpgradeQuote {
  if (!o.expiresAt || new Date(o.expiresAt).getTime() <= o.now.getTime()) return { ok: false, reason: 'expired' };
  if (!o.currentPlan || o.currentPlan === 'trial' || !(o.currentPrice > 0)) return { ok: false, reason: 'no_paid_plan' };
  if (o.currentPlan === o.targetPlan) return { ok: false, reason: 'same_plan' };
  const amount = Math.round((o.targetPrice - o.currentPrice) * 100) / 100;
  if (!(amount > 0)) return { ok: false, reason: 'not_higher' };
  return { ok: true, amount, expiresAt: o.expiresAt };
}

/** New plan_expires_at once a payment is paid. Upgrade: unchanged. Otherwise: later of now / current, plus days. */
export function expiryAfterPayment(o: { current: string | null; days: number; upgrade: boolean; now: Date }): Date {
  const cur = o.current ? new Date(o.current) : null;
  if (o.upgrade && cur) return cur;
  const base = cur && cur.getTime() > o.now.getTime() ? cur : o.now;
  return new Date(base.getTime() + o.days * 86400000);
}

/** Client WhatsApp after a paid upgrade (CHIP webhook or admin approval). */
export function upgradeMessage(o: { name: string; planLabel: string; plan: string; expires: string; loginUrl: string }): string {
  const next = o.plan === 'byoc'
    ? `\n\nLangkah seterusnya: buka Courier Settings dan masukkan akaun kurier anda sendiri.`
    : '';
  return `*PeningOrder — Plan Dinaik Taraf* ✅\n\nSalam ${o.name || 'pelanggan'},\n\nPembayaran anda berjaya. Plan anda sudah ditukar.\n\nPlan     : ${o.planLabel}\nSah hingga: ${o.expires}${next}\n\nLogin di: ${o.loginUrl}\n\nTerima kasih!`;
}

// Plan lock (owner 31/12/2026): the owner can pin a client to one plan so the client can only
// renew that plan (e.g. a client on their own Ninja Van account must not renew as Growth, which
// would silently send their parcels through ParcelDaily). Stored in app_settings `plan_lock` as
// { "<owner user id>": "<plan>" }; only a superadmin can write it. Billing.tsx mirrors this
// (src/lib/billingPlans.ts) — keep the two in sync.

/** The plan this client is pinned to, or null when the client is free to choose. */
export function lockedPlan(locks: unknown, userId: string): string | null {
  if (!locks || typeof locks !== 'object' || Array.isArray(locks)) return null;
  const v = (locks as Record<string, unknown>)[userId];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** May a client pinned to `locked` (null = not pinned) pay for `targetPlan`? */
export function planAllowed(locked: string | null, targetPlan: string): boolean {
  return !locked || locked === targetPlan;
}
