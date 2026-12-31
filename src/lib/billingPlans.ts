// Which packages the Billing page offers.
//
// Normal rule: every plan on sale, plus the client's own plan even if it was switched off later
// (so they can renew it).
// Plan lock (owner 31/12/2026): a client the owner pinned to one plan — app_settings `plan_lock`
// = { "<owner user id>": "<plan>" } — sees only that plan: renew it or stop. The server enforces
// the same rule (lockedPlan / planAllowed in supabase/functions/_shared/plan-upgrade.ts).

export function visiblePlans<K extends string>(
  order: readonly K[],
  plans: Record<string, { active?: boolean } | undefined>,
  profilePlan: string,
  locked: string | null,
): K[] {
  if (locked && plans[locked]) return order.filter((key) => key === locked);
  return order.filter((key) => plans[key] && (plans[key]!.active !== false || profilePlan === key));
}
