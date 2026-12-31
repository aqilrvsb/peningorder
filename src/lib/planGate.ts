// Who is let into the app (owner 31/12/2026: there is no trial).
// A client account is frozen (Billing + Profile only) when it is switched off, when its plan
// has expired, or when it has never paid: plan 'trial' (old accounts) or 'unpaid' (registered
// at checkout, payment not received). The server gives new accounts no free days either
// (handle_new_user); this is the same rule on the screen side.
export const NO_ACCESS_PLANS = ['trial', 'unpaid'];

export function isFrozen(
  p: { plan?: string | null; isActive?: boolean; planExpiresAt?: string | null },
  now: Date = new Date(),
): boolean {
  if (p.isActive === false) return true;
  const plan = String(p.plan ?? '').trim().toLowerCase();
  if (!plan || NO_ACCESS_PLANS.includes(plan)) return true;
  const exp = p.planExpiresAt ? new Date(p.planExpiresAt) : null;
  return exp !== null && exp.getTime() < now.getTime();
}
