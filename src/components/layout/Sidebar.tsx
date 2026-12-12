import React, { useState, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/context/AuthContext';
import { usePospadaEnabled } from '@/hooks/usePospadaEnabled';
import { useTiktokEnabled } from '@/hooks/useTiktokEnabled';
import { useCourierProvider } from '@/hooks/useCourierProvider';
import { useTeam } from '@/hooks/useTeam';
import { useNewProblemCount, PENDING_TRACKING_PATH } from '@/hooks/useNewProblemCount';
import { supabase } from '@/integrations/supabase/client';
import {
  LayoutDashboard,
  Bell,
  ShoppingCart,
  Users,
  Truck,
  DollarSign,
  BarChart3,
  Settings,
  LogOut,
  ClipboardList,
  PanelLeftClose,
  PanelLeft,
  History,
  Package,
  Boxes,
  ArrowDownToLine,
  ArrowUpFromLine,
  Wallet,
  Trophy,
  UserCircle,
  RotateCcw,
  Ban,
  FileSpreadsheet,
  TrendingUp,
  Clock,
  CalendarClock,
  CheckCircle,
  CreditCard,
  Ticket,
  ShieldCheck,
  XCircle,
  FileText,
  Receipt,
  Banknote,
  Webhook,
  FilePlus,
  Database,
  ScanLine,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Megaphone,
  Plug,
  Lock,
  X,
  UserPlus,
  Coins,
  ClipboardCheck,
  Tags,
  Store,
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface NavItem {
  label: string;
  path: string;
  icon: React.ReactNode;
}

// ============ MARKETER ROLE ============
const marketerItems: NavItem[] = [
  { label: 'Order', path: '/dashboard/orders/new', icon: <ClipboardList className="w-5 h-5" /> },
  { label: 'History', path: '/dashboard/orders', icon: <History className="w-5 h-5" /> },
  { label: 'History Pospada', path: '/dashboard/orders/pospada', icon: <CalendarClock className="w-5 h-5" /> },
  { label: 'Leads', path: '/dashboard/prospects', icon: <Users className="w-5 h-5" /> },
  { label: 'Spend', path: '/dashboard/spend', icon: <Wallet className="w-5 h-5" /> },
  { label: 'Reporting Spend', path: '/dashboard/reporting-spend', icon: <BarChart3 className="w-5 h-5" /> },
  { label: 'Team', path: '/dashboard/team', icon: <UserPlus className="w-5 h-5" /> },
  // Webhook Settings hidden — replaced by the Integration hub.
];

// ============ LOGISTIC ROLE ============
const logisticItems: NavItem[] = [
  { label: 'Summary', path: '/dashboard/logistics/summary', icon: <BarChart3 className="w-5 h-5" /> },
  { label: 'Product', path: '/dashboard/logistics/inventory-product', icon: <Package className="w-5 h-5" /> },
  { label: 'Bundle', path: '/dashboard/logistics/inventory-bundle', icon: <Boxes className="w-5 h-5" /> },
  { label: 'Order', path: '/dashboard/logistics/order', icon: <ShoppingCart className="w-5 h-5" /> },
  { label: 'Order Pospada', path: '/dashboard/logistics/order-pospada', icon: <CalendarClock className="w-5 h-5" /> },
  { label: 'Shipped', path: '/dashboard/logistics/processed', icon: <CheckCircle className="w-5 h-5" /> },
  { label: 'Return', path: '/dashboard/logistics/return', icon: <RotateCcw className="w-5 h-5" /> },
  { label: 'Success', path: '/dashboard/logistics/success', icon: <CheckCircle className="w-5 h-5" /> },
  { label: 'Rejected', path: '/dashboard/logistics/rejected', icon: <Ban className="w-5 h-5" /> },
  { label: 'Pending Tracking', path: '/dashboard/logistics/pending-tracking', icon: <Clock className="w-5 h-5" /> },
  // TikTok Shop orders — shown only when the tenant's TikTok flag is on (see roleGroups below).
  { label: 'Customer TikTok', path: '/dashboard/logistics/customer-tiktok', icon: <Store className="w-5 h-5" /> },
];

// ============ FINANCE ROLE ============
const financeItems: NavItem[] = [
  { label: 'Sales Overview', path: '/dashboard/account/sales-overview', icon: <BarChart3 className="w-5 h-5" /> },
  { label: 'Report Profit', path: '/dashboard/account/report-profit', icon: <TrendingUp className="w-5 h-5" /> },
  { label: 'Expenses', path: '/dashboard/account/expenses', icon: <Receipt className="w-5 h-5" /> },
  { label: 'Pending COD Collection', path: '/dashboard/account/pending-tracking', icon: <DollarSign className="w-5 h-5" /> },
  { label: 'Success COD Collection', path: '/dashboard/account/success-collection', icon: <Wallet className="w-5 h-5" /> },
  { label: 'Order Cash', path: '/dashboard/account/order-cash', icon: <Banknote className="w-5 h-5" /> },
  { label: 'Invoice Settings', path: '/dashboard/account/invoice-settings', icon: <FileText className="w-5 h-5" /> },
  { label: 'PNL Config', path: '/dashboard/account/pnl-config', icon: <Settings className="w-5 h-5" /> },
  { label: 'Salary', path: '/dashboard/account/salary', icon: <Wallet className="w-5 h-5" /> },
  { label: 'Top Ranking', path: '/dashboard/account/top-ranking', icon: <Trophy className="w-5 h-5" /> },
];

// ============ SUPERADMIN (SaaS owner) ============
// The platform owner does NOT key in orders — they only oversee/report on what
// clients do, plus manage plan pricing & settings. Hence a flat reporting nav,
// no Marketer/Management role menus.
const adminItems: NavItem[] = [
  { label: 'Dashboard', path: '/dashboard/admin/dashboard', icon: <LayoutDashboard className="w-5 h-5" /> },
  { label: 'Reporting', path: '/dashboard/admin/clients', icon: <BarChart3 className="w-5 h-5" /> },
  { label: 'Client Management', path: '/dashboard/admin/manage-clients', icon: <Users className="w-5 h-5" /> },
  { label: 'Transactions', path: '/dashboard/admin/transactions', icon: <CreditCard className="w-5 h-5" /> },
  { label: 'PD Commission', path: '/dashboard/admin/commission', icon: <Coins className="w-5 h-5" /> },
  { label: 'Tickets', path: '/dashboard/admin/tickets', icon: <Ticket className="w-5 h-5" /> },
  { label: 'Pricing Plans', path: '/dashboard/admin/pricing', icon: <Receipt className="w-5 h-5" /> },
  { label: 'Settings', path: '/dashboard/admin/settings', icon: <Settings className="w-5 h-5" /> },
];

// ============ HR (HQ) ============
const hrItems: NavItem[] = [
  { label: 'User', path: '/dashboard/hr/users', icon: <Users className="w-5 h-5" /> },
  { label: 'Attendance', path: '/dashboard/hr/attendance', icon: <ClipboardCheck className="w-5 h-5" /> },
  { label: 'Database Staff', path: '/dashboard/hr/database-staff', icon: <Database className="w-5 h-5" /> },
  { label: 'Role', path: '/dashboard/hr/roles', icon: <Tags className="w-5 h-5" /> },
];

type GroupKey = 'marketer' | 'logistic' | 'finance' | 'hr';

interface RoleGroup {
  key: GroupKey;
  label: string;
  icon: React.ReactNode;
  items: NavItem[];
}

const baseRoleGroups: RoleGroup[] = [
  { key: 'marketer', label: 'Marketer Role', icon: <Megaphone className="w-5 h-5" />, items: marketerItems },
  { key: 'logistic', label: 'Logistic', icon: <Truck className="w-5 h-5" />, items: logisticItems },
  { key: 'finance', label: 'Finance', icon: <DollarSign className="w-5 h-5" />, items: financeItems },
  { key: 'hr', label: 'HR', icon: <ClipboardCheck className="w-5 h-5" />, items: hrItems },
];

// Soft-UI nav link: grey text; active = white tile with a soft shadow and a brand-coloured icon.
const navLink = (active: boolean, collapsed = false, sub = false) => cn(
  'group flex w-full items-center gap-3 rounded-lg text-sm transition-all duration-200',
  sub ? 'px-3 py-2' : 'px-3 py-2.5',
  active
    ? 'bg-card font-medium text-foreground shadow-sm ring-1 ring-border/70 [&_svg]:text-primary'
    : 'text-muted-foreground hover:bg-card/70 hover:text-foreground',
  collapsed && 'justify-center px-2',
);

// Footer shortcuts (Billing / Profile / Logout): a compact row of small tiles so the menu keeps its height.
const footerLink = (active: boolean, collapsed: boolean) => collapsed
  ? navLink(active, true)
  : cn(
      'flex flex-1 flex-col items-center gap-1 rounded-lg px-1 py-2 text-[11px] font-medium transition-all duration-200',
      active ? 'bg-card text-foreground shadow-sm ring-1 ring-border/70 [&_svg]:text-primary' : 'text-muted-foreground hover:bg-card/70 hover:text-foreground',
    );

// Red blinking count of newly problematic parcels (see useNewProblemCount).
const ProblemBadge: React.FC<{ n: number }> = ({ n }) => (
  <span
    className="ml-auto min-w-[1.25rem] rounded-full bg-red-500 px-1.5 text-center text-[11px] font-bold leading-5 text-white motion-safe:animate-pulse"
    title={`${n} parcel bermasalah baru`}
  >
    {n > 99 ? '99+' : n}
  </span>
);

const Sidebar: React.FC<{ mobileOpen?: boolean; onClose?: () => void }> = ({ mobileOpen = false, onClose }) => {
  const { profile, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [collapsed, setCollapsed] = useState(false);
  // Parcels that newly turned problematic since this user last opened Pending Tracking (owner 2026-12-04).
  const newProblems = useNewProblemCount();

  // The platform owner (superadmin) is a reporting/settings role only — never
  // the client order-entry menus. Clients get the Marketer/Management groups.
  const isAdmin = profile?.role === 'superadmin';
  const isMarketer = profile?.role === 'marketer'; // a client's marketer staff
  const isLogistic = profile?.role === 'logistic'; // a client's logistic staff
  const isHr = profile?.role === 'hr'; // a client's HR account — HR section only
  // A marketer sees Top Ranking only when there's an actual team (≥2 marketers).
  const { members } = useTeam();
  const marketerCount = members.filter((m) => !m.is_client && m.is_active !== false && (m.role === 'marketer' || !m.role)).length;
  const hasTeam = marketerCount > 1;
  // Expired / deactivated clients: every tab is locked, only Billing (+ Profile)
  // stays reachable — matches the route guard in App.tsx. Staff aren't expiry-frozen.
  const planExp = profile?.planExpiresAt ? new Date(profile.planExpiresAt) : null;
  const frozen = !isAdmin && !isMarketer && !isLogistic && !isHr && (profile?.isActive === false || (planExp !== null && planExp.getTime() < Date.now()));
  // Admin: no role groups. Marketer staff: only the Marketer group minus Team.
  // Logistic staff: only the Logistic group. Client: all groups.
  const roleGroupsRaw: RoleGroup[] = isAdmin
    ? []
    : isHr
      ? baseRoleGroups.filter((g) => g.key === 'hr')
    : isMarketer
      ? [
          {
            ...baseRoleGroups[0],
            // Marketer group minus Team, plus Pending Tracking + Return (own orders only, view).
            items: [
              ...baseRoleGroups[0].items.filter((i) => i.path !== '/dashboard/team'),
              ...logisticItems.filter((i) => i.path.endsWith('/pending-tracking') || i.path.endsWith('/logistics/return')),
            ],
          },
          // No Finance group for marketers — Salary and their own Report Profit are
          // standalone top-level tabs (rendered below).
        ]
      : isLogistic
        ? baseRoleGroups.filter((g) => g.key === 'logistic').map((g) => ({
            ...g,
            // Hide any logistic tab the client disabled for this staff.
            items: g.items.filter((i) => !(profile?.hiddenTabs || []).some((k) => i.path.endsWith('/' + k))),
          }))
        : baseRoleGroups;

  // Pospada feature flag (Courier Settings). When off, hide the Order Pospada + History Pospada tabs.
  const pospadaEnabled = usePospadaEnabled();
  // TikTok Shop flag (tiktok_settings.enabled). When off, Customer TikTok stays hidden.
  const tiktokEnabled = useTiktokEnabled();
  const roleGroups: RoleGroup[] = roleGroupsRaw.map((g) => ({
    ...g,
    items: g.items.filter((i) =>
      (pospadaEnabled || (!i.path.endsWith('/order-pospada') && !i.path.endsWith('/orders/pospada')))
      && (tiktokEnabled || !i.path.endsWith('/customer-tiktok'))),
  }));

  // ParcelDaily credit balance (ParcelDaily clients only — BYOC tenants don't use ParcelDaily).
  const { provider: courierProvider } = useCourierProvider();
  const [pdCredit, setPdCredit] = useState<{ loading: boolean; credit: string | null; configured: boolean }>(
    { loading: false, credit: null, configured: false },
  );
  const fetchPdCredit = async () => {
    setPdCredit((p) => ({ ...p, loading: true }));
    try {
      const { data } = await supabase.functions.invoke('parceldaily-account');
      setPdCredit({ loading: false, credit: data?.ok ? (data.credit ?? null) : null, configured: !!data?.configured });
    } catch {
      setPdCredit({ loading: false, credit: null, configured: false });
    }
  };
  useEffect(() => {
    if (!isAdmin && !isHr && profile?.id && courierProvider !== 'own') fetchPdCredit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id, isAdmin, courierProvider]);

  // Groups expand/collapse independently. Start with the group whose child
  // page is active (plus Marketer as the default when on the dashboard).
  const initialExpanded: Set<GroupKey> = (() => {
    const set = new Set<GroupKey>();
    for (const g of roleGroups) {
      if (g.items.some((i) => location.pathname.startsWith(i.path))) set.add(g.key);
    }
    if (set.size === 0) set.add(isHr ? 'hr' : 'marketer');
    return set;
  })();
  const [expandedGroups, setExpandedGroups] = useState<Set<GroupKey>>(initialExpanded);

  const handleLogout = async () => {
    await signOut();
    navigate('/');
  };

  const handleNavClick = () => {
    queryClient.invalidateQueries();
    onClose?.(); // close the mobile drawer after navigating
  };

  const isItemActive = (path: string) => location.pathname === path;
  const isDashboardActive = location.pathname === '/dashboard';

  const toggleGroup = (key: GroupKey) => {
    // Independent toggle: each group opens/closes on its own
    setExpandedGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <>
      {/* Mobile backdrop — tap to close the drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 bg-slate-900/40 backdrop-blur-[2px] md:hidden animate-in fade-in-0 duration-200" onClick={onClose} aria-hidden="true" />
      )}
      <aside
        className={cn(
          'bg-canvas flex flex-col transition-[transform,width] duration-300',
          // Mobile: off-canvas fixed drawer (always full width), slides in when open.
          'fixed inset-y-0 left-0 z-50 w-64 max-w-[85vw]',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
          // Desktop: normal in-flow sidebar, always visible, collapsible.
          'md:sticky md:top-0 md:z-auto md:h-screen md:translate-x-0 md:max-w-none',
          collapsed ? 'md:w-16' : 'md:w-64',
        )}
      >
      {/* Logo & Toggle */}
      <div className={cn('p-4 flex items-center justify-between', collapsed && 'md:justify-center md:px-2')}>
        {!collapsed && (
          <div className="flex items-center gap-2.5">
            <span className="icon-tile-sm icon-tile-brand text-sm font-bold">p</span>
            <span className="text-lg font-bold tracking-tight text-primary">
              pening<span className="text-foreground">order</span>
            </span>
          </div>
        )}
        {/* Desktop: collapse toggle */}
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="hidden md:block p-2 rounded-lg hover:bg-card text-muted-foreground hover:text-foreground transition-colors"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <PanelLeft className="w-5 h-5" /> : <PanelLeftClose className="w-5 h-5" />}
        </button>
        {/* Mobile: close drawer */}
        <button
          onClick={onClose}
          className="md:hidden p-2 rounded-lg hover:bg-card text-muted-foreground hover:text-foreground transition-colors"
          aria-label="Close menu"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {!collapsed && (
        <div className="px-6 pb-2 pt-1">
          <span className="section-label">Navigation</span>
        </div>
      )}

      {/* Nav */}
      <nav className="flex-1 px-3 space-y-1 overflow-y-auto pb-3 [scrollbar-width:thin] [scrollbar-color:hsl(var(--border))_transparent]">
        {frozen && !collapsed && (
          <div className="mb-2 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400">
            <Lock className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
            <span>Langganan tamat. Semua tab dikunci — sila subscribe di <b>Billing</b>.</span>
          </div>
        )}
        <div className={cn('space-y-1', frozen && 'pointer-events-none select-none opacity-40')}>
        {/* Client home (Dashboard). Hidden for admin — the platform owner has
            no personal order dashboard, only cross-client reporting. */}
        {!isAdmin && !isHr && (
          <Link
            to="/dashboard"
            title={collapsed ? 'Dashboard' : undefined}
            onClick={handleNavClick}
            className={navLink(isDashboardActive, collapsed)}
          >
            <LayoutDashboard className="w-5 h-5" />
            {!collapsed && <span className="text-sm">Dashboard</span>}
          </Link>
        )}

        {/* Admin reporting nav — flat, no order-entry. */}
        {isAdmin && adminItems.map((item) => (
          <Link
            key={item.path}
            to={item.path}
            title={collapsed ? item.label : undefined}
            onClick={handleNavClick}
            className={navLink((isItemActive(item.path) || (item.path === '/dashboard/admin/clients' && isDashboardActive)), collapsed)}
          >
            {item.icon}
            {!collapsed && <span className="text-sm">{item.label}</span>}
          </Link>
        ))}

        {/* Role groups (clients only) */}
        {roleGroups.map((group) => {
          const isExpanded = expandedGroups.has(group.key);
          // Pending Tracking hidden (collapsed group / icon-only sidebar) → the alert shows on the group.
          const groupAlert = newProblems > 0 && (collapsed || !isExpanded) && group.items.some((i) => i.path === PENDING_TRACKING_PATH);
          return (
            <div key={group.key} className="pt-1">
              <button
                type="button"
                onClick={() => toggleGroup(group.key)}
                title={collapsed ? group.label : undefined}
                className={cn(
                  'w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition-all duration-200 text-foreground/80 hover:bg-card/70 hover:text-foreground',
                  collapsed && 'justify-center px-2'
                )}
              >
                {collapsed ? (
                  <span className="relative">
                    {group.icon}
                    {groupAlert && <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-red-500 motion-safe:animate-pulse" />}
                  </span>
                ) : group.icon}
                {!collapsed && (
                  <>
                    <span className="font-medium flex-1 text-left">{group.label}</span>
                    {groupAlert && <ProblemBadge n={newProblems} />}
                    <ChevronDown className={cn('w-4 h-4 text-muted-foreground transition-transform duration-200', !isExpanded && '-rotate-90')} />
                  </>
                )}
              </button>

              {isExpanded && !collapsed && (
                <div className="mt-1 ml-[1.35rem] pl-3 border-l border-border space-y-0.5 animate-in fade-in-0 slide-in-from-top-1 duration-200">
                  {group.items.map((item) => (
                    <Link
                      key={item.path}
                      to={item.path}
                      onClick={handleNavClick}
                      className={navLink(isItemActive(item.path), false, true)}
                    >
                      {item.icon}
                      <span className="text-sm">{item.label}</span>
                      {item.path === PENDING_TRACKING_PATH && newProblems > 0 && <ProblemBadge n={newProblems} />}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {/* Marketers: Salary as a standalone tab — below the Marketer group,
            above Integration. */}
        {isMarketer && (
          <Link
            to="/dashboard/account/salary"
            title={collapsed ? 'Salary' : undefined}
            onClick={handleNavClick}
            className={navLink(isItemActive('/dashboard/account/salary'), collapsed)}
          >
            <Wallet className="w-5 h-5" />
            {!collapsed && <span className="text-sm">Salary</span>}
          </Link>
        )}

        {/* Marketers: their own Report Profit (only their orders + spend). */}
        {isMarketer && (
          <Link
            to="/dashboard/account/report-profit"
            title={collapsed ? 'Report Profit' : undefined}
            onClick={handleNavClick}
            className={navLink(isItemActive('/dashboard/account/report-profit'), collapsed)}
          >
            <TrendingUp className="w-5 h-5" />
            {!collapsed && <span className="text-sm">Report Profit</span>}
          </Link>
        )}

        {/* Marketers with a team also see the Top Ranking leaderboard. */}
        {isMarketer && hasTeam && (
          <Link
            to="/dashboard/account/top-ranking"
            title={collapsed ? 'Top Ranking' : undefined}
            onClick={handleNavClick}
            className={navLink(isItemActive('/dashboard/account/top-ranking'), collapsed)}
          >
            <Trophy className="w-5 h-5" />
            {!collapsed && <span className="text-sm">Top Ranking</span>}
          </Link>
        )}

        {/* Notification — standalone, for HQ and marketer staff (staff see only
            their own orders via RLS). */}
        {!isAdmin && !isLogistic && !isHr && (
          <Link
            to="/dashboard/notification"
            title={collapsed ? 'Notification' : undefined}
            onClick={handleNavClick}
            className={navLink(isItemActive('/dashboard/notification'), collapsed)}
          >
            <Bell className="w-5 h-5" />
            {!collapsed && <span className="text-sm">Notification</span>}
          </Link>
        )}

        {/* Courier Settings — standalone (cross-cutting), sits above Integration. */}
        {!isAdmin && !isMarketer && !isLogistic && !isHr && (
          <Link
            to="/dashboard/logistics/courier-settings"
            title={collapsed ? 'Courier Settings' : undefined}
            onClick={handleNavClick}
            className={navLink(isItemActive('/dashboard/logistics/courier-settings'), collapsed)}
          >
            <Settings className="w-5 h-5" />
            {!collapsed && <span className="text-sm">Courier Settings</span>}
          </Link>
        )}

        {/* Integration — order channels (WooCommerce, Shoppego, OnPay, Convertly).
            Open to HQ (client) AND marketer staff so each can integrate their own
            store (webhook URL is scoped to the logged-in user's idstaff). */}
        {!isAdmin && !isLogistic && !isHr && (
          <Link
            to="/dashboard/integration"
            title={collapsed ? 'Integration' : undefined}
            onClick={handleNavClick}
            className={navLink(isItemActive('/dashboard/integration'), collapsed)}
          >
            <Plug className="w-5 h-5" />
            {!collapsed && <span className="text-sm">Integration</span>}
          </Link>
        )}

        {/* Open Ticket — client support submission. Admin handles tickets via
            the admin Tickets page instead. */}
        {!isAdmin && !isMarketer && !isLogistic && !isHr && (
          <Link
            to="/dashboard/tickets"
            title={collapsed ? 'Open Ticket' : undefined}
            onClick={handleNavClick}
            className={navLink(isItemActive('/dashboard/tickets'), collapsed)}
          >
            <Ticket className="w-5 h-5" />
            {!collapsed && <span className="text-sm">Open Ticket</span>}
          </Link>
        )}
        </div>
      </nav>

      {/* User Profile & Logout */}
      <div className="p-3 border-t border-border/70">
        <div className={cn('flex items-center gap-3 px-3 py-2.5 mb-2 rounded-xl bg-card shadow-sm ring-1 ring-border/60', collapsed && 'justify-center px-0 bg-transparent shadow-none ring-0')}>
          <div className="w-8 h-8 rounded-full bg-brand flex items-center justify-center text-sm font-semibold text-white flex-shrink-0 uppercase">
            {profile?.email?.charAt(0) || 'U'}
          </div>
          {!collapsed && (
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground truncate">{profile?.email || 'User'}</p>
              {profile?.idstaff && (
                <p className="text-xs text-muted-foreground truncate">ID: {profile.idstaff}</p>
              )}
              {!isAdmin && courierProvider !== 'own' && pdCredit.configured && (
                <p className="text-xs mt-0.5 flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <span className="truncate">
                    PD Credit: <span className="font-semibold">{pdCredit.credit != null ? `RM ${Number(pdCredit.credit).toFixed(2)}` : '—'}</span>
                  </span>
                  <button
                    type="button"
                    onClick={(e) => { e.preventDefault(); fetchPdCredit(); }}
                    title="Refresh PD credit"
                    className="text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <RefreshCw className={cn('w-3 h-3', pdCredit.loading && 'animate-spin')} />
                  </button>
                </p>
              )}
            </div>
          )}
        </div>
        <div className={cn(collapsed ? 'space-y-1' : 'flex gap-1')}>
        {/* Billing is a client concern (their subscription). Admin/staff don't subscribe. */}
        {!isAdmin && !isMarketer && !isLogistic && !isHr && (
          <Link
            to="/dashboard/billing"
            title={collapsed ? 'Billing' : undefined}
            onClick={onClose}
            className={footerLink(isItemActive('/dashboard/billing'), collapsed)}
          >
            <CreditCard className="w-5 h-5" />
            {!collapsed && <span>Billing</span>}
          </Link>
        )}
        <Link
          to="/dashboard/profile"
          title={collapsed ? 'Profile' : undefined}
          onClick={onClose}
          className={footerLink(isItemActive('/dashboard/profile'), collapsed)}
        >
          <UserCircle className="w-5 h-5" />
          {!collapsed && <span>Profile</span>}
        </Link>
        <button
          onClick={handleLogout}
          title={collapsed ? 'Logout' : undefined}
          className={cn(footerLink(false, collapsed), !collapsed && 'hover:text-red-600')}
        >
          <LogOut className="w-5 h-5" />
          {!collapsed && <span>Logout</span>}
        </button>
        </div>
      </div>
      </aside>
    </>
  );
};

export default Sidebar;
