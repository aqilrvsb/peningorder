import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/context/AuthContext';
import { useData } from '@/context/DataContext';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { usePospadaEnabled } from '@/hooks/usePospadaEnabled';
import { isPospadaBooking } from '@/lib/pospada';
import { useHidePickup } from '@/hooks/useHidePickup';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { toast } from '@/hooks/use-toast';
import Swal from 'sweetalert2';
import BulkOrderImport from '@/components/BulkOrderImport';
import { NEGERI_OPTIONS } from '@/types';
import { ArrowLeft, Save, Loader2, CalendarIcon, Upload, Search, ClipboardList, User, MapPin, Package, Truck, Wallet, StickyNote, BadgeCheck, X } from 'lucide-react';
import { format } from 'date-fns';
import { cn, getMalaysiaDate, getMalaysiaYesterday, postcodeToNegeri } from '@/lib/utils';
import { put } from '@vercel/blob';
import { Card } from '@/components/ui/card';
import { PageHeader, IconTile, MissingHint, type Tone } from '@/components/common/SoftUI';
import { editSeo } from '@/lib/collectionSeo';

const PLATFORM_OPTIONS = ['Facebook', 'Threads', 'Tiktok', 'Database', 'Google'];
const JENIS_CLOSING_OPTIONS = ['Manual', 'Wa Bot', 'Website', 'Call'];
const JENIS_CLOSING_MARKETPLACE_OPTIONS = ['Manual', 'Wa Bot', 'Website', 'Call', 'Live'];
const CARA_BAYARAN_OPTIONS = ['CASH', 'COD', 'Pickup'];
const DELIVERY_METHOD_OPTIONS = ['Poslaju', 'Ninjavan', 'JNT', 'DHL', 'SPX'];

// Courier by region (Courier Settings): Sabah, Sarawak and Labuan = 'east', the rest = 'semenanjung'.
type Region = 'semenanjung' | 'east';
const regionOf = (negeri?: string): Region | null => {
  const n = (negeri || '').trim().toUpperCase();
  if (!n) return null;
  return /SABAH|SARAWAK|LABUAN/.test(n) ? 'east' : 'semenanjung';
};
const JENIS_BAYARAN_OPTIONS = ['Online Transfer', 'Credit Card', 'CDM', 'CASH', 'Billplz'];
const BANK_OPTIONS = [
  'Maybank',
  'CIMB Bank',
  'Public Bank',
  'RHB Bank',
  'Hong Leong Bank',
  'AmBank',
  'Bank Islam',
  'Bank Rakyat',
  'Affin Bank',
  'Alliance Bank',
  'OCBC Bank',
  'HSBC Bank',
  'Standard Chartered',
  'UOB Bank',
  'BSN',
  'AEON Bank',
  'Others',
];

const FormLabel: React.FC<{ required?: boolean; children: React.ReactNode }> = ({ required, children }) => (
  <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
    {children}
    {required && <span className="text-red-500 ml-0.5">*</span>}
  </label>
);

// One block of the order form: icon tile + title, then its fields.
const FormSection: React.FC<{
  icon: React.ElementType; tone: Tone; title: string; description?: React.ReactNode;
  className?: string; children: React.ReactNode;
}> = ({ icon, tone, title, description, className, children }) => (
  <Card className={cn('min-w-0', className)}>
    <div className="flex items-center gap-3 px-4 pb-3 pt-4 sm:px-6 sm:pb-4 sm:pt-5">
      <IconTile icon={icon} tone={tone} size="sm" />
      <div className="min-w-0">
        <h3 className="text-base font-semibold leading-tight">{title}</h3>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
    </div>
    <div className="px-4 pb-4 sm:px-6 sm:pb-6">{children}</div>
  </Card>
);

