import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useCourierProvider } from "@/hooks/useCourierProvider";
import { useAuth } from "@/context/AuthContext";
import { useTeam } from "@/hooks/useTeam";
import { TeamFilter } from "@/components/TeamFilter";
import ProductFilter from "@/components/ProductFilter";
import { useProductFilter } from "@/hooks/useProductFilter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { getMalaysiaDate, getMalaysiaStartOfMonth, formatDMY, fetchAllRows } from "@/lib/utils";
import { AUDIT_MODE } from "@/lib/audit";
import { processPospada } from "@/lib/pospada";
import { ajwaCancelTarget } from "@/lib/ajwaActions";
import { TablePagination } from "@/components/TablePagination";
import {
  Clock,
  Loader2,
  Printer,
  Send,
  Search,
  DollarSign,
  CreditCard,
  Trash2,
  Navigation,
  Pencil,
  MessageCircle,
  Ban,
  RotateCcw,
  Eye,
  Receipt,
  ExternalLink,
  Package,
  ShoppingCart,
  CalendarClock,
  Truck,
} from "lucide-react";
import { toast } from "sonner";
import Swal from "sweetalert2";
import { ReceiptViewer } from "@/components/ReceiptViewer";
import DateApplyButton from '@/components/DateApplyButton';
import UnappliedDateNote from '@/components/UnappliedDateNote';
import { PageHeader, StatCard, IconTile, TableSkeleton, EmptyState, type Tone } from "@/components/common/SoftUI";
import { OrderTracking, Box2Status, labelCount } from '@/components/common/TwoBox';

const PAYMENT_OPTIONS = ["All", "CASH", "COD"];
const PLATFORM_OPTIONS = ["All", "Tiktok", "Threads", "Facebook", "Database", "Google"];
const PAGE_SIZE_OPTIONS = [10, 50, 100, "All"] as const;

// Normalise a stored kurier ("JNT COD", "Ninjavan CASH", …) to its base courier
// so we can group + filter by courier.
const baseCourier = (kurier?: string): string => {
  const k = (kurier || "").toLowerCase();
  if (k.includes("poslaju")) return "Poslaju";
  if (k.includes("ninjavan")) return "Ninjavan";
  if (k.includes("jnt")) return "JNT";
  if (k.includes("dhl")) return "DHL";
  if (k.includes("spx")) return "SPX";
  if (k.includes("tiktok")) return "Tiktok";
  return kurier?.trim() || "Lain";
};

// ParcelDaily couriers an order without tracking can be switched between (Kurier column).
const PD_COURIER_LABELS = ["Poslaju", "Ninjavan", "JNT", "DHL", "SPX"];

// Icon-tile colour per courier on the clickable courier cards (presentation only).
const COURIER_TONE: Record<string, Tone> = {
  Poslaju: "amber", Ninjavan: "pink", JNT: "red", DHL: "cyan", SPX: "orange", Tiktok: "slate",
};

// COD / Cash split shown under a courier card's count.
const CodCashSplit = ({ cod, cash }: { cod: number; cash: number }) => (
  <span className="inline-flex items-center gap-2">
    <span className="font-medium text-orange-600 dark:text-orange-400">COD {cod}</span>
    <span className="font-medium text-green-600 dark:text-green-400">Cash {cash}</span>
  </span>
);

