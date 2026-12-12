import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/context/AuthContext';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertTriangle, CheckCircle2, Clock, Eye, EyeOff, FileDown, Link2, Loader2, Search, ShieldCheck, ShieldHalf, Store, Unlink } from 'lucide-react';
import { toast } from 'sonner';
import Swal from 'sweetalert2';
import { PageHeader, EmptyState, TableSkeleton, StatCard } from '@/components/common/SoftUI';
import { fetchAllRows, formatRM, getMalaysiaDate } from '@/lib/utils';
import DateApplyButton from '@/components/DateApplyButton';
import UnappliedDateNote from '@/components/UnappliedDateNote';
import { BUYER_STATUSES, buyerStatusOf, fulfillmentLabel, summarizeBuyerData, type BuyerStatus } from '@/lib/tiktokBuyerSummary';
import { finishTiktokConnect, TIKTOK_PENDING_KEY } from '@/pages/TiktokCallback';

// Logistic → Customer TikTok: the ONLY TikTok UI (owner 12/12). An order-fulfilment view, NOT a
// customer database: no buyer history, no phone/address export, no copy-to-WhatsApp. Buyer
// name/phone/address are never loaded with the list — "Lihat alamat" decrypts ONE active order
// server-side (tiktok-pii-view), and after the purge only a notice remains.

const ORDER_COLS = 'order_id, shop_id, status, tts_create_time, tts_update_time, line_items, currency, total_amount, sub_total, net_settlement, fin_commission, fin_affiliate, fin_sst, fin_fee_tax, recipient_state, recipient_city, shipping_provider, tracking_number, package_ids, fulfillment_type, shipping_type, pii_state, buyer_data_status, buyer_fields_masked, return_open, return_status, pii_purged_at';
const SHOP_COLS = 'id, shop_id, shop_name, region, status, status_reason, access_expires_at, refresh_expires_at, connected_at';
const ACTIVE = ['AWAITING_SHIPMENT', 'PARTIALLY_SHIPPING', 'AWAITING_COLLECTION', 'IN_TRANSIT', 'DELIVERED'];
const STATUS_LABEL: Record<string, string> = {
  UNPAID: 'Belum bayar', ON_HOLD: 'On hold', AWAITING_SHIPMENT: 'Tunggu hantar', PARTIALLY_SHIPPING: 'Separa dihantar',
  AWAITING_COLLECTION: 'Tunggu pickup', IN_TRANSIT: 'Dalam perjalanan', DELIVERED: 'Sampai', COMPLETED: 'Selesai', CANCELLED: 'Batal',
};
const BUYER_LABEL: Record<BuyerStatus, string> = { full: 'Data penuh', partial: 'Sebahagian', masked: 'Bertanda ***', pending: 'Menunggu' };
const BUYER_TONE: Record<BuyerStatus, string> = {
  full: 'bg-emerald-100 text-emerald-800', partial: 'bg-amber-100 text-amber-800', masked: 'bg-slate-100 text-slate-600', pending: 'bg-blue-50 text-blue-700',
};
const STATUS_TONE: Record<string, string> = {
  AWAITING_SHIPMENT: 'bg-amber-100 text-amber-800', AWAITING_COLLECTION: 'bg-orange-100 text-orange-800',
  IN_TRANSIT: 'bg-blue-100 text-blue-800', DELIVERED: 'bg-emerald-100 text-emerald-800', COMPLETED: 'bg-emerald-100 text-emerald-800',
  CANCELLED: 'bg-red-100 text-red-700',
};

type LineItem = { sku_id: string; seller_sku: string; product_name: string; sku_name: string; qty: number; unit_price: number | null };
type Shop = { id: string; shop_id: string; shop_name: string | null; region: string | null; status: string; status_reason: string | null; access_expires_at: string | null };
type Order = {
  order_id: string; shop_id: string; status: string; tts_create_time: string | null; line_items: LineItem[];
  currency: string | null; total_amount: number | null; sub_total: number | null; net_settlement: number | null;
  fin_commission: number | null; fin_affiliate: number | null; fin_sst: number | null; fin_fee_tax: number | null;
  buyer_data_status: string | null; buyer_fields_masked: Record<string, boolean> | null; fulfillment_type: string | null;
  recipient_state: string | null; recipient_city: string | null; shipping_provider: string | null; tracking_number: string | null;
  package_ids: string[]; return_open: boolean; pii_purged_at: string | null; pii_state: string; shipping_type: string | null;
};