const OrderForm: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { profile } = useAuth();
  const { addOrder, updateOrder, orders, refreshData } = useData();
  // Fetch logistic bundles (active only) - this is the main bundle source for Marketer orders
  const { data: logisticBundles = [], isLoading: bundlesLoading, refetch: refetchLogisticBundles } = useQuery({
    // Scope the cache key to the signed-in user AND only run once auth is ready.
    // Without this, (a) a first paint before the session token is established made
    // RLS see no user and return 0 bundles ("Pilih Produk" empty), and (b) the
    // un-scoped key could serve another account's cached list when switching
    // accounts in the same tab. Staff read their HQ's bundles via tenant_owner().
    queryKey: ['logistic-bundles-for-order', profile?.id],
    enabled: !!profile?.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('logistic_bundles')
        .select(`
          id,
          name,
          sku,
          description,
          base_cost,
          commission_rm,
          kos_postage_sm,
          kos_postage_ss,
          postage_cod,
          weight,
          price_online_np,
          price_online_ep,
          price_online_ec,
          is_active,
          skip_courier
        `)
        .eq('is_active', true)
        .order('name');
      if (error) throw error;
      return data || [];
    },
  });

  // Unit = quantity of the MAIN (first) product in the bundle.
  // Bundle SKU format is "PRODUCTSKU-QTY + PRODUCTSKU-QTY" (e.g. "GSI-2 + SBN-1").
  // We take the first segment's trailing number as the unit (product SKUs may
  // themselves contain dashes, so we read the LAST "-" chunk of the first part).
  const mainProductUnit = (sku: string): number => {
    const firstPart = (sku || '').split('+')[0].trim(); // "GSI-2"
    const segs = firstPart.split('-');
    const qty = parseInt(segs[segs.length - 1], 10);
    return Number.isFinite(qty) && qty > 0 ? qty : 1;
  };

  // Map logistic bundles to the format expected by the order form
  const activeBundles = logisticBundles.map((lb: any) => {
    return {
      id: lb.id,
      name: lb.name,
      sku: lb.sku || '', // Bundle SKU for NinjaVan delivery instructions
      units: mainProductUnit(lb.sku || ''), // unit = main (first) product's qty
      // Cost fields for order calculation
      baseCost: Number(lb.base_cost) || 0,
      hqCost: Number(lb.hq_cost) || 0,
      commission: Number(lb.commission_rm) || 0, // snapshot onto order at key-in

      kosPostageSm: Number(lb.kos_postage_sm) || 0,
      kosPostageSs: Number(lb.kos_postage_ss) || 0,
      postageCod: Number(lb.postage_cod) || 0,
      weight: Number(lb.weight) || 0.5,
      // "Tanpa tracking ParcelDaily" (e.g. MOMMYHANA — the brand ships it): never booked with PD.
      skipCourier: !!lb.skip_courier,
      // Single price set for all platforms (using price_online_* as the standard)
      priceNormalNp: Number(lb.price_online_np) || 0,
      priceNormalEp: Number(lb.price_online_ep) || 0,
      priceNormalEc: Number(lb.price_online_ec) || 0,
      productName: lb.name,
    };
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Synchronous double-submit lock: isSubmitting only disables the button after a re-render, so a fast
  // double tap could start two saves = two paid courier bookings.
  const submitLockRef = useRef(false);
  const [tarikhBayaran, setTarikhBayaran] = useState<Date>();
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<string>('');
  // Optional "Bukti Confirmation" image (e.g. customer's WhatsApp confirmation screenshot).
  const [buktiFile, setBuktiFile] = useState<File | null>(null);
  const [buktiPreview, setBuktiPreview] = useState<string>('');
  const [buktiRemoved, setBuktiRemoved] = useState(false); // edit: clear the saved image
  // Pospada = optional booking. When a date is set, the order is held as a
  // booking (no tracking generated now); logistic generates it on that date.
  const [pospadaDate, setPospadaDate] = useState<string>('');
  // CASH receipt can be a pasted link OR an uploaded image/PDF.
  const [receiptMethod, setReceiptMethod] = useState<'manual' | 'link'>('manual');
  const [receiptLink, setReceiptLink] = useState<string>('');
  // Determined customer type (NP/EP/EC) based on lead lookup
  const [determinedCustomerType, setDeterminedCustomerType] = useState<'NP' | 'EP' | 'EC' | ''>('');
  const [isCheckingLead, setIsCheckingLead] = useState(false);
  // Store lead info for count_order increment
  const [leadInfo, setLeadInfo] = useState<{ id?: string; isNewLead?: boolean; countOrder?: number } | null>(null);

  // Edit mode state
  const editOrder = location.state?.editOrder;
  const isEditMode = !!editOrder;
  // Where Back / Save returns to: History Pospada when editing an open booking, else History.
  const historyPath = editOrder && isPospadaBooking(editOrder) ? '/dashboard/orders/pospada' : '/dashboard/orders';

  // Admin lead order data (from Admin Leads page)
  const [adminLeadData, setAdminLeadData] = useState<{
    prospectId: string;
    namaProspek: string;
    noTelefon: string;
    niche: string;
    adminIdStaff: string;
    marketerLeadIdStaff: string;
  } | null>(null);
  const isAdminLeadOrder = !!adminLeadData;

  const [formData, setFormData] = useState({
    namaPelanggan: '',
    noPhone: '',
    jenisPlatform: '',
    jenisClosing: '',
    jenisCustomer: '',
    poskod: '',
    daerah: '',
    negeri: '',
    alamat: '',
    produk: '',
    quantity: 1,
    hargaJualan: 0,
    caraBayaran: '',
    deliveryMethod: 'Poslaju',
    jenisBayaran: '',
    pilihBank: '',
    nota: '',
    trackingNumber: '',
  });
  const [waybillFile, setWaybillFile] = useState<File | null>(null);
  const [waybillFileName, setWaybillFileName] = useState<string>('');
  // Per-tenant courier restriction (e.g. only JNT). null = all couriers.
  const [allowedCouriers, setAllowedCouriers] = useState<string[] | null>(null);
  // Courier by region from Courier Settings (null until loaded; values '' = no rule).
  const [regionCouriers, setRegionCouriers] = useState<{ semenanjung: string; sabah_sarawak: string } | null>(null);
  // Region the courier was last auto-set for — editing an order starts at its own region,
  // so opening it never overrides the courier it was saved with.
  const regionRef = useRef<Region | null>(editOrder ? regionOf(editOrder.negeri) : null);

  // Courier by region: load the HQ's rule (staff read it via a security-definer RPC).
  useEffect(() => {
    (async () => {
      const { data } = await (supabase as any).rpc('my_region_couriers');
      setRegionCouriers({ semenanjung: data?.semenanjung || '', sabah_sarawak: data?.sabah_sarawak || '' });
    })();
  }, []);

  // When the customer's negeri moves to another region, switch the courier to that region's
  // courier (marketer can still change it by hand afterwards). Pickup / marketplace untouched.
  useEffect(() => {
    if (!regionCouriers) return;
    const region = regionOf(formData.negeri);
    // Ignore "no negeri yet" so an edit form that fills in after this loads keeps its courier.
    if (!region || region === regionRef.current) return;
    regionRef.current = region;
    const wanted = region === 'east' ? regionCouriers.sabah_sarawak : regionCouriers.semenanjung;
    const opt = DELIVERY_METHOD_OPTIONS.find((o) => o.toLowerCase() === (wanted || '').toLowerCase());
    if (!opt) return;
    if (allowedCouriers?.length && !allowedCouriers.some((c) => c.toLowerCase() === opt.toLowerCase())) return;
    setFormData((prev) =>
      ['Self Pickup', 'Kurier Tiktok', 'Kurier Shopee'].includes(prev.deliveryMethod) || prev.deliveryMethod === opt
        ? prev
        : { ...prev, deliveryMethod: opt },
    );
  }, [formData.negeri, regionCouriers, allowedCouriers]);

  // Restrict the Delivery Method dropdown to the tenant's allowed couriers.
  useEffect(() => {
    (async () => {
      const { data } = await supabase.rpc('my_allowed_couriers');
      const list = Array.isArray(data) ? (data as string[]).filter(Boolean) : [];
      if (!list.length) { setAllowedCouriers(null); return; }
      setAllowedCouriers(list);
      if (!editOrder) {
        const opts = DELIVERY_METHOD_OPTIONS.filter((o) => list.some((c) => o.toLowerCase() === c.toLowerCase()));
        if (opts.length) setFormData((prev) => (opts.includes(prev.deliveryMethod) ? prev : { ...prev, deliveryMethod: opts[0] }));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Populate form if editing
  useEffect(() => {
    if (editOrder) {
      // Keep the original customer type (NP/EP/EC)
      const originalType = editOrder.jenisCustomer || '';
      if (originalType === 'NP' || originalType === 'EP' || originalType === 'EC') {
        setDeterminedCustomerType(originalType as 'NP' | 'EP' | 'EC');
      }

      setFormData({
        namaPelanggan: editOrder.marketerName || '',
        noPhone: editOrder.noPhone || '',
        jenisPlatform: editOrder.jenisPlatform || '',
        jenisClosing: editOrder.jenisClosing || '',
        jenisCustomer: originalType, // Keep as NP/EP/EC
        poskod: editOrder.poskod || '',
        daerah: editOrder.bandar || '',
        negeri: editOrder.negeri || '',
        alamat: editOrder.alamat || '',
        produk: editOrder.produk || '',
        quantity: 1, // Always 1 for edit mode
        hargaJualan: editOrder.hargaJualanSebenar || 0,
        caraBayaran: editOrder.caraBayaran || '',
        // Populate the EXISTING courier from the order's kurier (e.g. "JNT COD").
        // Previously only Ninjavan/PICKUP were recognised so JNT/DHL/SPX orders
        // wrongly defaulted to Poslaju on edit. SPX is hidden now -> map to JNT.
        deliveryMethod: (() => {
          const k = (editOrder.kurier || '').toUpperCase();
          if (k.includes('PICKUP')) return 'Self Pickup';
          if (k.includes('TIKTOK')) return 'Kurier Tiktok';
          if (k.includes('SHOPEE')) return 'Kurier Shopee';
          if (k.includes('NINJAVAN')) return 'Ninjavan';
          if (k.includes('JNT')) return 'JNT';
          if (k.includes('DHL')) return 'DHL';
          if (k.includes('SPX')) return 'SPX';
          return 'Poslaju';
        })(),
        jenisBayaran: editOrder.jenisBayaran || '',
        pilihBank: editOrder.bank || '',
        nota: editOrder.notaStaff || '',
        trackingNumber: editOrder.noTracking || '',
      });
      // Set tarikh bayaran if exists
      if (editOrder.tarikhBayaran) {
        setTarikhBayaran(new Date(editOrder.tarikhBayaran));
      }
    }
  }, [editOrder]);

  // Refresh logistic bundles once auth is ready (profile.id present) so the read
  // runs with the user's session — not during the pre-auth first paint.
  useEffect(() => {
    if (profile?.id) refetchLogisticBundles();
  }, [profile?.id]);

  // Check for admin lead order data from sessionStorage
  useEffect(() => {
    const adminLeadOrderData = sessionStorage.getItem('adminLeadOrder');
    if (adminLeadOrderData) {
      try {
        const data = JSON.parse(adminLeadOrderData);
        setAdminLeadData(data);
        // Pre-fill form with lead data
        setFormData(prev => ({
          ...prev,
          namaPelanggan: data.namaProspek || '',
          noPhone: data.noTelefon || '',
        }));
        // Clear the sessionStorage after reading
        sessionStorage.removeItem('adminLeadOrder');
      } catch (e) {
        console.error('Error parsing admin lead order data:', e);
      }
    }
  }, []);

  // Clear customer type when phone number changes
  useEffect(() => {
    if (!isEditMode) {
      setDeterminedCustomerType('');
      setLeadInfo(null);
      setFormData(prev => ({ ...prev, jenisCustomer: '' }));
    }
  }, [formData.noPhone]);

  const generateOrderNumber = () => {
    // Generate unique order number using timestamp + random suffix
    const timestamp = Date.now();
    const randomSuffix = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
    return `ORD${timestamp}${randomSuffix}`;
  };

  const generateSaleId = async (): Promise<string> => {
    // Call database function to get next sale ID
    const { data, error } = await (supabase as any).rpc('generate_sale_id');
    if (error) {
      console.error('Error generating sale ID:', error);
      // Fallback: generate based on timestamp
      const ts = Date.now().toString().slice(-5);
      return `DF${ts}`;
    }
    return data as string;
  };

  // Check phone number and determine NP/EP/EC (Semak button).
  // Logic:
  // - EC: the phone already exists in ORDER HISTORY (customer_purchases) —
  //       they have bought before, so Existing Customer (regardless of lead).
  // - NP: no lead exists, OR a lead exists dated today or yesterday.
  // - EP: a lead exists but its date is older than yesterday.
  const checkLeadAndDetermineType = async (phoneNumber: string): Promise<{ type: 'NP' | 'EP' | 'EC'; leadId?: string; isNewLead?: boolean; countOrder?: number }> => {
    const marketerIdStaff = profile?.username || '';
    const today = getMalaysiaDate();
    // Yesterday (Malaysia) as YYYY-MM-DD.
    const t = new Date(today + 'T00:00:00');
    t.setDate(t.getDate() - 1);
    const yesterday = t.toISOString().split('T')[0];

    // Existing lead (for id/date), scoped to this tenant/marketer.
    const { data: existingLead } = await (supabase as any)
      .from('prospects')
      .select('id, tarikh_phone_number, count_order')
      .eq('marketer_id_staff', marketerIdStaff)
      .eq('no_telefon', phoneNumber)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const leadId = existingLead?.id;
    const countOrder = existingLead?.count_order || 0;

    // EC: already in order history (RLS scopes customer_purchases to this tenant).
    const { data: existingCustomer } = await (supabase as any)
      .from('customer_purchases')
      .select('id')
      .eq('phone_customer', phoneNumber)
      .limit(1)
      .maybeSingle();
    if (existingCustomer) {
      return { type: 'EC', leadId, countOrder };
    }

    // No prior order -> classify by the lead.
    if (!existingLead) {
      // No lead at all -> New Prospect.
      return { type: 'NP', isNewLead: true, countOrder: 0 };
    }
    const leadDate = existingLead.tarikh_phone_number || '';
    // Lead dated today or yesterday -> NP; older than yesterday -> EP.
    if (leadDate >= yesterday) {
      return { type: 'NP', leadId, countOrder };
    }
    return { type: 'EP', leadId, countOrder };
  };

  // Handle Check button click
  const handleCheckCustomerType = async () => {
    if (!formData.noPhone || !formData.noPhone.startsWith('6') || formData.noPhone.length < 10) {
      toast({
        title: 'Error',
        description: 'Sila masukkan no. telefon yang sah (bermula dengan 6).',
        variant: 'destructive',
      });
      return;
    }

    setIsCheckingLead(true);
    try {
      const result = await checkLeadAndDetermineType(formData.noPhone);
      setDeterminedCustomerType(result.type);
      setLeadInfo({
        id: result.leadId,
        isNewLead: result.isNewLead,
        countOrder: result.countOrder,
      });

      // Update form with customer type
      setFormData(prev => ({ ...prev, jenisCustomer: result.type }));

      // Update price based on determined type
      if (formData.produk) {
        const newPrice = getMinimumPrice(formData.produk, formData.jenisPlatform, result.type);
        setFormData(prev => ({ ...prev, hargaJualan: newPrice }));
      }

      // Show appropriate message
      let description = '';
      if (result.type === 'NP') {
        description = 'Lead ditemui - Tarikh sama hari ini (New Prospect)';
      } else if (result.type === 'EP') {
        description = result.isNewLead
          ? 'Lead tidak ditemui - akan dicipta automatik (Existing Prospect)'
          : 'Lead ditemui - Tarikh berbeza (Existing Prospect)';
      } else if (result.type === 'EC') {
        description = `Lead telah membeli sebelum ini (Existing Customer) - Order ke-${(result.countOrder || 0) + 1}`;
      }

      toast({
        title: `Jenis Customer: ${result.type}`,
        description,
      });
    } catch (err) {
      console.error('Error checking lead:', err);
      toast({
        title: 'Error',
        description: 'Gagal menyemak lead. Sila cuba lagi.',
        variant: 'destructive',
      });
    } finally {
      setIsCheckingLead(false);
    }
  };

  // Auto-create lead with yesterday's date
  // productName should be the main product name, not bundle name
  const autoCreateLead = async (phoneNumber: string, customerName: string, bundleName: string): Promise<string | null> => {
    const marketerIdStaff = profile?.username || '';

    // Get main product name from bundle
    const selectedBundle = activeBundles.find(b => b.name === bundleName);
    const mainProductName = selectedBundle?.productName || bundleName;

    // Calculate yesterday's date
    const yesterdayDate = getMalaysiaYesterday();

    const { data, error } = await (supabase as any)
      .from('prospects')
      .insert({
        nama_prospek: customerName.toUpperCase(),
        no_telefon: phoneNumber,
        niche: mainProductName, // Use main product name, not bundle name
        jenis_prospek: 'EP', // Auto-determined as EP since lead didn't exist
        tarikh_phone_number: yesterdayDate,
        marketer_id_staff: marketerIdStaff,
        admin_id_staff: '',
        status_closed: '',
        price_closed: 0,
        count_order: 0,
      })
      .select('id')
      .single();

    if (error) {
      console.error('Error auto-creating lead:', error);
      return null;
    }
    return data?.id || null;
  };

  // Get minimum price based on customer type and selected bundle
  // All platforms now use the same price (priceNormal* which maps to price_online_*)
  const getMinimumPrice = (bundleName: string, platform: string, customerType: string): number => {
    const bundle = activeBundles.find(b => b.name === bundleName);
    if (!bundle) return 0;

    // Use the customer type directly (NP/EP/EC)
    const effectiveType = customerType || determinedCustomerType || 'NP';

    // All platforms now use the same price (no platform differentiation)
    if (effectiveType === 'NP') return bundle.priceNormalNp;
    if (effectiveType === 'EP') return bundle.priceNormalEp;
    if (effectiveType === 'EC') return bundle.priceNormalEc;
    return bundle.priceNormalNp; // Default to NP
  };

  // Check if state is Sabah/Sarawak (East Malaysia)
  const isEastMalaysia = (state: string): boolean => {
    const eastStates = ['SABAH', 'SARAWAK', 'LABUAN'];
    return eastStates.includes(state.toUpperCase());
  };

  // Calculate postage cost for COD orders
  // COD orders: add postage (SM or SS) + COD fee
  // CASH orders: no postage added to selling price
  const getPostageCost = (bundleName: string, negeri: string, caraBayaran: string): { postage: number; codFee: number; total: number } => {
    if (caraBayaran !== 'COD') {
      return { postage: 0, codFee: 0, total: 0 };
    }

    const bundle = activeBundles.find(b => b.name === bundleName);
    if (!bundle) return { postage: 0, codFee: 0, total: 0 };

    const isEast = isEastMalaysia(negeri);
    const postage = isEast ? bundle.kosPostageSs : bundle.kosPostageSm;
    const codFee = bundle.postageCod || 0;

    return {
      postage,
      codFee,
      total: postage + codFee
    };
  };

  // Get effective customer type for price calculation (multiply by quantity)
  const minPricePerUnit = getMinimumPrice(formData.produk, formData.jenisPlatform, formData.jenisCustomer);
  const postageCostInfo = getPostageCost(formData.produk, formData.negeri, formData.caraBayaran);
  const currentMinPrice = (minPricePerUnit * (formData.quantity || 1)) + postageCostInfo.total;
  const isPriceBelowMinimum = formData.hargaJualan > 0 && formData.hargaJualan < currentMinPrice;

  // Auto-fill Daerah + Negeri from a 5-digit Malaysian postcode.
  //   1) Instant: Negeri from the local postcode-prefix map (always works, offline).
  //   2) Validate the postcode against Zippopotam. If the EXACT postcode isn't
  //      found, retry with the area postcode (last 2 digits -> 00, e.g.
  //      22250 -> 22200). Whichever resolves fills Daerah (city) + Negeri.
  //   Client can still edit Daerah/Negeri manually afterwards.
  //   (Parcel Daily's own postcode endpoint is unreliable/timing out, so we
  //    validate against Zippopotam instead — same outcome, and PD accepts the
  //    real postcode at order time regardless.)
  const [isLookingUpPoscode, setIsLookingUpPoscode] = useState(false);

  const fetchZippo = async (pc: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`https://api.zippopotam.us/MY/${pc}`, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      const data = await res.json();
      return data?.places?.[0] || null;
    } catch {
      clearTimeout(timer);
      return null;
    }
  };

  const lookupPostcode = async (pc: string) => {
    if (!/^\d{5}$/.test(pc)) return;

    // Instant local fill for Negeri
    const localState = postcodeToNegeri(pc);
    if (localState) setFormData((prev) => ({ ...prev, negeri: prev.negeri || localState }));

    setIsLookingUpPoscode(true);
    try {
      // 1) Try the exact postcode
      let place = await fetchZippo(pc);

      // 2) Fallback: area postcode (last 2 digits -> 00), e.g. 22250 -> 22200
      const areaPc = pc.slice(0, 3) + '00';
      if (!place && areaPc !== pc) {
        place = await fetchZippo(areaPc);
      }

      if (!place) return; // unknown even after fallback — keep local negeri

      const city = String(place['place name'] || '').trim();
      const stateName = String(place['state'] || '').trim();
      const matchedNegeri = NEGERI_OPTIONS.find((n) => n.toUpperCase() === stateName.toUpperCase());

      setFormData((prev) => ({
        ...prev,
        daerah: city ? city.toUpperCase() : prev.daerah,
        negeri: matchedNegeri || prev.negeri || localState || prev.negeri,
      }));
    } catch {
      // silent — local negeri already set, never block the user
    } finally {
      setIsLookingUpPoscode(false);
    }
  };

  const handleChange = (field: string, value: string | number) => {
    setFormData((prev) => {
      // Auto uppercase for text fields (except dropdowns)
      let processedValue = value;
      if (typeof value === 'string' && !['jenisPlatform', 'jenisClosing', 'jenisCustomer', 'caraBayaran', 'jenisBayaran', 'pilihBank', 'produk', 'negeri', 'deliveryMethod'].includes(field)) {
        processedValue = value.toUpperCase();
      }

      const newData = { ...prev, [field]: processedValue };

      // Auto-populate poskod, daerah, negeri from alamat field
      if (field === 'alamat' && typeof processedValue === 'string') {
        const addressText = processedValue;

        // Find 5-digit poskod in the address
        const poskodMatch = addressText.match(/\b(\d{5})\b/);
        if (poskodMatch) {
          newData.poskod = poskodMatch[1];

          // Get text after poskod to extract daerah and negeri
          const poskodIndex = addressText.indexOf(poskodMatch[1]);
          const afterPoskod = addressText.substring(poskodIndex + 5).trim();

          // Split by comma to get daerah (city) and negeri (state)
          // Format expected: "..., 12345 DAERAH, NEGERI" or "..., 12345, DAERAH, NEGERI"
          const parts = afterPoskod.split(',').map(p => p.trim()).filter(p => p.length > 0);

          if (parts.length >= 2) {
            // Last part is negeri, second to last is daerah
            newData.daerah = parts[parts.length - 2];
            const potentialNegeri = parts[parts.length - 1];
            // Check if it matches known negeri options
            const matchedNegeri = NEGERI_OPTIONS.find(n =>
              n.toUpperCase() === potentialNegeri.toUpperCase() ||
              potentialNegeri.toUpperCase().includes(n.toUpperCase())
            );
            if (matchedNegeri) {
              newData.negeri = matchedNegeri;
            }
          } else if (parts.length === 1) {
            // Only one part after poskod - could be daerah
            newData.daerah = parts[0];
          }
        }
      }

      // Auto-populate price when product, platform, customer type, quantity, negeri, or caraBayaran changes (only for new orders)
      // For COD: price = (minPrice * quantity) + postage + COD fee
      // For CASH: price = minPrice * quantity (no postage added)
      if ((field === 'produk' || field === 'jenisPlatform' || field === 'jenisCustomer' || field === 'quantity' || field === 'negeri' || field === 'caraBayaran') && !isEditMode) {
        const bundleName = field === 'produk' ? value as string : prev.produk;
        const platform = field === 'jenisPlatform' ? value as string : prev.jenisPlatform;
        const customerType = field === 'jenisCustomer' ? value as string : prev.jenisCustomer;
        const quantity = field === 'quantity' ? Number(value) : prev.quantity;
        const negeri = field === 'negeri' ? value as string : prev.negeri;
        const caraBayaran = field === 'caraBayaran' ? value as string : prev.caraBayaran;

        if (bundleName && customerType) {
          const minPricePerUnit = getMinimumPrice(bundleName, platform, customerType);
          const postageInfo = getPostageCost(bundleName, negeri, caraBayaran);

          // Auto-populate: price = (minPrice * quantity) + postage (if COD)
          if (field === 'produk' || field === 'jenisCustomer' || field === 'quantity' || field === 'negeri' || field === 'caraBayaran' || prev.hargaJualan === 0) {
            newData.hargaJualan = (minPricePerUnit * (quantity || 1)) + postageInfo.total;
          }
        }
      }

      return newData;
    });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setReceiptFile(file);
      const reader = new FileReader();
      reader.onloadend = () => {
        setReceiptPreview(reader.result as string);
      };
      reader.readAsDataURL(file);
    }
  };

  const handleBuktiChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast({ title: 'Imej sahaja', description: 'Bukti Confirmation mesti fail imej (JPG / PNG / WEBP).', variant: 'destructive' });
      return;
    }
    setBuktiFile(file);
    setBuktiRemoved(false);
    const reader = new FileReader();
    reader.onloadend = () => setBuktiPreview(reader.result as string);
    reader.readAsDataURL(file);
  };
  const clearBukti = () => {
    setBuktiFile(null);
    setBuktiPreview('');
    setBuktiRemoved(true);
  };

  const handleWaybillChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.type !== 'application/pdf') {
        toast({
          title: 'Error',
          description: 'Sila muat naik fail PDF sahaja.',
          variant: 'destructive',
        });
        return;
      }
      setWaybillFile(file);
      setWaybillFileName(file.name);
    }
  };

  const cancelCourierOrder = async (trackingNumber: string) => {
    try {
      const { data: cancelResult, error: cancelError } = await supabase.functions.invoke('parceldaily-cancel', {
        body: {
          purchaseId: editOrder?.id,
          orderId: (editOrder as any)?.pdOrderId || undefined,
          trackingNumber,
          // Re-booking during an edit: release the old Parcel Daily booking but do
          // NOT mark the order Cancelled — the edit sets the final status itself.
          // (Prevents orders being stranded "Cancelled" and vanishing from the list.)
          keepStatus: true,
        }
      });

      if (cancelError) {
        console.error('Parcel Daily cancel error:', cancelError);
        return false;
      } else if (cancelResult?.error) {
        console.error('Parcel Daily cancel API error:', cancelResult.error);
        return false;
      }
      return true;
    } catch (err) {
      console.error('Cancel API call failed:', err);
      return false;
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // A marketer edits only Pending orders (owner 2026-12-04) — Shipped/Success/Return are HQ-only.
    if (isEditMode && profile?.role === 'marketer' && editOrder?.deliveryStatus && editOrder.deliveryStatus !== 'Pending') {
      toast({
        title: 'Tidak boleh edit',
        description: `Order ini sudah ${editOrder.deliveryStatus}. Hanya order Pending boleh diedit — hubungi HQ.`,
        variant: 'destructive',
      });
      return;
    }

    // Validation - phone and jenisCustomer optional for Tiktok/Shopee
    const requiredBase = !formData.namaPelanggan || !formData.poskod || !formData.daerah || !formData.negeri || !formData.alamat || !formData.produk || !formData.jenisClosing || !formData.caraBayaran;
    const requiresPhone = !isTiktokShopee && !formData.noPhone;
    const requiresCustomerType = !isTiktokShopee && !formData.jenisCustomer;

    if (requiredBase || requiresPhone || requiresCustomerType) {
      toast({
        title: 'Error',
        description: 'Sila lengkapkan semua medan yang diperlukan.',
        variant: 'destructive',
      });
      return;
    }

    // Customer name must be more than 3 characters (block junk 1-3 char names).
    if (formData.namaPelanggan.trim().length <= 3) {
      toast({
        title: 'Error',
        description: 'Nama customer mesti lebih daripada 3 aksara.',
        variant: 'destructive',
      });
      return;
    }

    // Validate tracking number for marketplace couriers
    if (isMarketplaceCourier && !formData.trackingNumber) {
      toast({
        title: 'Error',
        description: 'Sila masukkan No. Tracking.',
        variant: 'destructive',
      });
      return;
    }

    // Validate that customer type is selected (NP/EP/EC) - skip for Tiktok/Shopee
    if (!isTiktokShopee && !['NP', 'EP', 'EC'].includes(formData.jenisCustomer) && !isEditMode) {
      toast({
        title: 'Error',
        description: 'Sila pilih Jenis Customer.',
        variant: 'destructive',
      });
      return;
    }

    // Butiran Bayaran (Resit, Jenis Bayaran, Tarikh, Bank) are all OPTIONAL,
    // even for CASH — no validation required here.

    // Validate minimum price - skip for Tiktok/Shopee (no customer type)
    if (!isTiktokShopee) {
      const minPrice = getMinimumPrice(formData.produk, formData.jenisPlatform, formData.jenisCustomer);
      if (formData.hargaJualan < minPrice) {
        toast({
          title: 'Error',
          description: `Harga jualan minimum untuk ${formData.jenisCustomer} (${formData.jenisPlatform || 'produk ini'}) adalah RM${minPrice.toFixed(2)}.`,
          variant: 'destructive',
        });
        return;
      }
    }

    // Validate phone starts with 6 - skip for Tiktok/Shopee
    if (!isTiktokShopee && !formData.noPhone.toString().startsWith('6')) {
      toast({
        title: 'Error',
        description: 'No. Telefon mesti bermula dengan 6.',
        variant: 'destructive',
      });
      return;
    }

    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setIsSubmitting(true);
    // Courier booking paid during this save — cancelled (refund) if the order then fails to save.
    let booked: { orderId: string; tracking: string } | null = null;

    const now = new Date();
    const tarikhTempahan = now.toLocaleString('en-GB', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });

    // Set kurier based on delivery method and cara bayaran (peningorder routes all through Parcel Daily)
    let kurier = '';
    // Respect the tenant's allowed couriers (Courier Settings): if the marketer left
    // the dropdown on a courier that isn't allowed (e.g. default Poslaju while only
    // JNT is allowed), coerce to the first allowed courier — never silently book Poslaju.
    let deliveryMethod = formData.deliveryMethod;
    if (
      allowedCouriers && allowedCouriers.length &&
      deliveryMethod !== 'Self Pickup' && !isMarketplaceCourier &&
      !allowedCouriers.some((c) => deliveryMethod.toLowerCase() === c.toLowerCase())
    ) {
      const opt = DELIVERY_METHOD_OPTIONS.find((o) => allowedCouriers.some((c) => o.toLowerCase() === c.toLowerCase()));
      if (opt) deliveryMethod = opt;
    }
    // Pickup (self collect) — pay like CASH, skip ParcelDaily entirely.
    const isPickup = deliveryMethod === 'Self Pickup' || formData.caraBayaran === 'Pickup';
    // Pospada booking (courier orders only) — hold the order, generate tracking later.
    const isPospada = !!pospadaDate && !isPickup && !isMarketplaceCourier;
    const dmLower = (deliveryMethod || '').toLowerCase();
    const PD_COURIER_MAP: Record<string, { code: 'ninjavan' | 'poslaju' | 'jnt' | 'dhl' | 'spx'; label: string }> = {
      ninjavan: { code: 'ninjavan', label: 'Ninjavan' },
      poslaju: { code: 'poslaju', label: 'Poslaju' },
      jnt: { code: 'jnt', label: 'JNT' },
      'jnt express': { code: 'jnt', label: 'JNT' },
      dhl: { code: 'dhl', label: 'DHL' },
      spx: { code: 'spx', label: 'SPX' },
    };
    const pdMapped = PD_COURIER_MAP[dmLower];
    const isParcelDaily = !!pdMapped;
    const isNinjavan = pdMapped?.code === 'ninjavan';
    const isPoslaju = pdMapped?.code === 'poslaju';

    if (isMarketplaceCourier) {
      kurier = formData.deliveryMethod; // 'Kurier Tiktok' or 'Kurier Shopee'
    } else if (isPickup) {
      kurier = 'PICKUP';
    } else if (pdMapped) {
      kurier = `${pdMapped.label} ${formData.caraBayaran === 'COD' ? 'COD' : 'CASH'}`;
    } else {
      // Unknown delivery method — fallback to Poslaju via Parcel Daily
      kurier = formData.caraBayaran === 'COD' ? 'Poslaju COD' : 'Poslaju CASH';
    }
    
    // Set date_order to today's date (Malaysia timezone)
    const dateOrder = getMalaysiaDate();

    try {
      let orderNumber = isEditMode ? editOrder.noTempahan : generateOrderNumber();
      let idSale = isEditMode ? editOrder.idSale : '';
      let trackingNumber = '';
      let pdOrderId = ''; // ParcelDaily orderId — needed to cancel/refund on delete
      let pdShippingPrice: number | null = null; // real cost from PD quote

      // Generate new sale ID for new orders (all platforms now use NinjaVan)
      if (!isEditMode) {
        idSale = await generateSaleId();
        console.log('Generated Sale ID:', idSale);
      }

      // Handle edit mode
      if (isEditMode) {
        const wasKurierOrder = editOrder.kurier !== 'PICKUP';
        const isNowKurierOrder = !isPickup;
        // An open Pospada booking is only edited: no courier cancel / booking until it is Processed
        // (its tracking and label, if any, stay as they are).
        const editIsBooking = isPospadaBooking(editOrder);
        if (editIsBooking) trackingNumber = editOrder.noTracking || '';

        // If it was a PD courier order, cancel the old shipment first (refunds credit)
        const PD_COURIERS = ['Ninjavan', 'Poslaju', 'JNT', 'DHL', 'SPX'];
        const wasPdOrder = PD_COURIERS.some((c) => editOrder.kurier?.includes(c));
        if (wasKurierOrder && wasPdOrder && editOrder.noTracking && !editIsBooking) {
          console.log('Cancelling old shipment:', editOrder.noTracking);
          const cancelled = await cancelCourierOrder(editOrder.noTracking);
          if (!cancelled) {
            // The old parcel is still live at the courier (e.g. already picked up). Re-booking now would
            // pay a second shipment — stop; nothing has been changed yet.
            throw Object.assign(new Error('Tracking lama tidak dapat dibatalkan di kurier (mungkin parcel sudah diambil), jadi order tidak dikemaskini dan tiada tempahan baru dibuat. Semak status parcel dahulu.'), { friendly: true });
          }
          toast({
            title: 'Info',
            description: 'Shipment lama telah dibatalkan.',
          });
        }

        let editWaybillPdfUrl = ''; // For Poslaju PDF link in edit mode

        // Bundles set to "Tanpa tracking ParcelDaily" (e.g. MOMMYHANA) are saved without tracking.
        const editSkipsCourier = !!activeBundles.find(b => b.name === formData.produk)?.skipCourier;
        if (isNowKurierOrder && !editSkipsCourier && !editIsBooking) {
          // Generate new sale ID for edit mode
          idSale = await generateSaleId();
          console.log('Generated new Sale ID for edit:', idSale);

          // Get selected bundle for SKU
          const editSelectedBundle = activeBundles.find(b => b.name === formData.produk);

          const orderBody = {
            orderId: orderNumber,
            idSale: idSale,
            customerName: formData.namaPelanggan,
            phone: formData.noPhone,
            address: formData.alamat,
            postcode: formData.poskod,
            city: formData.daerah,
            state: formData.negeri,
            price: formData.hargaJualan,
            caraBayaran: formData.caraBayaran,
            produk: formData.produk,
            productSku: editSelectedBundle?.sku || formData.produk,
            quantity: 1,
            weight: editSelectedBundle?.weight || 0.5,
            marketerIdStaff: profile?.username || '',
          };

          try {
            // Route via Parcel Daily (unified middleware for ninjavan / poslaju / jnt / dhl)
            const kurierName = pdMapped?.label || 'Kurier';
            const { data: kurierResult, error: kurierError } = await supabase.functions.invoke('parceldaily-order', {
              body: {
                ...orderBody,
                courier: pdMapped?.code || 'poslaju',
                paymentMethod: formData.caraBayaran,
                customerName: formData.namaPelanggan,
                productName: formData.produk,
              }
            });

            if (kurierError) {
              console.error(`Parcel Daily (${kurierName}) API error:`, kurierError);
              toast({
                title: 'Amaran',
                description: `Order dikemaskini tetapi gagal hantar ke ${kurierName}.`,
                variant: 'destructive',
              });
            } else if (kurierResult?.error) {
              console.error(`Parcel Daily (${kurierName}) error:`, kurierResult.error);
              toast({
                title: 'Amaran',
                description: kurierResult.error,
                variant: 'destructive',
              });
            } else if (kurierResult?.orderId) {
              // Checkout returns the real tracking number (connote) synchronously;
              // fall back to orderId placeholder only if it wasn't in the response.
              trackingNumber = kurierResult.trackingNumber || kurierResult.orderId;
              pdOrderId = kurierResult.orderId || ''; // stamp for cancel/refund
              booked = { orderId: pdOrderId, tracking: trackingNumber };
              if (kurierResult?.pdfLink) editWaybillPdfUrl = kurierResult.pdfLink;
              if (kurierResult?.shippingPrice != null) pdShippingPrice = Number(kurierResult.shippingPrice);
              toast({
                title: `${kurierName} Berjaya`,
                description: kurierResult.trackingNumber
                  ? `No. Tracking: ${kurierResult.trackingNumber}`
                  : `Order ID: ${kurierResult.orderId}. Tracking akan tiba melalui webhook.`,
              });
            }
          } catch (kurierErr) {
            console.error('Kurier call failed:', kurierErr);
          }
        }

        // Helper function to delete from Vercel Blob
        const deleteFromBlob = async (url: string) => {
          try {
            const response = await fetch('/api/delete-blob', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ url }),
            });
            if (!response.ok) {
              console.error('Failed to delete from Blob:', url);
            }
          } catch (err) {
            console.error('Blob delete error:', err);
          }
        };

        // Helper function to upload to Vercel Blob (client-side)
        const uploadToVercelBlob = async (file: File, folder: string): Promise<string> => {
          const token = import.meta.env.VITE_BLOB_READ_WRITE_TOKEN;
          if (!token) {
            throw new Error('Blob storage token not configured');
          }
          const timestamp = Date.now();
          const cleanFileName = file.name.replace(/[^a-zA-Z0-9.-]/g, '-');
          const filename = `${folder}/${timestamp}-${cleanFileName}`;
          const blob = await put(filename, file, { access: 'public', token });
          return blob.url;
        };

        // Handle receipt (link or uploaded image/PDF) for edit mode
        let newReceiptUrl = editOrder.receiptImageUrl || '';
        if (showPaymentDetails && receiptMethod === 'link') {
          if (receiptLink.trim()) newReceiptUrl = receiptLink.trim();
        } else if (receiptFile && showPaymentDetails) {
          // Delete old receipt if it was an uploaded blob
          if (editOrder.receiptImageUrl) {
            await deleteFromBlob(editOrder.receiptImageUrl);
          }
          try {
            newReceiptUrl = await uploadToVercelBlob(receiptFile, 'receipts');
          } catch (uploadError) {
            console.error('Receipt upload error:', uploadError);
            toast({
              title: 'Amaran',
              description: 'Gagal memuat naik resit baru.',
              variant: 'destructive',
            });
          }
        }

        // Bukti Confirmation (optional image): replace, remove or keep the saved one.
        let newConfirmationUrl = buktiRemoved ? '' : (editOrder.confirmationUrl || '');
        if (buktiFile) {
          try {
            newConfirmationUrl = await uploadToVercelBlob(buktiFile, 'confirmations');
            if (editOrder.confirmationUrl) await deleteFromBlob(editOrder.confirmationUrl);
          } catch (uploadError) {
            console.error('Bukti upload error:', uploadError);
            newConfirmationUrl = editOrder.confirmationUrl || '';
            toast({ title: 'Amaran', description: 'Gagal memuat naik Bukti Confirmation. Order tetap disimpan.', variant: 'destructive' });
          }
        } else if (buktiRemoved && editOrder.confirmationUrl) {
          await deleteFromBlob(editOrder.confirmationUrl);
        }

        // Waybill URL - use Poslaju PDF link if available
        let newWaybillUrl = editWaybillPdfUrl || (editIsBooking ? editOrder.waybillUrl || '' : '');

        // Use quantity from form (always 1 for edit mode)
        const editQuantity = formData.quantity || 1;

        // Get selected bundle ID for product update
        const selectedEditBundle = activeBundles.find(b => b.name === formData.produk);
        const editBundleId = selectedEditBundle?.id || null;

        // Determine final customer type to save for edit mode
        const editFinalCustomerType = formData.jenisCustomer === 'Prospect' ? determinedCustomerType : formData.jenisCustomer;

        // Every order goes through Pending → Logistic Order (incl. "Tanpa tracking" bundles, no
        // auto-Shipped). A "Tanpa tracking" order logistic already shipped keeps its status when
        // edited, so editing it doesn't throw it back into the Order queue.
        const editStatus = editSkipsCourier && editOrder.deliveryStatus && editOrder.deliveryStatus !== 'Pending'
          ? editOrder.deliveryStatus
          : 'Pending';

        // Update existing order in database - using new schema field names
        // IMPORTANT: Include delivery_status: 'Pending' because cancelling old NinjaVan tracking
        // triggers a webhook that sets status to 'Return'. We need to reset it back to Pending.
        const { error: updateError } = await supabase
          .from('customer_purchases')
          .update({
            name_customer: formData.namaPelanggan, // NEW: name_customer
            phone_customer: formData.noPhone, // NEW: phone_customer
            address_customer: formData.alamat, // NEW: address_customer
            postcode_customer: formData.poskod, // NEW: postcode_customer
            city_customer: formData.daerah, // NEW: city_customer
            state_customer: formData.negeri, // NEW: state_customer
            unit: editQuantity, // Always 1 for edit mode
            total_sale: formData.hargaJualan, // NEW: total_sale
            kurier,
            tracking_number: trackingNumber,
            delivery_status: editStatus, // Pending after edit (webhook may set Return on cancel)
            // seo follows the payment like at key-in (CASH/Pickup collected; COD not until delivered)
            ...(editSeo(formData.caraBayaran, editStatus) !== undefined && { seo: editSeo(formData.caraBayaran, editStatus) }),
            jenis_platform: formData.jenisPlatform,
            jenis_customer: editFinalCustomerType,
            jenis_closing: formData.jenisClosing,
            type_payment: formData.caraBayaran, // NEW: type_payment
            nota_staff: formData.nota,
            date_payment: showPaymentDetails && tarikhBayaran ? format(tarikhBayaran, 'yyyy-MM-dd') : null, // NEW: date_payment
            bank_payment: showPaymentDetails ? formData.pilihBank : null, // NEW: bank_payment
            jenis_bayaran: showPaymentDetails ? formData.jenisBayaran || null : null, // Jenis Bayaran (Online Transfer / CDM / …)
            receipt_payment_url: newReceiptUrl || null, // NEW: receipt_payment_url
            confirmation_url: newConfirmationUrl || null, // optional Bukti Confirmation image
            receipt_payment_type: !newReceiptUrl
              ? null
              : (newReceiptUrl === editOrder.receiptImageUrl
                  ? (editOrder.receiptType || (receiptMethod === 'link' ? 'link' : 'image'))
                  : (receiptMethod === 'link' ? 'link' : 'image')),
            commission_amount: selectedEditBundle?.commission || 0, // re-snapshot on edit (bundle may change)
            waybill_url: newWaybillUrl || null,
            bundle_id: editBundleId, // Save selected product/bundle
            // Real shipping cost from the fresh PD quote (only when a new shipment was created)
            ...(pdShippingPrice != null && { cost_postage: pdShippingPrice }),
            // Booking reference follows the tracking: a re-book saves the NEW reference; a cancelled
            // booking with no re-book clears it. Keeping the old one let the old (cancelled) parcel's
            // courier events land on this order, and a later edit/delete cancelled the wrong booking.
            ...(pdOrderId
              ? { pd_order_id: pdOrderId }
              : (wasKurierOrder && wasPdOrder && editOrder.noTracking && !editIsBooking ? { pd_order_id: null } : {})),
            updated_at: new Date().toISOString(),
          })
          .eq('id', editOrder.id);

        if (updateError) {
          throw updateError;
        }

        await refreshData();

        toast({
          title: 'Order Dikemaskini',
          description: 'Tempahan pelanggan telah berjaya dikemaskini.',
        });
      } else {
        // New order flow
        // Get selected bundle for SKU (needed for kurier API)
        const selectedBundle = activeBundles.find(b => b.name === formData.produk);

        // For marketplace couriers: use tracking from form input, skip API
        if (isMarketplaceCourier) {
          trackingNumber = formData.trackingNumber;
        }

        // Call kurier API (Ninjavan or Poslaju) - skip for Self Pickup, marketplace
        // couriers, Pospada bookings (tracking is generated later by logistic) and
        // bundles set to "Tanpa tracking ParcelDaily" (e.g. MOMMYHANA — no tracking at all).
        const shouldCallKurier = !isPickup && !isMarketplaceCourier && !isPospada && !selectedBundle?.skipCourier;
        // Owner rule (2026-10-22): every courier order starts Pending and goes through Logistic →
        // Order, including "Tanpa tracking" bundles (e.g. MOMMYHANA) — logistic marks them Shipped.
        // Only marketplace couriers (Tiktok / Shopee) are Shipped at key-in.
        const keyinShipped = isMarketplaceCourier;
        const isCashLike = formData.caraBayaran === 'CASH' || formData.caraBayaran === 'Pickup';
        const keyinSeo = isCashLike ? 'Successful Delivery' : '';
        let waybillPdfUrl = ''; // For Poslaju PDF link

        if (shouldCallKurier) {
          const orderBody = {
            orderId: orderNumber,
            idSale: idSale,
            customerName: formData.namaPelanggan,
            phone: formData.noPhone,
            address: formData.alamat,
            postcode: formData.poskod,
            city: formData.daerah,
            state: formData.negeri,
            price: formData.hargaJualan,
            caraBayaran: formData.caraBayaran,
            produk: formData.produk,
            productSku: selectedBundle?.sku || formData.produk,
            quantity: 1,
            weight: selectedBundle?.weight || 0.5,
            marketerIdStaff: profile?.username || '',
          };

          try {
            const kurierName = pdMapped?.label || 'Kurier';
            const { data: kurierResult, error: kurierError } = await supabase.functions.invoke('parceldaily-order', {
              body: {
                ...orderBody,
                courier: pdMapped?.code || 'poslaju',
                paymentMethod: formData.caraBayaran,
                customerName: formData.namaPelanggan,
                productName: formData.produk,
              }
            });

            if (kurierError) {
              console.error(`Parcel Daily (${kurierName}) API error:`, kurierError);
              toast({
                title: 'Amaran',
                description: `Order disimpan tetapi gagal hantar ke ${kurierName}. Sila hubungi logistik.`,
                variant: 'destructive',
              });
            } else if (kurierResult?.error) {
              console.error(`Parcel Daily (${kurierName}) error:`, kurierResult.error);
              toast({
                title: 'Amaran',
                description: kurierResult.error,
                variant: 'destructive',
              });
            } else if (kurierResult?.orderId) {
              // Checkout returns the real tracking number (connote) synchronously;
              // fall back to orderId placeholder only if it wasn't in the response.
              trackingNumber = kurierResult.trackingNumber || kurierResult.orderId;
              pdOrderId = kurierResult.orderId || ''; // stamp for cancel/refund
              booked = { orderId: pdOrderId, tracking: trackingNumber };
              if (kurierResult?.pdfLink) waybillPdfUrl = kurierResult.pdfLink;
              // Real shipping cost from PD quote — overrides bundle estimate below
              if (kurierResult?.shippingPrice != null) pdShippingPrice = Number(kurierResult.shippingPrice);
              toast({
                title: `${kurierName} Berjaya`,
                description: kurierResult.trackingNumber
                  ? `No. Tracking: ${kurierResult.trackingNumber}`
                  : `Order ID: ${kurierResult.orderId}. Tracking akan tiba melalui webhook.`,
              });
            }
          } catch (kurierErr) {
            console.error('Kurier call failed:', kurierErr);
            // Continue to save order even if kurier fails
          }
        }

        // Helper function to upload to Vercel Blob (client-side)
        const uploadToVercelBlob = async (file: File, folder: string): Promise<string> => {
          const token = import.meta.env.VITE_BLOB_READ_WRITE_TOKEN;
          if (!token) {
            throw new Error('Blob storage token not configured');
          }

          // Create clean filename
          const timestamp = Date.now();
          const cleanFileName = file.name.replace(/[^a-zA-Z0-9.-]/g, '-');
          const filename = `${folder}/${timestamp}-${cleanFileName}`;

          const blob = await put(filename, file, {
            access: 'public',
            token,
          });

          return blob.url;
        };

        // Receipt: either a pasted link or an uploaded image/PDF.
        let receiptUrl = '';
        if (showPaymentDetails && receiptMethod === 'link') {
          receiptUrl = receiptLink.trim();
        } else if (receiptFile && showPaymentDetails) {
          try {
            receiptUrl = await uploadToVercelBlob(receiptFile, 'receipts');
          } catch (uploadError) {
            console.error('Receipt upload error:', uploadError);
            toast({
              title: 'Amaran',
              description: 'Gagal memuat naik resit. Order tetap disimpan.',
              variant: 'destructive',
            });
          }
        }

        // Bukti Confirmation (optional image). A failed upload never blocks the order.
        let confirmationUrl = '';
        if (buktiFile) {
          try {
            confirmationUrl = await uploadToVercelBlob(buktiFile, 'confirmations');
          } catch (uploadError) {
            console.error('Bukti upload error:', uploadError);
            toast({ title: 'Amaran', description: 'Gagal memuat naik Bukti Confirmation. Order tetap disimpan.', variant: 'destructive' });
          }
        }

        // Proof type for the Order Cash report: uploaded image/PDF vs pasted link.
        const receiptType = !receiptUrl ? null : (receiptMethod === 'link' ? 'link' : 'image');

        // Waybill URL - use Poslaju PDF link if available
        let waybillUrl = waybillPdfUrl || '';

        // Get units from selected bundle (selectedBundle already defined above)
        const bundleUnits = selectedBundle?.units || 1;

        // Calculate costs from bundle
        const costBaseproduct = selectedBundle?.baseCost || 0;
        const costHq = selectedBundle?.hqCost || 0;
        // Snapshot the bundle commission (flat per order) at key-in.
        const commissionAmount = selectedBundle?.commission || 0;
        // Postage is the REAL price Parcel Daily charged (from the quote), stored per order.
        // Non-courier orders (Self Pickup) have no PD price → 0.
        const costPostage = pdShippingPrice ?? 0;

        // Customer type is already NP/EP/EC from the Check button
        const finalCustomerType = formData.jenisCustomer;

        // For admin lead orders, insert directly using new schema field names
        if (isAdminLeadOrder && adminLeadData) {
          const { error: insertError } = await (supabase as any)
            .from('customer_purchases')
            .insert({
              id_sale: idSale,
              marketer_id_staff: profile?.username || '',
              name_customer: formData.namaPelanggan, // NEW: name_customer
              phone_customer: formData.noPhone, // NEW: phone_customer
              address_customer: formData.alamat, // NEW: address_customer
              postcode_customer: formData.poskod, // NEW: postcode_customer
              city_customer: formData.daerah, // NEW: city_customer
              state_customer: formData.negeri, // NEW: state_customer
              unit: bundleUnits, // NEW: unit
              total_sale: formData.hargaJualan, // NEW: total_sale
              cost_postage: costPostage, // Calculated from bundle
              cost_baseproduct: costBaseproduct, // From bundle base_cost
              cost_hq: costHq, // From bundle hq_cost
              kurier,
              tracking_number: trackingNumber,
              delivery_status: keyinShipped ? 'Shipped' : 'Pending',
              date_order: dateOrder,
              date_processed: keyinShipped ? dateOrder : null,
              jenis_platform: formData.jenisPlatform,
              jenis_customer: finalCustomerType,
              jenis_closing: formData.jenisClosing,
              type_payment: formData.caraBayaran, // NEW: type_payment
              nota_staff: formData.nota,
              date_payment: showPaymentDetails && tarikhBayaran ? format(tarikhBayaran, 'yyyy-MM-dd') : null, // NEW: date_payment
              bank_payment: showPaymentDetails ? formData.pilihBank : null, // NEW: bank_payment
              jenis_bayaran: showPaymentDetails ? formData.jenisBayaran || null : null, // Jenis Bayaran (Online Transfer / CDM / …)
              receipt_payment_url: receiptUrl || null, // NEW: receipt_payment_url
              confirmation_url: confirmationUrl || null, // optional Bukti Confirmation image
              receipt_payment_type: receiptType, // 'image' | 'link' | null
              commission_amount: commissionAmount, // snapshot bundle commission
              pd_order_id: pdOrderId || null, // ParcelDaily orderId for cancel/refund
              waybill_url: waybillUrl || null,
              bundle_id: selectedBundle?.id || null, // NEW: bundle_id
              seo: keyinSeo || null, // CASH + Pickup auto-collected
            });

          if (insertError) throw insertError;
        } else {
          // Regular marketer order
          await addOrder({
            noTempahan: orderNumber,
            idSale: idSale,
            marketerIdStaff: profile?.username || '',
            marketerName: formData.namaPelanggan,
            noPhone: formData.noPhone,
            alamat: formData.alamat,
            poskod: formData.poskod,
            bandar: formData.daerah,
            negeri: formData.negeri,
            sku: formData.produk,
            produk: formData.produk,
            kuantiti: bundleUnits,
            hargaJualanProduk: formData.hargaJualan,
            hargaJualanSebenar: formData.hargaJualan,
            kosPos: costPostage,
            kosProduk: costBaseproduct,
            kosHq: costHq,
            profit: formData.hargaJualan - costPostage - costBaseproduct,
            hargaJualanAgen: 0,
            tarikhTempahan,
            kurier,
            noTracking: trackingNumber,
            statusParcel: keyinShipped ? 'Shipped' : 'Pending',
            deliveryStatus: keyinShipped ? 'Shipped' : 'Pending',
            dateOrder,
            dateProcessed: keyinShipped ? dateOrder : '',
            jenisPlatform: formData.jenisPlatform,
            jenisCustomer: finalCustomerType,
            jenisClosing: formData.jenisClosing,
            caraBayaran: formData.caraBayaran,
            notaStaff: formData.nota,
            beratParcel: 0,
            tarikhBayaran: showPaymentDetails && tarikhBayaran ? format(tarikhBayaran, 'yyyy-MM-dd') : '',
            jenisBayaran: showPaymentDetails ? formData.jenisBayaran : '',
            bank: showPaymentDetails ? formData.pilihBank : '',
            receiptImageUrl: receiptUrl,
            confirmationUrl,
            receiptType: receiptType,
            commission: commissionAmount,
            pdOrderId: pdOrderId,
            waybillUrl: waybillUrl,
            seo: keyinSeo, // CASH + Pickup auto-collected
            bundleId: selectedBundle?.id || '',
            pospadaDate: isPospada ? pospadaDate : null, // booking held for logistic to process on this date
          });
        }

        // "Order Keyed In" WhatsApp is sent by the database trigger on insert
        // (queue_keyin_notify → order-notify) for every order source.

        // Handle lead update/creation and count_order increment - skip if no phone (Tiktok/Shopee)
        if (formData.noPhone) try {
          if (isAdminLeadOrder && adminLeadData?.prospectId) {
            // Admin lead order - update the prospect directly
            // First get current count_order
            const { data: currentProspect } = await (supabase as any)
              .from('prospects')
              .select('count_order')
              .eq('id', adminLeadData.prospectId)
              .single();

            const currentCountOrder = currentProspect?.count_order || 0;

            await (supabase as any)
              .from('prospects')
              .update({
                jenis_prospek: finalCustomerType,
                status_closed: 'closed',
                price_closed: formData.hargaJualan,
                count_order: currentCountOrder + 1,
                updated_at: new Date().toISOString(),
              })
              .eq('id', adminLeadData.prospectId);
          } else if (leadInfo?.isNewLead) {
            // Create new lead with yesterday's date (for EP cases where lead doesn't exist)
            const newLeadId = await autoCreateLead(formData.noPhone, formData.namaPelanggan, formData.produk);

            if (newLeadId) {
              // Update the newly created lead - set type, mark as closed, and set count_order to 1
              await (supabase as any)
                .from('prospects')
                .update({
                  jenis_prospek: finalCustomerType, // EP
                  status_closed: 'closed',
                  price_closed: formData.hargaJualan,
                  count_order: 1,
                  updated_at: new Date().toISOString(),
                })
                .eq('id', newLeadId);
            }
          } else if (leadInfo?.id) {
            // Existing lead - update type, mark as closed, and increment count_order
            const currentCountOrder = leadInfo.countOrder || 0;

            await (supabase as any)
              .from('prospects')
              .update({
                jenis_prospek: finalCustomerType, // NP, EP, or EC
                status_closed: 'closed',
                price_closed: formData.hargaJualan,
                count_order: currentCountOrder + 1,
                updated_at: new Date().toISOString(),
              })
              .eq('id', leadInfo.id);
          }
        } catch (err) {
          console.error('Error updating/creating prospect:', err);
        }

        toast({
          title: 'Order Berjaya',
          description: 'Tempahan pelanggan telah berjaya disimpan.',
        });

        // Refresh data for admin orders
        if (isAdminLeadOrder) {
          await refreshData();
        }
      }

      // After EDIT, go back. After CREATE, STAY on the form and reset for the
      // next order so the user can key in another immediately (no page jump).
      if (isEditMode) {
        navigate(isAdminLeadOrder ? '/dashboard/admin/leads' : historyPath);
      } else {
        // Reset per-order fields; keep platform/closing/customer type + payment
        // method + courier so repeat entry is fast.
        setFormData(prev => ({
          ...prev,
          namaPelanggan: '', noPhone: '', poskod: '', daerah: '', negeri: '', alamat: '',
          produk: '', quantity: 1, hargaJualan: 0, jenisBayaran: '', pilihBank: '', nota: '', trackingNumber: '',
        }));
        setReceiptFile(null);
        setReceiptPreview('');
        setBuktiFile(null);
        setBuktiPreview('');
        setBuktiRemoved(false);
        setReceiptLink('');
        setReceiptMethod('manual');
        setTarikhBayaran(undefined);
        if (isAdminLeadOrder) refreshData();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        // Non-blocking success toast — form is already ready for the next order.
        Swal.fire({
          icon: 'success',
          title: 'Order Berjaya!',
          text: 'Tempahan disimpan. Anda boleh key-in order seterusnya.',
          timer: 1600,
          timerProgressBar: true,
          showConfirmButton: false,
        });
      }
    } catch (error) {
      console.error('Error creating/updating order:', error);
      // The courier booking was paid but the order did not save → release it (refund) now, or it is a
      // paid duplicate the moment the user tries again. The server keeps it if an order holds it after all.
      let refunded = false;
      if (booked?.orderId) {
        try {
          const { data: c, error: cErr } = await supabase.functions.invoke('parceldaily-cancel', {
            body: { orderId: booked.orderId, trackingNumber: booked.tracking || undefined, keepStatus: true, onlyIfUnsaved: true },
          });
          refunded = !cErr && c?.success === true;
        } catch (cancelErr) {
          console.error('Release booking after failed save:', cancelErr);
        }
      }
      toast({
        title: 'Error',
        description: (error as any)?.friendly
          ? String((error as Error).message)
          : `Gagal menyimpan tempahan.${refunded ? ' Tempahan kurier tadi telah dibatalkan (refund).' : ''} Sila cuba lagi.`,
        variant: 'destructive',
      });
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const pospadaEnabled = usePospadaEnabled();
  // Tenant may hide the self-collect "Pickup" option (Courier Settings) so only
  // CASH / COD show when keying in an order.
  const hidePickup = useHidePickup();
  const caraBayaranOptions = hidePickup
    ? CARA_BAYARAN_OPTIONS.filter((o) => o !== 'Pickup')
    : CARA_BAYARAN_OPTIONS;
  const isTiktokShopee = formData.jenisPlatform === 'Tiktok';
  const isMarketplaceCourier = formData.deliveryMethod === 'Kurier Tiktok';
  const isPickupUI = formData.deliveryMethod === 'Self Pickup' || formData.caraBayaran === 'Pickup';
  const showPaymentDetails = (formData.caraBayaran === 'CASH' || isPickupUI) && !isMarketplaceCourier;

  // "Masih diperlukan" hint above Submit — mirrors the checks in handleSubmit (display only).
  const missingItems = [
    { label: 'Nama Pelanggan (> 3 aksara)', done: formData.namaPelanggan.trim().length > 3 },
    ...(!isTiktokShopee ? [{ label: 'No. Telefon (mula 6)', done: !!formData.noPhone && formData.noPhone.toString().startsWith('6') }] : []),
    { label: 'Jenis Closing', done: !!formData.jenisClosing },
    ...(!isTiktokShopee ? [{ label: 'Jenis Customer', done: !!formData.jenisCustomer && (isEditMode || ['NP', 'EP', 'EC'].includes(formData.jenisCustomer)) }] : []),
    { label: 'Poskod', done: !!formData.poskod },
    { label: 'Daerah', done: !!formData.daerah },
    { label: 'Negeri', done: !!formData.negeri },
    { label: 'Alamat', done: !!formData.alamat },
    { label: 'Produk', done: !!formData.produk },
    ...(!isTiktokShopee ? [{ label: 'Harga ≥ minimum', done: formData.hargaJualan >= minPricePerUnit }] : []),
    { label: 'Cara Bayaran', done: !!formData.caraBayaran },
    ...(isMarketplaceCourier ? [{ label: 'No. Tracking', done: !!formData.trackingNumber }] : []),
  ];

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-start gap-2">
        <Button
          variant="ghost"
          size="icon"
          className="-ml-2 shrink-0"
          onClick={() => navigate(isAdminLeadOrder ? '/dashboard/admin/leads' : historyPath)}
          aria-label="Kembali"
        >
          <ArrowLeft className="w-5 h-5" />
        </Button>
        <PageHeader
          className="min-w-0 flex-1"
          title={isEditMode ? 'Edit Tempahan' : 'Tempahan Baru'}
          description={isEditMode ? 'Kemaskini butiran tempahan' : 'Isi butiran untuk membuat tempahan baru'}
          icon={ClipboardList}
          tone="brand"
          actions={!isEditMode ? <BulkOrderImport onImported={refreshData} /> : undefined}
        />
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="flex flex-col gap-6 xl:flex-row">
        {/* Customer */}
        <FormSection icon={User} tone="purple" title="Maklumat Pelanggan" className="xl:flex-1">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {/* Nama Pelanggan */}
            <div>
              <FormLabel required>Nama Pelanggan</FormLabel>
              <Input
                placeholder="Masukkan nama pelanggan"
                value={formData.namaPelanggan}
                onChange={(e) => handleChange('namaPelanggan', e.target.value)}
                className="bg-background"
              />
            </div>

            {/* No. Telefon */}
            <div>
              <FormLabel required={!isTiktokShopee}>No. Telefon (digit start with 6)</FormLabel>
              <Input
                type="number"
                placeholder="60123456789"
                value={formData.noPhone}
                onChange={(e) => handleChange('noPhone', e.target.value)}
                className="bg-background"
              />
            </div>

            {/* Jenis Platform */}
            <div>
              <FormLabel required>Jenis Platform</FormLabel>
              <Select
                value={formData.jenisPlatform}
                onValueChange={(value) => handleChange('jenisPlatform', value)}
                disabled={isEditMode && profile?.role === 'marketer'}
              >
                <SelectTrigger className={cn("bg-background", isEditMode && profile?.role === 'marketer' && "opacity-60 cursor-not-allowed")}>
                  <SelectValue placeholder="Pilih Platform" />
                </SelectTrigger>
                <SelectContent>
                  {PLATFORM_OPTIONS.map((opt) => (
                    <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Jenis Closing */}
            <div>
              <FormLabel required>Jenis Closing</FormLabel>
              <Select
                value={formData.jenisClosing}
                onValueChange={(value) => handleChange('jenisClosing', value)}
                disabled={isEditMode && profile?.role === 'marketer'}
              >
                <SelectTrigger className={cn("bg-background", isEditMode && profile?.role === 'marketer' && "opacity-60 cursor-not-allowed")}>
                  <SelectValue placeholder="Pilih Jenis Closing" />
                </SelectTrigger>
                <SelectContent>
                  {(formData.jenisPlatform === 'Tiktok'
                    ? JENIS_CLOSING_MARKETPLACE_OPTIONS
                    : JENIS_CLOSING_OPTIONS
                  ).map((opt) => (
                    <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Jenis Customer */}
            <div>
              <FormLabel required={!isTiktokShopee}>Jenis Customer</FormLabel>
              <Select
                value={formData.jenisCustomer}
                onValueChange={(value) => handleChange('jenisCustomer', value)}
              >
                <SelectTrigger className={cn(
                  formData.jenisCustomer === 'NP' && "text-green-600 font-medium",
                  formData.jenisCustomer === 'EP' && "text-purple-600 font-medium",
                  formData.jenisCustomer === 'EC' && "text-amber-600 font-medium"
                )}>
                  <SelectValue placeholder="Pilih Jenis Customer" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NP" className="text-green-600">New Prospect (NP)</SelectItem>
                  <SelectItem value="EP" className="text-purple-600">Existing Prospect (EP)</SelectItem>
                  <SelectItem value="EC" className="text-amber-600">Existing Customer (EC)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </FormSection>

        {/* Address */}
        <FormSection icon={MapPin} tone="blue" title="Alamat Penghantaran" className="xl:flex-1">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {/* Poskod */}
            <div>
              <FormLabel required>Poskod</FormLabel>
              <div className="relative">
                <Input
                  type="number"
                  placeholder="Masukkan poskod"
                  value={formData.poskod}
                  onChange={(e) => {
                    const v = e.target.value;
                    handleChange('poskod', v);
                    lookupPostcode(v);
                  }}
                  className="bg-background"
                />
                {isLookingUpPoscode && (
                  <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-muted-foreground" />
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-1">Daerah &amp; Negeri diisi automatik dari poskod</p>
            </div>

            {/* Daerah */}
            <div>
              <FormLabel required>Daerah</FormLabel>
              <Input
                placeholder="Masukkan daerah"
                value={formData.daerah}
                onChange={(e) => handleChange('daerah', e.target.value)}
                className="bg-background"
              />
            </div>

            {/* Negeri */}
            <div className="sm:col-span-2">
              <FormLabel required>Negeri</FormLabel>
              <Select
                value={formData.negeri}
                onValueChange={(value) => handleChange('negeri', value)}
              >
                <SelectTrigger className="bg-background">
                  <SelectValue placeholder="Pilih Negeri" />
                </SelectTrigger>
                <SelectContent>
                  {NEGERI_OPTIONS.map((state) => (
                    <SelectItem key={state} value={state}>{state}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Alamat */}
            <div className="sm:col-span-2">
              <FormLabel required>Alamat</FormLabel>
              <Textarea
                placeholder="Masukkan alamat penuh"
                value={formData.alamat}
                onChange={(e) => handleChange('alamat', e.target.value)}
                className="bg-background resize-none"
                rows={3}
              />
            </div>
          </div>
        </FormSection>
        </div>

        <div className="flex flex-col gap-6 xl:flex-row">
        {/* Product & price */}
        <FormSection icon={Package} tone="indigo" title="Produk & Harga" className="xl:flex-1">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {/* Produk */}
            <div>
              <FormLabel required>Produk</FormLabel>
              <Select
                value={formData.produk}
                onValueChange={(value) => handleChange('produk', value)}
                disabled={bundlesLoading}
              >
                <SelectTrigger className="bg-background">
                  <SelectValue placeholder={bundlesLoading ? "Loading..." : "Pilih Produk"} />
                </SelectTrigger>
                <SelectContent>
                  {bundlesLoading ? (
                    <SelectItem value="loading" disabled>Loading bundles...</SelectItem>
                  ) : activeBundles.length === 0 ? (
                    <SelectItem value="empty" disabled>No active bundles available</SelectItem>
                  ) : (
                    activeBundles.map((bundle) => (
                      <SelectItem key={bundle.id} value={bundle.name}>
                        {bundle.name}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
              {activeBundles.find((b) => b.name === formData.produk)?.skipCourier && (
                <p className="mt-1.5 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                  Bundle ini tanpa tracking kurier — order disimpan tanpa no. tracking.
                </p>
              )}
            </div>

            {/* Harga Jualan */}
            <div>
              <FormLabel required>Harga Jualan (RM)</FormLabel>
              <Input
                type="number"
                step="0.01"
                placeholder="0.00"
                value={formData.hargaJualan || ''}
                onChange={(e) => handleChange('hargaJualan', parseFloat(e.target.value) || 0)}
                className={cn("bg-background", isPriceBelowMinimum && "border-red-500 focus-visible:ring-red-500")}
              />
              {currentMinPrice > 0 && (
                <p className={cn("text-xs mt-1", isPriceBelowMinimum ? "text-red-500" : "text-muted-foreground")}>
                  Harga minimum: RM{currentMinPrice.toFixed(2)}
                  {isPriceBelowMinimum && " - Harga terlalu rendah!"}
                </p>
              )}
              {/* Show postage breakdown for COD orders */}
              {formData.caraBayaran === 'COD' && postageCostInfo.total > 0 && (
                <div className="text-xs mt-2 p-2.5 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
                  <p className="font-medium text-amber-700 dark:text-amber-400">Kos Postage (COD):</p>
                  <p className="text-amber-600 dark:text-amber-500">
                    Postage {isEastMalaysia(formData.negeri) ? 'SS' : 'SM'}: RM{postageCostInfo.postage.toFixed(2)}
                  </p>
                  <p className="text-amber-600 dark:text-amber-500">
                    COD Fee: RM{postageCostInfo.codFee.toFixed(2)}
                  </p>
                  <p className="font-medium text-amber-700 dark:text-amber-400 border-t border-amber-200 dark:border-amber-700 pt-1 mt-1">
                    Total Postage: RM{postageCostInfo.total.toFixed(2)}
                  </p>
                </div>
              )}
            </div>
          </div>
        </FormSection>

        {/* Payment method & courier */}
        <FormSection icon={Truck} tone="orange" title="Bayaran & Penghantaran" className="xl:flex-1">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {/* Cara Bayaran */}
            <div>
              <FormLabel required>Cara Bayaran</FormLabel>
              <Select
                value={formData.caraBayaran}
                onValueChange={(value) => handleChange('caraBayaran', value)}
              >
                <SelectTrigger className="bg-background">
                  <SelectValue placeholder="Pilih Cara Bayaran" />
                </SelectTrigger>
                <SelectContent>
                  {caraBayaranOptions.map((opt) => (
                    <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Delivery Method — hidden for Pickup (self collect, no courier) */}
            {formData.caraBayaran !== 'Pickup' && (
              <div>
                <FormLabel required>Delivery Method</FormLabel>
                <Select
                  value={formData.deliveryMethod}
                  onValueChange={(value) => handleChange('deliveryMethod', value)}
                >
                  <SelectTrigger className="bg-background">
                    <SelectValue placeholder="Pilih Delivery Method" />
                  </SelectTrigger>
                  <SelectContent>
                    {(allowedCouriers && allowedCouriers.length
                      ? DELIVERY_METHOD_OPTIONS.filter((o) => allowedCouriers.some((c) => o.toLowerCase() === c.toLowerCase()))
                      : DELIVERY_METHOD_OPTIONS
                    ).map((opt) => (
                      <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {(() => {
                  const region = regionOf(formData.negeri);
                  const wanted = region === 'east' ? regionCouriers?.sabah_sarawak : region ? regionCouriers?.semenanjung : '';
                  if (!region || !wanted) return null;
                  return (
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      Auto ikut kawasan ({region === 'east' ? 'Sabah/Sarawak' : 'Semenanjung'}): <b>{wanted}</b>
                      {formData.deliveryMethod.toLowerCase() !== wanted.toLowerCase() && ' — anda pilih kurier lain'}
                    </p>
                  );
                })()}
              </div>
            )}

            {/* Tracking Number - Only for Kurier Tiktok/Shopee */}
            {isMarketplaceCourier && (
              <div>
                <FormLabel required>No. Tracking</FormLabel>
                <Input
                  placeholder="Masukkan tracking number"
                  value={formData.trackingNumber}
                  onChange={(e) => handleChange('trackingNumber', e.target.value)}
                  className="bg-background"
                />
              </div>
            )}

            {/* Pospada (Booking) — optional. Courier orders only, and only when
                the tenant enabled Pospada in Courier Settings. When a date is
                chosen the order is a booking: no tracking now, logistic generates
                it on that date from the Order Pospada tab. */}
            {pospadaEnabled && !isMarketplaceCourier && !isPickupUI && (
              <div className="sm:col-span-2">
                <FormLabel>Pospada (Booking)</FormLabel>
                <div className="flex items-center gap-2">
                  <Input
                    type="date"
                    value={pospadaDate}
                    min={getMalaysiaDate()}
                    onChange={(e) => setPospadaDate(e.target.value)}
                    className="bg-background"
                  />
                  {pospadaDate && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setPospadaDate('')}>
                      Kosongkan
                    </Button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Optional — biar kosong untuk order biasa. Jika diisi, tracking dijana oleh logistik pada tarikh ini.
                </p>
              </div>
            )}

          </div>
        </FormSection>
        </div>

        {/* Payment Details - Only show if CASH is selected */}
        {showPaymentDetails && (
          <FormSection icon={Wallet} tone="green" title="Butiran Bayaran">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {/* Resit Bayaran - FIRST. Pick Link or Manual; Link hides the fields below. */}
              {formData.jenisBayaran !== 'Billplz' && (
                <div>
                  <FormLabel>Resit Bayaran</FormLabel>

                  {/* Toggle: paste a Link, or upload a Manual receipt */}
                  <div className="mb-2 inline-flex rounded-lg border border-border bg-muted/60 p-1">
                    <button
                      type="button"
                      onClick={() => setReceiptMethod('manual')}
                      className={`px-3 py-1.5 text-sm rounded-md transition-all ${receiptMethod === 'manual' ? 'bg-card text-foreground font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                    >
                      Manual Receipt
                    </button>
                    <button
                      type="button"
                      onClick={() => setReceiptMethod('link')}
                      className={`px-3 py-1.5 text-sm rounded-md transition-all ${receiptMethod === 'link' ? 'bg-card text-foreground font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                    >
                      Link
                    </button>
                  </div>

                  {receiptMethod === 'link' ? (
                    <Input
                      type="url"
                      inputMode="url"
                      placeholder="https://... link resit"
                      value={receiptLink}
                      onChange={(e) => setReceiptLink(e.target.value)}
                    />
                  ) : (
                    <div className="relative">
                      <input
                        type="file"
                        accept="image/*,application/pdf"
                        onChange={handleFileChange}
                        className="hidden"
                        id="receipt-upload"
                      />
                      <label
                        htmlFor="receipt-upload"
                        className="flex min-h-10 items-center justify-center gap-2 w-full px-4 py-2 border border-dashed border-border rounded-lg cursor-pointer hover:bg-muted/50 transition-colors bg-background"
                      >
                        <Upload className="w-4 h-4 shrink-0" />
                        <span className="min-w-0 truncate text-sm text-muted-foreground">
                          {receiptFile ? receiptFile.name : (isEditMode ? 'Resit sudah dimuat naik' : 'Upload Resit (imej atau PDF)')}
                        </span>
                      </label>
                      {receiptPreview && receiptFile?.type.startsWith('image/') && (
                        <img
                          src={receiptPreview}
                          alt="Receipt preview"
                          className="mt-2 w-full h-32 object-cover rounded-lg border border-border"
                        />
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Jenis Bayaran - hidden in Link mode */}
              {receiptMethod !== 'link' && (
                <div>
                  <FormLabel>Jenis Bayaran</FormLabel>
                  <Select
                    value={formData.jenisBayaran}
                    onValueChange={(value) => handleChange('jenisBayaran', value)}
                  >
                    <SelectTrigger className="bg-background">
                      <SelectValue placeholder="Pilih Jenis Bayaran" />
                    </SelectTrigger>
                    <SelectContent>
                      {JENIS_BAYARAN_OPTIONS.map((opt) => (
                        <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* Tarikh Bayaran - hidden for Billplz or Link mode */}
              {formData.jenisBayaran !== 'Billplz' && receiptMethod !== 'link' && (
                <div>
                  <FormLabel>Tarikh Bayaran</FormLabel>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        variant="outline"
                        className={cn(
                          "w-full justify-start text-left font-normal bg-background",
                          !tarikhBayaran && "text-muted-foreground"
                        )}
                      >
                        <CalendarIcon className="mr-2 h-4 w-4" />
                        {tarikhBayaran ? format(tarikhBayaran, "dd/MM/yyyy") : "Pilih tarikh"}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar
                        mode="single"
                        selected={tarikhBayaran}
                        onSelect={setTarikhBayaran}
                        initialFocus
                        className={cn("p-3 pointer-events-auto")}
                      />
                    </PopoverContent>
                  </Popover>
                </div>
              )}

              {/* Pilih Bank - hidden for Billplz or Link mode */}
              {formData.jenisBayaran !== 'Billplz' && receiptMethod !== 'link' && (
                <div>
                  <FormLabel>Pilih Bank</FormLabel>
                  <Select
                    value={formData.pilihBank}
                    onValueChange={(value) => handleChange('pilihBank', value)}
                  >
                    <SelectTrigger className="bg-background">
                      <SelectValue placeholder="Pilih Bank" />
                    </SelectTrigger>
                    <SelectContent>
                      {BANK_OPTIONS.map((opt) => (
                        <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

            </div>
          </FormSection>
        )}

        {/* Nota Staff — reference only, optional */}
        <FormSection icon={StickyNote} tone="slate" title="Nota Staff" description="(rujukan sahaja · optional)">
          <Textarea
            placeholder="Nota untuk rujukan staff (tidak wajib)..."
            value={formData.nota || ''}
            onChange={(e) => handleChange('nota', e.target.value)}
            className="bg-background resize-none"
            rows={3}
          />
        </FormSection>

        {/* Bukti Confirmation — optional image proof the customer confirmed the order */}
        <FormSection icon={BadgeCheck} tone="green" title="Bukti Confirmation" description="(optional · imej sahaja)">
          {(() => {
            const shown = buktiPreview || (!buktiRemoved && isEditMode ? editOrder?.confirmationUrl : '') || '';
            return (
              <div className="space-y-3">
                <input type="file" accept="image/*" onChange={handleBuktiChange} className="hidden" id="bukti-upload" />
                <label
                  htmlFor="bukti-upload"
                  className="flex min-h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-background px-4 py-2 transition-colors hover:bg-muted/50"
                >
                  <Upload className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 truncate text-sm text-muted-foreground">
                    {buktiFile ? buktiFile.name : shown ? 'Tukar gambar' : 'Upload Bukti Confirmation (imej)'}
                  </span>
                </label>
                {shown && (
                  <div className="relative w-full max-w-sm">
                    <img src={shown} alt="Bukti Confirmation" className="max-h-64 w-full rounded-lg border border-border bg-muted object-contain" />
                    <button
                      type="button"
                      onClick={clearBukti}
                      title="Buang gambar"
                      className="absolute right-2 top-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-background/90 text-foreground shadow ring-1 ring-border hover:bg-red-50 hover:text-red-600"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>
            );
          })()}
        </FormSection>

        {/* Submit area */}
        <Card className="space-y-4 p-4 sm:p-5">
          <MissingHint items={missingItems} />
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-end">
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="w-full px-6 sm:w-auto"
              onClick={() => navigate(isAdminLeadOrder ? '/dashboard/admin/leads' : historyPath)}
            >
              Batal
            </Button>
            <Button
              type="submit"
              size="lg"
              disabled={isSubmitting}
              className="w-full sm:w-auto sm:min-w-44"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {isEditMode ? 'Mengemaskini...' : 'Menyimpan...'}
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  {isEditMode ? 'Kemaskini' : 'Submit'}
                </>
              )}
            </Button>
          </div>
        </Card>
      </form>
    </div>
  );
};

export default OrderForm;
