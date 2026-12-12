import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/context/AuthContext';

export const PENDING_TRACKING_PATH = '/dashboard/logistics/pending-tracking';
export const NEW_PROBLEM_QUERY_KEY = 'new-problem-count';

// problem_at / problem_seen_at are newer than the generated DB types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

/**
 * How many Shipped parcels turned problematic since this user last opened Pending Tracking
 * (customer_purchases.problem_at, stamped by a DB trigger on seos > profiles.problem_seen_at,
 * set by mark_problems_seen()). Marketers count their own orders only; RLS scopes the tenant.
 * Drives the blinking badge on the sidebar "Pending Tracking" menu (owner 2026-12-04).
 */
export function useNewProblemCount(): number {
  const { profile } = useAuth();
  const role = profile?.role;
  // Only users who can actually open Pending Tracking (else the alert could never be cleared):
  // not superadmin / HR, not logistic staff whose tab the client hid, not a frozen (expired/inactive) client.
  const tabHidden = role === 'logistic' && (profile?.hiddenTabs || []).includes('pending-tracking');
  const isOwner = role !== 'marketer' && role !== 'logistic' && role !== 'hr' && role !== 'superadmin';
  const planExp = profile?.planExpiresAt ? new Date(profile.planExpiresAt).getTime() : null;
  const frozen = isOwner && (profile?.isActive === false || (planExp !== null && planExp < Date.now()));
  const { data } = useQuery({
    queryKey: [NEW_PROBLEM_QUERY_KEY, profile?.id],
    enabled: !!profile?.id && role !== 'superadmin' && role !== 'hr' && !tabHidden && !frozen,
    refetchInterval: 300_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data: me, error: meErr } = await db
        .from('profiles').select('problem_seen_at').eq('id', profile!.id).maybeSingle();
      if (meErr) throw meErr;
      let q = db
        .from('customer_purchases')
        .select('id', { count: 'exact', head: true })
        .not('id_sale', 'like', 'TT-%') // TikTok mirror rows: Customer TikTok only
        .eq('delivery_status', 'Shipped')
        .not('problem_at', 'is', null);
      if (me?.problem_seen_at) q = q.gt('problem_at', me.problem_seen_at);
      if (role === 'marketer') q = q.eq('marketer_id_staff', profile!.idstaff || '');
      const { count, error } = await q;
      if (error) throw error;
      return count || 0;
    },
  });
  return data || 0;
}
