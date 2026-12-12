import { useState, useEffect, useRef } from "react";
import { NEW_PROBLEM_QUERY_KEY } from "@/hooks/useNewProblemCount";
import { getImpersonation } from "@/lib/impersonation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/context/AuthContext";
import { useTeam } from "@/hooks/useTeam";
import { TeamFilter } from "@/components/TeamFilter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getMalaysiaStartOfMonth, getMalaysiaEndOfMonth, fetchAllRows, formatDMY } from "@/lib/utils";
import { TablePagination } from "@/components/TablePagination";
import {
  Package,
  Clock,
  Loader2,
  Printer,
  Search,
  DollarSign,
  CheckCircle2,
  RotateCcw,
  MessageCircle,
  Filter,
  RefreshCw,
  AlertTriangle,
  Truck,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader, StatCard, TableSkeleton, EmptyState } from "@/components/common/SoftUI";

import UnappliedDateNote from '@/components/UnappliedDateNote';
import { OrderTracking, Box2Status } from '@/components/common/TwoBox';
const PAGE_SIZE_OPTIONS = [10, 50, 100];

// Problematic = Shipped order whose live parcel status hints a delivery problem.
// Same word list as the DB trigger stamp_problem_at() (sets problem_at) — keep them in sync.
const PROBLEM_RE = /problem|failed|gagal|unsuccess|unable|reject|reschedul|not available|no answer|wrong address|attempt|tidak dapat|return/i;
// problem_at / mark_problems_seen() are newer than the generated DB types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
// Courier name from the kurier field ("JNT COD" -> "JNT").
const ptBaseCourier = (kurier?: string): string => {
  const k = (kurier || "").toLowerCase();
  if (k.includes("poslaju")) return "Poslaju";
  if (k.includes("ninjavan")) return "Ninjavan";
  if (k.includes("jnt")) return "JNT";
  if (k.includes("dhl")) return "DHL";
  if (k.includes("spx")) return "SPX";
  if (k.includes("tiktok")) return "Kurier Tiktok";
  if (k.includes("shopee")) return "Kurier Shopee";
  return (kurier || "").replace(/\s+(COD|CASH)$/i, "").trim() || "Lain";
};

