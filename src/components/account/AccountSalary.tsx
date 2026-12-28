import React, { useState, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Calendar, Loader2, Filter, Wallet, Download, Users, Info, ChevronRight, ChevronDown, Package, Lock, LockOpen, DollarSign, RotateCcw, Coins, Percent, TrendingUp, PiggyBank } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import * as XLSX from 'xlsx';
import { supabase } from '@/integrations/supabase/client';
import { NOT_POSPADA_BOOKING, REJECTED } from '@/lib/pospada';
import { emptyBundleAgg, addBundleOrder, bundleCommission, bundleNettCommission, returnPostageRateFor, type BundleAgg, type ReturnPostageRule } from '@/lib/salaryBundle';
import { getMalaysiaStartOfMonth, getMalaysiaEndOfMonth, fetchAllRows, formatDMY } from '@/lib/utils';
import { useTeam } from '@/hooks/useTeam';
import { useProductFilter } from '@/hooks/useProductFilter';
import ProductFilter from '@/components/ProductFilter';
import { useAuth } from '@/context/AuthContext';
import { toast } from '@/hooks/use-toast';
import { FileText } from 'lucide-react';
import { bundleProductSkus } from '@/hooks/useProductFilter';

import UnappliedDateNote from '@/components/UnappliedDateNote';
import { PageHeader, StatCard, IconTile, CardsSkeleton, TableSkeleton, EmptyState, type Tone } from '@/components/common/SoftUI';

// Money stat cards: stack the icon above the value on phones and let long RM
// amounts wrap instead of being cut off.
const MONEY_CARD = 'flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-3';
const wrapVal = (v: React.ReactNode) => <span className="whitespace-normal">{v}</span>;
// Summary-card icon per label (presentation only).
const CARD_ICON: Record<string, React.ElementType> = {
  'Total Sales': DollarSign, 'Total Return': RotateCcw, 'Total Commission': Coins, 'Komisyen %': Percent,
  'Total Collection': Wallet, 'Total Nett Sales': DollarSign, 'Total Gross Profit': TrendingUp, 'Total Gross Profit (PNL)': TrendingUp,'Baki Profit': PiggyBank,
};

interface InvoiceSettings {
  company_name?: string | null;
  registration_no?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
}

interface Order {
  marketer_id_staff: string;
  total_sale: number;
  delivery_status: string;
  type_payment: string;
  date_payment: string | null;
  kurier: string;
  cost_baseproduct: number;
  cost_postage: number;
  commission_amount: number;
  date_order?: string;
  id_sale?: string | null;
  tracking_number?: string | null;
  name_customer?: string | null;
  seos?: string | null; // live courier parcel status (tracking webhook / poll)
}

interface Spend {
  marketer_id_staff: string;
  total_spend: number;
}

interface Tier { start: number; end: number | null; value: number; }

interface PnlConfig {
  revenue_basis: 'nett_sales' | 'collection' | 'komisyen_order';
  komisyen_basis: 'nett_sales' | 'collection';
  commission_mode: 'profit_sharing' | 'percent_direct';
  deduct_postage: boolean;
  deduct_product: boolean;
  deduct_spend: boolean;
  kpi_type: 'roas' | 'range_sales';
  tiers: Tier[];
  salary_team_view?: boolean; // tenant lets its marketers see the whole team's salary (e.g. akhirulnaim)
}

interface SalaryRow {
  idStaff: string;
  name: string;
  totalSales: number;
  returnSales: number;
  nettSales: number;
  collection: number;
  spend: number;
  costProduct: number;
  postage: number;
  revenue: number;
  base: number;
  roas: number;
  kpiValue: number;
  commissionPercent: number;
  commission: number; // total = mainCommission + every bundle Profit Sharing commission
  qualifyOrders: number;
  mainCommission?: number; // PNL Config part only (older lock snapshots don't have it)
  allSales?: number; // every order incl. bundle-% ones (Total Sales keseluruhan)
  allReturn?: number;
  pendingCod?: number; // COD still on the way: Shipped (owner 2026-12-04)
  allCollection?: number; // Collection of every order (PNL + bundle %)
  commissionNett?: number; // Collection basis only: the same commission worked out on Nett Sales
  extras?: ExtraCommission[]; // bundles paid on their own Profit Sharing % (e.g. Ajwa 30%)
  pospadaSales?: number; // "Campur Pospada": open bookings (Pospada date in the range, not processed yet)
  commissionCombined?: number; // the Nett Sales commission with those bookings counted as sales
  nettTax?: number; // owner's income from this staff's collected bundle-% orders ("NETT TAX" card)
  nettTaxCombined?: number; // the same on Nett Sales + open bookings ("NETT TAX Combine" card)
}

// Bundles with the same Profit Sharing %: percent × Collection − postage of those orders (RM10 per
// order, deducted in full after the % — owner 2026-12-04; was percent × (Collection − postage)).
interface ExtraCommission {
  label: string;
  percent: number;
  sales: number;
  basis: number; // Collection of that product's orders
  postage?: number; // postage charged to the team: the collected orders + the returned-COD charge (postageReturn)
  postageReturn?: number; // the part of `postage` charged on returned COD orders (owner 2026-12-28)
  returnOrders?: number; // returned COD orders charged
  orders: number;
  commission: number;
}

// Salary "Collection": Cash / Pickup = money already in, so it counts even when the parcel is returned
// (owner 2026-10-25). COD counts once delivered — Success — without waiting for the courier's remit
// (owner 2026-12-04; was: only once date_payment was set). A returned COD never counts.
const isSalaryCollected = (o: { type_payment?: string | null; kurier?: string | null; delivery_status?: string | null; date_payment?: string | null }) => {
  const isCod = o.type_payment === 'COD' || (o.kurier || '').includes('COD');
  if (!isCod) return true;
  return o.delivery_status === 'Success';
};

// Salary "Return" (owner 2026-11-04): only a returned COD. A Cash order is paid, so even when the
// parcel comes back it stays a sale (counted in Nett Sales and Collection) and is not a Return.
const isSalaryReturn = (o: { type_payment?: string | null; kurier?: string | null; delivery_status?: string | null }) =>
  o.delivery_status === 'Return' && (o.type_payment === 'COD' || (o.kurier || '').includes('COD'));

// Status badge colours in the Return / Pending COD order list.
const PARCEL_STATUS_CLASS: Record<string, string> = {
  Pending: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  Shipped: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  Success: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  Return: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
};
// Courier status that needs attention (same words as Logistic → Pending Tracking "Problematic").
const PARCEL_PROBLEM_RE = /problem|failed|gagal|unsuccess|unable|reject|reschedul|not available|no answer|wrong address|attempt|tidak dapat|return/i;

// Roles that don't earn sales commission — not listed on the Salary page.
const NON_SALES_ROLES = new Set(['logistic', 'hr']);

// "NETT TAX" card = the owner's own income from bundles with a Profit Sharing % (owner account id →
// % the brand HQ pays the owner, per product: first rule whose `sku` matches the bundle SKU, a rule
// without `sku` = every other product). Per order the owner keeps (HQ % − team %) × sale + its postage.
// akhirulnaim: Ajwa HQ pays 35%, team 30% → 5% + postage (owner 2026-11-18); Al Kaussar HQ pays the
// same 30% as the team → postage only (owner 2026-11-25). Owner only.
const NETT_TAX_HQ: Record<string, { pct: number; sku?: RegExp }[]> = {
  '95f2d1be-6608-4456-a721-9c0b6807bc63': [ // akhirulnaim@gmail.com
    { sku: /KAUS/i, pct: 30 }, // Al Kaussar (KAUSSAR-n / KAUSAR-n) — postage only
    { pct: 35 },               // Susu Ajwa
  ],
};

// Tenants (owner account id) whose team is charged part of the postage of a returned COD on bundle-%
// orders, and how much of it: it comes off the team's commission and goes to the owner's NETT TAX.
// akhirulnaim's team only, half the postage (owner 2026-12-28: "return sepatutnya cas ... only cas
// half of postage ... for aqilzace1234 only"). Any other tenant: no rule, a returned COD is left out.
// `from`: orders dated December 2026 onwards ("untuk December dan ke depan") — the months already
// paid keep their figures.
const RETURN_POSTAGE_RULE: Record<string, ReturnPostageRule> = {
  '95f2d1be-6608-4456-a721-9c0b6807bc63': { rate: 0.5, from: '2026-12-01' },
};

// Fixed monthly allowance the brand HQ pays a staff member directly (not the owner). The Commission
// column shows commission + allowance, with "Komisen RM x" and "+ Elaun RM y" underneath; the commission
// itself (r.commission, cards, Komisyen %, lock, slip, Excel) stays without it.
// Keyed by idstaff (the tenant prefix makes it unique). × the calendar months the From/To range covers.
// akhirulnaim: Badrul gets RM1,000 a month from HQ (owner 2026-12-04).
const STAFF_ALLOWANCE: Record<string, { amount: number; label: string }> = {
  'PO-NL237-8': { amount: 1000, label: 'Elaun HQ' }, // Badrul
};

