import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/context/AuthContext';

/**
 * Owner 12/12/2026: TikTok module frozen (TikTok shipping masks buyer data, so it can't serve the goal).
 * While true, every TikTok UI and route is hidden for all tenants, whatever tiktok_settings says.
 */
export const TIKTOK_MODULE_FROZEN = true;

/**
 * TikTok Shop module flag for this tenant (tiktok_settings.enabled, set by the platform admin).
 * Default OFF: while off (or before the table exists) every TikTok UI stays hidden.
 */
export function useTiktokEnabled(): boolean {
  const { profile } = useAuth();
  const { data } = useQuery({
    queryKey: ['tiktok-enabled'],
    enabled: !TIKTOK_MODULE_FROZEN && !!profile?.id && profile.role !== 'superadmin',
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from('tiktok_settings' as any).select('enabled').limit(1).maybeSingle();
      if (error) return false;
      return !!(data as any)?.enabled;
    },
  });
  return !TIKTOK_MODULE_FROZEN && !!data;
}
