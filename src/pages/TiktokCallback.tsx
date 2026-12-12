import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/context/AuthContext';
import { toast } from 'sonner';

// TikTok Shop OAuth redirect (/integrations/tiktok/callback?code=…&state=…).
// Logged in → hand code+state to tiktok-oauth-exchange. Not logged in → keep them in this tab's
// sessionStorage (the code lives 30 min) and finish on Logistic → Customer TikTok after login.
export const TIKTOK_PENDING_KEY = 'tiktok_oauth_pending';

export async function finishTiktokConnect(code: string, state: string): Promise<{ ok: boolean; message: string }> {
  const { data, error } = await supabase.functions.invoke('tiktok-oauth-exchange', { body: { code, state } });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as any).context?.json())?.error || msg; } catch { /* keep msg */ }
    return { ok: false, message: msg };
  }
  const names = ((data as any)?.shops || []).map((s: any) => s.shop_name).filter(Boolean).join(', ');
  return { ok: true, message: `TikTok Shop disambung${names ? `: ${names}` : ''}` };
}

export default function TiktokCallback() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { isAuthenticated, isLoading } = useAuth();
  const [msg, setMsg] = useState('Menyambung TikTok Shop…');
  const [needLogin, setNeedLogin] = useState(false);
  const ran = useRef(false);

  useEffect(() => {
    if (isLoading || ran.current) return;
    ran.current = true;
    const code = params.get('code') || '';
    const state = params.get('state') || '';
    const denied = params.get('error') || (code === 'null' ? 'auth_denied' : '');
    if (denied || !code || !state) {
      setMsg('Sambungan TikTok dibatalkan atau tidak lengkap. Cuba sambung semula dari Logistic → Customer TikTok.');
      return;
    }
    if (!isAuthenticated) {
      sessionStorage.setItem(TIKTOK_PENDING_KEY, JSON.stringify({ code, state, at: Date.now() }));
      setNeedLogin(true);
      setMsg('Sila log masuk dahulu. Sambungan akan diteruskan di Logistic → Customer TikTok.');
      return;
    }
    finishTiktokConnect(code, state).then((r) => {
      if (r.ok) {
        toast.success(r.message);
        navigate('/dashboard/logistics/customer-tiktok', { replace: true });
      } else {
        setMsg(`Gagal menyambung TikTok Shop: ${r.message}`);
      }
    });
  }, [isLoading, isAuthenticated, params, navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <div className="max-w-md rounded-xl border bg-card p-6 text-center shadow-sm">
        {!needLogin && msg.startsWith('Menyambung') && <Loader2 className="mx-auto mb-3 h-6 w-6 animate-spin text-primary" />}
        <p className="text-sm">{msg}</p>
        <div className="mt-4 flex justify-center gap-3 text-sm">
          {needLogin
            ? <Link className="font-medium text-primary underline" to="/auth">Log masuk</Link>
            : <Link className="font-medium text-primary underline" to="/dashboard/logistics/customer-tiktok">Ke Customer TikTok</Link>}
        </div>
      </div>
    </div>
  );
}
