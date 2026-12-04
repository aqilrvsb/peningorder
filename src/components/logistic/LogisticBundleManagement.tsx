import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AUDIT_MODE } from "@/lib/audit";
import { useAuth } from "@/context/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Package, Plus, Pencil, Trash2, Loader2, X, Boxes } from "lucide-react";
import { toast } from "sonner";
import { PageHeader, IconTile, TableSkeleton, EmptyState, MissingHint } from "@/components/common/SoftUI";
import { useCourierProvider } from "@/hooks/useCourierProvider";

// Clients (owner account id) allowed to use the "Tanpa tracking" bundle switch.
const SKIP_COURIER_OWNERS = [
  "95f2d1be-6608-4456-a721-9c0b6807bc63", // akhirulnaim@gmail.com (MOMMYHANA — brand ships it)
];

interface BundleItem {
  productId: string;
  productName: string;
  productSku: string;
  quantity: number;
  baseCost: number;
}

const LogisticBundleManagement = () => {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  // Dialog states
  const [dialogOpen, setDialogOpen] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editingBundleId, setEditingBundleId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [bundleToDelete, setBundleToDelete] = useState<{ id: string; name: string } | null>(null);

  // Form states
  const [bundleName, setBundleName] = useState("");
  const [bundleDescription, setBundleDescription] = useState("");
  const [bundleItems, setBundleItems] = useState<BundleItem[]>([]);
  const [baseCost, setBaseCost] = useState<number>(0);
  const [hqCost, setHqCost] = useState<number>(0);
  const [commissionRm, setCommissionRm] = useState<number>(0);
  const [kosPostageSm, setKosPostageSm] = useState<number>(0);
  const [kosPostageSs, setKosPostageSs] = useState<number>(0);
  // Single set of prices (no platform differentiation)
  const [priceNp, setPriceNp] = useState<number>(0);
  const [priceEp, setPriceEp] = useState<number>(0);
  const [priceEc, setPriceEc] = useState<number>(0);
  // COD postage and weight
  const [postageCod, setPostageCod] = useState<number>(0);
  const [weight, setWeight] = useState<number>(0.5);
  // Optional postage overrides ("" = not set -> ParcelDaily price is used)
  const [customPostage, setCustomPostage] = useState("");
  const [customCodCharge, setCustomCodCharge] = useState("");
  const [customPickup, setCustomPickup] = useState("");
  // Optional Profit Sharing % for this bundle ("" = follow PNL Config). hadProfitShare: the
  // bundle already had one, so clearing it must save null (and the field is only sent then).
  const [profitShare, setProfitShare] = useState("");
  const [hadProfitShare, setHadProfitShare] = useState(false);
  // "Tanpa tracking ParcelDaily" — orders for this bundle are never booked with PD (e.g. MOMMYHANA).
  const [skipCourier, setSkipCourier] = useState(false);
  // "2 Tracking" (own courier only): the bundle ships as two boxes → two courier bookings per order.
  const [twoTracking, setTwoTracking] = useState(false);
  const [hadTwoTracking, setHadTwoTracking] = useState(false);
  // Wording follows the package: BYOC tenants book their own couriers, not ParcelDaily.
  const isOwnCourier = useCourierProvider().provider === "own";
  // "Tanpa tracking" is only for clients the owner picked (owner + their staff); hidden for Custom.
  const canSkipCourier = !isOwnCourier && SKIP_COURIER_OWNERS.includes(user?.parentUserId || user?.id || "");

  // Add item form
  const [selectedProductId, setSelectedProductId] = useState("");
  const [itemQuantity, setItemQuantity] = useState(1);

  // Generate bundle SKU from items: SKU_A-unit + SKU_B-unit format
  const generateBundleSku = (items: BundleItem[]): string => {
    if (items.length === 0) return "";
    return items
      .map((item) => `${item.productSku}-${item.quantity}`)
      .join(" + ");
  };

  // Auto-calculated bundle SKU
  const bundleSku = generateBundleSku(bundleItems);

  // Fetch all products
  const { data: products = [] } = useQuery({
    queryKey: ["all-products-for-bundle"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products")
        .select("id, name, sku, base_cost")
        .eq("is_active", true)
        .order("name");
      if (error) throw error;
      return data || [];
    },
  });

  // Fetch the tenant's bundles. RLS already scopes logistic_bundles to
  // owner_user_id = tenant_owner(), so DON'T filter by logistic_id (that is the
  // creator's id — a logistic STAFF has a different id and would see none).
  const { data: bundles = [], isLoading } = useQuery({
    queryKey: ["logistic-bundles", user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("logistic_bundles")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!user?.id,
  });

  // Reset form
  const resetForm = () => {
    setBundleName("");
    setBundleDescription("");
    setBundleItems([]);
    setBaseCost(0);
    setHqCost(0);
    setCommissionRm(0);
    setKosPostageSm(0);
    setKosPostageSs(0);
    setPriceNp(0);
    setPriceEp(0);
    setPriceEc(0);
    setPostageCod(0);
    setWeight(0.5);
    setCustomPostage("");
    setCustomCodCharge("");
    setCustomPickup("");
    setProfitShare("");
    setHadProfitShare(false);
    setSkipCourier(false);
    setTwoTracking(false);
    setHadTwoTracking(false);
    setSelectedProductId("");
    setItemQuantity(1);
    setIsEditing(false);
    setEditingBundleId(null);
  };

  // Open create dialog
  const handleOpenCreate = () => {
    resetForm();
    setDialogOpen(true);
  };

  // Open edit dialog
  const handleOpenEdit = (bundle: any) => {
    setIsEditing(true);
    setEditingBundleId(bundle.id);
    setBundleName(bundle.name);
    setBundleDescription(bundle.description || "");
    setBaseCost(Number(bundle.base_cost) || 0);
    setHqCost(Number(bundle.hq_cost) || 0);
    setCommissionRm(Number(bundle.commission_rm) || 0);
    setKosPostageSm(Number(bundle.kos_postage_sm) || 0);
    setKosPostageSs(Number(bundle.kos_postage_ss) || 0);
    // Single set of prices (use online prices as the standard, fallback to 0)
    setPriceNp(Number(bundle.price_online_np) || 0);
    setPriceEp(Number(bundle.price_online_ep) || 0);
    setPriceEc(Number(bundle.price_online_ec) || 0);
    // COD postage and weight
    setPostageCod(Number(bundle.postage_cod) || 0);
    setWeight(Number(bundle.weight) || 0.5);
    const opt = (v: any) => (v === null || v === undefined ? "" : String(v));
    setCustomPostage(opt(bundle.custom_postage));
    setCustomCodCharge(opt(bundle.custom_cod_charge));
    setCustomPickup(opt(bundle.custom_pickup));
    setProfitShare(opt(bundle.profit_share_percent));
    setHadProfitShare(bundle.profit_share_percent != null);
    setSkipCourier(!!bundle.skip_courier);
    setTwoTracking(!!bundle.two_tracking);
    setHadTwoTracking(!!bundle.two_tracking);
    // Parse SKU to reconstruct bundle items for editing
    const skuParts = (bundle.sku || "").split(" + ");
    const reconstructedItems: BundleItem[] = [];
    skuParts.forEach((part: string) => {
      const match = part.match(/^(.+)-(\d+)$/);
      if (match) {
        const sku = match[1];
        const qty = parseInt(match[2]) || 1;
        const product = products.find((p: any) => p.sku === sku);
        if (product) {
          reconstructedItems.push({
            productId: product.id,
            productName: product.name,
            productSku: product.sku,
            quantity: qty,
            baseCost: Number(product.base_cost) || 0,
          });
        }
      }
    });
    setBundleItems(reconstructedItems);
    setDialogOpen(true);
  };

  // Calculate combined base cost from bundle items
  const calculateCombinedBaseCost = (items: BundleItem[]): number => {
    return items.reduce((total, item) => total + (item.baseCost * item.quantity), 0);
  };

  // Add item to bundle
  const handleAddItem = () => {
    if (!selectedProductId) {
      toast.error("Please select a product");
      return;
    }

    // Check if product already exists in bundle
    if (bundleItems.some((item) => item.productId === selectedProductId)) {
      toast.error("Product already in bundle. Update quantity instead.");
      return;
    }

    const product = products.find((p: any) => p.id === selectedProductId);
    if (!product) return;

    const newItems = [
      ...bundleItems,
      {
        productId: selectedProductId,
        productName: product.name,
        productSku: product.sku || "",
        quantity: itemQuantity,
        baseCost: Number(product.base_cost) || 0,
      },
    ];

    setBundleItems(newItems);
    // Auto-calculate base cost
    setBaseCost(calculateCombinedBaseCost(newItems));

    setSelectedProductId("");
    setItemQuantity(1);
  };

  // Remove item from bundle
  const handleRemoveItem = (productId: string) => {
    const newItems = bundleItems.filter((item) => item.productId !== productId);
    setBundleItems(newItems);
    // Recalculate base cost
    setBaseCost(calculateCombinedBaseCost(newItems));
  };

  // Update item quantity
  const handleUpdateItemQuantity = (productId: string, newQuantity: number) => {
    if (newQuantity < 1) return;
    const newItems = bundleItems.map((item) =>
      item.productId === productId ? { ...item, quantity: newQuantity } : item
    );
    setBundleItems(newItems);
    // Recalculate base cost
    setBaseCost(calculateCombinedBaseCost(newItems));
  };

  // Save bundle
  const handleSave = async () => {
    if (!bundleName.trim()) {
      toast.error("Please enter bundle name");
      return;
    }

    if (bundleItems.length === 0) {
      toast.error("Please add at least one product to the bundle");
      return;
    }

    const num = (v: string) => (v.trim() === "" ? null : Number(v));
    const postageOverrides = {
      custom_postage: num(customPostage),
      custom_cod_charge: num(customPostage) === null ? null : num(customCodCharge),
      custom_pickup: num(customPickup),
    };
    // Saved with the postage overrides (column isn't in the generated types yet).
    // Only allowed clients can switch "tanpa tracking" on; for everyone else every order is booked with the courier.
    const ps = num(profitShare);
    if (ps !== null && (isNaN(ps) || ps < 0 || ps > 100)) {
      toast.error("Profit Sharing mesti 0 hingga 100 (%)");
      return;
    }
    const courierFlags = {
      skip_courier: canSkipCourier ? skipCourier : false,
      // Own-courier clients only (ParcelDaily books one parcel per order). Sent only when on (or being
      // turned off), so saving still works where the column is missing.
      ...(isOwnCourier && (twoTracking || hadTwoTracking) ? { two_tracking: twoTracking } : {}),
      // Only sent when set (or being cleared), so saving still works where the column is missing.
      ...(ps !== null || hadProfitShare ? { profit_share_percent: ps } : {}),
    };
    if (Object.values(postageOverrides).some((v) => v !== null && (isNaN(v) || v < 0))) {
      toast.error("Kos postage / COD / pickup mesti nombor 0 atau lebih");
      return;
    }
    // Own courier has no auto price, so the bundle's postage is the only postage in profit & salary.
    if (isOwnCourier && !(Number(postageOverrides.custom_postage) > 0)) {
      toast.error("Sila isi Cost Postage (kos pos ikut kontrak kurier anda)");
      return;
    }
    if (postageOverrides.custom_postage !== null && customCodCharge.trim() === "") {
      toast.error("Cost Postage diisi — sila isi COD Charges juga (isi 0 jika tiada)");
      return;
    }

    setIsSaving(true);

    try {
      // Generate SKU from bundle items
      const generatedSku = generateBundleSku(bundleItems);

      if (isEditing && editingBundleId) {
        // Update existing bundle - set same price for all platforms
        const { error: updateError } = await supabase
          .from("logistic_bundles")
          .update({
            name: bundleName.trim(),
            description: bundleDescription.trim() || null,
            sku: generatedSku,
            base_cost: baseCost,
            hq_cost: hqCost,
            commission_rm: commissionRm,
            kos_postage_sm: kosPostageSm,
            kos_postage_ss: kosPostageSs,
            price_online_np: priceNp,
            price_online_ep: priceEp,
            price_online_ec: priceEc,
            price_tiktok_np: priceNp,
            price_tiktok_ep: priceEp,
            price_tiktok_ec: priceEc,
            price_shopee_np: priceNp,
            price_shopee_ep: priceEp,
            price_shopee_ec: priceEc,
            postage_cod: postageCod,
            weight: weight,
            ...postageOverrides,
            ...courierFlags,
            updated_at: new Date().toISOString(),
          })
          .eq("id", editingBundleId);

        if (updateError) throw updateError;

        toast.success("Bundle updated successfully");
      } else {
        // Create new bundle - set same price for all platforms
        const { error: insertError } = await supabase
          .from("logistic_bundles")
          .insert({
            logistic_id: user?.id,
            name: bundleName.trim(),
            description: bundleDescription.trim() || null,
            sku: generatedSku,
            base_cost: baseCost,
            hq_cost: hqCost,
            commission_rm: commissionRm,
            kos_postage_sm: kosPostageSm,
            kos_postage_ss: kosPostageSs,
            price_online_np: priceNp,
            price_online_ep: priceEp,
            price_online_ec: priceEc,
            price_tiktok_np: priceNp,
            price_tiktok_ep: priceEp,
            price_tiktok_ec: priceEc,
            price_shopee_np: priceNp,
            price_shopee_ep: priceEp,
            price_shopee_ec: priceEc,
            postage_cod: postageCod,
            weight: weight,
            ...postageOverrides,
            ...courierFlags,
          });

        if (insertError) throw insertError;

        toast.success("Bundle created successfully");
      }

      queryClient.invalidateQueries({ queryKey: ["logistic-bundles"] });
      setDialogOpen(false);
      resetForm();
    } catch (error: any) {
      console.error("Save bundle error:", error);
      toast.error(error.message || "Failed to save bundle");
    } finally {
      setIsSaving(false);
    }
  };

  // Toggle bundle active status
  const handleToggleActive = async (bundleId: string, currentStatus: boolean) => {
    try {
      const { error } = await supabase
        .from("logistic_bundles")
        .update({ is_active: !currentStatus })
        .eq("id", bundleId);

      if (error) throw error;

      toast.success(`Bundle ${!currentStatus ? "activated" : "deactivated"}`);
      queryClient.invalidateQueries({ queryKey: ["logistic-bundles"] });
    } catch (error: any) {
      toast.error(error.message || "Failed to update bundle status");
    }
  };

  // Delete bundle - open confirmation dialog
  const handleDeleteClick = (bundleId: string, bundleName: string) => {
    setBundleToDelete({ id: bundleId, name: bundleName });
    setDeleteDialogOpen(true);
  };

  // Confirm delete bundle
  const handleConfirmDelete = async () => {
    if (!bundleToDelete) return;

    try {
      const { error } = await supabase
        .from("logistic_bundles")
        .delete()
        .eq("id", bundleToDelete.id);

      if (error) throw error;

      toast.success("Bundle deleted successfully");
      queryClient.invalidateQueries({ queryKey: ["logistic-bundles"] });
    } catch (error: any) {
      toast.error(error.message || "Failed to delete bundle");
    } finally {
      setDeleteDialogOpen(false);
      setBundleToDelete(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Bundle Management"
        description="Create and manage product bundles (combos)"
        icon={Boxes}
        tone="brand"
        actions={
          <Button onClick={handleOpenCreate}>
            <Plus className="w-4 h-4 mr-2" />
            Create Bundle
          </Button>
        }
      />

      {/* Bundles List */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <IconTile icon={Package} tone="blue" size="sm" />
            Your Bundles ({bundles.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <TableSkeleton cols={6} />
          ) : bundles.length === 0 ? (
            <EmptyState
              icon={Package}
              title="No bundles created yet."
              description={'Click "Create Bundle" to get started.'}
            />
          ) : (
            <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40">
                  <TableHead>Bundle Name</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>SKU (Products)</TableHead>
                  <TableHead className="text-center">Cost Product</TableHead>
                  <TableHead className="text-center">Komisyen Order</TableHead>
                  <TableHead className="text-center">Postage</TableHead>
                  <TableHead className="text-center">Weight (KG)</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {bundles.map((bundle: any) => (
                  <TableRow key={bundle.id}>
                    <TableCell>
                      <p className="font-medium">{bundle.name}</p>
                      {bundle.two_tracking && (
                        <span className="mt-0.5 mr-1 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                          2 Tracking
                        </span>
                      )}
                      {bundle.skip_courier && (
                        <span className="mt-0.5 mr-1 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                          Tanpa tracking
                        </span>
                      )}
                      {bundle.profit_share_percent != null && (
                        <span className="mt-0.5 inline-block rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300">
                          Profit Sharing {Number(bundle.profit_share_percent)}%
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <p className="text-sm text-muted-foreground max-w-[240px] whitespace-normal break-words">
                        {bundle.description || "-"}
                      </p>
                    </TableCell>
                    <TableCell>
                      <code className="text-xs bg-muted px-2 py-1 rounded break-all">
                        {bundle.sku || "-"}
                      </code>
                    </TableCell>
                    <TableCell className="text-center font-medium text-red-600 whitespace-nowrap">
                      RM {Number(bundle.base_cost || 0).toFixed(2)}
                    </TableCell>
                    <TableCell className="text-center font-medium text-blue-600 whitespace-nowrap">
                      RM {Number(bundle.commission_rm || 0).toFixed(2)}
                    </TableCell>
                    <TableCell className="text-center text-xs whitespace-nowrap">
                      {isOwnCourier && !(Number(bundle.custom_postage) > 0) ? (
                        <span className="font-medium text-red-600">Belum set</span>
                      ) : bundle.custom_postage == null && bundle.custom_pickup == null ? (
                        <span className="text-muted-foreground">Auto (PD)</span>
                      ) : (
                        <div className="space-y-0.5">
                          {bundle.custom_postage != null && (
                            <p className="text-amber-600 font-medium">
                              RM {Number(bundle.custom_postage).toFixed(2)}
                              {Number(bundle.custom_cod_charge) > 0 && ` + COD ${Number(bundle.custom_cod_charge).toFixed(2)}`}
                            </p>
                          )}
                          {bundle.custom_pickup != null && (
                            <p className="text-purple-600 font-medium">Pickup RM {Number(bundle.custom_pickup).toFixed(2)}</p>
                          )}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-center font-medium text-gray-600">
                      {Number(bundle.weight || 0.5).toFixed(2)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={bundle.is_active}
                          onCheckedChange={() =>
                            handleToggleActive(bundle.id, bundle.is_active)
                          }
                        />
                        <span className={bundle.is_active ? "text-green-600" : "text-gray-400"}>
                          {bundle.is_active ? "Active" : "Inactive"}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleOpenEdit(bundle)}
                        >
                          <Pencil className="w-4 h-4" />
                        </Button>
                        {!AUDIT_MODE && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleDeleteClick(bundle.id, bundle.name)}
                            className="text-red-500 hover:text-red-600"
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Create/Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {isEditing ? "Edit Bundle" : "Create New Bundle"}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-6 py-4">
            {/* Bundle Info */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="bundleName">Bundle Name *</Label>
                <Input
                  id="bundleName"
                  value={bundleName}
                  onChange={(e) => setBundleName(e.target.value)}
                  placeholder="e.g., Combo A, Family Pack"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="bundleDescription">Description (Optional)</Label>
                <Input
                  id="bundleDescription"
                  value={bundleDescription}
                  onChange={(e) => setBundleDescription(e.target.value)}
                  placeholder="Bundle description..."
                />
              </div>
            </div>

            {/* Add Products Section */}
            <div className="border rounded-xl p-3 sm:p-4 space-y-4">
              <h3 className="font-semibold">Bundle Products</h3>

              <div className="flex flex-wrap gap-2">
                <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                  <Select value={selectedProductId} onValueChange={setSelectedProductId}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select product to add..." />
                    </SelectTrigger>
                    <SelectContent>
                      {products
                        .filter((p: any) => !bundleItems.some((bi) => bi.productId === p.id))
                        .map((product: any) => (
                          <SelectItem key={product.id} value={product.id}>
                            {product.name} ({product.sku})
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex-1 sm:w-24 sm:flex-none">
                  <Input
                    type="number"
                    min="1"
                    value={itemQuantity}
                    onChange={(e) => setItemQuantity(parseInt(e.target.value) || 1)}
                    placeholder="Qty"
                  />
                </div>
                <Button onClick={handleAddItem} variant="secondary">
                  <Plus className="w-4 h-4" />
                </Button>
              </div>

              {/* Bundle Items List */}
              {bundleItems.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">
                  No products added yet. Select a product and click + to add.
                </p>
              ) : (
                <div className="space-y-2">
                  {bundleItems.map((item) => (
                    <div
                      key={item.productId}
                      className="flex items-center justify-between gap-3 bg-muted/50 rounded-lg p-3"
                    >
                      <span className="min-w-0 break-words font-medium">{item.productName}</span>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            handleUpdateItemQuantity(item.productId, item.quantity - 1)
                          }
                          disabled={item.quantity <= 1}
                          className="h-8 w-8 p-0"
                        >
                          -
                        </Button>
                        <span className="w-8 text-center font-medium">{item.quantity}</span>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            handleUpdateItemQuantity(item.productId, item.quantity + 1)
                          }
                          className="h-8 w-8 p-0"
                        >
                          +
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleRemoveItem(item.productId)}
                          className="h-8 w-8 p-0 text-red-500 hover:text-red-600"
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Cost Settings Section */}
            <div className="border rounded-xl p-3 sm:p-4 space-y-4">
              <h3 className="font-semibold">Cost Settings</h3>
              <p className="text-xs text-muted-foreground">
                Cost Product is auto-calculated from product costs. Weight is sent to the courier to price the shipment.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="baseCost" className="text-red-600 font-medium">Cost Product (RM)</Label>
                  <Input
                    id="baseCost"
                    type="number"
                    min="0"
                    step="0.01"
                    value={baseCost || ""}
                    onChange={(e) => setBaseCost(parseFloat(e.target.value) || 0)}
                    placeholder="0.00"
                    className="border-red-300 focus:border-red-500"
                  />
                  <p className="text-xs text-muted-foreground">Combined product cost</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="weight" className="text-gray-600 font-medium">Weight (KG)</Label>
                  <Input
                    id="weight"
                    type="number"
                    min="0.1"
                    step="0.1"
                    value={weight || ""}
                    onChange={(e) => setWeight(parseFloat(e.target.value) || 0.5)}
                    placeholder="0.5"
                    className="border-gray-300 focus:border-gray-500"
                  />
                  <p className="text-xs text-muted-foreground">Sent to courier for postage pricing</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="commissionRm" className="text-blue-600 font-medium">Komisyen Order (RM)</Label>
                  <Input
                    id="commissionRm"
                    type="number"
                    min="0"
                    step="0.01"
                    value={commissionRm || ""}
                    onChange={(e) => setCommissionRm(parseFloat(e.target.value) || 0)}
                    placeholder="0.00"
                    className="border-blue-300 focus:border-blue-500"
                  />
                  <p className="text-xs text-muted-foreground">Commission paid per order for commission-order staff</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="profitShare" className="text-emerald-600 font-medium">
                    Profit Sharing (%) <span className="text-xs font-normal text-muted-foreground">(optional)</span>
                  </Label>
                  <Input
                    id="profitShare"
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={profitShare}
                    onChange={(e) => setProfitShare(e.target.value)}
                    placeholder="Ikut PNL Config"
                    className="border-emerald-300 focus:border-emerald-500"
                  />
                  <p className="text-xs text-muted-foreground">
                    Bila PNL Config = Profit Sharing: komisyen order bundle ini = % × Collection − Postage (postage ditolak penuh), Collection = Cash + COD Success. Kosong = ikut PNL Config.
                  </p>
                </div>
              </div>

              <div className="border-t pt-4 space-y-3">
                <div>
                  <h4 className="font-medium text-sm">
                    Postage Bundle{" "}
                    {isOwnCourier
                      ? <span className="text-xs font-semibold text-red-500">(wajib)</span>
                      : <span className="text-xs font-normal text-muted-foreground">(optional)</span>}
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    {isOwnCourier
                      ? "Wajib isi kos pos ikut kontrak kurier anda — kos ini jadi postage dalam profit & salary (kurier sendiri tiada harga auto)."
                      : "Kosongkan untuk guna harga ParcelDaily (macam sekarang). Jika diisi, kos ini jadi postage utama dalam profit & salary. Harga ParcelDaily tetap disimpan sebagai rujukan HQ."}
                  </p>
                </div>
                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="space-y-2">
                    <Label htmlFor="customPostage" className="text-amber-600 font-medium">
                      Cost Postage (RM){isOwnCourier && <span className="text-red-500"> *</span>}
                    </Label>
                    <Input id="customPostage" type="number" min="0" step="0.01" value={customPostage}
                      onChange={(e) => setCustomPostage(e.target.value)} placeholder={isOwnCourier ? "cth: 8.00" : "Auto (ParcelDaily)"}
                      className="border-amber-300 focus:border-amber-500" />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="customCodCharge" className="text-amber-600 font-medium">
                      COD Charges (RM){customPostage.trim() !== "" && <span className="text-red-500"> *</span>}
                    </Label>
                    <Input id="customCodCharge" type="number" min="0" step="0.01" value={customCodCharge}
                      onChange={(e) => setCustomCodCharge(e.target.value)} disabled={customPostage.trim() === ""}
                      placeholder={customPostage.trim() === "" ? "Isi Cost Postage dulu" : "0.00"}
                      className="border-amber-300 focus:border-amber-500" />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="customPickup" className="text-purple-600 font-medium">Cost Pickup (RM)</Label>
                    <Input id="customPickup" type="number" min="0" step="0.01" value={customPickup}
                      onChange={(e) => setCustomPickup(e.target.value)} placeholder="Tiada"
                      className="border-purple-300 focus:border-purple-500" />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  Order biasa = Cost Postage + COD Charges (jika order COD). Order pickup = Cost Pickup.
                </p>
              </div>

              {/* Own courier (Custom package) only: one order = two boxes = two trackings. */}
              {isOwnCourier && (
                <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
                  <span>
                    <span className="block text-sm font-medium">2 Tracking (2 kotak)</span>
                    <span className="block text-xs text-muted-foreground">
                      Untuk pakej berat / besar yang dihantar dalam 2 kotak. Setiap order dapat 2 tracking &amp; 2 waybill (berat dibahagi 2).
                      COD penuh pada kotak 1; kotak 2 tanpa COD dan dihantar bersama. Tidak ditanda = 1 tracking macam biasa.
                    </span>
                  </span>
                  <Switch checked={twoTracking} onCheckedChange={setTwoTracking} />
                </label>
              )}

              {/* Only allowed clients (SKIP_COURIER_OWNERS), never Custom (own courier). */}
              {canSkipCourier && (
                <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
                  <span>
                    <span className="block text-sm font-medium">Tanpa tracking ParcelDaily</span>
                    <span className="block text-xs text-muted-foreground">
                      Order bundle ini TIDAK dihantar ke ParcelDaily — tiada no. tracking dijana. Order tetap masuk Pending → Logistic → Order dulu, dan logistic tekan Shipped (contoh: MOMMYHANA, brand hantar sendiri).
                    </span>
                  </span>
                  <Switch checked={skipCourier} onCheckedChange={setSkipCourier} />
                </label>
              )}
            </div>

            {/* Summary */}
            {bundleItems.length > 0 && (
              <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
                <h4 className="font-semibold text-blue-800 mb-2">Bundle Summary</h4>
                <div className="text-sm text-blue-700">
                  <p>Total Products: {bundleItems.length}</p>
                  <p>Total Units: {bundleItems.reduce((sum, item) => sum + item.quantity, 0)}</p>
                  <div className="mt-3 p-2 bg-white/50 rounded border border-blue-300">
                    <p className="text-xs text-blue-600 mb-1">Auto-Generated SKU:</p>
                    <code className="text-sm font-mono font-bold text-blue-900 break-all">
                      {bundleSku}
                    </code>
                  </div>
                </div>
              </div>
            )}
          </div>

          <MissingHint
            items={[
              { label: "Bundle Name", done: !!bundleName.trim() },
              { label: "Bundle Products", done: bundleItems.length > 0 },
              ...(isOwnCourier ? [{ label: "Cost Postage", done: Number(customPostage) > 0 }] : []),
              ...(customPostage.trim() !== ""
                ? [{ label: "COD Charges", done: customCodCharge.trim() !== "" }]
                : []),
            ]}
          />

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setDialogOpen(false);
                resetForm();
              }}
              disabled={isSaving}
            >
              Cancel
            </Button>
            <Button onClick={handleSave} disabled={isSaving}>
              {isSaving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin mr-2" />
                  Saving...
                </>
              ) : isEditing ? (
                "Update Bundle"
              ) : (
                "Create Bundle"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Bundle?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete "{bundleToDelete?.name}"? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              className="bg-red-600 hover:bg-red-700"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default LogisticBundleManagement;