const LogisticPendingTracking = () => {
  const { user, profile } = useAuth();
  const queryClient = useQueryClient();
  const [viewingWaybillId, setViewingWaybillId] = useState<string | null>(null);

  // View a waybill INLINE (ParcelDaily's connoteURL is octet-stream → downloads);
  // route through merge-waybills so it returns application/pdf and opens in a tab.
  const handleViewWaybill = async (order: any) => {
    const url = order.waybill_url;
    if (!url) return;
    setViewingWaybillId(order.id);
    try {
      const { data, error } = await supabase.functions.invoke("merge-waybills", { body: { waybillUrls: [url] } });
      if (error || !data) throw new Error("view failed");
      const blob = new Blob([data], { type: "application/pdf" });
      window.open(URL.createObjectURL(blob), "_blank");
    } catch {
      window.open(url, "_blank");
    } finally {
      setViewingWaybillId(null);
    }
  };

  // Filter states
  const [search, setSearch] = useState("");
  const [teamFilter, setTeamFilter] = useState('');
  const { nameByIdstaff } = useTeam();
  // A marketer staff sees ONLY their own orders (no team filter).
  const isMarketer = profile?.role === 'marketer';
  const ownIdStaff = profile?.idstaff || '';
  const [pendingStart, setPendingStart] = useState(getMalaysiaStartOfMonth());
  const [pendingEnd, setPendingEnd] = useState(getMalaysiaEndOfMonth());
  const [startDate, setStartDate] = useState(getMalaysiaStartOfMonth());
  const [endDate, setEndDate] = useState(getMalaysiaEndOfMonth());
  const [platformFilter, setPlatformFilter] = useState("all");
  // Clickable summary-box filters.
  const [paymentFilter, setPaymentFilter] = useState<"All" | "COD" | "CASH">("All");
  const [courierFilter, setCourierFilter] = useState("All");
  const [problematicOnly, setProblematicOnly] = useState(false);
  const [pageSize, setPageSize] = useState(50);
  const [currentPage, setCurrentPage] = useState(1);

  // Selection state
  const [selectedOrders, setSelectedOrders] = useState<Set<string>>(new Set());

  // Loading states
  const [isPrinting, setIsPrinting] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  // Fetch all profiles for marketer name and whatsapp lookup
  const { data: profiles = [] } = useQuery({
    queryKey: ["profiles-lookup"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("username, full_name, whatsapp_number");
      if (error) throw error;
      return data || [];
    },
  });

  // Create maps for quick lookup by username (marketer_id_staff)
  const profilesMap = new Map(profiles.map((p: any) => [p.username, p.full_name]));
  const whatsappMap = new Map(profiles.map((p: any) => [p.username, p.whatsapp_number]));

  // Fetch pending tracking orders (Shipped + SEO not successful) - includes both COD and CASH
  // All platforms now use NinjaVan (including Tiktok)
  // Filter by date_order (not date_processed)
  const { data: orders = [], isLoading } = useQuery({
    queryKey: ["logistic-pending-tracking", startDate, endDate],
    queryFn: async () => {
      // Use fetchAllRows to bypass the 1000-row limit
      const data = await fetchAllRows(() => {
        let query = supabase
          .from("customer_purchases")
          .select(`
            *,
            bundle:logistic_bundles(name, sku, skip_courier)
          `)
          .not('id_sale', 'like', 'TT-%') // TikTok mirror rows: Customer TikTok only
          .eq("delivery_status", "Shipped")
          .order("date_order", { ascending: false });

        if (startDate) query = query.gte("date_order", startDate);
        if (endDate) query = query.lte("date_order", endDate);

        return query;
      });
      return data || [];
    },
  });

  // Problem-parcel alert (owner 2026-12-04): parcels that turned problematic since this user's last
  // visit blink for this visit. mark_problems_seen() returns the previous visit time and records now
  // (ref guard: StrictMode runs effects twice in dev — a 2nd call would return "now", nothing would blink).
  // undefined = not known yet / feature not set up → nothing blinks.
  // Admin "login as" a client: read the client's last visit but don't mark it — the client hasn't seen them.
  const [visitSeenAt, setVisitSeenAt] = useState<string | null | undefined>(undefined);
  const markedRef = useRef(false);
  useEffect(() => {
    if (markedRef.current || !profile?.id) return;
    markedRef.current = true;
    (async () => {
      if (getImpersonation()) {
        const { data, error } = await db.from("profiles").select("problem_seen_at").eq("id", profile.id).maybeSingle();
        if (!error) setVisitSeenAt(data?.problem_seen_at ?? null);
        return;
      }
      const { data, error } = await db.rpc("mark_problems_seen");
      if (error) return;
      setVisitSeenAt((data as string | null) ?? null);
      queryClient.invalidateQueries({ queryKey: [NEW_PROBLEM_QUERY_KEY] });
    })();
  }, [profile?.id, queryClient]);
  const isNewProblem = (o: { problem_at?: string | null; delivery_status?: string | null }) =>
    visitSeenAt !== undefined && !!o.problem_at && o.delivery_status === "Shipped" &&
    (visitSeenAt === null || new Date(o.problem_at) > new Date(visitSeenAt));

  // New problems dated outside the picked range still show (else opening the tab would mark them
  // seen unseen) — fetched separately and merged in. Key shares the "logistic-pending-tracking" prefix
  // so Success/Return/Sync invalidations refresh it too (else a stale "Shipped" copy stays in the list).
  const { data: newProblemOrders = [] } = useQuery({
    queryKey: ["logistic-pending-tracking", "new-problems", visitSeenAt, isMarketer ? ownIdStaff : ""],
    enabled: visitSeenAt !== undefined,
    queryFn: async () =>
      fetchAllRows(() => {
        let q = db
          .from("customer_purchases")
          .select(`*, bundle:logistic_bundles(name, sku, skip_courier)`)
          .not('id_sale', 'like', 'TT-%') // TikTok mirror rows: Customer TikTok only
          .eq("delivery_status", "Shipped")
          .not("problem_at", "is", null)
          .order("problem_at", { ascending: false });
        if (visitSeenAt) q = q.gt("problem_at", visitSeenAt);
        if (isMarketer) q = q.eq("marketer_id_staff", ownIdStaff);
        return q;
      }),
  });
  const inRangeIds = new Set(orders.map((o) => o.id));
  const allOrders = [...orders, ...newProblemOrders.filter((o) => !inRangeIds.has(o.id))];

  // Filter orders
  const effectiveFilter = isMarketer ? ownIdStaff : teamFilter;
  const filteredOrders = allOrders.filter((order: any) => {
    if (effectiveFilter && (order.marketer_id_staff || '') !== effectiveFilter) return false;
    // Exclude Self Pickup — self-collect has no courier tracking to await.
    if ((order.kurier || '').toUpperCase().includes('PICKUP')) return false;
    // Every Shipped order counts (owner 2026-10-25) — with or without tracking, whatever
    // the courier scan says. Only Self Pickup (above) is left out.
    // Platform filter
    if (platformFilter !== "all" && (order.jenis_platform || "Manual") !== platformFilter) return false;

    // Clickable box filters: payment / courier / problematic
    {
      const cod = order.type_payment === "COD" || (order.kurier || "").includes("COD");
      if (paymentFilter === "COD" && !cod) return false;
      if (paymentFilter === "CASH" && cod) return false;
    }
    if (courierFilter !== "All" && ptBaseCourier(order.kurier) !== courierFilter) return false;
    if (problematicOnly && !PROBLEM_RE.test(order.seos || "")) return false;

    // Search filter
    if (search.trim()) {
      const searchTerms = search.toLowerCase().split("+").map((s) => s.trim()).filter(Boolean);
      const matchesSearch = searchTerms.every((term) =>
        order.name_customer?.toLowerCase().includes(term) ||
        order.phone_customer?.toLowerCase().includes(term) ||
        order.tracking_number?.toLowerCase().includes(term) ||
        order.tracking_number_2?.toLowerCase().includes(term) ||
        order.bundle?.name?.toLowerCase().includes(term) ||
        order.address_customer?.toLowerCase().includes(term)
      );
      if (!matchesSearch) return false;
    }

    return true;
  });

  // New problem parcels first (stable sort keeps the date order within each part).
  filteredOrders.sort((a, b) => Number(isNewProblem(b)) - Number(isNewProblem(a)));

  // Pagination
  const totalPages = Math.ceil(filteredOrders.length / pageSize);
  const paginatedOrders = filteredOrders.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  );

  const isProblematic = (o: any) => PROBLEM_RE.test(o.seos || "");
  const isCod = (o: any) => o.type_payment === "COD" || (o.kurier || "").includes("COD");

  // Counts — all rows here are SHIPPED (pickup already excluded above).
  // Computed over orders that pass every filter EXCEPT the box filters, so each
  // box shows its true total and clicking one narrows the table.
  const counts = {
    total: filteredOrders.length,
    cod: filteredOrders.filter(isCod).length,
    cash: filteredOrders.filter((o: any) => !isCod(o)).length,
    totalSales: filteredOrders.reduce((sum: number, o: any) => sum + (Number(o.total_sale) || 0), 0),
    problematic: filteredOrders.filter(isProblematic).length,
    newProblems: filteredOrders.filter(isNewProblem).length,
  };

  // Per-courier breakdown: Shipped / COD / Cash / Problematic.
  const courierStats = (() => {
    const map = new Map<string, { name: string; total: number; cod: number; cash: number; problematic: number }>();
    for (const o of filteredOrders) {
      const name = ptBaseCourier(o.kurier);
      const e = map.get(name) || { name, total: 0, cod: 0, cash: 0, problematic: 0 };
      e.total++;
      isCod(o) ? e.cod++ : e.cash++;
      if (isProblematic(o)) e.problematic++;
      map.set(name, e);
    }
    return [...map.values()].sort((a, b) => b.total - a.total);
  })();

  // Checkbox handlers
  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedOrders(new Set(paginatedOrders.map((o: any) => o.id)));
    } else {
      setSelectedOrders(new Set());
    }
  };

  const handleSelectOrder = (orderId: string, checked: boolean) => {
    const newSelection = new Set(selectedOrders);
    if (checked) {
      newSelection.add(orderId);
    } else {
      newSelection.delete(orderId);
    }
    setSelectedOrders(newSelection);
  };

  const isAllSelected = paginatedOrders.length > 0 && paginatedOrders.every((o: any) => selectedOrders.has(o.id));

  // Bulk Print: fetch stored waybill URLs (from CHECKOUT webhook) and open each PDF
  const handleBulkPrint = async () => {
    if (selectedOrders.size === 0) {
      toast.error("Please select orders to print waybills");
      return;
    }
    setIsPrinting(true);
    try {
      const { data, error } = await supabase.functions.invoke("parceldaily-waybill", {
        body: { mode: "urls", purchaseIds: Array.from(selectedOrders) },
      });
      if (error) throw new Error(error.message);
      if (data?.error) throw new Error(data.error);
      const waybills: Array<{ waybillUrl: string }> = data?.waybills || [];
      if (waybills.length === 0) {
        toast.error("Selected orders do not have waybills yet");
        return;
      }
      // Merge all selected waybills into ONE PDF (one tab) instead of opening a
      // tab per URL — the per-URL loop was popup-blocked / unusable at 50-100+.
      const waybillUrls = waybills.map((w) => w.waybillUrl);
      const { data: sessionData } = await supabase.auth.getSession();
      const merged = await supabase.functions.invoke("merge-waybills", {
        body: { waybillUrls },
        headers: { Authorization: `Bearer ${sessionData?.session?.access_token}` },
      });
      if (merged.error) throw new Error(merged.error.message || "Failed to merge waybills");
      const blob = new Blob([merged.data], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast.success(`${waybills.length} waybill(s) merged into one PDF`);
    } catch (error: any) {
      toast.error(error.message || "Failed to fetch waybills");
    } finally {
      setIsPrinting(false);
    }
  };

  // Update the delivery outcome for an in-transit order. Only Success or Return
  // are valid terminal states (same rule the ParcelDaily webhook enforces).
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const handleStatusUpdate = async (order: any, status: "Success" | "Return") => {
    const label = status === "Success" ? "Success (delivered)" : "Return";
    if (!window.confirm(`Mark this order as ${label}?`)) return;
    setUpdatingId(order.id);
    try {
      // Delivery outcome only — COD cash collection stays a Finance action
      // (Pending COD Collection), so date_payment is left untouched here.
      // delivery_status_manual flags this as a manual (staff) outcome, not webhook.
      // Manual Return also stamps date_return so it surfaces in the Return tab.
      const klToday = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
      const payload: Record<string, any> =
        status === "Success"
          ? { delivery_status: "Success", seo: "Successful Delivery", seos: "Successful Delivery", delivery_status_manual: true }
          : { delivery_status: "Return", seos: "Return", delivery_status_manual: true, ...(order.date_return ? {} : { date_return: klToday }) };
      const { error } = await supabase
        .from("customer_purchases")
        .update(payload)
        .eq("id", order.id);
      if (error) throw error;

      toast.success(`Order marked as ${status}`);
      queryClient.invalidateQueries({ queryKey: ["logistic-pending-tracking"] });
    } catch (error: any) {
      toast.error(error.message || "Failed to update order");
    } finally {
      setUpdatingId(null);
    }
  };

  // Sync: reload latest orders from DB (status is auto-updated by webhook)
  const handleSync = async () => {
    setIsSyncing(true);
    try {
      // Prefix → the date-range list AND the merged new-problem list reload together.
      await queryClient.invalidateQueries({ queryKey: ["logistic-pending-tracking"] });
      toast.success("Synced");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleFilterChange = () => {
    setCurrentPage(1);
    setSelectedOrders(new Set());
  };

  const applyDateFilter = () => {
    setStartDate(pendingStart);
    setEndDate(pendingEnd);
    handleFilterChange();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pending Tracking"
        description="Orders in transit — shipped, awaiting delivery"
        icon={Clock}
        tone="brand"
        actions={
          <Button variant="outline" onClick={handleSync} disabled={isSyncing}>
            <RefreshCw className={`w-4 h-4 mr-2 ${isSyncing ? "animate-spin" : ""}`} />
            Sync
          </Button>
        }
      />

      {/* Stats Cards — clickable filters. Total Shipped clears; COD/Cash filter by
          payment; Problematic filters to problem parcels only. */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard
          icon={Clock}
          tone="purple"
          label="Total Shipped"
          value={counts.total}
          active={paymentFilter === "All" && !problematicOnly && courierFilter === "All"}
          onClick={() => { setPaymentFilter("All"); setProblematicOnly(false); setCourierFilter("All"); handleFilterChange(); }}
        />
        <StatCard
          icon={DollarSign}
          tone="orange"
          label="Total COD"
          value={<span className="text-orange-600">{counts.cod}</span>}
          active={paymentFilter === "COD"}
          onClick={() => { setPaymentFilter(paymentFilter === "COD" ? "All" : "COD"); handleFilterChange(); }}
        />
        <StatCard
          icon={DollarSign}
          tone="green"
          label="Total Cash"
          value={<span className="text-green-600">{counts.cash}</span>}
          active={paymentFilter === "CASH"}
          onClick={() => { setPaymentFilter(paymentFilter === "CASH" ? "All" : "CASH"); handleFilterChange(); }}
        />
        {/* Problematic — click to show only problem parcels (high chance of Return). */}
        <StatCard
          icon={AlertTriangle}
          tone={counts.problematic > 0 ? "red" : "slate"}
          label="Total Problematic"
          value={
            <span className={counts.problematic > 0 ? "text-red-600 dark:text-red-400" : ""}>
              {counts.problematic}
              {counts.newProblems > 0 && (
                <span className="ml-2 align-middle text-xs font-bold motion-safe:animate-pulse">({counts.newProblems} baru)</span>
              )}
            </span>
          }
          active={problematicOnly}
          onClick={() => { setProblematicOnly(!problematicOnly); handleFilterChange(); }}
          className={problematicOnly ? "bg-red-50/60 dark:bg-red-950/20" : counts.problematic > 0 ? "border-red-300 bg-red-50/60 dark:border-red-500/40 dark:bg-red-950/20" : ""}
        />
      </div>

      {/* Kurier breakdown — click to filter by courier. Shipped / COD / Cash / Problematic */}
      {courierStats.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {courierStats.map((cs) => (
            <StatCard
              key={cs.name}
              icon={Truck}
              tone={cs.problematic > 0 ? "red" : "purple"}
              label={cs.name}
              value={cs.total}
              active={courierFilter === cs.name}
              onClick={() => { setCourierFilter(courierFilter === cs.name ? "All" : cs.name); handleFilterChange(); }}
              className={courierFilter !== cs.name && cs.problematic > 0 ? "border-l-4 border-l-red-500" : ""}
              hint={<span className="flex flex-col gap-0.5 whitespace-normal">
                <span>Shipped</span>
                <span className="flex flex-wrap gap-x-2">
                  <span className="text-orange-600">{cs.cod} COD</span>
                  <span className="text-green-600">{cs.cash} Cash</span>
                </span>
                <span className={cs.problematic > 0 ? "text-red-600 font-medium" : ""}>{cs.problematic} Problematic</span>
              </span>}
            />
          ))}
        </div>
      )}

      {/* Filters */}
      <Card>
        <CardContent className="p-4 sm:p-5">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
              <div className="relative w-full sm:min-w-[220px] sm:flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  placeholder="Search... (use + to combine)"
                  value={search}
                  onChange={(e) => { setSearch(e.target.value); handleFilterChange(); }}
                  className="pl-10"
                />
              </div>
              {!isMarketer && <TeamFilter value={teamFilter} onChange={(v) => { setTeamFilter(v); handleFilterChange(); }} />}
              <div className="grid grid-cols-2 gap-2 sm:flex">
                <Input
                  type="date"
                  value={pendingStart}
                  onChange={(e) => setPendingStart(e.target.value)}
                  className="w-full sm:w-40"
                />
                <Input
                  type="date"
                  value={pendingEnd}
                  onChange={(e) => setPendingEnd(e.target.value)}
                  className="w-full sm:w-40"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={applyDateFilter} className="h-10">
                  <Filter className="w-4 h-4 mr-2" />
                  Apply
                </Button>
                <UnappliedDateNote pendingStart={pendingStart} pendingEnd={pendingEnd} startDate={startDate} endDate={endDate} />
              </div>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <Select value={platformFilter} onValueChange={(v) => { setPlatformFilter(v); handleFilterChange(); }}>
                  <SelectTrigger className="w-full sm:w-40">
                    <SelectValue placeholder="Platform" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Platform</SelectItem>
                    <SelectItem value="Facebook">Facebook</SelectItem>
                    <SelectItem value="Threads">Threads</SelectItem>
                    <SelectItem value="Tiktok">TikTok</SelectItem>
                    <SelectItem value="Database">Database</SelectItem>
                    <SelectItem value="Google">Google</SelectItem>
                  </SelectContent>
                </Select>
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">Show:</span>
                  <Select value={pageSize.toString()} onValueChange={(v) => { setPageSize(Number(v)); setCurrentPage(1); }}>
                    <SelectTrigger className="w-20">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PAGE_SIZE_OPTIONS.map((size) => (
                        <SelectItem key={size} value={size.toString()}>{size}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <Button
                variant="outline"
                onClick={handleBulkPrint}
                disabled={selectedOrders.size === 0 || isPrinting}
                className="w-full sm:w-auto"
              >
                {isPrinting ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Printer className="w-4 h-4 mr-2" />}
                Print ({selectedOrders.size})
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Table */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <TableSkeleton className="p-4" rows={8} cols={6} />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40">
                    <tr>
                      <th className="p-2 text-left w-10">
                        <Checkbox
                          checked={isAllSelected}
                          onCheckedChange={handleSelectAll}
                        />
                      </th>
                      <th className="p-2 text-left">No</th>
                      <th className="p-2 text-left text-blue-600 dark:text-blue-400">ID Staff</th>
                      <th className="p-2 text-left text-blue-600 dark:text-blue-400">Nama</th>
                      <th className="p-2 text-left">Id Sales</th>
                      <th className="p-2 text-left">Tarikh Order</th>
                      <th className="p-2 text-left">Tarikh Process</th>
                      <th className="p-2 text-left">Nama Pelanggan</th>
                      <th className="p-2 text-left">Phone</th>
                      <th className="p-2 text-left">Produk</th>
                      <th className="p-2 text-left">Kurier</th>
                      <th className="p-2 text-left">Tracking</th>
                      <th className="p-2 text-left">Total Sales</th>
                      <th className="p-2 text-left">Cara Bayaran</th>
                      <th className="p-2 text-left">Delivery Status</th>
                      <th className="p-2 text-left">Jenis Platform</th>
                      <th className="p-2 text-left">Jenis Customer</th>
                      <th className="p-2 text-left">Negeri</th>
                      <th className="p-2 text-left">Alamat</th>
                      <th className="p-2 text-left">Waybill</th>
                      <th className="p-2 text-left">Parcel Status</th>
                      <th className="p-2 text-left">WhatsApp</th>
                      <th className="p-2 text-left">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedOrders.length > 0 ? (
                      paginatedOrders.map((order: any, index: number) => (
                        <tr
                          key={order.id}
                          className={`border-b transition-colors hover:bg-muted/40 ${
                            isProblematic(order)
                              ? "bg-red-50 dark:bg-red-950/30 border-l-4 border-l-red-500"
                              : ""
                          } ${isNewProblem(order) ? "motion-safe:animate-problem-blink" : ""}`}
                        >
                          <td className="p-2">
                            <Checkbox
                              checked={selectedOrders.has(order.id)}
                              onCheckedChange={(checked) => handleSelectOrder(order.id, !!checked)}
                            />
                          </td>
                          <td className="p-2">{(currentPage - 1) * pageSize + index + 1}</td>
                          <td className="p-2 whitespace-nowrap font-mono text-blue-600 dark:text-blue-400">{order.marketer_id_staff || "-"}</td>
                          <td className="p-2 whitespace-nowrap">{nameByIdstaff.get(order.marketer_id_staff || '') || "-"}</td>
                          <td className="p-2 whitespace-nowrap">{order.id_sale || "-"}</td>
                          <td className="p-2 whitespace-nowrap">{formatDMY(order.date_order)}</td>
                          <td className="p-2 whitespace-nowrap">{formatDMY(order.date_processed)}</td>
                          <td className="p-2">{order.name_customer || "-"}</td>
                          <td className="p-2 whitespace-nowrap">{order.phone_customer || "-"}</td>
                          <td className="p-2">
                            <span className="block min-w-[160px] max-w-[260px] whitespace-normal break-words">{order.bundle?.name || order.nota_staff || "-"}</span>
                          </td>
                          <td className="p-2 whitespace-nowrap">{order.kurier || "-"}</td>
                          <td className="p-2 whitespace-nowrap">
                            <OrderTracking order={order} />
                          </td>
                          <td className="p-2 whitespace-nowrap">RM {Number(order.total_sale || 0).toFixed(2)}</td>
                          <td className="p-2">
                            <span className={`px-2 py-0.5 rounded text-xs font-medium ${order.type_payment === "COD" ? "bg-orange-100 text-orange-700" : "bg-green-100 text-green-700"}`}>
                              {order.type_payment || "-"}
                            </span>
                          </td>
                          <td className="p-2">
                            <span className="px-2 py-0.5 rounded text-xs font-medium bg-blue-100 text-blue-700">
                              {order.delivery_status || "-"}
                            </span>
                          </td>
                          <td className="p-2">
                            <span className={`text-xs font-medium ${
                              order.jenis_platform === "Tiktok" ? "text-pink-600" :
                              order.jenis_platform === "Threads" ? "text-slate-500" :
                              order.jenis_platform === "Facebook" ? "text-blue-600" :
                              order.jenis_platform === "Google" ? "text-green-600" :
                              order.jenis_platform === "Database" ? "text-purple-600" :
                              "text-gray-600"
                            }`}>
                              {order.jenis_platform || "-"}
                            </span>
                          </td>
                          <td className="p-2 text-xs">{order.jenis_customer || "-"}</td>
                          <td className="p-2 text-xs">{order.state_customer || "-"}</td>
                          <td className="p-2">
                            <div className="max-w-[150px]">
                              <p className="text-xs truncate">{order.address_customer || "-"}</p>
                              <p className="text-xs text-muted-foreground truncate">
                                {order.postcode_customer} {order.city_customer}
                              </p>
                            </div>
                          </td>
                          <td className="p-2">
                            {order.waybill_url ? (
                              <button onClick={() => handleViewWaybill(order)} disabled={viewingWaybillId === order.id} className="text-blue-600 hover:underline text-xs inline-flex items-center gap-1 disabled:opacity-50">
                                {viewingWaybillId === order.id ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                                View
                              </button>
                            ) : "-"}
                          </td>
                          <td className="p-2">
                            {isNewProblem(order) && (
                              <span className="mr-1 inline-block rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white">BARU</span>
                            )}
                            {isProblematic(order) ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300">
                                <AlertTriangle className="w-3 h-3" />
                                {order.seos || "Problematic"}
                              </span>
                            ) : (
                              <span className={`text-xs ${order.seos === "Successful Delivery" ? "text-green-600" : "text-gray-500"}`}>
                                {order.seos || "-"}
                              </span>
                            )}
                            <Box2Status order={order} />
                          </td>
                          <td className="p-2">
                            {whatsappMap.get(order.marketer_id_staff) && (
                              <a
                                href={`https://wa.me/6${(whatsappMap.get(order.marketer_id_staff) || "").replace(/^0/, "").replace(/\D/g, "")}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center justify-center w-7 h-7 bg-green-500 hover:bg-green-600 text-white rounded"
                              >
                                <MessageCircle className="w-4 h-4" />
                              </a>
                            )}
                          </td>
                          <td className="p-2">
                            {/* Marketer (team staff) can VIEW but not set the delivery
                                outcome — only HQ / logistic update Success / Return. */}
                            {isMarketer ? (
                              <span className="text-xs text-muted-foreground">-</span>
                            ) : (
                              <div className="flex items-center gap-1">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="text-green-600 border-green-200 hover:bg-green-50 h-7 px-2 text-xs"
                                  disabled={updatingId === order.id}
                                  onClick={() => handleStatusUpdate(order, "Success")}
                                >
                                  {updatingId === order.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3 mr-1" />}
                                  Success
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="text-red-600 border-red-200 hover:bg-red-50 h-7 px-2 text-xs"
                                  disabled={updatingId === order.id}
                                  onClick={() => handleStatusUpdate(order, "Return")}
                                >
                                  <RotateCcw className="w-3 h-3 mr-1" />
                                  Return
                                </Button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={24} className="p-0">
                          <EmptyState icon={Clock} title="No pending tracking orders found." />
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              <TablePagination
                page={currentPage}
                pageSize={pageSize}
                total={filteredOrders.length}
                onPageChange={setCurrentPage}
              />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default LogisticPendingTracking;
