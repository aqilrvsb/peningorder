import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/context/AuthContext';

/**
 * TikTok Shop module flag for this tenant (tiktok_settings.enabled, set by the platform admin).
 * Default OFF: while off (or before the table exists) every TikTok UI stays hidden.
 */
export function useTiktokEnabled(): boolean {
  const { profile } = useAuth();
  const { data } = useQuery({
    queryKey: ['tiktok-enabled'],
    enabled: !!profile?.id && profile.role !== 'superadmin',
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from('tiktok_settings' as any).select('enabled').limit(1).maybeSingle();
      if (error) return false;
      return !!(data as any)?.enabled;
    },
  });
  return !!data;
}
