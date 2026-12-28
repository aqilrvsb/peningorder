import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { getImpersonation, stopImpersonation } from '@/lib/impersonation';
import { UserRole } from '@/types';

interface UserProfile {
  id: string;
  email: string;
  username: string;
  fullName: string;
  businessName: string;
  idstaff: string;
  role: UserRole;
  plan: string | null;
  planExpiresAt: string | null;
  isActive: boolean;
  parentUserId: string | null; // set for marketer staff → their client's id
  payMode: 'commission_order' | 'gross_profit'; // staff payout basis
  commissionPercent: number; // % of gross profit when payMode = gross_profit
  hiddenTabs: string[]; // logistic tabs the client hid for this staff (path keys)
}

interface AuthContextType {
  user: UserProfile | null;
  profile: UserProfile | null;
  session: Session | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>;
  signUp: (
    email: string,
    password: string,
    fullName: string,
    businessName: string,
  ) => Promise<{ error: Error | null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

async function fetchProfile(userId: string): Promise<UserProfile | null> {
  const [{ data: profile }, { data: roles }] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
    supabase.from('user_roles').select('role').eq('user_id', userId).limit(1),
  ]);
  if (!profile) return null;
  const parentUserId = profile.parent_user_id ?? null;
  // SAFETY: a staff account (one with an HQ parent) must NEVER fall back to the
  // full "client" shell — that view exposes the tenant's Courier Settings / API
  // credentials and forces courier setup. If the user_roles read momentarily
  // returns empty (login race / transient RLS hiccup), default a staff member to
  // the least-privileged staff role instead of client. Only a true owner (no
  // parent) may default to client.
  const role = (roles?.[0]?.role || (parentUserId ? 'marketer' : 'client')) as UserRole;
  return {
    id: profile.id,
    email: profile.email || '',
    username: profile.username || '',
    fullName: profile.full_name || '',
    businessName: profile.business_name || '',
    idstaff: profile.idstaff || '',
    role,
    plan: profile.plan ?? null,
    planExpiresAt: profile.plan_expires_at ?? null,
    isActive: profile.is_active !== false,
    parentUserId,
    payMode: (profile.pay_mode === 'gross_profit' ? 'gross_profit' : 'commission_order'),
    commissionPercent: Number(profile.commission_percent) || 0,
    hiddenTabs: Array.isArray(profile.hidden_tabs) ? profile.hidden_tabs : [],
  };
}

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    // Restore existing session on mount
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      if (data.session) {
        fetchProfile(data.session.user.id).then((p) => {
          setUser(p);
          setIsLoading(false);
        });
      } else {
        setIsLoading(false);
      }
    });

    // React to sign-in / sign-out / token refresh
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
      if (s) {
        fetchProfile(s.user.id).then(setUser);
      } else {
        setUser(null);
      }
    });

    return () => sub.subscription.unsubscribe();
  }, []);

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return { error: new Error(error.message) };
    return { error: null };
  };

  const signUp = async (
    email: string,
    password: string,
    fullName: string,
    businessName: string,
  ) => {
    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          full_name: fullName,
          business_name: businessName,
          username: email.split('@')[0],
        },
      },
    });
    if (error) return { error: new Error(error.message) };
    return { error: null };
  };

  const signOut = async () => {
    // Superadmin viewing as a client: go back to the admin instead — a normal (global) sign-out
    // here would log the real client out of all their devices.
    if (getImpersonation()) {
      await stopImpersonation();
      return;
    }
    // 'local' = end THIS device's session only. The default ('global') ends every session of the
    // account, and teams share one login (e.g. the logistic account): one person logging out left
    // everyone else on a dead session, where the page still loads but every courier action fails
    // with "Not authenticated" (owner 2026-12-28).
    await supabase.auth.signOut({ scope: 'local' });
    setUser(null);
    setSession(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        profile: user,
        session,
        isAuthenticated: !!user,
        isLoading,
        signIn,
        signUp,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