const daysAgo = (n: number) => new Date(Date.parse(`${getMalaysiaDate()}T00:00:00+08:00`) - n * 864e5 + 8 * 36e5).toISOString().slice(0, 10);
const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');

async function invokeError(error: any): Promise<string> {
  try { return (await error?.context?.json())?.error || error?.message || 'error'; } catch { return error?.message || 'error'; }
}

export default function CustomerTikTok() {
  const { profile } = useAuth();
  const isOwner = profile?.role === 'client';
  const qc = useQueryClient();
  const [view, setView] = useState<'active' | 'closed' | 'all'>('active');
  const [search, setSearch] = useState('');
  // Date range (order created, MYT) + shop: picked values apply only on Filter (same for list and summary).
  const [startDate, setStartDate] = useState(() => daysAgo(29));
  const [endDate, setEndDate] = useState(() => getMalaysiaDate());
  const [pendingStart, setPendingStart] = useState(startDate);
  const [pendingEnd, setPendingEnd] = useState(endDate);
  const applyDates = () => { setStartDate(pendingStart); setEndDate(pendingEnd); };
  const [shopFilter, setShopFilter] = useState('all');
  const [buyerChip, setBuyerChip] = useState<'all' | BuyerStatus>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [reveal, setReveal] = useState<{ order: Order; pii?: Record<string, string>; error?: string } | null>(null);

  // finish a connect that started before login (code saved by the callback page)
  useEffect(() => {
    const raw = sessionStorage.getItem(TIKTOK_PENDING_KEY);
    if (!raw || !isOwner) return;
    sessionStorage.removeItem(TIKTOK_PENDING_KEY);
    try {
      const p = JSON.parse(raw);
      if (Date.now() - Number(p.at) > 25 * 60e3) return;
      finishTiktokConnect(p.code, p.state).then((r) => {
        (r.ok ? toast.success : toast.error)(r.message);
        qc.invalidateQueries({ queryKey: ['tiktok-shops'] });
      });
    } catch { /* ignore */ }
  }, [isOwner, qc]);

  const shopsQ = useQuery({
    queryKey: ['tiktok-shops'],
    queryFn: async () => {
      const { data, error } = await supabase.from('tiktok_shops' as any).select(SHOP_COLS).order('connected_at');
      if (error) throw error;
      return (data || []) as unknown as Shop[];
    },
  });

  const ordersQ = useQuery({
    queryKey: ['tiktok-orders', startDate, endDate, shopFilter],
    queryFn: async () => fetchAllRows<Order>(() => {
      let q = supabase.from('tiktok_orders' as any).select(ORDER_COLS).order('tts_create_time', { ascending: false });
      if (startDate) q = q.gte('tts_create_time', `${startDate}T00:00:00+08:00`);
      if (endDate) q = q.lte('tts_create_time', `${endDate}T23:59:59.999+08:00`);
      if (shopFilter !== 'all') q = q.eq('shop_id', shopFilter);
      return q;
    }, 'order_id'),
  });

  // summary = every order in the date range + shop (all statuses); the list adds view / chip / search
  const summary = useMemo(() => summarizeBuyerData(ordersQ.data || []), [ordersQ.data]);
  const orders = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (ordersQ.data || []).filter((o) => {
      if (view === 'active' && !ACTIVE.includes(o.status)) return false;
      if (view === 'closed' && !['COMPLETED', 'CANCELLED'].includes(o.status)) return false;
      if (buyerChip !== 'all' && buyerStatusOf(o.buyer_data_status) !== buyerChip) return false;
      if (!s) return true;
      return o.order_id.includes(s) || (o.tracking_number || '').toLowerCase().includes(s)
        || (o.line_items || []).some((li) => `${li.seller_sku} ${li.product_name}`.toLowerCase().includes(s));
    });
  }, [ordersQ.data, search, view, buyerChip]);
  const breakdown = [
    ...Object.entries(summary.byShipping).map(([k, v]) => ({ key: `s-${k}`, label: `Shipping ${k}`, ...v })),
    ...Object.entries(summary.byFulfillment).map(([k, v]) => ({ key: `f-${k}`, label: `Fulfillment ${k}`, ...v })),
  ];

  const connect = async () => {
    setBusy('connect');
    const { data, error } = await supabase.functions.invoke('tiktok-oauth-start', { body: {} });
    setBusy(null);
    if (error || !(data as any)?.url) { toast.error(`Tak dapat mula sambungan: ${await invokeError(error)}`); return; }
    window.location.href = (data as any).url;
  };

  const disconnect = async (shop: Shop) => {
    const ok = await Swal.fire({
      title: `Putuskan ${shop.shop_name || shop.shop_id}?`,
      text: 'Token TikTok dipadam dan order tidak lagi disegerakkan. Data pembeli order sedia ada dipadam selepas tempoh return.',
      icon: 'warning', showCancelButton: true, confirmButtonText: 'Putuskan', cancelButtonText: 'Batal', confirmButtonColor: '#dc2626',
    });
    if (!ok.isConfirmed) return;
    setBusy(`dc-${shop.shop_id}`);
    const { error } = await supabase.functions.invoke('tiktok-oauth-start', { body: { action: 'disconnect', shop_id: shop.shop_id } });
    setBusy(null);
    if (error) { toast.error(await invokeError(error)); return; }
    toast.success('TikTok Shop diputuskan');
    qc.invalidateQueries({ queryKey: ['tiktok-shops'] });
  };

  const openReveal = async (order: Order) => {
    setReveal({ order });
    const { data, error } = await supabase.functions.invoke('tiktok-pii-view', { body: { order_id: order.order_id } });
    if (error) {
      const code = await invokeError(error);
      setReveal({ order, error: code === 'purged' ? 'purged' : code === 'not_active' ? 'not_active' : code });
      return;
    }
    setReveal({ order, pii: (data as any)?.pii || {} });
  };

  const openLabel = async (order: Order) => {
    setBusy(`lb-${order.order_id}`);
    const { data, error } = await supabase.functions.invoke('tiktok-label', { body: { order_id: order.order_id } });
    setBusy(null);
    if (error) {
      const code = await invokeError(error);
      toast.error(code === 'no_package_yet' || code === 'label_not_ready'
        ? 'Label belum tersedia — atur penghantaran (Arrange Shipment) di TikTok Seller Center dahulu.'
        : `Gagal dapatkan label: ${code}`);
      return;
    }
    window.open((data as any).doc_url, '_blank', 'noopener');
  };

  const shops = shopsQ.data || [];
  const needsReauth = shops.filter((s) => s.status === 'needs_reauth');
  const expiring = shops.filter((s) => s.status === 'active' && (s.status_reason || '').startsWith('auth_expiring'));

  return (
    <div className="space-y-4">
      <PageHeader
        title="Customer TikTok"
        description="Order TikTok Shop untuk pembungkusan & penghantaran sahaja."
        icon={Store}
        tone="pink"
        actions={isOwner && shops.length > 0 ? (
          <Button variant="outline" size="sm" onClick={connect} disabled={busy === 'connect'}>
            {busy === 'connect' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Link2 className="mr-2 h-4 w-4" />}Sambung kedai lain
          </Button>
        ) : undefined}
      />

      <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          Polisi TikTok: data pembeli hanya untuk proses order itu. <b>Dilarang</b> hubungi pembeli di luar TikTok (WhatsApp, call, SMS) atau simpan dalam senarai pelanggan.
          Data dipadam automatik selepas order selesai/batal dan tempoh return tamat. Stok tidak ditolak automatik — buat Stock Out seperti biasa.
        </span>
      </div>

      {needsReauth.map((s) => (
        <div key={s.id} className="flex flex-col gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 sm:flex-row sm:items-center sm:justify-between">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" />{s.shop_name || s.shop_id}: sambungan TikTok perlu disambung semula.</span>
          {isOwner && <Button size="sm" onClick={connect} disabled={busy === 'connect'}>Sambung semula</Button>}
        </div>
      ))}
      {expiring.map((s) => (
        <div key={s.id} className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" />{s.shop_name || s.shop_id}: kebenaran TikTok akan tamat tidak lama lagi.</span>
          {isOwner && <Button size="sm" variant="outline" onClick={connect} disabled={busy === 'connect'}>Sambung semula</Button>}
        </div>
      ))}

      <Card>
        <CardContent className="p-4">
          {shopsQ.isLoading ? <TableSkeleton rows={1} cols={3} /> : shops.length === 0 ? (
            <EmptyState
              icon={Store}
              title="Belum ada TikTok Shop disambung"
              description={isOwner ? 'Sambung TikTok Shop anda untuk tarik order secara automatik.' : 'Minta pemilik akaun (HQ) sambung TikTok Shop.'}
              action={isOwner ? (
                <Button onClick={connect} disabled={busy === 'connect'}>
                  {busy === 'connect' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Link2 className="mr-2 h-4 w-4" />}Sambung TikTok Shop
                </Button>
              ) : undefined}
            />
          ) : (
            <div className="flex flex-wrap gap-2">
              {shops.map((s) => (
                <div key={s.id} className="flex items-center gap-3 rounded-lg border px-3 py-2 text-sm">
                  <Store className="h-4 w-4 text-pink-600" />
                  <div>
                    <div className="font-medium">{s.shop_name || s.shop_id}</div>
                    <div className="text-xs text-muted-foreground">{s.region || ''} · {s.status === 'active' ? 'Aktif' : s.status === 'needs_reauth' ? 'Perlu sambung semula' : 'Diputuskan'}</div>
                  </div>
                  {isOwner && s.status !== 'disconnected' && (
                    <Button variant="ghost" size="icon" title="Putuskan" onClick={() => disconnect(s)} disabled={busy === `dc-${s.shop_id}`}>
                      <Unlink className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {shops.length > 0 && (
        <Card>
          <CardContent className="space-y-3 p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
              <div><label className="section-label mb-1 block">Order dari</label><Input type="date" value={pendingStart} onChange={(e) => setPendingStart(e.target.value)} className="w-full sm:w-40" /></div>
              <div><label className="section-label mb-1 block">Hingga</label><Input type="date" value={pendingEnd} onChange={(e) => setPendingEnd(e.target.value)} className="w-full sm:w-40" /></div>
              {shops.length > 1 && (
                <div>
                  <label className="section-label mb-1 block">Kedai</label>
                  <Select value={shopFilter} onValueChange={setShopFilter}>
                    <SelectTrigger className="w-full sm:w-48"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Semua kedai</SelectItem>
                      {shops.map((s) => <SelectItem key={s.id} value={s.shop_id}>{s.shop_name || s.shop_id}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2"><DateApplyButton onClick={applyDates} /><UnappliedDateNote pendingStart={pendingStart} pendingEnd={pendingEnd} startDate={startDate} endDate={endDate} /></div>
            </div>

            {/* Buyer data TikTok sent (flags only): masking follows TikTok shipping */}
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              <StatCard icon={CheckCircle2} tone="green" label="Data penuh" value={summary.full}
                hint={summary.pctFull != null ? `${summary.pctFull}% penuh` : undefined}
                onClick={() => setBuyerChip(buyerChip === 'full' ? 'all' : 'full')} active={buyerChip === 'full'} />
              <StatCard icon={ShieldHalf} tone="amber" label="Sebahagian" value={summary.partial}
                onClick={() => setBuyerChip(buyerChip === 'partial' ? 'all' : 'partial')} active={buyerChip === 'partial'} />
              <StatCard icon={EyeOff} tone="slate" label="Bertanda ***" value={summary.masked}
                onClick={() => setBuyerChip(buyerChip === 'masked' ? 'all' : 'masked')} active={buyerChip === 'masked'} />
              <StatCard icon={Clock} tone="blue" label="Menunggu" value={summary.pending} hint="Belum bayar / on hold"
                onClick={() => setBuyerChip(buyerChip === 'pending' ? 'all' : 'pending')} active={buyerChip === 'pending'} />
            </div>
            {breakdown.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px] text-xs">
                  <thead>
                    <tr className="border-b text-left uppercase text-muted-foreground">
                      <th className="py-1.5 pr-3">Jenis</th>
                      {BUYER_STATUSES.map((b) => <th key={b} className="py-1.5 pr-3 text-right">{BUYER_LABEL[b]}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {breakdown.map((r) => (
                      <tr key={r.key} className="border-b last:border-0">
                        <td className="py-1.5 pr-3 font-medium">{r.label}</td>
                        {BUYER_STATUSES.map((b) => <td key={b} className="py-1.5 pr-3 text-right tabular-nums">{r[b]}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant={view === 'active' ? 'default' : 'outline'} onClick={() => setView('active')}>Aktif</Button>
                <Button size="sm" variant={view === 'closed' ? 'default' : 'outline'} onClick={() => setView('closed')}>Selesai / Batal</Button>
                <Button size="sm" variant={view === 'all' ? 'default' : 'outline'} onClick={() => setView('all')}>Semua</Button>
              </div>
              <div className="relative sm:w-72">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input className="pl-8" placeholder="Cari order ID / SKU / tracking" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(['all', ...BUYER_STATUSES] as const).map((b) => (
                <button key={b} type="button" onClick={() => setBuyerChip(b)}
                  className={`rounded-full border px-2.5 py-0.5 text-xs ${buyerChip === b ? 'border-primary bg-primary text-primary-foreground' : 'bg-background text-muted-foreground hover:bg-muted'}`}>
                  {b === 'all' ? 'Semua data' : BUYER_LABEL[b]}{b === 'all' ? '' : ` (${summary[b]})`}
                </button>
              ))}
            </div>

            {ordersQ.isLoading ? <TableSkeleton rows={5} cols={7} /> : orders.length === 0 ? (
              <EmptyState icon={Store} title="Tiada order" description={view === 'active' ? 'Order TikTok baru akan muncul di sini secara automatik.' : 'Tiada order untuk tapisan ini.'} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[860px] text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs uppercase text-muted-foreground">
                      <th className="py-2 pr-3">Order</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Item (SKU × qty)</th>
                      <th className="py-2 pr-3 text-right">Jumlah</th>
                      <th className="py-2 pr-3">Kurier / Tracking</th>
                      <th className="py-2 pr-3">Lokasi</th>
                      <th className="py-2">Tindakan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.map((o) => (
                      <tr key={o.order_id} className="border-b align-top last:border-0">
                        <td className="py-2 pr-3">
                          <div className="font-mono text-xs">{o.order_id}</div>
                          <div className="text-xs text-muted-foreground">{fmtDate(o.tts_create_time)}</div>
                        </td>
                        <td className="py-2 pr-3">
                          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_TONE[o.status] || 'bg-slate-100 text-slate-700'}`}>{STATUS_LABEL[o.status] || o.status}</span>
                          {o.return_open && <div className="mt-1 text-xs text-red-600">Return dibuka</div>}
                          <div className="mt-1">
                            <span className={`rounded px-1.5 py-0.5 text-[11px] ${BUYER_TONE[buyerStatusOf(o.buyer_data_status)]}`}>{BUYER_LABEL[buyerStatusOf(o.buyer_data_status)]}</span>
                          </div>
                          <div className="mt-1 text-[11px] text-muted-foreground">{o.shipping_type || '—'} · {fulfillmentLabel(o.fulfillment_type)}</div>
                        </td>
                        <td className="py-2 pr-3">
                          {(o.line_items || []).map((li, i) => (
                            <div key={i} className="text-xs">
                              <span className="font-mono font-semibold">{li.seller_sku || li.sku_id}</span> × <b>{li.qty}</b>
                              <span className="text-muted-foreground"> — {li.product_name}{li.sku_name ? ` (${li.sku_name})` : ''}</span>
                            </div>
                          ))}
                        </td>
                        <td className="py-2 pr-3 text-right">
                          <div>{formatRM(Number(o.sub_total ?? o.total_amount ?? 0))}</div>
                          {o.net_settlement != null && <div className="text-xs font-medium text-emerald-700">Net {formatRM(Number(o.net_settlement))}</div>}
                          {o.fin_commission != null && Number(o.fin_commission) !== 0 && <div className="text-[11px] text-muted-foreground">Komisen {formatRM(Math.abs(Number(o.fin_commission)))}</div>}
                          {o.fin_affiliate != null && Number(o.fin_affiliate) !== 0 && <div className="text-[11px] text-muted-foreground">Affiliate {formatRM(Math.abs(Number(o.fin_affiliate)))}</div>}
                          {o.fin_sst != null && Number(o.fin_sst) !== 0 && <div className="text-[11px] text-muted-foreground">SST {formatRM(Math.abs(Number(o.fin_sst)))}</div>}
                        </td>
                        <td className="py-2 pr-3 text-xs">
                          <div>{o.shipping_provider || '—'}</div>
                          <div className="font-mono">{o.tracking_number || ''}</div>
                        </td>
                        <td className="py-2 pr-3 text-xs">{[o.recipient_city, o.recipient_state].filter(Boolean).join(', ') || '—'}</td>
                        <td className="py-2">
                          <div className="flex flex-wrap gap-1">
                            {o.pii_purged_at || o.pii_state === 'purged' ? (
                              <span className="text-xs text-muted-foreground">Data pembeli telah dipadam (polisi TikTok)</span>
                            ) : o.pii_state === 'masked' || (o.pii_state !== 'stored' && buyerStatusOf(o.buyer_data_status) === 'masked') ? (
                              <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600">Disembunyikan oleh TikTok (TikTok Shipping)</span>
                            ) : o.pii_state === 'stored' && ACTIVE.includes(o.status) ? (
                              <Button size="sm" variant="outline" onClick={() => openReveal(o)}><Eye className="mr-1 h-3.5 w-3.5" />Lihat alamat</Button>
                            ) : ACTIVE.includes(o.status) && o.pii_state === 'none' ? (
                              <span className="text-xs text-muted-foreground">Alamat belum tersedia</span>
                            ) : null}
                            {ACTIVE.includes(o.status) && (o.package_ids || []).length > 0 && (
                              <Button size="sm" variant="outline" onClick={() => openLabel(o)} disabled={busy === `lb-${o.order_id}`}>
                                {busy === `lb-${o.order_id}` ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <FileDown className="mr-1 h-3.5 w-3.5" />}Label
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Dialog open={!!reveal} onOpenChange={(o) => !o && setReveal(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Alamat penghantaran — {reveal?.order.order_id}</DialogTitle></DialogHeader>
          {!reveal?.pii && !reveal?.error && <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin" /></div>}
          {reveal?.error && (
            <p className="text-sm text-muted-foreground">
              {reveal.error === 'purged' ? 'Data pembeli telah dipadam (polisi TikTok).'
                : reveal.error === 'not_active' ? 'Order ini tidak aktif lagi — alamat tidak boleh dilihat.'
                : `Tak dapat buka: ${reveal.error}`}
            </p>
          )}
          {reveal?.pii && (
            <div className="space-y-2 text-sm select-none">
              <div><span className="text-muted-foreground">Nama: </span>{reveal.pii.name || '—'}</div>
              <div><span className="text-muted-foreground">Telefon: </span>{reveal.pii.phone || '—'}</div>
              <div><span className="text-muted-foreground">Alamat: </span>{reveal.pii.full_address || reveal.pii.address_detail || '—'}</div>
              {reveal.pii.postal_code && <div><span className="text-muted-foreground">Poskod: </span>{reveal.pii.postal_code}</div>}
              <p className="pt-2 text-xs text-amber-700">Untuk penghantaran order ini sahaja. Jangan salin ke WhatsApp atau senarai pelanggan.</p>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