const AccountSalary: React.FC = () => {
  const { members, nameByIdstaff, invoiceByIdstaff } = useTeam();
  const { profile } = useAuth();
  // A marketer sees ONLY their own row (own data) — unless the tenant turned on team view (see teamView).
  const isMarketer = profile?.role === 'marketer';
  const ownIdStaff = profile?.idstaff || '';

  const { data: config, isLoading: configLoading } = useQuery<PnlConfig | null>({
    queryKey: ['salary-pnl-config'],
    queryFn: async () => {
      const { data, error } = await (supabase as any).from('pnl_config').select('*').maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return { ...data, tiers: Array.isArray(data.tiers) ? data.tiers : [] } as PnlConfig;
    },
  });
  // Team view (PNL Config salary_team_view, owner 2026-12-04): a marketer sees every staff's row, not
  // only their own. RLS limits a marketer to their own orders/spends, so the team's rows come from the
  // salary_team_orders / salary_team_spends definer RPCs (they return nothing unless the tenant enabled it).
  const teamView = isMarketer && !!config?.salary_team_view;
  const sourceReady = !isMarketer || !configLoading; // a marketer waits for the config to pick the source

  const [pendingStart, setPendingStart] = useState(getMalaysiaStartOfMonth());
  const [pendingEnd, setPendingEnd] = useState(getMalaysiaEndOfMonth());
  const [startDate, setStartDate] = useState(getMalaysiaStartOfMonth());
  const [endDate, setEndDate] = useState(getMalaysiaEndOfMonth());
  // Staff-only: Month + Year to view the LOCKED commission (independent of From/To).
  // pending = what the dropdowns show; applied (lockMonth/lockYear) = after Filter.
  const [pendingLockMonth, setPendingLockMonth] = useState<string>(getMalaysiaStartOfMonth().slice(5, 7));
  const [pendingLockYear, setPendingLockYear] = useState<string>(getMalaysiaStartOfMonth().slice(0, 4));
  const [lockMonth, setLockMonth] = useState<string>(getMalaysiaStartOfMonth().slice(5, 7));
  const [lockYear, setLockYear] = useState<string>(getMalaysiaStartOfMonth().slice(0, 4));

  // Optional collection-date range (owner 2026-11-16). The sales (order date) range always applies;
  // when this is set too, an order only counts as Collection if it was collected inside it
  // (its payment / remit date, else the order date).
  const [pendingCollStart, setPendingCollStart] = useState('');
  const [pendingCollEnd, setPendingCollEnd] = useState('');
  const [collStart, setCollStart] = useState('');
  const [collEnd, setCollEnd] = useState('');
  const applyFilter = () => { setStartDate(pendingStart); setEndDate(pendingEnd); setCollStart(pendingCollStart); setCollEnd(pendingCollEnd); };
  const collFilterOn = !!(collStart || collEnd);
  const isCollected = (o: any) => {
    if (!isSalaryCollected(o)) return false;
    if (!collFilterOn) return true;
    const d = String(o.date_payment || o.date_order || '').slice(0, 10);
    return !!d && (!collStart || d >= collStart) && (!collEnd || d <= collEnd);
  };
  // Owner 2026-12-04: Pending COD = a COD that's Shipped (parcel still on the way). Delivered (Success)
  // COD is already Collection; an unshipped (Pending) order is only in Total Sales.
  const isPendingCod = (o: any) => o.delivery_status === 'Shipped' && !isSalaryCollected(o);
  // Return / Pending COD cell → the orders behind it. idStaff null = TOTAL row.
  type ListKind = 'return' | 'pcod';
  const [orderList, setOrderList] = useState<{ kind: ListKind; idStaff: string | null; name: string } | null>(null);
  // Main product ('' = all). Orders match by their bundle's products, spends by product name.
  const [productFilter, setProductFilter] = useState('');
  const { products: mainProducts, allProducts, product: selectedProduct, matchOrder, matchSpend } = useProductFilter(productFilter);
  const applyLockFilter = () => { setLockMonth(pendingLockMonth); setLockYear(pendingLockYear); };

  // In-app Bundle breakdown modal (Komisyen Order only) — same data as the slip.
  const [bundleModal, setBundleModal] = useState<{ idStaff: string; name: string } | null>(null);
  const [bundleGroups, setBundleGroups] = useState<BundleGroup[] | null>(null);
  const [bundleLoading, setBundleLoading] = useState(false);
  const [openBundleKey, setOpenBundleKey] = useState<string | null>(null);
  const openBundles = async (r: SalaryRow, frozen?: BundleGroup[]) => {
    setBundleModal({ idStaff: r.idStaff, name: r.name });
    setOpenBundleKey(null);
    if (frozen) { setBundleGroups(frozen); setBundleLoading(false); return; }
    setBundleGroups(null); setBundleLoading(true);
    const g = await loadBundleGroups(r.idStaff);
    setBundleGroups(g); setBundleLoading(false);
  };

  // ── Commission lock (HQ only) ───────────────────────────────────────────────
  const queryClient = useQueryClient();
  const [lockBusy, setLockBusy] = useState<string | null>(null);
  // Locks are keyed by MONTH (period 'YYYY-MM'), taken from the selected From date
  // — salary is paid monthly, so staff just view the month, no exact-date matching.
  // HQ: month of the selected From date. Staff: the Month+Year they picked.
  const lockPeriod = isMarketer ? `${lockYear}-${lockMonth}` : startDate.slice(0, 7);
  const lockMonthLabel = new Date(`${lockPeriod}-01T00:00:00`).toLocaleString('en-MY', { month: 'short', year: 'numeric' });
  const MONTH_OPTS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12']
    .map((m) => ({ v: m, l: new Date(`2020-${m}-01T00:00:00`).toLocaleString('en-MY', { month: 'short' }) }));
  const curYear = Number(getMalaysiaStartOfMonth().slice(0, 4));
  const YEAR_OPTS = [curYear - 2, curYear - 1, curYear, curYear + 1].map(String);
  interface SalaryLock { idstaff: string; period: string; commission: number; snapshot: any; locked_at: string; }
  // Locks are per product too (owner 2026-11-16): the product filter picks which locks you see
  // and take — "Semua Produk" = product_id null.
  const lockProductId = productFilter || null;
  const { data: locks = [] } = useQuery<SalaryLock[]>({
    queryKey: ['salary-locks', lockPeriod, isMarketer, lockProductId],
    queryFn: async () => {
      try {
        let q = (supabase as any).from('salary_lock')
          .select('idstaff, period, commission, snapshot, locked_at')
          .eq('period', lockPeriod);
        q = lockProductId ? q.eq('product_id', lockProductId) : q.is('product_id', null);
        const { data, error } = await q;
        if (error) throw error;
        return (data || []) as SalaryLock[];
      } catch (_e) { return []; } // table may not exist yet → no locks
    },
  });
  const lockByIdstaff = useMemo(() => new Map(locks.map((l) => [l.idstaff, l] as const)), [locks]);
  const myLock = ownIdStaff ? lockByIdstaff.get(ownIdStaff) : undefined;
  // A staff whose own commission HQ has locked for this period: they see the
  // frozen (Lock) columns instead of the still-drifting live commission.
  const staffLocked = isMarketer && !!myLock;
  // Show the Lock columns: to HQ whenever any lock exists, to a staff only when
  // their own row is locked.
  // Team view: like HQ, every staff's lock is shown (still no Lock/Unlock buttons for a marketer).
  const showLockCols = ((!isMarketer || teamView) && locks.length > 0) || staffLocked;

  // Freeze a staff's commission for the current period, snapshotting everything
  // the frozen Bundle/Slip views need (row, config flags, bundle groups).
  const lockRow = async (r: SalaryRow) => {
    if (!config) return;
    setLockBusy(r.idStaff);
    try {
      const groups = isKomisyenOrder ? await loadBundleGroups(r.idStaff) : null;
      const snapshot = {
        row: r, groups, isKomisyenOrder, isProfitSharing, isRoas, basisIsCollection, config,
        product: selectedProduct ? { id: selectedProduct.id, name: selectedProduct.name } : null,
        collection_range: collFilterOn ? { from: collStart || null, to: collEnd || null } : null,
      };
      const { error } = await (supabase as any).from('salary_lock').insert({
        idstaff: r.idStaff, period: lockPeriod, start_date: startDate, end_date: endDate, commission: r.commission, snapshot,
        product_id: lockProductId,
      });
      if (error) throw error;
      await queryClient.invalidateQueries({ queryKey: ['salary-locks', lockPeriod, isMarketer, lockProductId] });
      toast({
        title: `Komisyen dikunci (${lockMonthLabel}${selectedProduct ? ` · ${selectedProduct.name}` : ''})`,
        description: `${r.name} — RM ${formatNumber(r.commission)}`,
      });
    } catch (e: any) {
      toast({ title: 'Gagal lock', description: (e?.message || 'ralat') + ' (jadual salary_lock belum wujud?)', variant: 'destructive' });
    } finally { setLockBusy(null); }
  };
  const unlockRow = async (r: SalaryRow) => {
    setLockBusy(r.idStaff);
    try {
      let q = (supabase as any).from('salary_lock').delete()
        .eq('idstaff', r.idStaff).eq('period', lockPeriod);
      q = lockProductId ? q.eq('product_id', lockProductId) : q.is('product_id', null);
      const { error } = await q;
      if (error) throw error;
      await queryClient.invalidateQueries({ queryKey: ['salary-locks', lockPeriod, isMarketer, lockProductId] });
      toast({ title: 'Kunci dibuka', description: `${r.name} — ikut nilai semasa semula` });
    } catch (e: any) {
      toast({ title: 'Gagal buka kunci', description: e?.message || 'ralat', variant: 'destructive' });
    } finally { setLockBusy(null); }
  };

  const { data: allOrders = [], isLoading: ordersLoading } = useQuery<Order[]>({
    queryKey: ['salary-orders', startDate, endDate, teamView],
    enabled: sourceReady,
    queryFn: async () => {
      if (teamView) {
        return (await fetchAllRows(() =>
          (supabase as any).rpc('salary_team_orders', { p_start: startDate, p_end: endDate }))) as Order[];
      }
      const data = await fetchAllRows(() =>
        (supabase as any)
          .from('customer_purchases')
          .select('marketer_id_staff, total_sale, delivery_status, type_payment, date_order, date_payment, kurier, cost_baseproduct, cost_postage, commission_amount, bundle_id, id_sale, tracking_number, name_customer, seos')
          .or(NOT_POSPADA_BOOKING) // Pospada booking ≠ sale until Processed
          .neq('delivery_status', REJECTED) // Rejected = never shipped, not a sale
          .gte('date_order', startDate)
          .lte('date_order', endDate)
      );
      return data as Order[];
    },
  });

  // "Campur Pospada" (owner 2026-11-22): open Pospada bookings whose Pospada date falls in the range.
  // They aren't sales yet (src/lib/pospada.ts) — shown only in their own columns, never in the paid commission.
  const [withPospada, setWithPospada] = useState(false);
  const { data: pospadaOrders = [] } = useQuery<Order[]>({
    queryKey: ['salary-pospada', startDate, endDate, teamView],
    enabled: withPospada && sourceReady,
    queryFn: async () => {
      if (teamView) {
        return (await fetchAllRows(() =>
          (supabase as any).rpc('salary_team_orders', { p_start: startDate, p_end: endDate, p_pospada: true }))) as Order[];
      }
      const data = await fetchAllRows(() =>
        (supabase as any)
          .from('customer_purchases')
          .select('marketer_id_staff, total_sale, delivery_status, type_payment, date_order, date_payment, kurier, cost_baseproduct, cost_postage, commission_amount, bundle_id, pospada_date')
          .not('pospada_date', 'is', null)
          .eq('delivery_status', 'Pending')
          .gte('pospada_date', startDate)
          .lte('pospada_date', endDate)
      );
      return data as Order[];
    },
  });

  const { data: spends = [], isLoading: spendsLoading } = useQuery<Spend[]>({
    queryKey: ['salary-spends', startDate, endDate, teamView],
    enabled: sourceReady,
    queryFn: async () => {
      if (teamView) {
        return (await fetchAllRows(() =>
          (supabase as any).rpc('salary_team_spends', { p_start: startDate, p_end: endDate }))) as Spend[];
      }
      const data = await fetchAllRows(() =>
        (supabase as any)
          .from('spends')
          .select('marketer_id_staff, total_spend, product')
          .gte('tarikh_spend', startDate)
          .lte('tarikh_spend', endDate)
      );
      return data as Spend[];
    },
  });

  const { data: invoiceSettings } = useQuery<InvoiceSettings | null>({
    queryKey: ['salary-invoice-settings'],
    queryFn: async () => {
      const { data } = await (supabase as any).from('invoice_settings').select('company_name, registration_no, address, phone, email, website').limit(1).maybeSingle();
      return (data || null) as InvoiceSettings | null;
    },
  });

  // Bundle id → name, for the Produk column of the Return / Pending COD order list.
  const { data: bundleNames = new Map<string, string>() } = useQuery({
    queryKey: ['salary-bundle-names'],
    queryFn: async () => {
      const data = await fetchAllRows(() => (supabase as any).from('logistic_bundles').select('id, name'));
      return new Map<string, string>((data || []).map((b: any) => [b.id, b.name || '']));
    },
  });

  // Bundles with their own Profit Sharing % (Logistic → Bundle, optional). No column yet → none.
  const { data: psBundles = new Map<string, { pct: number; sku: string }>() } = useQuery({
    queryKey: ['salary-ps-bundles'],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from('logistic_bundles').select('id, sku, profit_share_percent').not('profit_share_percent', 'is', null);
      if (error) return new Map<string, { pct: number; sku: string }>();
      return new Map<string, { pct: number; sku: string }>(
        (data || []).map((b: any) => [b.id, { pct: Number(b.profit_share_percent) || 0, sku: b.sku || '' }]),
      );
    },
  });

  const isLoading = ordersLoading || spendsLoading || configLoading;

  const formatNumber = (v: number) =>
    new Intl.NumberFormat('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
  const fmtRM = (v: number) => `RM ${formatNumber(v)}`;

  const isRoas = config?.kpi_type === 'roas';
  const isKomisyenOrder = config?.revenue_basis === 'komisyen_order';
  const isProfitSharing = config?.commission_mode === 'profit_sharing';
  // Which revenue figure is the "basis" for this config.
  const basisIsCollection = isKomisyenOrder
    ? config?.komisyen_basis === 'collection'
    : config?.revenue_basis === 'collection';

  // PNL Config = Profit Sharing → a bundle with its own % is paid on that instead:
  // % × Collection − postage of its orders (Cash, even if returned, + COD Success). Other bundles follow PNL Config.
  // One group per % (e.g. every Ajwa bundle at 30% → "Bundle 30%").
  // Collection basis: also show the commission worked out on Nett Sales (owner 2026-10-25).
  const showNettComm = !!config && config.revenue_basis === 'collection';
  const bundleShareOn = config?.commission_mode === 'profit_sharing' && config?.revenue_basis !== 'komisyen_order';
  const productRules = useMemo(() => {
    if (!bundleShareOn) return [] as { label: string; percent: number }[];
    const pcts = [...new Set([...psBundles.values()].map((b) => b.pct))].sort((a, b) => b - a);
    return pcts.map((p) => ({ label: `Bundle ${p}%`, percent: p }));
  }, [bundleShareOn, psBundles]);
  const ruleOfOrder = (o: any) => {
    if (!productRules.length || !o.bundle_id) return -1;
    const b = psBundles.get(o.bundle_id);
    return b ? productRules.findIndex((r) => r.percent === b.pct) : -1;
  };
  // NETT TAX (owner's own login only): the owner's cut of a bundle-% order = HQ % of its product − team %.
  const nettTaxRules = !isMarketer ? NETT_TAX_HQ[profile?.id || ''] : undefined;
  // The tenant = the owner's own id, or a staff member's parent. Staff must see the same commission.
  const returnPostageRule = RETURN_POSTAGE_RULE[profile?.parentUserId || profile?.id || ''];
  const ownerMarginPct = (o: any): number => {
    const b = nettTaxRules && o.bundle_id ? psBundles.get(o.bundle_id) : undefined;
    if (!b) return 0;
    const hq = nettTaxRules!.find((r) => !r.sku || r.sku.test(b.sku))?.pct ?? 0;
    return Math.max(0, hq - b.pct);
  };
  // Ads of a product sold in those bundles aren't deducted from the PNL calc either.
  const psProductNames = useMemo(() => {
    const skus = new Set<string>();
    psBundles.forEach((b) => bundleProductSkus(b.sku).forEach((s) => skus.add(s)));
    // Spend rows store the product SKU (older rows the name) → keep both.
    return new Set(allProducts.filter((p) => skus.has((p.sku || '').trim().toLowerCase()))
      .flatMap((p) => [p.name.trim().toLowerCase(), (p.sku || '').trim().toLowerCase()]));
  }, [psBundles, allProducts]);
  const ruleOfSpend = (s: any) => (productRules.length && psProductNames.has((s.product || '').trim().toLowerCase()) ? 0 : -1);

  const productOrders = useMemo(() => allOrders.filter((o: any) => matchOrder(o)), [allOrders, productFilter, selectedProduct, matchOrder]);
  const productSpends = useMemo(() => spends.filter((s: any) => matchSpend(s)), [spends, productFilter, selectedProduct]);
  const productPospada = useMemo(
    () => (withPospada ? pospadaOrders.filter((o: any) => matchOrder(o)) : []),
    [withPospada, pospadaOrders, productFilter, selectedProduct, matchOrder],
  );

  const salaryRows = useMemo<SalaryRow[]>(() => {
    if (!config) return [];
    const agg: Record<string, { totalSales: number; returnSales: number; collection: number; spend: number; costProduct: number; postage: number; costProductColl: number; postageColl: number; komNett: number; komColl: number; cntNett: number; cntColl: number }> = {};
    const ensure = (id: string) => (agg[id] ||= { totalSales: 0, returnSales: 0, collection: 0, spend: 0, costProduct: 0, postage: 0, costProductColl: 0, postageColl: 0, komNett: 0, komColl: 0, cntNett: 0, cntColl: 0 });

    // Orders of a product paid on its own rule skip the PNL calc entirely.
    // tax / taxAll = owner's NETT TAX from the collected orders / from every order counted as a sale.
    // The rules live in src/lib/salaryBundle.ts (tested there).
    const ruleAgg: Record<string, BundleAgg[]> = {};
    const ensureRule = (id: string) => (ruleAgg[id] ||= productRules.map(() => emptyBundleAgg()));

    // Whole-picture numbers per staff, every order (PNL + bundle %): Total Sales, Return,
    // and COD delivered but not yet collected (same as Finance → Pending COD Collection).
    const overall: Record<string, { sales: number; ret: number; pcod: number; coll: number }> = {};

    productOrders.forEach((o) => {
      const id = o.marketer_id_staff || '';
      if (!id) return;
      const ov = (overall[id] ||= { sales: 0, ret: 0, pcod: 0, coll: 0 });
      const s = Number(o.total_sale) || 0;
      ov.sales += s;
      if (isSalaryReturn(o)) ov.ret += s;
      // Collection (all products): Cash + delivered (Success) COD. Pending COD = COD still Shipped.
      // Unshipped (Pending) orders are in Total Sales only.
      if (isCollected(o)) ov.coll += s;
      else if (isPendingCod(o)) ov.pcod += s;
      const ri = ruleOfOrder(o);
      if (ri >= 0) {
        addBundleOrder(ensureRule(id)[ri], {
          sale: Number(o.total_sale) || 0,
          postage: Number(o.cost_postage) || 0,
          collected: isCollected(o),      // Cash (even if returned) + COD Success
          codReturn: isSalaryReturn(o),   // a returned COD: no sale; part of its postage is charged when the tenant says so
          ownerMarginPct: ownerMarginPct(o),
        }, returnPostageRateFor(returnPostageRule, o.date_order));
        return;
      }
      const a = ensure(id);
      const sale = Number(o.total_sale) || 0;
      const comm = Number(o.commission_amount) || 0;
      a.totalSales += sale;
      if (isSalaryReturn(o)) a.returnSales += sale;
      else { a.komNett += comm; a.cntNett += 1; }            // basis "Total Sales − Return": all except Return
      if (isCollected(o)) { a.collection += sale; a.komColl += comm; a.cntColl += 1; } // basis "Collection": collected only
      // Nett Sales basis: costs follow the orders counted as sales (owner 2026-11-04) — a returned COD's
      // product cost / postage aren't deducted, same as Collection only deducts collected orders.
      if (!isSalaryReturn(o)) {
        a.costProduct += Number(o.cost_baseproduct) || 0;
        a.postage += Number(o.cost_postage) || 0;
      }
      // Collection basis: costs follow the same orders as the sales counted (collected only);
      // an order's cost comes in once it's collected.
      if (isCollected(o)) {
        a.costProductColl += Number(o.cost_baseproduct) || 0;
        a.postageColl += Number(o.cost_postage) || 0;
      }
    });
    productSpends.forEach((s) => {
      const id = s.marketer_id_staff || '';
      if (!id) return;
      if (ruleOfSpend(s) >= 0) return; // that product's ads aren't deducted from the PNL calc
      ensure(id).spend += Number(s.total_spend) || 0;
    });

    // Open Pospada bookings ("Campur Pospada"), split like the orders: bundle-% ones vs the PNL part.
    type PosAgg = { sales: number; pnlSales: number; pnlPost: number; pnlProduct: number; rule: { sales: number; post: number; tax: number }[] };
    const pos: Record<string, PosAgg> = {};
    productPospada.forEach((o) => {
      const id = o.marketer_id_staff || '';
      if (!id) return;
      const p = (pos[id] ||= { sales: 0, pnlSales: 0, pnlPost: 0, pnlProduct: 0, rule: productRules.map(() => ({ sales: 0, post: 0, tax: 0 })) });
      const sale = Number(o.total_sale) || 0;
      const post = Number(o.cost_postage) || 0;
      p.sales += sale;
      const ri = ruleOfOrder(o);
      if (ri >= 0) { p.rule[ri].sales += sale; p.rule[ri].post += post; p.rule[ri].tax += (sale * ownerMarginPct(o)) / 100 + post; }
      else { p.pnlSales += sale; p.pnlPost += post; p.pnlProduct += Number(o.cost_baseproduct) || 0; }
    });

    // Sales staff only — Logistic and HR don't earn sales commission.
    const staff = members.filter((m) => !m.is_client && m.is_active !== false && !NON_SALES_ROLES.has(m.role || '') && (!isMarketer || teamView || m.idstaff === ownIdStaff));

    const matchTier = (kpi: number): Tier | null =>
      config.tiers.find((t) => kpi >= t.start && (t.end == null || kpi <= t.end)) || null;

    const komOrder = config.revenue_basis === 'komisyen_order';
    const collBasis = komOrder ? config.komisyen_basis === 'collection' : config.revenue_basis === 'collection';

    const rows = staff.map((m) => {
      const a = agg[m.idstaff] || { totalSales: 0, returnSales: 0, collection: 0, spend: 0, costProduct: 0, postage: 0, costProductColl: 0, postageColl: 0, komNett: 0, komColl: 0, cntNett: 0, cntColl: 0 };
      const nettSales = a.totalSales - a.returnSales;
      const roas = a.spend > 0 ? a.totalSales / a.spend : 0;
      const qualifyOrders = collBasis ? a.cntColl : a.cntNett;
      const extras: ExtraCommission[] = productRules.map((rule, i) => {
        const ra = ruleAgg[m.idstaff]?.[i] || emptyBundleAgg();
        // Owner 2026-12-04: % × Collection, then minus the full postage of those collected orders
        // (RM10 per order). With HQ paying the owner 35%, NETT TAX = 5% + that postage.
        // Owner 2026-12-28: half the postage of a returned COD is charged too (postReturn).
        return {
          label: rule.label, percent: rule.percent, sales: ra.sales, basis: ra.coll, orders: ra.cnt,
          postage: ra.post + ra.postReturn, postageReturn: ra.postReturn, returnOrders: ra.cntReturn,
          commission: bundleCommission(ra, rule.percent),
        };
      });
      const extraCommission = extras.reduce((s, e) => s + e.commission, 0);
      const ov = overall[m.idstaff] || { sales: 0, ret: 0, pcod: 0, coll: 0 };
      const whole = { allSales: ov.sales, allReturn: ov.ret, pendingCod: ov.pcod, allCollection: ov.coll };

      // Komisyen Order: commission = sum of per-bundle komisyen for qualifying orders.
      if (komOrder) {
        const mainCommission = config.komisyen_basis === 'collection' ? a.komColl : a.komNett;
        return {
          ...whole,
          idStaff: m.idstaff, name: nameByIdstaff.get(m.idstaff) || m.name || m.idstaff,
          totalSales: a.totalSales, returnSales: a.returnSales, nettSales,
          collection: a.collection, spend: a.spend, costProduct: a.costProduct, postage: a.postage,
          revenue: 0, base: 0, roas, kpiValue: 0, commissionPercent: 0,
          commission: mainCommission + extraCommission, mainCommission, extras, qualifyOrders,
        };
      }

      const revenue = config.revenue_basis === 'collection' ? a.collection : nettSales;
      // Collection basis → product cost & postage of the collected orders only (owner 2026-10-25).
      const costProduct = config.revenue_basis === 'collection' ? a.costProductColl : a.costProduct;
      const postage = config.revenue_basis === 'collection' ? a.postageColl : a.postage;
      const kpiValue = config.kpi_type === 'roas' ? roas : revenue;
      const tier = matchTier(kpiValue);
      const commissionPercent = tier?.value || 0;
      const base = config.commission_mode === 'percent_direct'
        ? revenue
        : revenue
            - (config.deduct_postage ? postage : 0)
            - (config.deduct_product ? costProduct : 0)
            - (config.deduct_spend ? a.spend : 0);
      const mainCommission = tier ? (base * commissionPercent) / 100 : 0;

      // The commission on Nett Sales (Sales − Return) — PNL part with the costs of the orders counted as
      // sales, plus bundle % × (sales − return) − postage. `add` = extra not-yet-sales (open Pospada bookings).
      const nettCommission = (add?: PosAgg) => {
        const ns = nettSales + (add?.pnlSales || 0);
        const roasN = a.spend > 0 ? (a.totalSales + (add?.pnlSales || 0)) / a.spend : 0;
        const tierN = matchTier(config.kpi_type === 'roas' ? roasN : ns);
        const baseN = config.commission_mode === 'percent_direct'
          ? ns
          : ns
              - (config.deduct_postage ? a.postage + (add?.pnlPost || 0) : 0)
              - (config.deduct_product ? a.costProduct + (add?.pnlProduct || 0) : 0)
              - (config.deduct_spend ? a.spend : 0);
        const mainN = tierN ? (baseN * tierN.value) / 100 : 0;
        const extraN = productRules.reduce((s, rule, i) =>
          s + bundleNettCommission(ruleAgg[m.idstaff]?.[i], rule.percent, add?.rule[i]), 0);
        return mainN + extraN;
      };
      // Side-by-side figure when the basis is Collection (owner 2026-10-25).
      const commissionNett = config.revenue_basis === 'collection' ? nettCommission() : undefined;
      // "Campur Pospada": the same Nett Sales commission with the open bookings counted as sales.
      const p = pos[m.idstaff];
      const pospada = withPospada
        ? {
            pospadaSales: p?.sales || 0,
            commissionCombined: nettCommission(p),
            nettTaxCombined: productRules.reduce((s, _, i) => s + (ruleAgg[m.idstaff]?.[i]?.taxAll || 0) + (p?.rule[i]?.tax || 0), 0),
          }
        : {};
      const nettTax = productRules.reduce((s, _, i) => s + (ruleAgg[m.idstaff]?.[i]?.tax || 0), 0);
      return {
        ...pospada,
        ...whole,
        idStaff: m.idstaff, name: nameByIdstaff.get(m.idstaff) || m.name || m.idstaff,
        totalSales: a.totalSales, returnSales: a.returnSales, nettSales,
        collection: a.collection, spend: a.spend, costProduct, postage,
        revenue, base, roas, kpiValue, commissionPercent,
        commission: mainCommission + extraCommission, mainCommission, extras, qualifyOrders,
        commissionNett, nettTax,
      };
    });
    return rows.sort((x, y) => y.commission - x.commission);
  }, [productOrders, productSpends, productPospada, withPospada, members, nameByIdstaff, config, isMarketer, teamView, ownIdStaff, productRules, psBundles, psProductNames, collStart, collEnd, nettTaxRules, returnPostageRule]);

  const totals = useMemo(() => salaryRows.reduce(
    (acc, r) => ({
      totalSales: acc.totalSales + r.totalSales,
      nettSales: acc.nettSales + r.nettSales,
      collection: acc.collection + r.collection,
      returnSales: acc.returnSales + r.returnSales,
      spend: acc.spend + r.spend,
      costProduct: acc.costProduct + r.costProduct,
      postage: acc.postage + r.postage,
      base: acc.base + r.base,
      commission: acc.commission + r.commission,
      mainCommission: acc.mainCommission + (r.mainCommission ?? r.commission),
      qualifyOrders: acc.qualifyOrders + r.qualifyOrders,
      extras: acc.extras.map((v, i) => v + (r.extras?.[i]?.commission || 0)),
      extrasBasis: acc.extrasBasis.map((v, i) => v + (r.extras?.[i]?.basis || 0)),
      extrasPostage: acc.extrasPostage.map((v, i) => v + (r.extras?.[i]?.postage || 0)),
      extrasPostageReturn: acc.extrasPostageReturn.map((v, i) => v + (r.extras?.[i]?.postageReturn || 0)),
      allSales: acc.allSales + (r.allSales ?? r.totalSales),
      allReturn: acc.allReturn + (r.allReturn ?? r.returnSales),
      pendingCod: acc.pendingCod + (r.pendingCod ?? 0),
      allCollection: acc.allCollection + (r.allCollection ?? r.collection),
      commissionNett: acc.commissionNett + (r.commissionNett ?? 0),
      pospadaSales: acc.pospadaSales + (r.pospadaSales ?? 0),
      commissionCombined: acc.commissionCombined + (r.commissionCombined ?? 0),
      nettTax: acc.nettTax + (r.nettTax ?? 0),
      nettTaxCombined: acc.nettTaxCombined + (r.nettTaxCombined ?? 0),
    }),
    {
      totalSales: 0, nettSales: 0, collection: 0, returnSales: 0, spend: 0, costProduct: 0, postage: 0, base: 0, commission: 0, mainCommission: 0, qualifyOrders: 0,
      allSales: 0, allReturn: 0, pendingCod: 0, allCollection: 0, commissionNett: 0, pospadaSales: 0, commissionCombined: 0,
      nettTax: 0, nettTaxCombined: 0,
      extras: productRules.map(() => 0), extrasBasis: productRules.map(() => 0), extrasPostage: productRules.map(() => 0), extrasPostageReturn: productRules.map(() => 0),
    },
  ), [salaryRows, productRules]);

  // Orders behind a clicked Return / Pending COD figure — same orders and rules as the table cell.
  const orderListRows = useMemo(() => {
    if (!orderList) return [];
    const ids = orderList.idStaff ? new Set([orderList.idStaff]) : new Set(salaryRows.map((r) => r.idStaff));
    return productOrders
      .filter((o: any) => ids.has(o.marketer_id_staff || '') && (orderList.kind === 'return' ? isSalaryReturn(o) : isPendingCod(o)))
      .sort((a: any, b: any) => String(a.date_order || '').localeCompare(String(b.date_order || '')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderList, productOrders, salaryRows, collStart, collEnd]);

  // Effective commission rate = payout ÷ the revenue that generated it. The CEO
  // metric for "how expensive is this staff".
  const pctOf = (comm: number, basis: number) => (basis > 0 ? `${((comm / basis) * 100).toFixed(1)}%` : '—');
  const totalBasis = basisIsCollection ? totals.collection : totals.nettSales;

  // HQ allowance (STAFF_ALLOWANCE) for the calendar months the applied From/To range covers (a full month = 1).
  const allowanceMonths = useMemo(() => {
    const [sy, sm] = startDate.split('-').map(Number);
    const [ey, em] = endDate.split('-').map(Number);
    return Math.max(1, (ey - sy) * 12 + (em - sm) + 1);
  }, [startDate, endDate]);
  const allowanceOf = (idStaff: string) => (STAFF_ALLOWANCE[idStaff]?.amount || 0) * allowanceMonths;
  const allowanceTotal = salaryRows.reduce((s, r) => s + allowanceOf(r.idStaff), 0);

  // Build the columns shown, driven entirely by the PNL config.
  type Col ={ key: string; label: string; align: 'left' | 'right'; headClass?: string; cell: (r: SalaryRow) => React.ReactNode; total?: React.ReactNode };
  const columns: Col[] = useMemo(() => {
    if (!config) return [];
    const cols: Col[] = [
      { key: 'id', label: 'ID Staff', align: 'left', cell: (r) => <span className="font-mono">{r.idStaff}</span> },
      { key: 'name', label: 'Nama', align: 'left', cell: (r) => r.name },
    ];
    // Whole picture (every order, bundle-% ones included): Total Sales, Return (+ % of sales), Pending COD.
    const retPct = (ret: number, sales: number) => (sales > 0 ? `${((ret / sales) * 100).toFixed(1)}%` : '0%');
    const allSalesCol: Col = { key: 'all', label: 'Total Sales', align: 'right', headClass: 'text-foreground', cell: (r) => <span className="font-semibold">{fmtRM(r.allSales ?? r.totalSales)}</span>, total: fmtRM(totals.allSales) };
    // Return / Pending COD amounts open the list of those orders (tracking, jualan, status).
    const listBtn = (amount: number, kind: ListKind, idStaff: string | null, name: string, children: React.ReactNode) =>
      amount > 0 ? (
        <button type="button" onClick={() => setOrderList({ kind, idStaff, name })} title="Klik untuk lihat order"
          className="text-right underline decoration-dotted underline-offset-4 hover:opacity-80 transition-opacity">
          {children}
        </button>
      ) : children;
    const allReturnCol: Col = {
      key: 'allret', label: 'Return', align: 'right', headClass: 'text-red-600 dark:text-red-400',
      cell: (r) => {
        const ret = r.allReturn ?? r.returnSales;
        return <span className="text-red-600 dark:text-red-400">{listBtn(ret, 'return', r.idStaff, r.name, fmtRM(ret))}<span className="block text-[11px] text-muted-foreground">{retPct(ret, r.allSales ?? r.totalSales)} dari sales</span></span>;
      },
      total: <span className="text-red-600 dark:text-red-400">{listBtn(totals.allReturn, 'return', null, 'Semua staff', fmtRM(totals.allReturn))}<span className="block text-[11px] font-normal text-muted-foreground">{retPct(totals.allReturn, totals.allSales)} dari sales</span></span>,
    };
    const pendingCodCol: Col = {
      key: 'pcod', label: 'Pending COD', align: 'right', headClass: 'text-amber-600 dark:text-amber-400',
      cell: (r) => <span className="text-amber-600 dark:text-amber-400">{listBtn(r.pendingCod ?? 0, 'pcod', r.idStaff, r.name, fmtRM(r.pendingCod ?? 0))}</span>,
      total: <span className="text-amber-600 dark:text-amber-400">{listBtn(totals.pendingCod, 'pcod', null, 'Semua staff', fmtRM(totals.pendingCod))}</span>,
    };
    cols.push(allSalesCol, allReturnCol, pendingCodCol);
    // Collection of every order (alongside Return / Pending COD). Skipped when it
    // would repeat the PNL Collection column (Collection basis, no bundle %).
    const showAllColl = productRules.length > 0 || !basisIsCollection || isKomisyenOrder;
    if (showAllColl) cols.push({
      key: 'allcoll', label: 'Collection', align: 'right', headClass: 'text-green-600 dark:text-green-400',
      cell: (r) => <span className="text-green-600 dark:text-green-400">{fmtRM(r.allCollection ?? r.collection)}</span>,
      total: <span className="text-green-600 dark:text-green-400">{fmtRM(totals.allCollection)}</span>,
    });
    const nettCol: Col = { key: 'nett', label: productRules.length ? 'Nett Sales (PNL)' : 'Nett Sales', align: 'right', cell: (r) => fmtRM(r.nettSales), total: fmtRM(totals.nettSales) };
    const collCol: Col = { key: 'coll', label: showAllColl ? 'Collection (PNL)' : 'Collection', align: 'right', headClass: 'text-green-600 dark:text-green-400', cell: (r) => <span className="text-green-600 dark:text-green-400">{fmtRM(r.collection)}</span>, total: <span className="text-green-600 dark:text-green-400">{fmtRM(totals.collection)}</span> };
    const spendCol: Col = { key: 'spend', label: 'Spend', align: 'right', headClass: 'text-red-600 dark:text-red-400', cell: (r) => <span className="text-red-600 dark:text-red-400">{fmtRM(r.spend)}</span>, total: <span className="text-red-600 dark:text-red-400">{fmtRM(totals.spend)}</span> };
    const productCol: Col = { key: 'product', label: 'Cost Product', align: 'right', cell: (r) => fmtRM(r.costProduct), total: fmtRM(totals.costProduct) };
    // Postage = the PNL part + every bundle-% group's postage (deducted from that group's commission),
    // so staff see the full postage taken off them (owner 2026-12-04).
    // The PNL part counts only when PNL Config deducts postage (akhirulnaim turned it off for
    // Gluvera/Veroniq 2026-12-04 — product cost only), the bundle-% postage always.
    const bundlePost = (r: SalaryRow) => (r.extras || []).reduce((s, e) => s + (e.postage || 0), 0);
    const pnlPost = (v: number) => (config.deduct_postage ? v : 0);
    const postSplit = (pnl: number, perRule: number[]) => (perRule.some((v) => v > 0)
      ? <span className="block text-[11px] font-normal text-muted-foreground">{[
          ...productRules.map((rule, i) => (perRule[i] > 0 ? `${rule.label} ${fmtRM(perRule[i])}` : '')),
          pnl > 0 ? `PNL ${fmtRM(pnl)}` : '',
        ].filter(Boolean).join(' · ')}</span>
      : null);
    const postageCol: Col = {
      key: 'postage', label: 'Postage', align: 'right',
      cell: (r) => <span>{fmtRM(pnlPost(r.postage) + bundlePost(r))}{postSplit(pnlPost(r.postage), productRules.map((_, i) => r.extras?.[i]?.postage || 0))}</span>,
      total: <span>{fmtRM(pnlPost(totals.postage) + totals.extrasPostage.reduce((s, v) => s + v, 0))}{postSplit(pnlPost(totals.postage), totals.extrasPostage)}</span>,
    };
    const grossCol: Col = { key: 'gross', label: 'Gross Profit', align: 'right', headClass: 'text-blue-600 dark:text-blue-400', cell: (r) => <span className="text-blue-600 dark:text-blue-400">{fmtRM(r.base)}</span>, total: <span className="text-blue-600 dark:text-blue-400">{fmtRM(totals.base)}</span> };
    const roasCol: Col = { key: 'roas', label: 'ROAS', align: 'right', headClass: 'text-amber-600 dark:text-amber-400', cell: (r) => <span className="text-amber-600 dark:text-amber-400">{r.roas.toFixed(2)}x</span> };
    const pctCol: Col = { key: 'pct', label: 'Comm %', align: 'right', cell: (r) => `${r.commissionPercent}%` };
    // Staff with an HQ allowance: the figure = commission + allowance, with both shown underneath
    // (they're paid on different dates, so the commission alone must stay visible — owner 2026-12-04).
    const withAllow = (comm: number, allow: number, label: string) => (allow > 0
      ? <>{fmtRM(comm + allow)}<span className="block text-[11px] font-normal text-muted-foreground">Komisen {fmtRM(comm)}</span><span className="block text-[11px] font-normal text-muted-foreground">+ {label} {fmtRM(allow)}</span></>
      : fmtRM(comm));
    // Collection basis: the same commission on Nett Sales, shown next to it (owner 2026-10-25).
    // The HQ allowance is added here too, like the other commission columns (owner 2026-12-28).
    const commNettCol: Col = {
      key: 'commnett', label: 'Commission Nett Sales', align: 'right', headClass: 'text-purple-600 dark:text-purple-400 font-semibold',
      cell: (r) => <span className="font-bold text-purple-600 dark:text-purple-400">{withAllow(r.commissionNett ?? 0, allowanceOf(r.idStaff), STAFF_ALLOWANCE[r.idStaff]?.label || 'Elaun')}</span>,
      total: <span className="font-bold text-purple-600 dark:text-purple-400">{withAllow(totals.commissionNett, allowanceTotal, 'Elaun HQ')}</span>,
    };
    const commissionCol: Col = {
      key: 'commission', label: showNettComm ? 'Commission Collection' : 'Commission', align: 'right', headClass: 'text-primary font-semibold',
      cell: (r) => <span className="font-bold text-primary">{withAllow(r.commission, allowanceOf(r.idStaff), STAFF_ALLOWANCE[r.idStaff]?.label || 'Elaun')}</span>,
      total: <span className="font-bold text-primary">{withAllow(totals.commission, allowanceTotal, 'Elaun HQ')}</span>,
    };
    // Effective commission cost (payout ÷ the revenue basis) — the CEO's "how expensive" lens.
    const komPctCol: Col = { key: 'kompct', label: 'Komisyen %', align: 'right', headClass: 'text-muted-foreground', cell: (r) => pctOf(r.commission, basisIsCollection ? r.collection : r.nettSales), total: pctOf(totals.commission, totalBasis) };
    // Bundles with their own Profit Sharing % (e.g. Ajwa 30% × Collection − Postage) — one column per %.
    const ruleCols: Col[] = productRules.map((rule, i) => ({
      key: `rule${i}`,
      label: rule.label,
      align: 'right',
      headClass: 'text-emerald-600 dark:text-emerald-400',
      cell: (r) => (
        <span className="text-emerald-600 dark:text-emerald-400">
          {fmtRM(r.extras?.[i]?.commission || 0)}
          <span className="block text-[11px] text-muted-foreground">{rule.percent}% × {fmtRM(r.extras?.[i]?.basis || 0)} − pos {fmtRM(r.extras?.[i]?.postage || 0)}{(r.extras?.[i]?.postageReturn || 0) > 0 ? ` (termasuk return ${fmtRM(r.extras?.[i]?.postageReturn || 0)})` : ''}</span>
        </span>
      ),
      total: (
        <span className="text-emerald-600 dark:text-emerald-400">
          {fmtRM(totals.extras[i] || 0)}
          <span className="block text-[11px] font-normal text-muted-foreground">{rule.percent}% × {fmtRM(totals.extrasBasis[i] || 0)} − pos {fmtRM(totals.extrasPostage[i] || 0)}{(totals.extrasPostageReturn[i] || 0) > 0 ? ` (termasuk return ${fmtRM(totals.extrasPostageReturn[i] || 0)})` : ''}</span>
        </span>
      ),
    }));

    if (isKomisyenOrder) {
      // CEO view for a flat bundle-komisyen team: Total Sales, leakage (Return),
      // the collected figure when that's the basis, the payout and its effective
      // rate. No Bil. Order, no Baki Profit (there's no cost side here). Total Sales + Return are above.
      if (basisIsCollection) cols.push(collCol);
      cols.push(...ruleCols);
      cols.push(commissionCol);
      cols.push(komPctCol);
      return cols;
    }
    cols.push(basisIsCollection ? collCol : nettCol);
    if (isProfitSharing) {
      if (config.deduct_spend) cols.push(spendCol);
      if (config.deduct_product) cols.push(productCol);
      if (config.deduct_postage || productRules.length) cols.push(postageCol);
      cols.push(grossCol);
    }
    if (isRoas) cols.push(roasCol);
    cols.push(pctCol);
    cols.push(...ruleCols);
    cols.push(commissionCol);
    if (showNettComm) cols.push(commNettCol);
    // "Campur Pospada": open bookings, sales incl. them, and the Nett Sales commission incl. them.
    if (withPospada) {
      const combinedSales = (r: SalaryRow) => (r.allSales ?? r.totalSales) + (r.pospadaSales ?? 0);
      cols.push(
        { key: 'possales', label: 'Total Sales Pospada', align: 'right', headClass: 'text-cyan-600 dark:text-cyan-400', cell: (r) => <span className="text-cyan-600 dark:text-cyan-400">{fmtRM(r.pospadaSales ?? 0)}</span>, total: <span className="text-cyan-600 dark:text-cyan-400">{fmtRM(totals.pospadaSales)}</span> },
        { key: 'combsales', label: 'Combine Total Sales', align: 'right', headClass: 'text-foreground', cell: (r) => <span className="font-semibold">{fmtRM(combinedSales(r))}</span>, total: fmtRM(totals.allSales + totals.pospadaSales) },
        // HQ allowance added here too, shown the same way as Commission Collection (owner 2026-12-09, Badrul).
        { key: 'combcomm', label: 'Commission Combine Nett Sales', align: 'right', headClass: 'text-cyan-700 dark:text-cyan-300 font-semibold', cell: (r) => <span className="font-bold text-cyan-700 dark:text-cyan-300">{withAllow(r.commissionCombined ?? 0, allowanceOf(r.idStaff), STAFF_ALLOWANCE[r.idStaff]?.label || 'Elaun')}</span>, total: <span className="font-bold text-cyan-700 dark:text-cyan-300">{withAllow(totals.commissionCombined, allowanceTotal, 'Elaun HQ')}</span> },
      );
    }
    // Profit sharing: no "Baki Profit" column (owner hid it 2026-10-24).
    if (!isProfitSharing) cols.push(komPctCol);
    return cols;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- allowanceOf only reads allowanceMonths
  }, [config, totals, totalBasis, isKomisyenOrder, isProfitSharing, isRoas, basisIsCollection, productRules, showNettComm, withPospada, allowanceMonths, allowanceTotal]);

  // Summary cards, also config-driven.
  const cards = useMemo(() => {
    if (!config) return [];
    const out: { label: string; value: string; color: string; hint?: string }[] = [];
    const ruleCards = productRules.map((rule, i) => ({ label: `Komisyen ${rule.label}`, value: fmtRM(totals.extras[i] || 0), color: 'green' }));
    // NETT TAX — owner's income (owner's own login only, never staff), per order by product HQ %.
    const showNettTax = nettTaxRules != null && productRules.length > 0;
    // owner asked: no working line
    const nettTaxCard = showNettTax ? { label: 'NETT TAX', value: fmtRM(totals.nettTax), color: 'indigo' } : null;
    // "Campur Pospada": the same income if every Nett Sales order + open booking became collection
    // (pairs with the "Commission Combine Nett Sales" column).
    const nettTaxCombinedCard = showNettTax && withPospada
      ? { label: 'NETT TAX Combine', value: fmtRM(totals.nettTaxCombined), color: 'cyan' }
      : null;
    if (isKomisyenOrder) {
      out.push({ label: 'Total Sales', value: fmtRM(totals.totalSales), color: 'blue' });
      out.push({ label: 'Total Return', value: fmtRM(totals.returnSales), color: 'red' });
      out.push(...ruleCards);
      out.push({ label: 'Total Commission', value: fmtRM(totals.commission), color: 'amber' });
      out.push({ label: 'Komisyen %', value: pctOf(totals.commission, totalBasis), color: 'slate' });
      return out;
    }
    // With bundle-% groups (e.g. Ajwa) the PNL Collection leaves those bundles out, so the card shows
    // every collected order (= the Collection column); Gross Profit stays PNL-only (owner 2026-12-06).
    const cardColl = productRules.length ? totals.allCollection : totals.collection;
    out.push({ label: basisIsCollection ? 'Total Collection' : 'Total Nett Sales', value: fmtRM(basisIsCollection ? cardColl : totals.nettSales), color: basisIsCollection ? 'green' : 'blue' });
    if (isProfitSharing) out.push({ label: productRules.length ? 'Total Gross Profit (PNL)' : 'Total Gross Profit', value: fmtRM(totals.base), color: 'blue' });
    out.push(...ruleCards);
    out.push({ label: showNettComm ? 'Total Commission Collection' : 'Total Commission', value: fmtRM(totals.commission), color: 'amber' });
    if (showNettComm) out.push({ label: 'Total Commission Nett Sales', value: fmtRM(totals.commissionNett), color: 'purple' });
    // CEO lens: effective commission cost (percent direct). Profit sharing: no Baki Profit card (owner hid it).
    if (!isProfitSharing) out.push({ label: 'Komisyen %', value: pctOf(totals.commission, totalBasis), color: 'slate' });
    if (nettTaxCard) out.push(nettTaxCard); // last cards
    if (nettTaxCombinedCard) out.push(nettTaxCombinedCard);
    return out;
  }, [config, totals, totalBasis, isKomisyenOrder, isProfitSharing, basisIsCollection, productRules, showNettComm, nettTaxRules, withPospada]);

  const exportToXLSX = () => {
    const data = salaryRows.map((r, i) => {
      const row: Record<string, any> = { No: i + 1 };
      columns.forEach((c) => {
        if (c.key === 'id') row['ID Staff'] = r.idStaff;
        else if (c.key === 'name') row['Nama'] = r.name;
        else if (c.key === 'all') row['Total Sales'] = (r.allSales ?? r.totalSales).toFixed(2);
        else if (c.key === 'allret') {
          const ret = r.allReturn ?? r.returnSales; const sales = r.allSales ?? r.totalSales;
          row['Return'] = ret.toFixed(2);
          row['Return %'] = sales > 0 ? `${((ret / sales) * 100).toFixed(1)}%` : '0%';
        }
        else if (c.key === 'pcod') row['Pending COD'] = (r.pendingCod ?? 0).toFixed(2);
        else if (c.key === 'allcoll') row['Collection'] = (r.allCollection ?? r.collection).toFixed(2);
        else if (c.key === 'total') row['Total Sales'] = r.totalSales.toFixed(2);
        else if (c.key === 'nett') row['Nett Sales'] = r.nettSales.toFixed(2);
        else if (c.key === 'coll') row[c.label] = r.collection.toFixed(2);
        else if (c.key === 'return') row['Return'] = r.returnSales.toFixed(2);
        else if (c.key === 'spend') row['Spend'] = r.spend.toFixed(2);
        else if (c.key === 'product') row['Cost Product'] = r.costProduct.toFixed(2);
        else if (c.key === 'postage') row['Postage'] = ((config?.deduct_postage ? r.postage : 0) + (r.extras || []).reduce((s, e) => s + (e.postage || 0), 0)).toFixed(2);
        else if (c.key === 'gross') row['Gross Profit'] = r.base.toFixed(2);
        else if (c.key === 'roas') row['ROAS'] = r.roas.toFixed(2);
        else if (c.key === 'pct') row['Comm %'] = r.commissionPercent;
        else if (c.key === 'orders') row['Bil. Order'] = r.qualifyOrders;
        else if (c.key === 'commission') row[showNettComm ? 'Commission Collection' : 'Commission'] = r.commission.toFixed(2);
        else if (c.key === 'commnett') row['Commission Nett Sales'] = (r.commissionNett ?? 0).toFixed(2);
        else if (c.key === 'possales') row['Total Sales Pospada'] = (r.pospadaSales ?? 0).toFixed(2);
        else if (c.key === 'combsales') row['Combine Total Sales'] = ((r.allSales ?? r.totalSales) + (r.pospadaSales ?? 0)).toFixed(2);
        else if (c.key === 'combcomm') row['Commission Combine Nett Sales'] = (r.commissionCombined ?? 0).toFixed(2);
        else if (c.key === 'kompct') row['Komisyen %'] = pctOf(r.commission, basisIsCollection ? r.collection : r.nettSales);
        else if (c.key === 'baki') row['Baki Profit'] = (r.base - (r.mainCommission ?? r.commission)).toFixed(2);
        else if (c.key.startsWith('rule')) {
          const e = r.extras?.[Number(c.key.slice(4))];
          row[`${c.label} (Collection)`] = (e?.basis || 0).toFixed(2);
          row[`${c.label} (Komisyen)`] = (e?.commission || 0).toFixed(2);
        }
      });
      return row;
    });
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Salary');
    XLSX.writeFile(wb, `salary_${startDate}_to_${endDate}.xlsx`);
  };

  const cardColor: Record<string, string> = {
    blue: 'border-l-blue-500 text-blue-600', green: 'border-l-green-500 text-green-600',
    slate: 'border-l-slate-500 text-slate-600', amber: 'border-l-amber-500 text-amber-600',
    red: 'border-l-red-500 text-red-600',
  };

  // Salary slip — dynamic line items driven by the PNL config, opened as a
  // print-ready page (issuer = Invoice Settings, bill-to = the staff's invoice
  // details, brand = peningorder). Beautiful red-accent invoice, like a proper slip.
  // Load a staff's qualifying orders grouped by bundle (name + sku). Shared by the
  // printable slip and the in-app Bundle modal. Komisyen is numeric here.
  type BundleGroup = { name: string; sku: string; sum: number; orders: { id: string; date: string; product: string; name: string; phone: string; tracking: string; komisyen: number }[] };
  // A frozen snapshot stored when HQ locks a staff's commission for a period.
  type LockSnapshot = { row: SalaryRow; groups: BundleGroup[] | null; isKomisyenOrder: boolean; isProfitSharing: boolean; isRoas: boolean; basisIsCollection: boolean; config: PnlConfig };
  const loadBundleGroups = async (idStaff: string): Promise<BundleGroup[]> => {
    let orderRows: any[] = [];
    try {
      orderRows = await fetchAllRows(() => (supabase as any)
        .from('customer_purchases')
        .select('id_sale, date_order, name_customer, phone_customer, tracking_number, commission_amount, delivery_status, type_payment, date_payment, kurier, nota_staff, bundle:logistic_bundles(name, sku)')
        .or(NOT_POSPADA_BOOKING) // Pospada booking ≠ sale until Processed
        .neq('delivery_status', REJECTED) // Rejected = never shipped, not a sale
        .eq('marketer_id_staff', idStaff)
        .gte('date_order', startDate)
        .lte('date_order', endDate));
    } catch (_e) { orderRows = []; }
    const qualifies = (o: any) => basisIsCollection ? isCollected(o) : !isSalaryReturn(o);
    const map = new Map<string, BundleGroup>();
    // Products paid on their own rule are not bundle komisyen — they get their own slip line.
    orderRows.filter((o: any) => qualifies(o) && matchOrder(o) && ruleOfOrder(o) < 0).forEach((o: any) => {
      const nm = (o.bundle?.name) || o.nota_staff || 'Lain-lain';
      const sku = o.bundle?.sku || '';
      const key = `${nm}|${sku}`;
      if (!map.has(key)) map.set(key, { name: nm, sku, sum: 0, orders: [] });
      const g = map.get(key)!;
      const comm = Number(o.commission_amount) || 0;
      g.sum += comm;
      g.orders.push({ id: o.id_sale || '-', date: formatDMY(o.date_order), product: sku ? `${nm} (${sku})` : nm, name: o.name_customer || '-', phone: o.phone_customer || '-', tracking: o.tracking_number || '-', komisyen: comm });
    });
    return [...map.values()].sort((a, b) => b.sum - a.sum);
  };

  const openSlip = async (rArg: SalaryRow, snap?: LockSnapshot) => {
    if (!snap && !config) return;
    // Effective values: from the frozen snapshot when locked, else live.
    const r = snap ? snap.row : rArg;
    const km = snap ? snap.isKomisyenOrder : isKomisyenOrder;
    const ps = snap ? snap.isProfitSharing : isProfitSharing;
    const bc = snap ? snap.basisIsCollection : basisIsCollection;
    const cfg = (snap ? snap.config : config) as PnlConfig;
    const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
    const money = (v: number) => `RM ${formatNumber(v)}`;
    const inv = invoiceByIdstaff.get(r.idStaff) || { full_name: null, address: null, phone: null };
    const co = invoiceSettings || {};
    // peningorder favicon for the slip tab (self-contained data-URI SVG "PO" mark).
    const favicon = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#e11d48"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" font-family="Arial,sans-serif" font-weight="bold" font-size="26" fill="#fff">PO</text></svg>')}`;

    let tableHead = '';
    let rowsHtml = '';
    let summaryRightHtml = '';
    let modalHtml = '';
    let script = '';
    // Bundles with their own Profit Sharing % (e.g. Ajwa 30% × Collection) + the PNL part on its own.
    const extras = (r.extras || []).filter((e) => e.basis > 0 || e.commission > 0);
    const mainComm = r.mainCommission ?? r.commission;
    const lain = extras.length ? ' produk lain' : '';

    if (km) {
      // Komisyen Order slip → an invoice grouped by BUNDLE. Each bundle row is
      // clickable to open a modal listing that bundle's orders. No Total Sales /
      // Return lines here — commission is purely the sum of per-bundle komisyen.
      const groups = snap ? (snap.groups || []) : await loadBundleGroups(r.idStaff);
      const totalOrders = groups.reduce((s, g) => s + g.orders.length, 0);
      tableHead = `<tr><th class="desc">Bundle</th><th class="amt">Kuantiti</th><th class="amt">Komisyen</th></tr>`;
      rowsHtml = (groups.map((g, i) => `<tr class="clickable" onclick="showG(${i})"><td class="desc"><b>${esc(g.name)}</b>${g.sku ? ` <span style="color:#111827">(${esc(g.sku)})</span>` : ''} <span class="hint">— klik untuk lihat order</span></td><td class="amt">${g.orders.length}</td><td class="amt">${money(g.sum)}</td></tr>`).join('')
        + extras.map((e) => `<tr class="strong"><td class="desc"><b>${esc(e.label)}</b> — ${e.percent}% × Collection ${money(e.basis)} − Postage ${money(e.postage || 0)}${(e.postageReturn || 0) > 0 ? ` (termasuk Return ${money(e.postageReturn || 0)})` : ''} <span class="hint">(Cash + COD Success)</span></td><td class="amt">${e.orders}</td><td class="amt">${money(e.commission)}</td></tr>`).join(''))
        || `<tr><td class="desc" colspan="3" style="color:#9ca3af">Tiada order layak untuk tempoh ini.</td></tr>`;
      summaryRightHtml = `<div class="party" style="text-align:right"><div class="lbl">Ringkasan</div><div>Bil. Order: <b>${totalOrders}</b></div><div>Jumlah Bundle: <b>${groups.length}</b></div></div>`;
      modalHtml = `<div id="ov" class="ov" onclick="if(event.target===this)hideG()"><div class="mdl"><div class="mhead"><span id="mt"></span><button onclick="hideG()">&#10005;</button></div><div class="mbody"><table class="mtab"><thead><tr><th>ID Order</th><th>Tarikh</th><th>Produk</th><th>Nama</th><th>Telefon</th><th>Tracking</th><th class="amt">Komisyen</th></tr></thead><tbody id="mb"></tbody></table></div></div></div>`;
      const data = JSON.stringify(groups.map((g) => ({ name: g.sku ? `${g.name} (${g.sku})` : g.name, orders: g.orders.map((o) => ({ ...o, komisyen: money(o.komisyen) })) }))).replace(/</g, '\\u003c');
      script = `<script>var G=${data};function e(s){return String(s==null?'':s).replace(/[&<>]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;'}[c];});}function showG(i){var g=G[i];document.getElementById('mt').textContent=g.name+' — '+g.orders.length+' order';document.getElementById('mb').innerHTML=g.orders.map(function(o){return '<tr><td>'+e(o.id)+'</td><td>'+e(o.date)+'</td><td>'+e(o.product)+'</td><td>'+e(o.name)+'</td><td>'+e(o.phone)+'</td><td>'+e(o.tracking)+'</td><td class="amt">'+e(o.komisyen)+'</td></tr>';}).join('');document.getElementById('ov').style.display='flex';}function hideG(){document.getElementById('ov').style.display='none';}</script>`;
    } else {
      type Line = { label: string; amount: number; strong?: boolean; sub?: boolean; muted?: boolean };
      const lines: Line[] = [];
      if (ps) {
        lines.push({ label: bc ? `Collection${lain}` : `Nett Sales${lain} (Sales − Return)`, amount: r.revenue });
        if (cfg.deduct_spend) lines.push({ label: '(−) Kos Spend', amount: -r.spend, muted: true });
        if (cfg.deduct_product) lines.push({ label: '(−) Kos Product', amount: -r.costProduct, muted: true });
        if (cfg.deduct_postage) lines.push({ label: '(−) Kos Postage', amount: -r.postage, muted: true });
        lines.push({ label: 'Gross Profit', amount: r.base, sub: true });
        lines.push({ label: `Komisyen${lain} — ${r.commissionPercent}% × Gross Profit`, amount: mainComm, strong: true });
      } else {
        lines.push({ label: bc ? `Collection${lain}` : `Nett Sales${lain} (Sales − Return)`, amount: r.revenue });
        lines.push({ label: `Komisyen${lain} — ${r.commissionPercent}% × ${bc ? 'Collection' : 'Nett Sales'}`, amount: mainComm, strong: true });
      }
      extras.forEach((e) => {
        lines.push({ label: `${e.label} — Collection (Cash + COD Success)`, amount: e.basis, sub: true });
        lines.push({ label: `${e.label} — ${e.percent}% × Collection`, amount: (e.basis * e.percent) / 100 });
        lines.push({ label: `${e.label} — (−) Kos Postage (${e.orders} order)`, amount: -((e.postage || 0) - (e.postageReturn || 0)), muted: true });
        if ((e.postageReturn || 0) > 0) lines.push({ label: `${e.label} — (−) Separuh Kos Postage order Return (${e.returnOrders || 0} order)`, amount: -(e.postageReturn || 0), muted: true });
        lines.push({ label: `Komisyen ${e.label} — ${e.percent}% × Collection − Postage`, amount: e.commission, strong: true });
      });
      tableHead = `<tr><th class="desc">Keterangan</th><th class="amt">Jumlah</th></tr>`;
      rowsHtml = lines.map((l) => `<tr class="${l.strong ? 'strong' : ''} ${l.sub ? 'sub' : ''} ${l.muted ? 'muted' : ''}"><td class="desc">${esc(l.label)}</td><td class="amt">${l.amount < 0 ? '−' : ''}RM ${formatNumber(Math.abs(l.amount))}</td></tr>`).join('');
      summaryRightHtml = `<div class="party" style="text-align:right"><div class="lbl">Ringkasan</div><div>${bc ? 'Collection' : 'Nett Sales'}: <b>${money(r.revenue)}</b></div><div>Komisyen %: <b>${pctOf(r.commission, bc ? r.collection : r.nettSales)}</b></div></div>`;
    }

    const invNo = `SAL-${esc(r.idStaff)}-${startDate.replace(/-/g, '')}`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Salary Slip ${esc(r.idStaff)}</title>
<link rel="icon" type="image/svg+xml" href="${favicon}">
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f2937;background:#f3f4f6;padding:24px}
  .sheet{max-width:800px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 10px 30px rgba(0,0,0,.08)}
  .top{display:flex;justify-content:space-between;align-items:flex-start;padding:32px 36px 24px;position:relative}
  .top:after{content:"";position:absolute;top:0;right:0;width:44%;height:100%;background:linear-gradient(135deg,#e11d48,#9f1239);clip-path:polygon(22% 0,100% 0,100% 100%,0 100%);opacity:.06}
  .brand{font-size:26px;font-weight:800;letter-spacing:-.5px}
  .brand .p{color:#111827}.brand .o{color:#e11d48}
  .brand small{display:block;font-size:11px;font-weight:600;color:#6b7280;letter-spacing:2px;margin-top:2px}
  .slip-title{text-align:right}
  .slip-title h1{font-size:30px;font-weight:800;color:#e11d48;letter-spacing:1px}
  .slip-title .meta{margin-top:8px;font-size:12px;color:#111827;line-height:1.6}
  .slip-title .meta b{color:#111827}
  .bar{height:5px;background:linear-gradient(90deg,#e11d48,#9f1239)}
  .parties{display:flex;justify-content:space-between;gap:24px;padding:26px 36px}
  .party{font-size:13px;line-height:1.65;color:#111827;max-width:48%}
  .party .lbl{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#e11d48;margin-bottom:6px}
  .party .nm{font-weight:700;color:#111827;font-size:14px}
  table{width:100%;border-collapse:collapse;margin:6px 0 0}
  thead th{background:#111827;color:#fff;text-align:left;padding:12px 36px;font-size:12px;letter-spacing:.5px;text-transform:uppercase;border:1px solid #111827}
  thead th.amt{text-align:right}
  tbody td{padding:12px 36px;font-size:13px;color:#111827;border:1px solid #111827}
  tbody td.amt{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  tbody tr.muted td{color:#111827}
  tbody tr.sub td{font-weight:700;background:#f8fafc}
  tbody tr.strong td{font-weight:700;color:#111827}
  .totalbox{display:flex;justify-content:flex-end;padding:20px 36px 32px}
  .totalbox .box{background:#e11d48;color:#fff;border-radius:10px;padding:16px 26px;min-width:280px;display:flex;justify-content:space-between;align-items:center}
  .totalbox .box .t{font-size:13px;text-transform:uppercase;letter-spacing:1px;opacity:.9}
  .totalbox .box .v{font-size:24px;font-weight:800}
  .foot{padding:0 36px 34px;color:#6b7280;font-size:12px;line-height:1.6}
  .foot .sig{margin-top:34px;display:flex;justify-content:space-between}
  .foot .sig div{border-top:1px solid #cbd5e1;padding-top:6px;width:200px;text-align:center;font-size:11px}
  .actions{max-width:800px;margin:16px auto 0;text-align:right}
  .actions button{background:#e11d48;color:#fff;border:0;border-radius:8px;padding:10px 20px;font-size:14px;font-weight:600;cursor:pointer}
  tbody tr.clickable{cursor:pointer}tbody tr.clickable:hover td{background:#fff1f2}
  .hint{font-size:10px;color:#4b5563;font-weight:400}
  .ov{display:none;position:fixed;inset:0;background:rgba(0,0,0,.55);align-items:center;justify-content:center;padding:20px;z-index:50}
  .mdl{background:#fff;border-radius:12px;max-width:940px;width:100%;max-height:85vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.3)}
  .mhead{display:flex;justify-content:space-between;align-items:center;padding:14px 20px;background:#111827;color:#fff;font-weight:700;font-size:14px}
  .mhead button{background:transparent;border:0;color:#fff;font-size:18px;cursor:pointer;line-height:1}
  .mbody{overflow:auto}
  .mtab{width:100%;border-collapse:collapse;margin:0}
  .mtab th{position:sticky;top:0;background:#f8fafc;text-align:left;padding:10px 14px;font-size:11px;text-transform:uppercase;color:#6b7280;border-bottom:1px solid #e5e7eb}
  .mtab td{padding:9px 14px;font-size:12px;border-bottom:1px solid #f1f5f9;color:#374151}
  .mtab th.amt,.mtab td.amt{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  @media print{body{background:#fff;padding:0}.sheet{box-shadow:none;border-radius:0}.actions,.ov{display:none!important}}
</style></head><body>
  <div class="sheet">
    <div class="top">
      <div class="brand"><span class="p">pening</span><span class="o">order</span><small>SALARY SLIP</small>
        ${co.company_name ? `<div style="margin-top:12px;font-size:12px;color:#111827;font-weight:400;max-width:280px;line-height:1.5">
          <b style="color:#111827">${esc(co.company_name)}${co.registration_no ? ` (${esc(co.registration_no)})` : ''}</b>
          ${co.address ? `<br>${esc(co.address).replace(/\n/g, '<br>')}` : ''}
          ${co.phone ? `<br>Tel: ${esc(co.phone)}` : ''}${co.email ? ` · ${esc(co.email)}` : ''}
        </div>` : ''}
      </div>
      <div class="slip-title">
        <h1>SALARY</h1>
        <div class="meta">
          <div>No: <b>${invNo}</b></div>
          <div>Tempoh: <b>${esc(formatDMY(startDate))} – ${esc(formatDMY(endDate))}</b></div>
        </div>
      </div>
    </div>
    <div class="bar"></div>
    <div class="parties">
      <div class="party">
        <div class="lbl">Bill To</div>
        <div class="nm">${esc(inv.full_name || r.name)}</div>
        <div>ID Staff: ${esc(r.idStaff)}</div>
        ${inv.address ? `<div>${esc(inv.address).replace(/\n/g, '<br>')}</div>` : ''}
        ${inv.phone ? `<div>Tel: ${esc(inv.phone)}</div>` : ''}
      </div>
      ${summaryRightHtml}
    </div>
    <table>
      <thead>${tableHead}</thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="totalbox"><div class="box"><span class="t">Jumlah Komisyen</span><span class="v">${money(r.commission)}</span></div></div>
    <div class="foot">
      Slip ini dijana secara automatik oleh peningorder berdasarkan konfigurasi PNL semasa.
      <div class="sig"><div>Disediakan oleh</div><div>Diterima oleh</div></div>
    </div>
  </div>
  <div class="actions"><button onclick="window.print()">🖨️ Cetak / Simpan PDF</button></div>
  ${modalHtml}
  ${script}
</body></html>`;

    const w = window.open('', '_blank');
    if (!w) { alert('Sila benarkan popup untuk melihat slip.'); return; }
    w.document.open();
    w.document.write(html);
    w.document.close();
  };

  if (isLoading) {
    return (
      <div className="space-y-6">
        <CardsSkeleton count={4} />
        <TableSkeleton rows={6} cols={6} />
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <PageHeader
        title="Salary"
        description="Komisyen staf mengikut konfigurasi PNL"
        icon={Wallet}
        tone="brand"
        actions={
          <Button onClick={exportToXLSX} className="bg-green-600 hover:bg-green-700 text-white w-fit">
            <Download className="w-4 h-4 mr-2" />Export XLSX
          </Button>
        }
      />

      {!config && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-xl p-4 text-sm text-amber-800 dark:text-amber-300 flex items-start gap-2">
          <Info className="w-4 h-4 mt-0.5 shrink-0" />
          <span>Belum ada konfigurasi PNL. Pergi ke <b>PNL Config</b> untuk tetapkan cara kira komisyen dahulu.</span>
        </div>
      )}

      {config && (
        <div className="bg-muted/30 border border-border/80 rounded-xl px-4 py-3 text-xs text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
          {isKomisyenOrder ? (
            <span>Asas: <b className="text-foreground">Komisyen Order</b> — komisyen bundle (setup Logistic), dikira untuk order <b className="text-foreground">{basisIsCollection ? 'yang dah Collect' : 'Total Sales − Return'}</b>.</span>
          ) : (
            <>
              <span>Asas: <b className="text-foreground">{basisIsCollection ? 'Collection' : 'Nett Sales'}</b>{basisIsCollection && ' (Cash termasuk yang return + COD yang dah Success)'}</span>
              <span>Komisyen: <b className="text-foreground">{isProfitSharing ? 'Profit Sharing (Gross)' : 'Percent Direct'}</b></span>
              {isProfitSharing && (
                <span>Tolak: <b className="text-foreground">{[config.deduct_postage && 'Postage', config.deduct_product && 'Product', config.deduct_spend && 'Spend'].filter(Boolean).join(', ') || '—'}</b></span>
              )}
              <span>KPI: <b className="text-foreground">{isRoas ? 'ROAS' : 'Range Sales'}</b></span>
              <span>Tiers: <b className="text-foreground">{config.tiers.length}</b></span>
            </>
          )}
          {productRules.length > 0 && (
            <span className="basis-full text-emerald-700 dark:text-emerald-400">
              Bundle dengan Profit Sharing sendiri (<b>{productRules.map((r) => `${r.percent}%`).join(', ')}</b>): komisyen = <b>% × Collection − Postage</b> order bundle itu (postage ditolak penuh selepas %) (Cash — termasuk yang return — + COD yang dah Success; COD return tak dikira). Sales, kos & spend bundle ini tak masuk kiraan PNL di atas.
            </span>
          )}
        </div>
      )}

      {/* Date filter */}
      <div className="bg-card border border-border/80 rounded-xl shadow-sm p-4">
        <div className="flex flex-col md:flex-row gap-4 items-start md:items-end">
          <div className="flex items-center gap-2 text-muted-foreground">
            <IconTile icon={Calendar} tone="blue" size="sm" />
            <span className="whitespace-nowrap font-medium text-foreground">Date Range:</span>
          </div>
          <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:flex-wrap sm:items-end">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">From</Label>
              <Input type="date" value={pendingStart} onChange={(e) => setPendingStart(e.target.value)} className="w-full sm:w-40" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">To</Label>
              <Input type="date" value={pendingEnd} onChange={(e) => setPendingEnd(e.target.value)} className="w-full sm:w-40" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-emerald-600 dark:text-emerald-400">Collection From <span className="text-muted-foreground">(optional)</span></Label>
              <Input type="date" value={pendingCollStart} onChange={(e) => setPendingCollStart(e.target.value)} className="w-full sm:w-40 border-emerald-200 dark:border-emerald-500/30" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-emerald-600 dark:text-emerald-400">Collection To <span className="text-muted-foreground">(optional)</span></Label>
              <Input type="date" value={pendingCollEnd} onChange={(e) => setPendingCollEnd(e.target.value)} className="w-full sm:w-40 border-emerald-200 dark:border-emerald-500/30" />
            </div>
            {(pendingCollStart || pendingCollEnd) && (
              <Button variant="ghost" size="sm" className="h-10 text-xs text-muted-foreground" onClick={() => { setPendingCollStart(''); setPendingCollEnd(''); }}>Kosongkan</Button>
            )}
            <Button onClick={applyFilter} className="h-10">
              <Filter className="w-4 h-4 mr-1" />Filter
            </Button>
            <UnappliedDateNote pendingStart={pendingStart} pendingEnd={pendingEnd} startDate={startDate} endDate={endDate} />
            {(pendingCollStart !== collStart || pendingCollEnd !== collEnd) && (
              <span className="text-xs text-amber-600 dark:text-amber-400">Tarikh collection belum diguna — tekan Filter</span>
            )}
            <ProductFilter value={productFilter} onChange={setProductFilter} products={mainProducts} />
            {!isKomisyenOrder && (
              <label className="flex h-10 cursor-pointer items-center gap-2 rounded-md border border-cyan-200 bg-cyan-50/60 px-3 text-sm font-medium text-cyan-800 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-200">
                <Checkbox checked={withPospada} onCheckedChange={(v) => setWithPospada(!!v)} />
                Campur Pospada
              </label>
            )}
          </div>
        </div>
        {withPospada && !isKomisyenOrder && (
          <p className="text-xs text-cyan-700 dark:text-cyan-400 mt-3">
            Pospada = booking belum di-Process (status Pending) dengan tarikh Pospada <b>{formatDMY(startDate)} – {formatDMY(endDate)}</b>. Belum dikira sales —
            {' '}<b>Commission Combine Nett Sales</b> = Commission Nett Sales kalau semua booking ni jadi sales (Pospada tolak pos).
            {cards.some((c) => c.label === 'NETT TAX Combine') && <>{' '}<b>NETT TAX Combine</b> = NETT TAX kalau semua Nett Sales + booking ni jadi collection.</>}
            {' '}Commission Collection, Lock &amp; Slip tak berubah.
          </p>
        )}
        {collFilterOn && (
          <p className="text-xs text-emerald-700 dark:text-emerald-400 mt-3">
            Tarikh order: <b>{formatDMY(startDate)} – {formatDMY(endDate)}</b> · Tarikh collection: <b>{collStart ? formatDMY(collStart) : '…'} – {collEnd ? formatDMY(collEnd) : '…'}</b>.
            {' '}Collection & Commission Collection hanya kira order dalam tarikh order ini yang collect dalam tarikh collection ini; yang collect di luar tarikh ini tak dikira dalam Collection.
          </p>
        )}
        {selectedProduct && (
          <p className="text-xs text-muted-foreground mt-3">
            Produk: <b className="text-foreground">{selectedProduct.name}</b> — komisyen dikira dari order bundle yang mengandungi produk ini & spend produk ini sahaja.
            {' '}Lock di sini mengunci komisyen <b className="text-foreground">produk ini sahaja</b> — berasingan dari lock "Semua Produk".
          </p>
        )}
      </div>

      {/* Staff: pick a Month/Year to view the LOCKED commission (finalized by HQ). */}
      {isMarketer && (
        <div className="bg-card border border-border/80 rounded-xl shadow-sm p-4">
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 sm:gap-4 sm:items-end">
            <div className="flex items-center gap-2 text-muted-foreground">
              <IconTile icon={Lock} tone="amber" size="sm" /><span className="font-medium text-foreground">Komisyen Lock:</span>
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Bulan</Label>
              <Select value={pendingLockMonth} onValueChange={setPendingLockMonth}>
                <SelectTrigger className="w-full sm:w-32"><SelectValue /></SelectTrigger>
                <SelectContent>{MONTH_OPTS.map((m) => <SelectItem key={m.v} value={m.v}>{m.l}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Tahun</Label>
              <Select value={pendingLockYear} onValueChange={setPendingLockYear}>
                <SelectTrigger className="w-full sm:w-24"><SelectValue /></SelectTrigger>
                <SelectContent>{YEAR_OPTS.map((y) => <SelectItem key={y} value={y}>{y}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <Button onClick={applyLockFilter} className="h-10">
              <Filter className="w-4 h-4 mr-1" />Filter
            </Button>
          </div>
          {staffLocked ? (
            <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-2 flex items-center gap-1">
              <Lock className="w-3.5 h-3.5" /> Komisyen {lockMonthLabel}{selectedProduct ? ` (${selectedProduct.name})` : ''} telah dikunci HQ — lihat lajur <b>Commission Lock</b> di bawah.
            </p>
          ) : (
            <p className="text-xs text-amber-600 dark:text-amber-400 mt-2 flex items-center gap-1">
              <Info className="w-3.5 h-3.5" /> HQ belum kunci komisyen untuk <b>{lockMonthLabel}{selectedProduct ? ` · ${selectedProduct.name}` : ''}</b>. Komisyen semasa masih boleh berubah (return, dll).
            </p>
          )}
        </div>
      )}

      {/* Summary cards (config-driven) */}
      {cards.length > 0 && (
        <div className={`grid grid-cols-2 gap-3 ${cards.length >= 7 ? 'lg:grid-cols-3 xl:grid-cols-4' : cards.length >= 6 ? 'lg:grid-cols-3 xl:grid-cols-6' : cards.length === 5 ? 'lg:grid-cols-3 xl:grid-cols-5' : cards.length === 4 ? 'xl:grid-cols-4' : cards.length === 3 ? 'lg:grid-cols-3' : ''}`}>
          {cards.map((c) => (
            <StatCard
              key={c.label}
              icon={CARD_ICON[c.label] || (c.label.startsWith('NETT TAX') ? PiggyBank : c.label.startsWith('Komisyen ') || c.label.includes('Commission') ? Coins : Wallet)}
              tone={(c.color as Tone) || 'slate'}
              label={c.label}
              value={wrapVal(c.value)}
              hint={c.hint}
              className={c.label === 'NETT TAX' ? `${MONEY_CARD} border-indigo-300 bg-indigo-50/50 dark:border-indigo-500/30 dark:bg-indigo-500/10` : c.label === 'NETT TAX Combine' ? `${MONEY_CARD} border-cyan-300 bg-cyan-50/50 dark:border-cyan-500/30 dark:bg-cyan-500/10` : MONEY_CARD}
            />
          ))}
        </div>
      )}

      {/* Salary table (config-driven columns) */}
      <div className="bg-card border border-border/80 rounded-xl shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-border">
          <h2 className="font-semibold flex items-center gap-2"><IconTile icon={Users} tone="purple" size="sm" /> Staff Commission</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/40">
              <tr>
                {columns.map((c) => (
                  <th key={c.key} className={`p-3 ${c.align === 'right' ? 'text-right' : 'text-left'} ${c.headClass || ''}`}>{c.label}</th>
                ))}
                {isKomisyenOrder && <th className="p-3 text-center">Bundle</th>}
                <th className="p-3 text-center">Slip</th>
                {!isMarketer && <th className="p-3 text-center">Lock</th>}
                {showLockCols && <th className="p-3 text-right text-emerald-600 dark:text-emerald-400">Commission Lock{selectedProduct ? ` (${selectedProduct.name})` : ''}</th>}
                {showLockCols && isKomisyenOrder && <th className="p-3 text-center">Bundle Lock</th>}
                {showLockCols && <th className="p-3 text-center">Slip Lock</th>}
              </tr>
            </thead>
            <tbody>
              {salaryRows.map((r) => (
                <tr key={r.idStaff} className="border-t border-border hover:bg-muted/40 transition-colors">
                  {columns.map((c) => (
                    <td key={c.key} className={`p-3 whitespace-nowrap ${c.align === 'right' ? 'text-right tabular-nums' : ''}`}>{c.cell(r)}</td>
                  ))}
                  {isKomisyenOrder && (
                    <td className="p-3 text-center">
                      <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => openBundles(r)} title="Lihat komisyen ikut bundle">
                        <Package className="w-3.5 h-3.5" /> Bundle
                      </Button>
                    </td>
                  )}
                  <td className="p-3 text-center">
                    <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => openSlip(r)} title="Slip Invoice">
                      <FileText className="w-3.5 h-3.5" /> Slip
                    </Button>
                  </td>
                  {!isMarketer && (() => {
                    const lk = lockByIdstaff.get(r.idStaff);
                    return (
                      <td className="p-3 text-center">
                        {lk ? (
                          <Button size="sm" variant="ghost" className="h-8 gap-1 text-emerald-600" disabled={lockBusy === r.idStaff} onClick={() => unlockRow(r)} title={`Dikunci ${new Date(lk.locked_at).toLocaleString('en-MY')} — klik untuk buka`}>
                            {lockBusy === r.idStaff ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />} Locked
                          </Button>
                        ) : (
                          <Button size="sm" variant="outline" className="h-8 gap-1" disabled={lockBusy === r.idStaff} onClick={() => lockRow(r)} title={selectedProduct ? `Kunci komisyen ${selectedProduct.name} untuk bulan ini` : 'Kunci komisyen untuk tempoh ini'}>
                            {lockBusy === r.idStaff ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LockOpen className="w-3.5 h-3.5" />} Lock
                          </Button>
                        )}
                      </td>
                    );
                  })()}
                  {showLockCols && (() => {
                    const lk = lockByIdstaff.get(r.idStaff);
                    return (
                      <>
                        <td className="p-3 text-right tabular-nums whitespace-nowrap font-bold text-emerald-600 dark:text-emerald-400">{lk ? `RM ${formatNumber(Number(lk.commission) || 0)}` : '—'}</td>
                        {isKomisyenOrder && (
                          <td className="p-3 text-center">
                            {lk?.snapshot?.groups ? (
                              <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => openBundles(r, lk.snapshot.groups)} title="Bundle (dikunci)">
                                <Package className="w-3.5 h-3.5" /> Bundle
                              </Button>
                            ) : <span className="text-muted-foreground">—</span>}
                          </td>
                        )}
                        <td className="p-3 text-center">
                          {lk?.snapshot ? (
                            <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => openSlip(r, lk.snapshot)} title="Slip (dikunci)">
                              <FileText className="w-3.5 h-3.5" /> Slip
                            </Button>
                          ) : <span className="text-muted-foreground">—</span>}
                        </td>
                      </>
                    );
                  })()}
                </tr>
              ))}
              {salaryRows.length === 0 && (
                <tr><td colSpan={(columns.length || 1) + 1 + (isKomisyenOrder ? 1 : 0) + (isMarketer ? 0 : 1) + (showLockCols ? (isKomisyenOrder ? 3 : 2) : 0)} className="p-0"><EmptyState icon={Users} title="Tiada staf untuk dikira." /></td></tr>
              )}
            </tbody>
            {salaryRows.length > 0 && (
              <tfoot>
                <tr className="border-t-2 border-border bg-muted/40 font-semibold">
                  {columns.map((c, idx) => (
                    <td key={c.key} className={`p-3 whitespace-nowrap ${c.align === 'right' ? 'text-right tabular-nums' : ''}`}>
                      {idx === 0 ? 'TOTAL' : (c.total ?? '')}
                    </td>
                  ))}
                  {isKomisyenOrder && <td className="p-3"></td>}
                  <td className="p-3"></td>
                  {!isMarketer && <td className="p-3"></td>}
                  {showLockCols && <td className="p-3 text-right tabular-nums whitespace-nowrap font-bold text-emerald-600 dark:text-emerald-400">RM {formatNumber(locks.reduce((s, l) => s + (Number(l.commission) || 0), 0))}</td>}
                  {showLockCols && isKomisyenOrder && <td className="p-3"></td>}
                  {showLockCols && <td className="p-3"></td>}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Bundle breakdown modal (Komisyen Order) — bundles, click to see orders */}
      <Dialog open={!!bundleModal} onOpenChange={(o) => { if (!o) setBundleModal(null); }}>
        <DialogContent className="max-w-4xl max-h-[85vh] overflow-hidden flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2 pr-6">
              <IconTile icon={Package} tone="purple" size="sm" /> Komisyen ikut Bundle — {bundleModal?.name} <span className="font-mono text-sm text-muted-foreground">({bundleModal?.idStaff})</span>
            </DialogTitle>
          </DialogHeader>
          {bundleLoading ? (
            <TableSkeleton rows={4} cols={3} />
          ) : (bundleGroups && bundleGroups.length > 0) ? (
            <div className="overflow-auto -mx-5 px-5 sm:-mx-6 sm:px-6">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 backdrop-blur sticky top-0">
                  <tr>
                    <th className="p-2.5 text-left">Bundle</th>
                    <th className="p-2.5 text-right">Kuantiti</th>
                    <th className="p-2.5 text-right">Komisyen</th>
                    <th className="p-2.5 w-8"></th>
                  </tr>
                </thead>
                <tbody>
                  {bundleGroups.map((g) => {
                    const key = `${g.name}|${g.sku}`;
                    const open = openBundleKey === key;
                    return (
                      <React.Fragment key={key}>
                        <tr className="border-t border-border hover:bg-muted/40 transition-colors cursor-pointer" onClick={() => setOpenBundleKey(open ? null : key)}>
                          <td className="p-2.5"><b>{g.name}</b>{g.sku ? <span className="text-muted-foreground"> ({g.sku})</span> : ''}</td>
                          <td className="p-2.5 text-right tabular-nums">{g.orders.length}</td>
                          <td className="p-2.5 text-right tabular-nums whitespace-nowrap font-semibold text-primary">RM {formatNumber(g.sum)}</td>
                          <td className="p-2.5 text-muted-foreground">{open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}</td>
                        </tr>
                        {open && (
                          <tr className="bg-muted/20">
                            <td colSpan={4} className="p-0">
                              <div className="overflow-x-auto">
                                <table className="w-full text-xs">
                                  <thead>
                                    <tr className="text-muted-foreground">
                                      <th className="p-2 text-left">ID Order</th>
                                      <th className="p-2 text-left">Tarikh</th>
                                      <th className="p-2 text-left">Produk</th>
                                      <th className="p-2 text-left">Nama</th>
                                      <th className="p-2 text-left">Telefon</th>
                                      <th className="p-2 text-left">Tracking</th>
                                      <th className="p-2 text-right">Komisyen</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {g.orders.map((o, i) => (
                                      <tr key={i} className="border-t border-border/60 hover:bg-muted/40">
                                        <td className="p-2 font-mono whitespace-nowrap">{o.id}</td>
                                        <td className="p-2 whitespace-nowrap">{o.date}</td>
                                        <td className="p-2">{o.product}</td>
                                        <td className="p-2">{o.name}</td>
                                        <td className="p-2 whitespace-nowrap">{o.phone}</td>
                                        <td className="p-2 font-mono whitespace-nowrap">{o.tracking}</td>
                                        <td className="p-2 text-right tabular-nums whitespace-nowrap">RM {formatNumber(o.komisyen)}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-border bg-muted/40 font-semibold">
                    <td className="p-2.5">TOTAL</td>
                    <td className="p-2.5 text-right tabular-nums">{bundleGroups.reduce((s, g) => s + g.orders.length, 0)}</td>
                    <td className="p-2.5 text-right tabular-nums whitespace-nowrap text-primary">RM {formatNumber(bundleGroups.reduce((s, g) => s + g.sum, 0))}</td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : (
            <EmptyState icon={Package} title="Tiada order layak untuk tempoh ini." />
          )}
        </DialogContent>
      </Dialog>

      {/* Return / Pending COD → the orders behind the figure */}
      <Dialog open={!!orderList} onOpenChange={(o) => { if (!o) setOrderList(null); }}>
        <DialogContent className="max-w-6xl max-h-[85vh] overflow-hidden flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2 pr-6">
              <IconTile icon={orderList?.kind === 'return' ? RotateCcw : Wallet} tone={orderList?.kind === 'return' ? 'red' : 'amber'} size="sm" />
              {orderList?.kind === 'return' ? 'Return' : 'Pending COD'} — {orderList?.name}
              {orderList?.idStaff && <span className="font-mono text-sm text-muted-foreground">({orderList.idStaff})</span>}
            </DialogTitle>
          </DialogHeader>
          {orderListRows.length > 0 ? (
            <div className="overflow-auto -mx-5 px-5 sm:-mx-6 sm:px-6">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 backdrop-blur sticky top-0">
                  <tr>
                    <th className="p-2.5 text-left">ID Order</th>
                    <th className="p-2.5 text-left">Tarikh</th>
                    {!orderList?.idStaff ? <th className="p-2.5 text-left">Staff</th> : null}
                    <th className="p-2.5 text-left">Nama</th>
                    <th className="p-2.5 text-left">Produk</th>
                    <th className="p-2.5 text-left">Tracking</th>
                    <th className="p-2.5 text-right">Jualan</th>
                    <th className="p-2.5 text-left">Delivery Status</th>
                    <th className="p-2.5 text-left">Status Parcel</th>
                  </tr>
                </thead>
                <tbody>
                  {orderListRows.map((o: any, i: number) => (
                    <tr key={o.id_sale || i} className="border-t border-border hover:bg-muted/40 transition-colors">
                      <td className="p-2.5 font-mono whitespace-nowrap">{o.id_sale || '—'}</td>
                      <td className="p-2.5 whitespace-nowrap">{o.date_order ? formatDMY(o.date_order) : '—'}</td>
                      {!orderList?.idStaff ? <td className="p-2.5 font-mono whitespace-nowrap">{o.marketer_id_staff}</td> : null}
                      <td className="p-2.5 min-w-[8rem]">{o.name_customer || '—'}</td>
                      <td className="p-2.5 min-w-[9rem]">{(o.bundle_id && bundleNames.get(o.bundle_id)) || '—'}</td>
                      <td className="p-2.5 font-mono whitespace-nowrap">{o.tracking_number || '—'}</td>
                      <td className="p-2.5 text-right tabular-nums whitespace-nowrap font-medium">{fmtRM(Number(o.total_sale) || 0)}</td>
                      <td className="p-2.5 whitespace-nowrap">
                        <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${PARCEL_STATUS_CLASS[o.delivery_status] || 'bg-muted text-muted-foreground'}`}>
                          {o.delivery_status || '—'}
                        </span>
                      </td>
                      <td className={`p-2.5 text-xs min-w-[14rem] max-w-[22rem] whitespace-normal ${o.seos && PARCEL_PROBLEM_RE.test(o.seos) ? 'text-amber-700 dark:text-amber-400' : o.seos === 'Successful Delivery' ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground'}`}>
                        {o.seos || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-border bg-muted/40 font-semibold">
                    <td className="p-2.5" colSpan={orderList?.idStaff ? 5 : 6}>TOTAL ({orderListRows.length} order)</td>
                    <td className={`p-2.5 text-right tabular-nums whitespace-nowrap ${orderList?.kind === 'return' ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>
                      {fmtRM(orderListRows.reduce((s: number, o: any) => s + (Number(o.total_sale) || 0), 0))}
                    </td>
                    <td colSpan={2}></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : (
            <EmptyState icon={Package} title="Tiada order." />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default AccountSalary;
