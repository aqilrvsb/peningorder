// deno-lint-ignore-file no-explicit-any
// Accounts are created by our own server functions only (owner 31/12/2026: no trial, no
// self-registration). The handle_new_user() trigger refuses every new auth user whose email
// was not written to `signup_allow` moments before, so the public Supabase sign-up endpoint
// can no longer create an account (or pose as a tenant's staff through its metadata).
// The trigger uses the row up; rows older than 15 minutes no longer count.

function norm(email: string): string {
  return String(email || "").trim().toLowerCase();
}

/** Call right before auth.admin.createUser. Throws if it cannot be recorded (the create would be refused anyway). */
export async function allowSignup(admin: any, email: string): Promise<void> {
  const { error } = await admin.from("signup_allow").upsert({ email: norm(email), created_at: new Date().toISOString() });
  if (error) throw new Error(`signup_allow_failed: ${error.message}`);
}

/** Call when createUser failed, so the unused permission does not linger. Never throws. */
export async function revokeSignup(admin: any, email: string): Promise<void> {
  try { await admin.from("signup_allow").delete().eq("email", norm(email)); } catch (_) { /* best effort */ }
}

// Plans that mean "never paid". Nobody is given access on them, not even by an admin.
const NO_ACCESS_PLANS = ["trial", "unpaid"];
export function planGivesAccess(plan: string): boolean {
  const p = String(plan || "").trim().toLowerCase();
  return !!p && !NO_ACCESS_PLANS.includes(p);
}