// One page for both logistic order tabs — same table, filters and actions; only the query differs:
//   Order          → Pending orders with no pospada date (ship now)
//   Order Pospada  → Pending bookings with a pospada date (ship on that date)
const LogisticOrder = ({ pospada = false }: { pospada?: boolean }) => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { provider: courierProvider } = useCourierProvider();
  const today = getMalaysiaDate();
  const firstDayOfMonth = getMalaysiaStartOfMonth();

  // Filter states
  const [search, setSearch] = useState("");
  const [teamFilter, setTeamFilter] = useState('');
  // Main product (products table, not bundles): an order matches when its bundle holds that product.
  const [productFilter, setProductFilter] = useState('');
  const { products: mainProducts, matchOrder } = useProductFilter(productFilter);
  const { nameByIdstaff, members } = useTeam();
  // Hide the (bundle) Komisyen column when the whole MARKETER team is paid by
  // gross profit — the flat bundle commission doesn't apply to them. The
  // logistic account is never counted (it earns no commission).
  const teamMarketers = members.filter((m: any) => m.role === 'marketer');
  const hideKomisyen = teamMarketers.length > 0 && teamMarketers.every((m: any) => (m.pay_mode || 'commission_order') === 'gross_profit');
  // Pospada bookings can be keyed in long before their date, so that tab starts with no date range.
  const [startDate, setStartDate] = useState(pospada ? "" : firstDayOfMonth);
  const [endDate, setEndDate] = useState(pospada ? "" : today);
  // Picked dates; the data follows startDate/endDate, which only change on Filter.
  const [pendingStart, setPendingStart] = useState(startDate);
  const [pendingEnd, setPendingEnd] = useState(endDate);
  const applyDates = () => { setStartDate(pendingStart); setEndDate(pendingEnd); handleFilterChange(); };
  const [paymentFilter, setPaymentFilter] = useState("All");
  const [platformFilter, setPlatformFilter] = useState("All");
  const [courierFilter, setCourierFilter] = useState("All");
  const [pageSize, setPageSize] = useState<number | "All">(50);
  const [currentPage, setCurrentPage] = useState(1);

  // Selection state
  const [selectedOrders, setSelectedOrders] = useState<Set<string>>(new Set());

  // Loading states
  const [isShipping, setIsShipping] = useState(false);
  const [isRejecting, setIsRejecting] = useState(false);
  const [viewingPayment, setViewingPayment] = useState<any>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [viewingWaybillId, setViewingWaybillId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [generatingTrackingFor, setGeneratingTrackingFor] = useState<string | null>(null);

  // Edit dialog state
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<any>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const [editForm, setEditForm] = useState({
    customerName: "",
    phone: "",
    address: "",
    postcode: "",
    city: "",
    state: "",
    quantity: 1,
    totalPrice: 0,
    paymentMethod: "CASH",
    notaStaff: "",
    productId: "",
    kurier: "",
  });

  // Fetch all bundles for dropdown - using logistic_bundles table
  // Tenant's Kurier Tersedia (Courier Settings); [] = every courier allowed.
  const { data: allowedCouriers = [] } = useQuery({
    queryKey: ["my-allowed-couriers"],
    queryFn: async () => {
      const { data } = await (supabase as any).rpc("my_allowed_couriers");
      return Array.isArray(data) ? (data as string[]).filter(Boolean) : [];
    },
  });
  const [savingKurierId, setSavingKurierId] = useState<string | null>(null);

  const { data: allProducts = [] } = useQuery({
    queryKey: ["all-bundles-dropdown"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("logistic_bundles")
        .select("id, name, sku, base_cost, hq_cost, weight, kos_postage_sm, kos_postage_ss, postage_cod, commission_rm, skip_courier")
        .eq("is_active", true)
        .order("name", { ascending: true });
      if (error) throw error;
      return data || [];
    },
  });

  // Assign a product to an order and capture the bundle's commission + costs, so
  // an order that came in without a product (null bundle) tallies once picked.
  const handleUpdateProduct = async (orderId: string, bundleId: string) => {
    try {
      const bundle = allProducts.find((p: any) => p.id === bundleId);
      const order = orders.find((o: any) => o.id === orderId);
      const update: any = { bundle_id: bundleId, updated_at: new Date().toISOString() };
      if (bundle) {
        const qty = Number(order?.unit) || 1;
        const isEastMY = ['Sabah', 'Sarawak', 'SABAH', 'SARAWAK', 'Labuan', 'LABUAN'].includes(order?.state_customer || '');
        const basePostage = isEastMY ? (Number(bundle.kos_postage_ss) || 0) : (Number(bundle.kos_postage_sm) || 0);
        const codFee = order?.type_payment === 'COD' ? (Number(bundle.postage_cod) || 0) : 0;
        update.cost_baseproduct = (Number(bundle.base_cost) || 0) * qty;
        update.cost_hq = (Number(bundle.hq_cost) || 0) * qty;
        update.cost_postage = basePostage + codFee;
        // Commission is the bundle's flat Komisyen Order (not multiplied by qty).
        update.commission_amount = Number(bundle.commission_rm) || 0;
      }

      const { error } = await supabase
        .from("customer_purchases")
        .update(update)
        .eq("id", orderId);

      if (error) throw error;

      toast.success("Produk & komisyen dikemaskini");
      queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
    } catch (error: any) {
      toast.error(error.message || "Failed to update bundle");
    }
  };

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

  // Fetch pending orders - using new schema field names
  const { data: orders = [], isLoading } = useQuery({
    queryKey: ["logistic-order", pospada ? "pospada" : "order", startDate, endDate],
    queryFn: async () => {
      // Paginated: PostgREST caps a single response at max_rows (1000) no matter
      // the requested range, so page through every row.
      const build = () => {
        let query = supabase
          .from("customer_purchases")
          .select(`
            *,
            bundle:logistic_bundles(name, sku, base_cost, kos_postage_sm, kos_postage_ss, skip_courier)
          `)
          .not('id_sale', 'like', 'TT-%') // TikTok mirror rows: Customer TikTok only
          .eq("delivery_status", "Pending");
        // Order: pospada_date IS NULL · Order Pospada: pospada_date IS NOT NULL (soonest first)
        query = pospada
          ? query.not("pospada_date", "is", null).order("pospada_date", { ascending: true })
          : query.is("pospada_date", null).order("created_at", { ascending: false });

        if (startDate) {
          query = query.gte("date_order", startDate);
        }
        if (endDate) {
          query = query.lte("date_order", endDate);
        }
        return query;
      };
      return await fetchAllRows(build);
    },
  });

  // Helper function to get platform display value
  const getOrderPlatform = (order: any) => {
    if (order.jenis_platform) return order.jenis_platform;
    return null;
  };

  // All platforms now use NinjaVan
  // Check if order uses Poslaju or NinjaVan based on kurier field
  const isPoslajuOrder = (order?: any) => {
    const kurier = order?.kurier || editForm?.kurier || '';
    return kurier.includes('Poslaju');
  };

  // Filter orders - using new schema field names
  // The product filter narrows everything on the page: cards, courier cards and the table.
  const productOrders = productFilter ? orders.filter((o: any) => matchOrder(o)) : orders;

  const filteredOrders = productOrders.filter((order: any) => {
    // Team filter (client narrows to one staff)
    if (teamFilter && (order.marketer_id_staff || '') !== teamFilter) return false;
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

    // Payment filter — "Pickup" matches by kurier (self-collect), else type_payment.
    {
      const cod = order.type_payment === "COD" || (order.kurier || "").includes("COD");
      const pickup = (order.kurier || "").toUpperCase().includes("PICKUP");
      if (paymentFilter === "Pickup") {
        if (!pickup) return false;
      } else if (paymentFilter === "COD") {
        if (!cod) return false;
      } else if (paymentFilter === "CASH") {
        if (cod || pickup) return false;
      } else if (paymentFilter !== "All" && order.type_payment !== paymentFilter) {
        return false;
      }
    }

    // Courier filter (from the courier summary cards)
    if (courierFilter !== "All" && baseCourier(order.kurier) !== courierFilter) {
      return false;
    }

    // Platform filter - filter by exact platform name
    if (platformFilter !== "All") {
      if (order.jenis_platform !== platformFilter) {
        return false;
      }
    }

    return true;
  });

  // Pagination
  const totalPages = pageSize === "All" ? 1 : Math.ceil(filteredOrders.length / pageSize);
  const paginatedOrders = pageSize === "All"
    ? filteredOrders
    : filteredOrders.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  // Counts - all platforms now use NinjaVan (including Tiktok)
  const isCodOrder = (o: any) => o.type_payment === "COD" || (o.kurier || "").includes("COD");
  const isPickupOrder = (o: any) => (o.kurier || "").toUpperCase().includes("PICKUP");

  const counts = {
    total: productOrders.length,
    ninjavanCod: productOrders.filter((o: any) => o.type_payment === "COD").length,
    ninjavanCash: productOrders.filter((o: any) => o.type_payment === "CASH").length,
    cod: productOrders.filter(isCodOrder).length,
    cash: productOrders.filter((o: any) => !isCodOrder(o)).length,
    pickup: productOrders.filter(isPickupOrder).length,
  };

  // Orders grouped by base courier (for the clickable courier summary cards),
  // each with its COD / Cash split.
  const courierStats = productOrders.reduce((acc: Record<string, { n: number; cod: number; cash: number }>, o: any) => {
    const c = baseCourier(o.kurier);
    const e = acc[c] || (acc[c] = { n: 0, cod: 0, cash: 0 });
    e.n++;
    isCodOrder(o) ? e.cod++ : e.cash++;
    return acc;
  }, {} as Record<string, { n: number; cod: number; cash: number }>);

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

  // Bulk Ship action
  const handleBulkShipped = async () => {
    if (selectedOrders.size === 0) {
      toast.error("Please select orders to mark as shipped");
      return;
    }

    setIsShipping(true);
    const today = getMalaysiaDate();

    try {
      // Update delivery status for all selected orders
      // CASH orders keep their SEO (already set to "Successful Delivery" at key-in)
      // COD orders get SEO = "Shipped"
      const updatePromises = Array.from(selectedOrders).map((orderId) => {
        const order = orders.find((o: any) => o.id === orderId);
        const isCash = order?.type_payment === "CASH";

        const updateData: any = {
          delivery_status: "Shipped",
          date_processed: today,
        };

        // Only set SEO for non-CASH orders (CASH already has "Successful Delivery" from key-in)
        if (!isCash) {
          updateData.seo = "Shipped";
        }

        return supabase
          .from("customer_purchases")
          .update(updateData)
          .eq("id", orderId);
      });

      await Promise.all(updatePromises);

      toast.success(`${selectedOrders.size} order(s) marked as Shipped`);
      queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
      queryClient.invalidateQueries({ queryKey: ["logistic-processed"] });
      setSelectedOrders(new Set());
    } catch (error: any) {
      toast.error(error.message || "Failed to update orders");
    } finally {
      setIsShipping(false);
    }
  };

  // Order Pospada → Process: the booking becomes a normal order dated today, leaves this tab
  // and shows in the Order tab (Generate Tracking / Shipped there). Only then it counts as a sale.
  const [isProcessing, setIsProcessing] = useState(false);
  const handleProcess = async (ids: string[]) => {
    if (!ids.length) return;
    const { isConfirmed } = await Swal.fire({
      title: `Process ${ids.length} booking?`,
      text: "Order jadi order biasa (tarikh order = hari ini) dan pindah ke tab Order untuk Generate Tracking / Shipped. Mula dikira sebagai jualan.",
      showCancelButton: true,
      confirmButtonText: "Process",
      cancelButtonText: "Batal",
      confirmButtonColor: "#059669",
    });
    if (!isConfirmed) return;
    setIsProcessing(true);
    try {
      const n = await processPospada(ids);
      toast.success(`${n} booking diproses — kini di tab Order.`);
      setSelectedOrders(new Set());
      queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
    } catch (e: any) {
      toast.error(e?.message || "Gagal process booking");
    } finally {
      setIsProcessing(false);
    }
  };

  // Reject selected orders (e.g. fake receipt / fishy order). Moves them out of
  // the Order tab into the Rejected tab. Cancels the PD booking if one exists.
  const handleBulkReject = async () => {
    if (selectedOrders.size === 0) { toast.error("Please select orders to reject"); return; }
    const { isConfirmed, value: reason } = await Swal.fire({
      title: `Reject ${selectedOrders.size} order?`,
      input: "text",
      inputPlaceholder: "Sebab reject (cth: resit palsu) — optional",
      text: "Order akan dipindah ke tab Rejected.",
      showCancelButton: true,
      confirmButtonText: "Reject",
      cancelButtonText: "Batal",
      confirmButtonColor: "#dc2626",
    });
    if (!isConfirmed) return;

    setIsRejecting(true);
    const today = getMalaysiaDate();
    try {
      const list = filteredOrders.filter((o: any) => selectedOrders.has(o.id));
      // Cancel any live ParcelDaily booking (frees the credit) — best effort.
      for (const order of list) {
        const isPdOrder = ['Poslaju', 'Ninjavan', 'JNT', 'DHL', 'SPX'].some((c) => (order.kurier || '').includes(c));
        if (order.tracking_number && isPdOrder) {
          try {
            await supabase.functions.invoke("parceldaily-cancel", {
              body: { purchaseId: order.id, trackingNumber: order.tracking_number },
            });
          } catch { /* ignore — still reject the order */ }
        }
      }
      await Promise.all(Array.from(selectedOrders).map((orderId) =>
        supabase.from("customer_purchases").update({
          delivery_status: "Rejected",
          date_processed: today,
          nota_staff: reason ? `[REJECT] ${reason}` : undefined,
        }).eq("id", orderId)
      ));
      toast.success(`${selectedOrders.size} order(s) rejected`);
      queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
      queryClient.invalidateQueries({ queryKey: ["logistic-rejected"] });
      setSelectedOrders(new Set());
    } catch (error: any) {
      toast.error(error.message || "Failed to reject orders");
    } finally {
      setIsRejecting(false);
    }
  };

  // Bulk Print action
  const handleBulkPrint = async () => {
    if (selectedOrders.size === 0) {
      toast.error("Please select orders to print waybills");
      return;
    }

    const selectedOrdersList = filteredOrders.filter((o: any) => selectedOrders.has(o.id));
    setIsPrinting(true);

    try {
      // Every courier now ships via ParcelDaily and carries a waybill_url
      // (connoteURL). For any selected order missing it (webhook never landed /
      // not configured), pull it live from ParcelDaily first, then merge them all
      // into one PDF via merge-waybills so it opens INLINE (not a raw download).
      const waybillUrlById = new Map<string, string>();
      const missingWaybill = selectedOrdersList.filter(
        (o: any) => !o.waybill_url && o.tracking_number && /poslaju|ninjavan|jnt|dhl|spx/i.test(o.kurier || '')
      );
      if (missingWaybill.length) {
        try {
          const { data } = await supabase.functions.invoke('parceldaily-sync', {
            body: { purchaseIds: missingWaybill.map((o: any) => o.id) },
          });
          for (const r of (data?.results || [])) if (r?.waybill_url) waybillUrlById.set(r.id, r.waybill_url);
          if (data?.updated) queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
        } catch { /* fall through — print whatever already has a waybill */ }
      }
      const waybillOf = (o: any) => o.waybill_url || waybillUrlById.get(o.id) || null;

      const printable = selectedOrdersList.filter((o: any) => waybillOf(o));
      if (!printable.length) {
        toast.error("Tiada waybill untuk order dipilih. Order mungkin belum diproses kurier (atau telah refund).");
        return;
      }

      const waybillUrls = printable.map((o: any) => waybillOf(o));
      const response = await supabase.functions.invoke("merge-waybills", { body: { waybillUrls } });
      if (response.error) {
        console.error("PDF merge error:", response.error);
        toast.error("Gagal gabungkan waybill");
      } else if (response.data) {
        const blob = new Blob([response.data], { type: "application/pdf" });
        const url = URL.createObjectURL(blob);
        window.open(url, "_blank");
        const skipped = selectedOrdersList.length - printable.length;
        const labels = labelCount(printable);
        if (labels > printable.length) {
          toast.success(`Waybill untuk ${printable.length} order = ${labels} label${skipped ? ` (${skipped} tiada waybill)` : ''}`, {
            description: `${labels - printable.length} order 2 kotak — tampal label KOTAK 1/2 & KOTAK 2/2 pada setiap kotak.`,
            duration: 10000,
          });
        } else {
          toast.success(`Waybill untuk ${printable.length} order dibuka${skipped ? ` (${skipped} tiada waybill)` : ''}`);
        }
      }
    } catch (error: any) {
      toast.error(error.message || "Gagal jana waybill");
    } finally {
      setIsPrinting(false);
    }
  };

  // View a single waybill INLINE. ParcelDaily's connoteURL serves the PDF as
  // application/octet-stream (browsers download it), so route it through
  // merge-waybills which returns application/pdf and opens in a new tab.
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
      window.open(url, "_blank"); // fallback: raw URL (may download)
    } finally {
      setViewingWaybillId(null);
    }
  };

  // Inline-edit the order's commission (Komisyen). Click to set when empty, or
  // the edit icon to change an existing value.
  const handleEditCommission = async (order: any) => {
    const current = Number(order.commission_amount) || 0;
    const raw = window.prompt(`Komisyen order (RM) untuk ${order.id_sale || order.name_customer || "order ini"}:`, String(current));
    if (raw === null) return;
    const val = Math.max(0, parseFloat(raw) || 0);
    const { error } = await supabase.from("customer_purchases").update({ commission_amount: val }).eq("id", order.id);
    if (error) { toast.error("Gagal kemaskini komisyen"); return; }
    toast.success("Komisyen dikemaskini");
    queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
  };

  // AJWA buttons (owner 2026-12-07), both in the ajwa-cancel edge function, which first asks Bizapp for a tracking
  // (the automation only checks every 6 hours): tracked -> tracking written, the button refuses.
  //   Cancel    -> "BATAL - JANGAN PROSES" note on the Bizapp order for HQ to cancel; the order stays Pending.
  //   Reprocess -> valid when the old order has the BATAL note (Cancel pressed) or HQ cancelled it (CBS): a NEW
  //                Bizapp order is keyed in now and its id put on this order (Shipped); the automation takes over.
  const [ajwaBusy, setAjwaBusy] = useState<{ id: string; action: "cancel" | "reprocess" } | null>(null);
  const handleAjwaAction = async (order: any, action: "cancel" | "reprocess") => {
    const bizId = ajwaCancelTarget(order);
    if (!bizId) return;
    const who = `${order.id_sale || ""} ${order.name_customer || ""}`;
    const go = await Swal.fire(action === "cancel" ? {
      icon: "warning",
      title: `Cancel order Bizapp #${bizId}?`,
      html: `${who}<br><br>Sistem semak Bizapp dulu:<br>` +
        `• Jika <b>sudah ada tracking</b> → tracking dikemas kini, order <b>tidak boleh</b> cancel.<br>` +
        `• Jika <b>belum ada tracking</b> → nota <b>"BATAL - JANGAN PROSES"</b> ditulis di Bizapp dan HQ diminta batalkan.`,
      showCancelButton: true,
      confirmButtonText: "Ya, cancel",
      cancelButtonText: "Tidak",
      confirmButtonColor: "#dc2626",
    } : {
      icon: "question",
      title: "Reprocess order ini?",
      html: `${who}<br><br>Key in order <b>BARU</b> ke Bizapp sekarang (ganti #${bizId}).<br><br>Sah jika order Bizapp #${bizId}:<br>` +
        `• sudah ada nota <b>"BATAL - JANGAN PROSES"</b> (tekan Cancel dulu), atau<br>` +
        `• sudah <b>dibatalkan HQ</b>.<br>` +
        `Jika #${bizId} sudah ada tracking → tracking dikemas kini, <b>tidak boleh</b> reprocess.<br><br>` +
        `Pastikan bundle / harga / COD-CASH sudah betul (Edit) sebelum teruskan.`,
      showCancelButton: true,
      confirmButtonText: "Ya, reprocess",
      cancelButtonText: "Tidak",
      confirmButtonColor: "#2563eb",
    });
    if (!go.isConfirmed) return;
    setAjwaBusy({ id: order.id, action });
    if (action === "reprocess") {
      Swal.fire({ title: "Sedang key in order baru…", text: "Boleh ambil masa 1–2 minit. Jangan tutup halaman.", allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    }
    try {
      const { data, error } = await supabase.functions.invoke("ajwa-cancel", { body: { purchaseId: order.id, action } });
      if (error) throw error;
      const label = action === "cancel" ? "cancel" : "reprocess";
      await Swal.fire({
        icon: data?.ok ? "success" : data?.tracked ? "info" : "error",
        title: data?.ok ? (action === "cancel" ? "Cancel" : "Reprocess") : data?.tracked ? `Tidak boleh ${label}` : `${action === "cancel" ? "Cancel" : "Reprocess"} gagal`,
        text: data?.message || "Tiada respons",
      });
      queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
    } catch (e: any) {
      Swal.close();
      toast.error(e?.message || "Gagal");
      queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
    } finally {
      setAjwaBusy(null);
    }
  };

  // Inline-edit the order's Tarikh Order via the date cell's calendar picker.
  const [savingDateId, setSavingDateId] = useState<string | null>(null);
  const handleDateOrderChange = async (order: any, value: string) => {
    if (!value || value === order.date_order) return;
    setSavingDateId(order.id);
    try {
      const { error } = await supabase.from("customer_purchases").update({ date_order: value }).eq("id", order.id);
      if (error) throw error;
      toast.success("Tarikh order dikemaskini");
      queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
    } catch (e: any) {
      toast.error(e.message || "Gagal kemaskini tarikh");
    } finally {
      setSavingDateId(null);
    }
  };

  const handleFilterChange = () => {
    setCurrentPage(1);
    setSelectedOrders(new Set());
  };

  // Bulk Delete action
  const handleBulkDelete = async () => {
    if (selectedOrders.size === 0) {
      toast.error("Please select orders to delete");
      return;
    }

    const result = await Swal.fire({
      icon: "warning",
      title: "Delete Orders?",
      text: `Are you sure you want to delete ${selectedOrders.size} order(s)? This action cannot be undone.`,
      showCancelButton: true,
      confirmButtonColor: "#ef4444",
      confirmButtonText: "Yes, Delete",
      cancelButtonText: "Cancel",
    });

    if (!result.isConfirmed) return;

    setIsDeleting(true);
    try {
      const { data: session } = await supabase.auth.getSession();
      const selectedOrdersList = filteredOrders.filter((o: any) => selectedOrders.has(o.id));

      // Cancel Parcel Daily shipment for orders that have tracking (any PD courier)
      const PD_COURIERS = ['Ninjavan', 'Poslaju', 'JNT', 'DHL', 'SPX'];
      for (const order of selectedOrdersList) {
        const isPdOrder = PD_COURIERS.some((c) => order.kurier?.includes(c));
        if (order.tracking_number && isPdOrder) {
          try {
            await supabase.functions.invoke("parceldaily-cancel", {
              body: { purchaseId: order.id, trackingNumber: order.tracking_number },
            });
          } catch (cancelError) {
            console.error("Failed to cancel tracking:", order.tracking_number, cancelError);
          }
        }
      }

      // Delete orders
      const deletePromises = Array.from(selectedOrders).map((orderId) =>
        supabase.from("customer_purchases").delete().eq("id", orderId)
      );

      await Promise.all(deletePromises);

      toast.success(`${selectedOrders.size} order(s) deleted successfully`);
      queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
      setSelectedOrders(new Set());
    } catch (error: any) {
      toast.error(error.message || "Failed to delete orders");
    } finally {
      setIsDeleting(false);
    }
  };

  // Generate NinjaVan tracking for an order - using new schema field names
  const handleGenerateTracking = async (order: any) => {
    const { value: postcode, isConfirmed } = await Swal.fire({
      title: "Generate Tracking",
      text: "Enter or confirm postcode for shipping:",
      input: "text",
      inputValue: order.postcode_customer || "",
      inputPlaceholder: "Enter postcode (e.g., 15100)",
      showCancelButton: true,
      confirmButtonText: "Generate Tracking",
      cancelButtonText: "Cancel",
      inputValidator: (value) => {
        if (!value || value.trim().length < 5) {
          return "Please enter a valid postcode";
        }
        return null;
      },
    });

    if (!isConfirmed || !postcode) return;

    setGeneratingTrackingFor(order.id);

    try {
      const { data: session } = await supabase.auth.getSession();

      const orderData = {
        profileId: user?.id,
        customerName: order.name_customer || "Customer",
        phone: order.phone_customer || "",
        address: order.address_customer || "",
        postcode: postcode.trim(),
        city: order.city_customer || "",
        state: order.state_customer || "",
        price: Number(order.total_sale || 0),
        paymentMethod: order.type_payment || "CASH",
        productName: order.bundle?.name || "Product",
        productSku: order.bundle?.sku || "",
        quantity: order.unit || 1,
        nota: order.nota_staff || "",
        idSale: order.id_sale || "",
        marketerIdStaff: order.marketer_id_staff || "",
      };

      // Re-book with the order's OWN courier (from kurier, e.g. "JNT COD" → jnt),
      // not a hardcoded one — otherwise a JNT order would ship via Ninjavan.
      const k = String(order.kurier || "").toLowerCase();
      const courierCode = k.includes("jnt") || k.includes("j&t") ? "jnt"
        : k.includes("poslaju") ? "poslaju"
        : k.includes("dhl") ? "dhl"
        : k.includes("spx") || k.includes("shopee") ? "spx"
        : "ninjavan";

      const response = await supabase.functions.invoke("parceldaily-order", {
        body: { ...orderData, courier: courierCode },
      });

      if (response.error) {
        throw new Error(response.error.message || "Failed to generate tracking");
      }

      const result = response.data;
      if (result?.error) throw new Error(result.error);
      if (!result?.orderId) throw new Error("Courier did not return an orderId");

      // Store PD orderId as placeholder; the CHECKOUT webhook replaces it with the real tracking
      const trackingPlaceholder = result.trackingNumber || result.orderId;
      const { error: updateError } = await supabase
        .from("customer_purchases")
        .update({
          tracking_number: trackingPlaceholder,
          pd_order_id: result.orderId,
          ...(result.pdfLink && { waybill_url: result.pdfLink }),
          ...(result.shippingPrice != null && { cost_postage: Number(result.shippingPrice) }),
        })
        .eq("id", order.id);

      if (updateError) throw updateError;

      // Update customer postcode if changed - now stored directly in customer_purchases
      if (postcode !== order.postcode_customer) {
        await supabase
          .from("customer_purchases")
          .update({ postcode_customer: postcode.trim() })
          .eq("id", order.id);
      }

      toast.success(result.trackingNumber
        ? `Tracking dijana: ${result.trackingNumber}`
        : `Order dihantar ke courier. Tracking akan tiba melalui webhook.`);
      queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
    } catch (error: any) {
      console.error("Generate tracking error:", error);
      // Prominent modal (not a fleeting toast) so the client sees WHY it failed —
      // e.g. the chosen courier doesn't cover the destination postcode.
      const msg = String(error?.message || "Gagal menjana tracking number.");
      const noCoverage = /tidak servis|not.*cover|coverage|kurier yang boleh/i.test(msg);
      await Swal.fire({
        icon: noCoverage ? "warning" : "error",
        title: noCoverage ? "Kurier tak cover kawasan" : "Tak boleh jana tracking",
        text: msg,
        confirmButtonText: "OK",
      });
    } finally {
      setGeneratingTrackingFor(null);
    }
  };

  // Check if order needs tracking generation (courier orders without tracking)
  // ("Tanpa tracking" bundles, e.g. MOMMYHANA, never get one — logistic just marks them Shipped.)
  const needsTrackingGeneration = (order: any) =>
    !order.tracking_number && !order.bundle?.skip_courier && PD_COURIER_LABELS.includes(baseCourier(order.kurier));

  // An order not yet booked with ParcelDaily (no tracking) can switch courier;
  // Generate Tracking then books it with the new one.
  const codSuffix = (order: any) =>
    /\bCOD\b/i.test(order.kurier || "") || order.type_payment === "COD" ? "COD" : "CASH";
  const courierChoices = (order: any) => {
    const allowed = allowedCouriers.length
      ? PD_COURIER_LABELS.filter((c) => allowedCouriers.some((a: string) => a.toLowerCase() === c.toLowerCase()))
      : PD_COURIER_LABELS;
    const current = baseCourier(order.kurier);
    return allowed.includes(current) ? allowed : [current, ...allowed];
  };
  const handleCourierChange = async (order: any, courier: string) => {
    if (order.tracking_number || courier === baseCourier(order.kurier)) return;
    setSavingKurierId(order.id);
    try {
      const { error } = await supabase
        .from("customer_purchases")
        .update({ kurier: `${courier} ${codSuffix(order)}`, updated_at: new Date().toISOString() })
        .eq("id", order.id);
      if (error) throw error;
      toast.success(`Kurier ditukar ke ${courier}`);
      queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
    } catch (e: any) {
      toast.error(e.message || "Gagal tukar kurier");
    } finally {
      setSavingKurierId(null);
    }
  };

  // Open edit dialog - using new schema field names
  const handleOpenEdit = (order: any) => {
    setEditingOrder(order);
    setEditForm({
      customerName: order.name_customer || "",
      phone: order.phone_customer || "",
      address: order.address_customer || "",
      postcode: order.postcode_customer || "",
      city: order.city_customer || "",
      // Match the dropdown's title-case value regardless of stored casing.
      state: MALAYSIAN_STATES.find((s) => s.toUpperCase() === (order.state_customer || "").toUpperCase()) || order.state_customer || "",
      quantity: order.unit || 1,
      totalPrice: Number(order.total_sale || 0),
      paymentMethod: order.type_payment || "CASH",
      notaStaff: order.nota_staff || "",
      productId: order.bundle_id || "",
      kurier: order.kurier || "",
    });
    setEditDialogOpen(true);
  };

  // Save edited order
  const handleSaveEdit = async () => {
    if (!editingOrder) return;

    // Pickup = customer collects it: no courier, no tracking (the old booking is cancelled below).
    const isPickup = editForm.paymentMethod === "Pickup";
    if (!isPickup && !editForm.kurier) { toast.error("Pilih kurier"); return; }

    setIsSavingEdit(true);

    try {
      // Order Pospada: a booking is only edited — no courier cancel / booking until it is Processed.
      const hasExistingTracking = !!editingOrder.tracking_number && !pospada;
      const PD_COURIERS = ['Ninjavan', 'Poslaju', 'JNT', 'DHL', 'SPX'];
      // A "Tanpa tracking" bundle (skip_courier, e.g. AJWA via Bizapp) has no ParcelDaily booking to cancel —
      // its tracking comes from HQ and must never be cancelled/cleared by an edit.
      const isPdOrder = PD_COURIERS.some((c) => editingOrder?.kurier?.includes(c)) && !editingOrder?.bundle?.skip_courier;

      // Step 1: If has existing PD tracking, cancel it first (refunds credit)
      if (hasExistingTracking && isPdOrder) {
        toast.info("Cancelling existing shipment...");
        // keepStatus: release the old ParcelDaily booking only. Without it the cancel
        // function marks the order Cancelled, and the edited order vanished from this tab.
        const cancelResponse = await supabase.functions.invoke("parceldaily-cancel", {
          body: {
            purchaseId: editingOrder.id,
            orderId: editingOrder.pd_order_id || undefined,
            trackingNumber: editingOrder.tracking_number,
            keepStatus: true,
          },
        });

        if (cancelResponse.error || cancelResponse.data?.error) {
          console.error("Cancel tracking error:", cancelResponse.error || cancelResponse.data?.error);
          // The old booking is still live at the courier (e.g. already picked up) — ParcelDaily or own
          // courier alike. Stop here, or a second shipment would be booked and paid. (Already-cancelled /
          // unknown bookings come back as success from parceldaily-cancel, so they never stop an edit.)
          throw new Error(`Tracking lama tidak dapat dibatalkan, jadi order tidak ditempah semula. ${cancelResponse.data?.error || ""}`.trim());
        } else {
          toast.success("Existing shipment cancelled");
        }
      }

      // Step 2: Update order details in database - using new schema field names
      const updateData: any = {
        unit: editForm.quantity,
        total_sale: editForm.totalPrice,
        type_payment: editForm.paymentMethod,
        nota_staff: editForm.notaStaff,
        address_customer: editForm.address,
        state_customer: editForm.state,
        postcode_customer: editForm.postcode,
        city_customer: editForm.city,
        phone_customer: editForm.phone,
        name_customer: editForm.customerName,
        kurier: isPickup ? "PICKUP" : editForm.kurier,
        // This tab only lists Pending orders; keep it Pending after an edit / re-book.
        delivery_status: "Pending",
        updated_at: new Date().toISOString(),
      };

      // Always recalculate costs from bundle (no API call)
      const bundleId = editForm.productId || editingOrder.bundle_id;
      if (bundleId) {
        updateData.bundle_id = bundleId;
        const bundle = allProducts.find((p: any) => p.id === bundleId);
        if (bundle) {
          const qty = Number(editForm.quantity) || 1;
          const isEastMY = ['Sabah', 'Sarawak', 'SABAH', 'SARAWAK', 'Labuan', 'LABUAN'].includes(editForm.state || '');
          const basePostage = isEastMY ? (Number(bundle.kos_postage_ss) || 0) : (Number(bundle.kos_postage_sm) || 0);
          const codFee = editForm.paymentMethod === 'COD' ? (Number(bundle.postage_cod) || 0) : 0;

          updateData.cost_baseproduct = (Number(bundle.base_cost) || 0) * qty;
          updateData.cost_hq = (Number(bundle.hq_cost) || 0) * qty;
          // Pickup has no courier postage (the bundle's Cost Pickup, if set, is applied by the DB trigger).
          updateData.cost_postage = isPickup ? 0 : basePostage + codFee;
          // Commission is the bundle's flat Komisyen Order (not multiplied by qty).
          updateData.commission_amount = Number(bundle.commission_rm) || 0;
        }
      }

      // Clear tracking number if it was cancelled
      if (hasExistingTracking && isPdOrder) {
        updateData.tracking_number = null;
        updateData.pd_order_id = null;
        updateData.waybill_url = null; // the old label belongs to the cancelled booking
      }

      const { error: updateError } = await supabase
        .from("customer_purchases")
        .update(updateData)
        .eq("id", editingOrder.id);

      if (updateError) throw updateError;

      // Step 3: Generate new tracking based on selected courier (via Parcel Daily)
      const selectedKurier = isPickup ? '' : (editForm.kurier || ''); // Pickup never books a courier
      const PD_COURIER_CODES: Record<string, string> = {
        Poslaju: 'poslaju', Ninjavan: 'ninjavan', JNT: 'jnt', DHL: 'dhl', SPX: 'spx',
      };
      // "Tanpa tracking" bundles are never booked (parceldaily-order refuses them; the edit then showed an error).
      const selBundle: any = allProducts.find((p: any) => p.id === (editForm.productId || editingOrder.bundle_id)) || editingOrder.bundle;
      const skipCourier = !!(selBundle?.skip_courier ?? editingOrder.bundle?.skip_courier);
      const matchedCourier = pospada || skipCourier ? undefined : Object.keys(PD_COURIER_CODES).find((c) => selectedKurier.includes(c));

      if (matchedCourier) {
        toast.info("Generating new tracking...");

        const bundle = allProducts.find((p: any) => p.id === editForm.productId) || editingOrder.bundle;

        const orderData = {
          courier: PD_COURIER_CODES[matchedCourier],
          customerName: editForm.customerName,
          phone: editForm.phone,
          address: editForm.address,
          postcode: editForm.postcode,
          city: editForm.city,
          state: editForm.state,
          price: editForm.totalPrice,
          paymentMethod: editForm.paymentMethod,
          productName: bundle?.name || "Product",
          productSku: bundle?.sku || "",
          quantity: editForm.quantity,
          marketerIdStaff: editingOrder.marketer_id_staff || user?.username || '',
          idSale: editingOrder.id_sale || '',
          weight: bundle?.weight || 0.5,
        };

        const response = await supabase.functions.invoke("parceldaily-order", {
          body: orderData,
        });

        if (response.error) {
          throw new Error(response.error.message || "Failed to generate tracking");
        }

        const result = response.data;
        if (result?.error) throw new Error(result.error);
        if (!result?.orderId) throw new Error("Courier did not return an orderId");

        // Store PD orderId as placeholder; CHECKOUT webhook replaces with real tracking + waybill
        const trackingUpdate: any = {
          tracking_number: result.trackingNumber || result.orderId,
          pd_order_id: result.orderId,
        };
        if (result.shippingPrice != null) trackingUpdate.cost_postage = Number(result.shippingPrice);
        if (result.pdfLink) trackingUpdate.waybill_url = result.pdfLink;
        await supabase
          .from("customer_purchases")
          .update(trackingUpdate)
          .eq("id", editingOrder.id);

        toast.success(result.trackingNumber
          ? `Order dikemaskini. Tracking baru: ${result.trackingNumber}`
          : "Order updated! Tracking akan tiba melalui webhook.");
      } else if (isPickup) {
        toast.success(hasExistingTracking && isPdOrder
          ? "Order ditukar ke Self Pickup — tracking lama dibatalkan & dikosongkan"
          : "Order ditukar ke Self Pickup");
      } else {
        toast.success("Order updated successfully");
      }

      queryClient.invalidateQueries({ queryKey: ["logistic-order"] });
      setEditDialogOpen(false);
      setEditingOrder(null);
    } catch (error: any) {
      console.error("Save edit error:", error);
      const msg = String(error?.message || "Gagal simpan perubahan.");
      const noCoverage = /tidak servis|not.*cover|coverage|kurier yang boleh/i.test(msg);
      if (noCoverage) {
        await Swal.fire({ icon: "warning", title: "Kurier tak cover kawasan", text: msg, confirmButtonText: "OK" });
      } else {
        toast.error(msg);
      }
    } finally {
      setIsSavingEdit(false);
    }
  };

  // Malaysian states list
  const MALAYSIAN_STATES = [
    "Johor", "Kedah", "Kelantan", "Melaka", "Negeri Sembilan",
    "Pahang", "Perak", "Perlis", "Pulau Pinang", "Sabah",
    "Sarawak", "Selangor", "Terengganu", "Kuala Lumpur", "Labuan", "Putrajaya"
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={pospada ? "Order Pospada" : "Order Management"}
        description={pospada ? "Booking order — tekan Process pada tarikh pospada, order akan pindah ke tab Order" : "Manage pending orders ready for shipment"}
        icon={pospada ? CalendarClock : ShoppingCart}
        tone="brand"
      />

      {/* Stats Cards — COD / CASH / Pickup are click-to-filter (click again to clear). */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <StatCard
          icon={Clock}
          tone="orange"
          label="Total Order"
          value={counts.total}
          onClick={() => setPlatformFilter("All")}
        />
        <StatCard
          icon={DollarSign}
          tone="green"
          label="Total Sales"
          value={<>RM {filteredOrders.reduce((s: number, o: any) => s + (Number(o.total_sale) || 0), 0).toFixed(2)}</>}
        />
        <StatCard
          icon={DollarSign}
          tone="amber"
          label="COD Orders"
          value={counts.cod}
          active={paymentFilter === "COD"}
          onClick={() => { setPaymentFilter(paymentFilter === "COD" ? "All" : "COD"); handleFilterChange(); }}
        />
        <StatCard
          icon={CreditCard}
          tone="cyan"
          label="CASH Orders"
          value={counts.cash}
          active={paymentFilter === "CASH"}
          onClick={() => { setPaymentFilter(paymentFilter === "CASH" ? "All" : "CASH"); handleFilterChange(); }}
        />
        <StatCard
          icon={Package}
          tone="blue"
          label="Total Pickup"
          value={counts.pickup}
          active={paymentFilter === "Pickup"}
          onClick={() => { setPaymentFilter(paymentFilter === "Pickup" ? "All" : "Pickup"); handleFilterChange(); }}
        />
      </div>

      {/* Courier summary cards — click a card to filter the table by that courier.
          Each shows its COD / Cash split. */}
      {Object.keys(courierStats).length > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 2xl:grid-cols-6">
          <StatCard
            icon={Truck}
            tone="indigo"
            label="Semua Kurier"
            value={counts.total}
            hint={<CodCashSplit cod={counts.cod} cash={counts.cash} />}
            active={courierFilter === "All"}
            onClick={() => { setCourierFilter("All"); handleFilterChange(); }}
          />
          {Object.entries(courierStats).sort((a, b) => b[1].n - a[1].n).map(([courier, st]) => (
            <StatCard
              key={courier}
              icon={Truck}
              tone={COURIER_TONE[courier] || "slate"}
              label={courier}
              value={st.n}
              hint={<CodCashSplit cod={st.cod} cash={st.cash} />}
              active={courierFilter === courier}
              onClick={() => { setCourierFilter(courierFilter === courier ? "All" : courier); handleFilterChange(); }}
            />
          ))}
        </div>
      )}

      {/* Filters */}
      <Card>
        <CardContent className="p-4 sm:p-6">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <div className="relative min-w-0 basis-full sm:basis-auto sm:flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input
                    placeholder="Search customer name or phone..."
                    value={search}
                    onChange={(e) => { setSearch(e.target.value); handleFilterChange(); }}
                    className="pl-10"
                  />
                </div>
                <TeamFilter value={teamFilter} onChange={(v) => { setTeamFilter(v); handleFilterChange(); }} />
                <ProductFilter value={productFilter} onChange={(v) => { setProductFilter(v); handleFilterChange(); }} products={mainProducts} />
                <Button
                  variant="outline"
                  onClick={() => { setStartDate(""); setPendingStart(""); setEndDate(""); setPendingEnd(""); }}
                  className="shrink-0"
                >
                  <Search className="w-4 h-4 mr-2" />
                  Search
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="date"
                  value={pendingStart}
                  onChange={(e) => setPendingStart(e.target.value)}
                  className="min-w-0 flex-1 sm:w-40 sm:flex-none"
                />
                <Input
                  type="date"
                  value={pendingEnd}
                  onChange={(e) => setPendingEnd(e.target.value)}
                  className="min-w-0 flex-1 sm:w-40 sm:flex-none"
                />
                <DateApplyButton onClick={applyDates} />
                <UnappliedDateNote pendingStart={pendingStart} pendingEnd={pendingEnd} startDate={startDate} endDate={endDate} />
              </div>
            </div>

            <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">Platform:</span>
                  <Select value={platformFilter} onValueChange={(v) => { setPlatformFilter(v); handleFilterChange(); }}>
                    <SelectTrigger className="w-32">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PLATFORM_OPTIONS.map((opt) => (
                        <SelectItem key={opt} value={opt}>{opt === "All" ? "All Order" : opt}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">Payment:</span>
                  <Select value={paymentFilter} onValueChange={(v) => { setPaymentFilter(v); handleFilterChange(); }}>
                    <SelectTrigger className="w-36">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PAYMENT_OPTIONS.map((opt) => (
                        <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">Show:</span>
                  <Select value={pageSize.toString()} onValueChange={(v) => { setPageSize(v === "All" ? "All" : Number(v)); setCurrentPage(1); }}>
                    <SelectTrigger className="w-20">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PAGE_SIZE_OPTIONS.map((size) => (
                        <SelectItem key={size.toString()} value={size.toString()}>{size}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="text-sm text-muted-foreground">entries</span>
                </div>
              </div>

              {/* Bulk actions — 2-up grid on phones, a row on wider screens */}
              <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap lg:ml-auto">
                {!AUDIT_MODE && (
                  <Button
                    variant="destructive"
                    onClick={handleBulkDelete}
                    disabled={selectedOrders.size === 0 || isDeleting}
                  >
                    {isDeleting ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Trash2 className="w-4 h-4 mr-2" />}
                    Delete ({selectedOrders.size})
                  </Button>
                )}
                <Button
                  variant="outline"
                  onClick={handleBulkPrint}
                  disabled={selectedOrders.size === 0 || isPrinting}
                >
                  {isPrinting ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Printer className="w-4 h-4 mr-2" />}
                  Print ({selectedOrders.size})
                </Button>
                <Button
                  variant="outline"
                  className="border-red-300 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                  onClick={handleBulkReject}
                  disabled={selectedOrders.size === 0 || isRejecting}
                >
                  {isRejecting ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Ban className="w-4 h-4 mr-2" />}
                  Reject ({selectedOrders.size})
                </Button>
                {pospada ? (
                  // Bookings are never shipped from here: Process first, then ship from the Order tab.
                  <Button
                    className="bg-emerald-600 text-white hover:bg-emerald-700"
                    onClick={() => handleProcess(Array.from(selectedOrders))}
                    disabled={selectedOrders.size === 0 || isProcessing}
                  >
                    {isProcessing ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Send className="w-4 h-4 mr-2" />}
                    Process ({selectedOrders.size})
                  </Button>
                ) : (
                  <Button
                    onClick={handleBulkShipped}
                    disabled={selectedOrders.size === 0 || isShipping}
                  >
                    {isShipping ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Send className="w-4 h-4 mr-2" />}
                    Shipped ({selectedOrders.size})
                  </Button>
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Table */}
      <Card className="overflow-hidden">
        <CardContent className="p-0">
          {isLoading ? (
            <TableSkeleton rows={8} cols={8} className="p-4" />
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
                      {pospada && <th className="p-2 text-left">Tarikh Pospada</th>}
                      <th className="p-2 text-left">Nama Pelanggan</th>
                      <th className="p-2 text-left">Phone</th>
                      <th className="p-2 text-left">Produk</th>
                      <th className="p-2 text-left">Kurier</th>
                      <th className="p-2 text-left">Tracking</th>
                      <th className="p-2 text-left">Total Sales</th>
                      <th className="p-2 text-left text-rose-500">Cost Product</th>
                      <th className="p-2 text-left text-amber-600">Cost Postage</th>
                      {!hideKomisyen && <th className="p-2 text-left text-blue-600 dark:text-blue-400">Komisyen</th>}
                      <th className="p-2 text-left">Cara Bayaran</th>
                      <th className="p-2 text-left">Detail Bayaran</th>
                      <th className="p-2 text-left">Delivery Status</th>
                      <th className="p-2 text-left">Parcel Status</th>
                      <th className="p-2 text-left">Jenis Platform</th>
                      <th className="p-2 text-left">Jenis Closing</th>
                      <th className="p-2 text-left">Jenis Customer</th>
                      <th className="p-2 text-left">Negeri</th>
                      <th className="p-2 text-left">Alamat</th>
                      <th className="p-2 text-left">Waybill</th>
                      <th className="p-2 text-left">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedOrders.length > 0 ? (
                      paginatedOrders.map((order: any, index: number) => (
                        <tr key={order.id} className="border-b transition-colors hover:bg-muted/40">
                          <td className="p-2">
                            <Checkbox
                              checked={selectedOrders.has(order.id)}
                              onCheckedChange={(checked) => handleSelectOrder(order.id, !!checked)}
                            />
                          </td>
                          <td className="p-2">{pageSize === "All" ? index + 1 : (currentPage - 1) * (pageSize as number) + index + 1}</td>
                          <td className="p-2 whitespace-nowrap font-mono text-blue-600 dark:text-blue-400">{order.marketer_id_staff || "-"}</td>
                          <td className="p-2 whitespace-nowrap">{nameByIdstaff.get(order.marketer_id_staff || '') || "-"}</td>
                          <td className="p-2 whitespace-nowrap">{order.id_sale || "-"}</td>
                          <td className="p-2 whitespace-nowrap">
                            <input
                              type="date"
                              value={order.date_order || ""}
                              disabled={savingDateId === order.id}
                              onChange={(e) => handleDateOrderChange(order, e.target.value)}
                              title="Klik untuk tukar tarikh order"
                              className="bg-transparent border border-transparent hover:border-border focus:border-primary rounded px-1 py-0.5 text-sm cursor-pointer focus:outline-none disabled:opacity-50"
                            />
                          </td>
                          {pospada && (
                            <td className="p-2 whitespace-nowrap">
                              {/* green = due (today or past), amber = still upcoming */}
                              <span
                                title={(order.pospada_date || "") <= today ? "Sudah sampai tarikh — boleh proses" : "Belum sampai tarikh pospada"}
                                className={`rounded px-1.5 py-0.5 text-xs font-medium ${(order.pospada_date || "") <= today ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}
                              >
                                {formatDMY(order.pospada_date)}
                              </span>
                            </td>
                          )}
                          <td className="p-2">{order.name_customer || "-"}</td>
                          <td className="p-2 whitespace-nowrap">{order.phone_customer || "-"}</td>
                          <td className="p-2">
                            {order.bundle?.name ? (
                              <span className="block min-w-[160px] max-w-[260px] whitespace-normal break-words">{order.bundle?.name}</span>
                            ) : (
                              <Select onValueChange={(v) => handleUpdateProduct(order.id, v)}>
                                <SelectTrigger className="w-[140px] h-7 text-xs">
                                  <SelectValue placeholder="Select..." />
                                </SelectTrigger>
                                <SelectContent>
                                  {allProducts.map((product: any) => (
                                    <SelectItem key={product.id} value={product.id}>
                                      {product.name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          </td>
                          <td className="p-2 whitespace-nowrap">
                            {needsTrackingGeneration(order) ? (
                              <Select
                                value={baseCourier(order.kurier)}
                                onValueChange={(v) => handleCourierChange(order, v)}
                                disabled={savingKurierId === order.id || generatingTrackingFor === order.id}
                              >
                                <SelectTrigger className="h-7 w-[110px] text-xs" title="Belum ada tracking — boleh tukar kurier">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {courierChoices(order).map((c) => (
                                    <SelectItem key={c} value={c} className="text-xs">
                                      {c} {codSuffix(order)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            ) : (
                              <span className="text-xs">{order.kurier || "-"}</span>
                            )}
                          </td>
                          <td className="p-2 whitespace-nowrap">
                            {order.tracking_number ? (
                              <OrderTracking order={order} />
                            ) : needsTrackingGeneration(order) && !pospada ? (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleGenerateTracking(order)}
                                disabled={generatingTrackingFor === order.id}
                                className="h-6 px-2 text-xs"
                              >
                                {generatingTrackingFor === order.id ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Navigation className="w-3 h-3" />
                                )}
                              </Button>
                            ) : (
                              "-"
                            )}
                          </td>
                          <td className="p-2 whitespace-nowrap">RM {Number(order.total_sale || 0).toFixed(2)}</td>
                          <td className="p-2 whitespace-nowrap text-rose-500">RM {Number(order.cost_baseproduct || 0).toFixed(2)}</td>
                          <td className="p-2 whitespace-nowrap text-amber-600">
                            RM {Number(order.cost_postage || 0).toFixed(2)}
                            {courierProvider !== "own" && order.cost_postage_pd != null && Number(order.cost_postage_pd) !== Number(order.cost_postage || 0) && (
                              <div className="text-[10px] text-muted-foreground" title="Harga sebenar ParcelDaily (rujukan HQ)">PD RM {Number(order.cost_postage_pd).toFixed(2)}</div>
                            )}
                          </td>
                          {!hideKomisyen && (
                          <td className="p-2 whitespace-nowrap">
                            {Number(order.commission_amount) > 0 ? (
                              <button onClick={() => handleEditCommission(order)} className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline" title="Tukar komisyen">
                                RM {Number(order.commission_amount).toFixed(2)}
                                <Pencil className="w-3 h-3" />
                              </button>
                            ) : (
                              <button onClick={() => handleEditCommission(order)} className="text-xs text-blue-600 dark:text-blue-400 hover:underline" title="Set komisyen">+ Set</button>
                            )}
                          </td>
                          )}
                          <td className="p-2">
                            <span className={`px-2 py-0.5 rounded text-xs font-medium ${order.type_payment === "COD" ? "bg-orange-100 text-orange-700" : "bg-green-100 text-green-700"}`}>
                              {order.type_payment || "-"}
                            </span>
                          </td>
                          <td className="p-2 whitespace-nowrap">
                            {(order.type_payment === "CASH" || order.type_payment === "Pickup")
                              ? (
                                <Button size="sm" variant="outline" className="h-7"
                                  onClick={() => setViewingPayment(order)}>
                                  <Receipt className="w-3.5 h-3.5 mr-1" /> Lihat
                                </Button>
                              ) : <span className="text-xs text-muted-foreground">-</span>}
                          </td>
                          <td className="p-2">
                            <span className={`px-2 py-0.5 rounded text-xs font-medium ${order.delivery_status === "Pending" ? "bg-yellow-100 text-yellow-700" : order.delivery_status === "Shipped" ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-700"}`}>
                              {order.delivery_status || "-"}
                            </span>
                          </td>
                          <td className="p-2">
                            <span className="text-xs text-muted-foreground whitespace-normal max-w-[160px] block">{order.seos || "-"}</span>
                            <Box2Status order={order} />
                          </td>
                          <td className="p-2">
                            <span className={`text-xs font-medium ${
                              getOrderPlatform(order) === "Tiktok" ? "text-pink-600" :
                              getOrderPlatform(order) === "Threads" ? "text-slate-500" :
                              getOrderPlatform(order) === "Facebook" ? "text-blue-600" :
                              getOrderPlatform(order) === "Google" ? "text-green-600" :
                              getOrderPlatform(order) === "Database" ? "text-purple-600" :
                              "text-gray-600"
                            }`}>
                              {getOrderPlatform(order) || "-"}
                            </span>
                          </td>
                          <td className="p-2 text-xs">{order.jenis_closing || "-"}</td>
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
                              <button
                                onClick={() => handleViewWaybill(order)}
                                disabled={viewingWaybillId === order.id}
                                className="text-blue-600 hover:underline text-xs inline-flex items-center gap-1 disabled:opacity-50"
                              >
                                {viewingWaybillId === order.id ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                                View
                              </button>
                            ) : "-"}
                          </td>
                          <td className="p-2">
                            <div className="flex flex-wrap items-center gap-1">
                              {pospada && (
                                <Button
                                  size="sm"
                                  className="h-7 bg-emerald-600 px-2 text-xs text-white hover:bg-emerald-700"
                                  onClick={() => handleProcess([order.id])}
                                  disabled={isProcessing}
                                  title="Jadikan order biasa (tarikh order = hari ini) — pindah ke tab Order"
                                >
                                  Process
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleOpenEdit(order)}
                                className="h-7 w-7 p-0"
                              >
                                <Pencil className="w-3 h-3" />
                              </Button>
                              {!pospada && ajwaCancelTarget(order) && (
                                <>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 gap-1 border-red-300 px-2 text-xs text-red-600 hover:bg-red-50 dark:border-red-500/40 dark:hover:bg-red-500/10"
                                    onClick={() => handleAjwaAction(order, "cancel")}
                                    disabled={ajwaBusy?.id === order.id}
                                    title={`Batalkan order Bizapp #${ajwaCancelTarget(order)} (semak tracking di Bizapp dulu)`}
                                  >
                                    {ajwaBusy?.id === order.id && ajwaBusy.action === "cancel" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Ban className="h-3 w-3" />}
                                    Cancel
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 gap-1 border-blue-300 px-2 text-xs text-blue-600 hover:bg-blue-50 dark:border-blue-500/40 dark:hover:bg-blue-500/10"
                                    onClick={() => handleAjwaAction(order, "reprocess")}
                                    disabled={ajwaBusy?.id === order.id}
                                    title={`Key in order Bizapp BARU sekarang (ganti #${ajwaCancelTarget(order)}) — semak tracking di Bizapp dulu`}
                                  >
                                    {ajwaBusy?.id === order.id && ajwaBusy.action === "reprocess" ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                                    Reprocess
                                  </Button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={(hideKomisyen ? 24 : 25) + (pospada ? 1 : 0)} className="p-0 text-muted-foreground">
                          <EmptyState icon={pospada ? CalendarClock : ShoppingCart} title="No pending orders found." />
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              <TablePagination
                page={currentPage}
                pageSize={pageSize === 'All' ? (filteredOrders.length || 1) : (pageSize as number)}
                total={filteredOrders.length}
                onPageChange={setCurrentPage}
              />
            </>
          )}
        </CardContent>
      </Card>

      {/* Edit Order Dialog */}
      <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit Order</DialogTitle>
          </DialogHeader>

          <div className="grid gap-4 py-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="customerName">Customer Name</Label>
                <Input
                  id="customerName"
                  value={editForm.customerName}
                  onChange={(e) => setEditForm({ ...editForm, customerName: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="phone">Phone</Label>
                <Input
                  id="phone"
                  value={editForm.phone}
                  onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="address">Address</Label>
              <Input
                id="address"
                value={editForm.address}
                onChange={(e) => setEditForm({ ...editForm, address: e.target.value })}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="postcode">Postcode</Label>
                <Input
                  id="postcode"
                  value={editForm.postcode}
                  onChange={(e) => setEditForm({ ...editForm, postcode: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="city">City</Label>
                <Input
                  id="city"
                  value={editForm.city}
                  onChange={(e) => setEditForm({ ...editForm, city: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="state">State</Label>
                <Select
                  value={editForm.state}
                  onValueChange={(v) => setEditForm({ ...editForm, state: v })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select state" />
                  </SelectTrigger>
                  <SelectContent>
                    {MALAYSIAN_STATES.map((state) => (
                      <SelectItem key={state} value={state}>{state}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="quantity">Quantity</Label>
                <Input
                  id="quantity"
                  type="number"
                  min="1"
                  value={editForm.quantity}
                  onChange={(e) => setEditForm({ ...editForm, quantity: parseInt(e.target.value) || 1 })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="totalPrice">Total Price (RM)</Label>
                <Input
                  id="totalPrice"
                  type="number"
                  min="0"
                  step="0.01"
                  value={editForm.totalPrice}
                  onChange={(e) => setEditForm({ ...editForm, totalPrice: parseFloat(e.target.value) || 0 })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="paymentMethod">Payment Method</Label>
                <Select
                  value={editForm.paymentMethod}
                  onValueChange={(v) => setEditForm((f: any) => {
                    // Pickup = customer collects: no courier. Back to CASH/COD: courier keeps its name,
                    // suffix follows the payment (e.g. "Ninjavan CASH" → "Ninjavan COD").
                    if (v === "Pickup") return { ...f, paymentMethod: v, kurier: "PICKUP" };
                    const base = f.kurier && f.kurier !== "PICKUP"
                      ? String(f.kurier).replace(/\s+(COD|CASH)$/i, "")
                      : (editingOrder ? courierChoices(editingOrder)[0] : "") || "";
                    return { ...f, paymentMethod: v, kurier: base ? `${base} ${v}` : "" };
                  })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Pilih" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="CASH">CASH</SelectItem>
                    <SelectItem value="COD">COD</SelectItem>
                    <SelectItem value="Pickup">Pickup (ambil sendiri)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="kurier">Kurier</Label>
              {editForm.paymentMethod === "Pickup" ? (
                <div className="flex h-10 items-center rounded-lg border border-input bg-muted/40 px-3 text-sm text-muted-foreground">
                  Self Pickup — tiada kurier
                </div>
              ) : (
              <Select
                value={editForm.kurier}
                onValueChange={(v) => setEditForm({ ...editForm, kurier: v })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select kurier" />
                </SelectTrigger>
                <SelectContent>
                  {/* Only the tenant's Kurier Tersedia (Courier Settings); the current value stays
                      listed even if no longer allowed, so it can be switched away from. */}
                  {(() => {
                    const allowed = allowedCouriers.length
                      ? PD_COURIER_LABELS.filter((c) => allowedCouriers.some((a: string) => a.toLowerCase() === c.toLowerCase()))
                      : PD_COURIER_LABELS;
                    const opts = allowed.flatMap((c) => [`${c} COD`, `${c} CASH`]);
                    if (editForm.kurier && editForm.kurier !== "PICKUP" && !opts.includes(editForm.kurier)) opts.unshift(editForm.kurier);
                    return opts.map((k) => <SelectItem key={k} value={k}>{k}</SelectItem>);
                  })()}
                </SelectContent>
              </Select>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="product">Product</Label>
              <Select
                value={editForm.productId}
                onValueChange={(v) => setEditForm({ ...editForm, productId: v })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select product" />
                </SelectTrigger>
                <SelectContent>
                  {allProducts.map((product: any) => (
                    <SelectItem key={product.id} value={product.id}>
                      {product.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="notaStaff">Notes</Label>
              <Input
                id="notaStaff"
                value={editForm.notaStaff}
                onChange={(e) => setEditForm({ ...editForm, notaStaff: e.target.value })}
                placeholder="Staff notes..."
              />
            </div>

            {editingOrder && editForm.paymentMethod === "Pickup" && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
                <p className="text-sm text-amber-800 dark:text-amber-300">
                  <strong>Self Pickup:</strong> pelanggan ambil sendiri, tiada kurier.
                  {editingOrder.tracking_number ? (
                    <> Tracking <span className="font-mono">{editingOrder.tracking_number}</span>{editingOrder.tracking_number_2 ? <> &amp; <span className="font-mono">{editingOrder.tracking_number_2}</span> (kotak 2)</> : null} akan <b>dibatalkan</b> di kurier (kredit dipulangkan) dan dikosongkan. Buang waybill lama.</>
                  ) : null}
                </p>
              </div>
            )}

            {editingOrder && editForm.paymentMethod !== "Pickup" && (editForm.kurier?.includes('Poslaju') || editForm.kurier?.includes('Ninjavan')) && (
              <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 dark:border-blue-500/30 dark:bg-blue-500/10">
                <p className="text-sm text-blue-800 dark:text-blue-300">
                  <strong>Note:</strong> This is a {editForm.kurier?.includes('Poslaju') ? 'Poslaju' : 'NinjaVan'} order ({getOrderPlatform(editingOrder)}).
                  {editingOrder.tracking_number ? (
                    <> Current tracking <span className="font-mono">{editingOrder.tracking_number}</span>{editingOrder.tracking_number_2 ? <> &amp; <span className="font-mono">{editingOrder.tracking_number_2}</span> (kotak 2)</> : null} will be cancelled and a new one will be generated.</>
                  ) : (
                    <> A new tracking number will be generated.</>
                  )}
                </p>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setEditDialogOpen(false)} disabled={isSavingEdit}>
              Cancel
            </Button>
            <Button onClick={handleSaveEdit} disabled={isSavingEdit}>
              {isSavingEdit ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin mr-2" />
                  Saving...
                </>
              ) : (
                "Save Changes"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Detail Bayaran — receipt + payment details for CASH / Pickup orders.
          Lets the logistic verify the receipt and Reject a fake one. */}
      <Dialog open={!!viewingPayment} onOpenChange={(o) => { if (!o) setViewingPayment(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <IconTile icon={Receipt} tone="green" size="sm" /> Detail Bayaran — {viewingPayment?.id_sale || viewingPayment?.name_customer || ""}
            </DialogTitle>
          </DialogHeader>
          {viewingPayment && (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-border/80 bg-muted/30 p-3">
                <div><p className="section-label">Cara Bayaran</p><p className="mt-0.5 font-semibold">{viewingPayment.type_payment || "-"}</p></div>
                <div><p className="section-label">Jumlah</p><p className="mt-0.5 whitespace-nowrap font-semibold">RM {(Number(viewingPayment.total_sale) || 0).toFixed(2)}</p></div>
                <div><p className="section-label">Bank</p><p className="mt-0.5 break-words font-semibold">{viewingPayment.bank_payment || "-"}</p></div>
                <div><p className="section-label">Tarikh Bayar</p><p className="mt-0.5 whitespace-nowrap font-semibold">{formatDMY(viewingPayment.date_payment)}</p></div>
              </div>
              <ReceiptViewer url={viewingPayment.receipt_payment_url} type={viewingPayment.receipt_payment_type} />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default LogisticOrder;
