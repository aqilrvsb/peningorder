import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { TRACKING_STATUSES } from '@/lib/trackingStatuses';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/hooks/use-toast';
import { ArrowLeft, Save, Loader2, Truck, Info, ExternalLink, Calculator, KeyRound, ChevronDown, ChevronUp, Bell, Copy, Check, Webhook, Banknote, RotateCcw, Radio, ImagePlus, X, Settings, MapPin, SlidersHorizontal, CalendarClock, Store } from 'lucide-react';
import { put } from '@vercel/blob';
import { Switch } from '@/components/ui/switch';
import { Card } from '@/components/ui/card';
import { PageHeader, IconTile, TableSkeleton, MissingHint } from '@/components/common/SoftUI';
import { NEGERI_OPTIONS } from '@/types';
import OwnCourierSettings from '@/components/courier/OwnCourierSettings';
import { useCourierProvider, OWN_COURIER_LABEL, OWN_COURIERS } from '@/hooks/useCourierProvider';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';

const PARCELDAILY_SIGNUP_URL = 'https://partner.parceldaily.com/auth/sign-up?accountManagerId=Ryrr36KL3y';
// Register this in the ParcelDaily portal (Tracking + Checkout webhooks) so order
// status, waybill, weight & COD updates flow back into PeningOrder automatically.
const PARCELDAILY_WEBHOOK_URL = 'https://ybtswwzunvuqildqscxk.supabase.co/functions/v1/parceldaily-webhook';

// Tracking-webhook statuses live in @/lib/trackingStatuses (shared with the Notification tab).
type TrackPref = { track: boolean; notify: boolean; template?: string; image?: string };

// SOP for obtaining the Merchant ID + Token Key from the ParcelDaily portal.
const GET_KEY_STEPS = [
  {
    text: 'On the ParcelDaily partner portal, go to the Integrations page and click the “External API Details” button.',
    img: 'https://parceldaily.com/wp-content/uploads/image-1.webp',
  },
  {
    text: 'Copy the generated Merchant ID and Token Key, then paste them into the fields above.',
    img: 'https://parceldaily.com/wp-content/uploads/image-1-3.webp',
  },
];

interface ParcelDailyConfig {
  id?: string;
  merchant_id: string;
  token: string;
  environment: 'sandbox' | 'production';
  webhook_secret?: string;
  sender_name: string;
  sender_phone: string;
  sender_email: string;
  sender_line1: string;
  sender_line2?: string;
  sender_city: string;
  sender_postcode: string;
  sender_state: string;
  sender_country_code: string;
  is_next_day_remittance: boolean;
  is_notify: 'SMS' | 'WhatsApp' | 'None';
  default_courier: '' | 'poslaju' | 'ninjavan' | 'jnt' | 'dhl';
  allowed_couriers: string[]; // couriers offered at order key-in. [] = all.
  // Courier by region — auto-picked at key-in from the customer's negeri ('' = no rule).
  courier_semenanjung: string;
  courier_sabah_sarawak: string; // Sabah, Sarawak and Labuan
  is_dropoff: boolean; // ParcelDaily isDropoff: false = courier Pickup (default), true = seller Drop Off.
  pospada_enabled: boolean; // Pospada (booking) feature on/off. Default off.
  webhook_confirmed: boolean; // client confirmed they set up the ParcelDaily webhook.
  whacenter_instance: string; // PeningBot device Instance (pasted from peningbot.com) for WhatsApp notify.
}

// Couriers a client can offer at order key-in (must match OrderForm's list).
const PD_COURIER_OPTIONS = ['Poslaju', 'Ninjavan', 'JNT', 'DHL', 'SPX'];
// BYOC (own courier accounts): only the couriers PeningOrder can book directly.
const OWN_COURIER_OPTIONS = OWN_COURIERS.map((c) => OWN_COURIER_LABEL[c]);

const emptyConfig: ParcelDailyConfig = {
  merchant_id: '',
  token: '',
  environment: 'production',
  webhook_secret: '',
  sender_name: '',
  sender_phone: '',
  sender_email: '',
  sender_line1: '',
  sender_line2: '',
  sender_city: '',
  sender_postcode: '',
  sender_state: '',
  sender_country_code: '+60',
  is_next_day_remittance: false,
  is_notify: 'None',
  default_courier: '',
  allowed_couriers: [],
  courier_semenanjung: '',
  courier_sabah_sarawak: '',
  is_dropoff: false,
  pospada_enabled: false,
  webhook_confirmed: false,
  whacenter_instance: '',
};

// Same fields + labels the Save validation checks (used only for the "Masih diperlukan" hint).
const HINT_FIELDS: Array<[keyof ParcelDailyConfig, string]> = [
  ['merchant_id', 'Merchant ID'],
  ['token', 'API Token'],
  ['sender_name', 'Sender Name'],
  ['sender_phone', 'Sender Phone'],
  ['sender_email', 'Sender Email'],
  ['sender_line1', 'Address Line 1'],
  ['sender_city', 'City'],
  ['sender_postcode', 'Postcode'],
  ['sender_state', 'State'],
];

const FormLabel: React.FC<{ required?: boolean; children: React.ReactNode }> = ({ required, children }) => (
  <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
    {children}
    {required && <span className="text-red-500 ml-0.5">*</span>}
  </label>
);

// Section title inside a settings card: icon tile + title (+ optional hint).
const SectionHeader: React.FC<{ icon: React.ElementType; tone: React.ComponentProps<typeof IconTile>['tone']; title: React.ReactNode; hint?: React.ReactNode }> = ({ icon, tone, title, hint }) => (
  <div className="mb-4 flex items-start gap-3">
    <IconTile icon={icon} tone={tone} size="sm" />
    <div className="min-w-0">
      <h2 className="text-base font-semibold leading-8">{title}</h2>
      {hint && <p className="-mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  </div>
);

const CourierSettings: React.FC = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [isLoading, setIsLoading] = useState(true);
  // BYOC plan → own courier accounts (Ninja Van / Pos Laju / J&T); ParcelDaily is not used.
  const { provider } = useCourierProvider();
  const isOwn = provider === 'own';
  const COURIER_OPTIONS = isOwn ? OWN_COURIER_OPTIONS : PD_COURIER_OPTIONS;
  const [isSaving, setIsSaving] = useState(false);
  const [configId, setConfigId] = useState<string | null>(null);
  const [formData, setFormData] = useState<ParcelDailyConfig>(emptyConfig);

  // Tracking Webhook — per-status Track / Notify toggles (default both ON).
  const [showTracking, setShowTracking] = useState(false);
  const [trackPrefs, setTrackPrefs] = useState<Record<string, TrackPref>>({});
  // Default: track everything, but only notify on "Delivered" (preserves the
  // no-spam default) — clients opt into notifying more statuses.
  const prefFor = (key: string): TrackPref => trackPrefs[key] ?? { track: true, notify: key === 'Delivered' };

  useEffect(() => {
    if (!user) return;
    (async () => {
      const { data } = await supabase.from('tracking_status_setting').select('status_key, track, notify, message_template, message_image_url');
      const map: Record<string, TrackPref> = {};
      (data || []).forEach((r: any) => { map[r.status_key] = { track: r.track, notify: r.notify, template: r.message_template || undefined, image: r.message_image_url || undefined }; });
      setTrackPrefs(map);
    })();
  }, [user]);

  const toggleTrack = async (key: string, field: keyof TrackPref, value: boolean) => {
    const next = { ...prefFor(key), [field]: value };
    setTrackPrefs((p) => ({ ...p, [key]: next }));
    const { error } = await supabase.from('tracking_status_setting').upsert({
      owner_user_id: user!.id,
      status_key: key,
      track: next.track,
      notify: next.notify,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'owner_user_id,status_key' });
    if (error) toast({ title: 'Save failed', description: error.message, variant: 'destructive' });
  };

  // Default WhatsApp text per status (shown in the editor, kept in sync with the
  // parceldaily-webhook / order-notify defaults). Uses {placeholders}.
  const defaultTemplate = (key: string): string => {
    if (key === 'Order Keyed In')
      return 'Salam {name}! 😊\n\nKami telah menerima tempahan anda.\n\nOrder ID : {order_id}\nProduk : {product}\nHarga : RM{price}\n\nTerima kasih! Kami akan proses pesanan anda secepat mungkin. 🙏';
    if (/deliver/i.test(key))
      return 'Salam {name}! ✅\n\nPesanan anda (Tracking: {tracking}) telah BERJAYA dihantar.\n\nTerima kasih kerana membeli dengan kami! 🙏';
    if (/cancel/i.test(key))
      return 'Salam {name}!\n\nPesanan anda (Tracking: {tracking}) telah DIBATALKAN.\n\nHubungi kami jika ada sebarang pertanyaan.';
    return 'Salam {name}! 📦\n\nStatus penghantaran pesanan anda (Tracking: {tracking}):\n*{status}*\n\nTerima kasih!';
  };
  // Placeholders the client can use in a template.
  const TEMPLATE_VARS: { tag: string; desc: string }[] = [
    { tag: '{name}', desc: 'Nama customer' },
    { tag: '{tracking}', desc: 'No. tracking' },
    { tag: '{product}', desc: 'Bundle / produk' },
    { tag: '{price}', desc: 'Harga (RM)' },
    { tag: '{address}', desc: 'Alamat penuh' },
    { tag: '{phone}', desc: 'No. telefon' },
    { tag: '{courier}', desc: 'Kurier' },
    { tag: '{order_id}', desc: 'ID order' },
    { tag: '{status}', desc: 'Status penghantaran' },
  ];

  const [editingTpl, setEditingTpl] = useState<string | null>(null);
  const [tplDraft, setTplDraft] = useState('');
  const [tplImage, setTplImage] = useState('');   // draft image URL for the open status
  const [uploadingImg, setUploadingImg] = useState(false);
  const [savingTpl, setSavingTpl] = useState(false);
  const openTpl = (key: string) => { setTplDraft(prefFor(key).template ?? defaultTemplate(key)); setTplImage(prefFor(key).image ?? ''); setEditingTpl(key); };

  // Upload a picture to Vercel Blob (same store as receipts) and keep its URL.
  const handleImageUpload = async (file: File) => {
    if (!file.type.startsWith('image/')) { toast({ title: 'Bukan gambar', description: 'Sila pilih fail gambar (jpg/png).', variant: 'destructive' }); return; }
    if (file.size > 5 * 1024 * 1024) { toast({ title: 'Terlalu besar', description: 'Maksimum 5MB.', variant: 'destructive' }); return; }
    setUploadingImg(true);
    try {
      const token = import.meta.env.VITE_BLOB_READ_WRITE_TOKEN;
      if (!token) throw new Error('Blob storage token not configured');
      const clean = file.name.replace(/[^a-zA-Z0-9.-]/g, '-');
      const blob = await put(`wa-templates/${Date.now()}-${clean}`, file, { access: 'public', token });
      setTplImage(blob.url);
    } catch (e: any) {
      toast({ title: 'Gagal muat naik', description: e.message || 'Cuba lagi.', variant: 'destructive' });
    } finally { setUploadingImg(false); }
  };

  const saveTemplate = async (key: string) => {
    setSavingTpl(true);
    const p = prefFor(key);
    const tpl = tplDraft.trim();
    const img = tplImage.trim();
    setTrackPrefs((prev) => ({ ...prev, [key]: { ...p, template: tpl || undefined, image: img || undefined } }));
    const { error } = await supabase.from('tracking_status_setting').upsert({
      owner_user_id: user!.id, status_key: key, track: p.track, notify: p.notify,
      message_template: tpl || null, message_image_url: img || null, updated_at: new Date().toISOString(),
    }, { onConflict: 'owner_user_id,status_key' });
    setSavingTpl(false);
    if (error) { toast({ title: 'Save failed', description: error.message, variant: 'destructive' }); return; }
    toast({ title: 'Template disimpan' });
    setEditingTpl(null);
  };

  const [showRates, setShowRates] = useState(false);
  const [showCod, setShowCod] = useState(false);
  const [showReturn, setShowReturn] = useState(false);
  const [showGetKey, setShowGetKey] = useState(false);
  // PeningBot device status check.
  const [checkingWa, setCheckingWa] = useState(false);
  const [waStatus, setWaStatus] = useState<{ connected: boolean; status: string } | null>(null);
  // Template test-send.
  const [testPhone, setTestPhone] = useState('');
  const [testingSend, setTestingSend] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const copyWebhook = async () => {
    try {
      await navigator.clipboard.writeText(PARCELDAILY_WEBHOOK_URL);
      setCopiedWebhook(true);
      setTimeout(() => setCopiedWebhook(false), 1800);
    } catch { /* clipboard blocked — user can select manually */ }
  };

  // Keyed on the user's id, not the user object: AuthContext builds a new object on every auth
  // event (tab refocus, token refresh), and reloading then wiped whatever was typed but not yet
  // saved, e.g. a PeningBot Instance pasted after copying it from another tab.
  useEffect(() => {
    if (user) loadConfig();
  }, [user?.id]);

  const loadConfig = async () => {
    setIsLoading(true);
    try {
      // RLS ensures we only get our own row
      const { data, error } = await supabase
        .from('parceldaily_config')
        .select('*')
        .maybeSingle();
      if (error) throw error;
      if (data) {
        setConfigId(data.id);
        // Normalize state casing so the dropdown matches NEGERI_OPTIONS (uppercase)
        const normState = NEGERI_OPTIONS.find(
          (n) => n.toUpperCase() === String(data.sender_state || '').toUpperCase(),
        ) || data.sender_state || '';
        setFormData({ ...emptyConfig, ...data, sender_state: normState, default_courier: data.default_courier || '', allowed_couriers: Array.isArray(data.allowed_couriers) ? data.allowed_couriers : [], courier_semenanjung: data.courier_semenanjung || '', courier_sabah_sarawak: data.courier_sabah_sarawak || '', is_dropoff: !!data.is_dropoff, pospada_enabled: !!data.pospada_enabled, webhook_confirmed: !!data.webhook_confirmed, whacenter_instance: data.whacenter_instance || '' });
      } else if (user) {
        // New client: inherit the platform courier defaults (environment +
        // default courier) set by admin, and pre-fill sender from profile.
        const { data: cd } = await supabase.from('app_settings').select('value').eq('key', 'courier_defaults').maybeSingle();
        const defaults = (cd?.value ?? {}) as { default_courier?: string };
        setFormData((f) => ({
          ...f,
          default_courier: defaults.default_courier || f.default_courier,
          sender_name: user.businessName || user.fullName || '',
          sender_email: user.email || '',
        }));
      }
    } catch (err: any) {
      toast({ title: 'Load failed', description: err.message, variant: 'destructive' });
    } finally {
      setIsLoading(false);
    }
  };

  const handleSave = async () => {
    // Validation
    const requiredFields: Array<[keyof ParcelDailyConfig, string]> = [
      // BYOC tenants don't use ParcelDaily — their couriers are saved in the Kurier Sendiri cards.
      ...(isOwn ? [] : [['merchant_id', 'Merchant ID'], ['token', 'API Token']] as Array<[keyof ParcelDailyConfig, string]>),
      ['sender_name', 'Sender Name'],
      ['sender_phone', 'Sender Phone'],
      ['sender_email', 'Sender Email'],
      ['sender_line1', 'Address Line 1'],
      ['sender_city', 'City'],
      ['sender_postcode', 'Postcode'],
      ['sender_state', 'State'],
    ];
    for (const [key, label] of requiredFields) {
      if (!String(formData[key] || '').trim()) {
        toast({ title: 'Validation Error', description: `${label} is required`, variant: 'destructive' });
        return;
      }
    }
    // Force clients to set up the ParcelDaily webhook (too many skip it, so
    // status/tracking/waybill/COD never flow back).
    if (!isOwn && !formData.webhook_confirmed) {
      toast({ title: 'Webhook belum disahkan', description: 'Sila setup webhook di portal ParcelDaily dan tick kotak pengesahan sebelum simpan.', variant: 'destructive' });
      return;
    }

    setIsSaving(true);
    try {
      const payload = {
        merchant_id: formData.merchant_id.trim(),
        token: formData.token.trim(),
        environment: 'production', // always live — sandbox toggle removed
        sender_name: formData.sender_name.trim(),
        sender_phone: formData.sender_phone.trim(),
        sender_email: formData.sender_email.trim(),
        sender_line1: formData.sender_line1.trim(),
        sender_line2: formData.sender_line2?.trim() || null,
        sender_city: formData.sender_city.trim(),
        sender_postcode: formData.sender_postcode.trim(),
        sender_state: formData.sender_state.trim(),
        sender_country: 'Malaysia',
        sender_country_code: '+60', // Malaysia — no separate field needed
        is_next_day_remittance: formData.is_next_day_remittance,
        is_notify: 'None', // courier SMS disabled — notifications via WhatsApp Device
        default_courier: formData.default_courier || null,
        allowed_couriers: formData.allowed_couriers.length ? formData.allowed_couriers : null, // null = all couriers offered
        courier_semenanjung: formData.courier_semenanjung || null,
        courier_sabah_sarawak: formData.courier_sabah_sarawak || null,
        is_dropoff: formData.is_dropoff,
        pospada_enabled: formData.pospada_enabled,
        webhook_confirmed: formData.webhook_confirmed,
        whacenter_instance: formData.whacenter_instance.trim() || null,
      };

      if (configId) {
        const { error } = await supabase.from('parceldaily_config').update(payload).eq('id', configId);
        if (error) throw error;
      } else {
        // owner_user_id auto-filled via column default = auth.uid()
        const { data, error } = await supabase.from('parceldaily_config').insert(payload).select().single();
        if (error) throw error;
        if (data) setConfigId(data.id);
      }
      // Let the courier-config gate re-check (Merchant ID + Token now saved).
      queryClient.invalidateQueries({ queryKey: ['courier-configured'] });
      toast({ title: 'Saved!', description: 'Courier settings updated.' });
    } catch (err: any) {
      toast({ title: 'Save failed', description: err.message, variant: 'destructive' });
    } finally {
      setIsSaving(false);
    }
  };

  const setField = <K extends keyof ParcelDailyConfig>(key: K, value: ParcelDailyConfig[K]) =>
    setFormData((f) => ({ ...f, [key]: value }));

  // Toggle a courier in the "available at order key-in" list.
  const toggleCourier = (c: string) =>
    setFormData((f) => ({
      ...f,
      allowed_couriers: f.allowed_couriers.includes(c)
        ? f.allowed_couriers.filter((x) => x !== c)
        : [...f.allowed_couriers, c],
    }));

  // Send a TEST WhatsApp using the current template draft + random sample values,
  // through the configured PeningBot instance.
  const handleTestSend = async () => {
    const instance = formData.whacenter_instance.trim();
    if (!instance) { toast({ title: 'Tiada instance', description: 'Isi PeningBot Instance dahulu.', variant: 'destructive' }); return; }
    if (!testPhone.trim()) { toast({ title: 'Tiada nombor', description: 'Masukkan nombor telefon untuk test.', variant: 'destructive' }); return; }
    const rnd = Math.floor(1000 + Math.random() * 9000);
    const sample: Record<string, string> = {
      name: 'Ahmad Test',
      tracking: `6321${rnd}0${rnd}`,
      product: 'Combo 2 Botol',
      price: (Math.floor(50 + Math.random() * 150)).toFixed(2),
      address: 'No 12, Jalan Contoh, 43000 Kajang, Selangor',
      phone: testPhone.trim(),
      courier: 'JNT',
      order_id: `ON-${String(rnd).padStart(8, '0')}`,
      status: 'On Delivery',
    };
    const renderedRaw = (tplDraft || '').replace(/\{(\w+)\}/g, (_m, k) => (k in sample ? sample[k] : `{${k}}`));
    const img = tplImage.trim();
    // Image-only = empty caption; text-only = fallback when nothing typed.
    const message = renderedRaw || (img ? '' : `TEST mesej dari PeningOrder — ${sample.name}, tracking ${sample.tracking}.`);
    setTestingSend(true);
    try {
      const { data, error } = await supabase.functions.invoke('whacenter', {
        body: { action: 'send', instance, phone: testPhone.trim(), message, imageUrl: img || undefined },
      });
      if (error) throw error;
      if (data?.success) toast({ title: 'Test dihantar', description: `Mesej test dihantar ke ${testPhone.trim()}.` });
      else toast({ title: 'Gagal hantar', description: 'Device mungkin tidak connected. Semak status device.', variant: 'destructive' });
    } catch (err: any) {
      toast({ title: 'Gagal hantar', description: err.message || 'Cuba lagi.', variant: 'destructive' });
    } finally {
      setTestingSend(false);
    }
  };

  // Standalone quick test — send a fixed test message to any Malaysia number
  // using the configured instance (no template editor needed).
  const handleQuickTest = async () => {
    const instance = formData.whacenter_instance.trim();
    if (!instance) { toast({ title: 'Tiada instance', description: 'Isi PeningBot Instance dahulu.', variant: 'destructive' }); return; }
    if (!testPhone.trim()) { toast({ title: 'Tiada nombor', description: 'Masukkan nombor telefon untuk test.', variant: 'destructive' }); return; }
    setTestingSend(true);
    try {
      const msg = 'Ini mesej TEST dari PeningOrder ✅\n\nJika anda terima mesej ini, device WhatsApp anda berfungsi dengan baik.';
      const { data, error } = await supabase.functions.invoke('whacenter', {
        body: { action: 'send', instance, phone: testPhone.trim(), message: msg },
      });
      if (error) throw error;
      if (data?.success) toast({ title: 'Test dihantar', description: `Mesej test dihantar ke ${testPhone.trim()}.` });
      else toast({ title: 'Gagal hantar', description: 'Device mungkin tidak connected. Semak status device.', variant: 'destructive' });
    } catch (err: any) {
      toast({ title: 'Gagal hantar', description: err.message || 'Cuba lagi.', variant: 'destructive' });
    } finally {
      setTestingSend(false);
    }
  };

  // Check the PeningBot device connection status.
  const checkWaStatus = async () => {
    const instance = formData.whacenter_instance.trim();
    if (!instance) return;
    setCheckingWa(true);
    setWaStatus(null);
    try {
      const { data, error } = await supabase.functions.invoke('whacenter', { body: { action: 'status', instance } });
      if (error) throw error;
      setWaStatus({ connected: !!data?.connected, status: data?.status || 'UNKNOWN' });
    } catch (err: any) {
      toast({ title: 'Gagal semak status', description: err.message || 'Cuba lagi.', variant: 'destructive' });
    } finally {
      setCheckingWa(false);
    }
  };

  // Sign-up CTA shows only until the client has entered a Merchant ID.
  const hasMerchantId = !!formData.merchant_id.trim();

  if (isLoading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 sm:p-6">
        <TableSkeleton rows={6} cols={2} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 sm:p-6">
      <PageHeader
        title="Courier Settings"
        description="Your courier API credentials & pickup address"
        icon={Settings}
        tone="brand"
        actions={
          <Button variant="outline" size="sm" onClick={() => navigate(-1)} title="Back">
            <ArrowLeft className="w-4 h-4" />
          </Button>
        }
      />

      <div className="flex items-start gap-3 rounded-xl border border-blue-200 bg-blue-50/70 p-4 dark:border-blue-500/30 dark:bg-blue-500/10">
        <IconTile icon={Info} tone="blue" size="sm" />
        <div className="text-sm text-blue-900 dark:text-blue-100">
          {isOwn ? (
            <>
              <p className="font-medium">Pakej Bring Your Courier — order dihantar terus guna akaun kurier anda sendiri.</p>
              <p className="mt-1 text-blue-800/80 dark:text-blue-200/80">Setup Ninja Van / Pos Laju / J&amp;T di bawah (ParcelDaily tidak digunakan), kemudian isi alamat pickup.</p>
            </>
          ) : (
            <>
              <p className="font-medium">Every order ships via Ninjavan, Poslaju, JNT, or DHL.</p>
              <p className="mt-1 text-blue-800/80 dark:text-blue-200/80">Enter your courier API credentials and pickup address below.</p>
            </>
          )}
        </div>
      </div>

      {/* ParcelDaily clients who already have a direct courier account → the own-courier package. */}
      {!isOwn && (
        <div className="flex flex-col gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-emerald-500/30 dark:bg-emerald-500/10">
          <div className="flex items-start gap-3">
            <IconTile icon={Truck} tone="green" size="sm" />
            <div className="text-sm">
              <p className="font-semibold text-emerald-900 dark:text-emerald-100">Anda ada akaun direct kurier Ninja Van? Pos Laju? J&amp;T?</p>
              <p className="mt-0.5 text-emerald-800/80 dark:text-emerald-200/80">Guna akaun kurier sendiri — kadar pos ikut kontrak anda, tanpa ParcelDaily.</p>
            </div>
          </div>
          <Button
            onClick={() => navigate('/dashboard/billing?plan=byoc')}
            className="w-full shrink-0 border-0 bg-gradient-to-r from-emerald-500 to-teal-600 text-white hover:from-emerald-600 hover:to-teal-700 sm:w-auto"
          >
            Tekan Sini
          </Button>
        </div>
      )}

      <Card className="space-y-6 p-4 sm:p-6">
        {isOwn ? (
          <div>
            <SectionHeader
              icon={Truck}
              tone="blue"
              title="Kurier Sendiri"
              hint="Setiap kurier disimpan berasingan — isi, Simpan, kemudian Test Connection."
            />
            <OwnCourierSettings />
          </div>
        ) : (
        <div>
          <SectionHeader icon={KeyRound} tone="blue" title="API Credentials" />

          {/* Big sign-up CTA — only until they've got a Merchant ID. */}
          {!hasMerchantId && (
            <a
              href={PARCELDAILY_SIGNUP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="bg-brand mb-4 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-4 text-center text-sm font-bold text-primary-foreground shadow-md transition-[box-shadow,transform] hover:-translate-y-0.5 hover:shadow-lg sm:px-6 sm:text-base"
            >
              <ExternalLink className="w-5 h-5 shrink-0" /> Belum ada akaun? Daftar ParcelDaily Sekarang
            </a>
          )}

          <div className="mb-4 flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => setShowRates(true)}>
              <Calculator className="w-4 h-4 mr-2" /> Rate Kurier
            </Button>
            <Button type="button" variant="outline" onClick={() => setShowCod(true)}>
              <Banknote className="w-4 h-4 mr-2" /> Rate COD
            </Button>
            <Button type="button" variant="outline" onClick={() => setShowReturn(true)}>
              <RotateCcw className="w-4 h-4 mr-2" /> Rate Return
            </Button>
            <Button type="button" variant="outline" onClick={() => setShowGetKey(true)}>
              <KeyRound className="w-4 h-4 mr-2" /> Get Key
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <FormLabel required>Merchant ID</FormLabel>
              <Input
                value={formData.merchant_id}
                onChange={(e) => setField('merchant_id', e.target.value)}
                placeholder="pXh0xgBub4"
              />
            </div>
            <div>
              <FormLabel required>API Token</FormLabel>
              <Input
                type="password"
                value={formData.token}
                onChange={(e) => setField('token', e.target.value)}
                placeholder="••••••••-••••-••••-••••-••••••••••••"
              />
            </div>
          </div>

          {/* WAJIB: webhook setup — surfaced here (not buried in the SOP modal) so
              clients actually do it. Save is blocked until the box is ticked. */}
          <div className="mt-4 rounded-xl border-2 border-amber-300 bg-amber-50/60 p-4 dark:border-amber-500/40 dark:bg-amber-500/10">
            <div className="flex items-start gap-3">
              <IconTile icon={Webhook} tone="amber" size="sm" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-sm text-amber-800 dark:text-amber-300">WAJIB: Setup Webhook ParcelDaily</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Di portal ParcelDaily (<span className="font-medium">Integrations → Webhook</span>), tampal URL di bawah untuk kedua-dua
                  <span className="font-medium"> Tracking</span> &amp; <span className="font-medium">Checkout</span> webhook. Tanpa ini, status penghantaran, no. tracking, waybill, berat &amp; COD <b>tidak akan masuk automatik</b>.
                </p>
              </div>
            </div>
            <p className="section-label mt-3 mb-1.5">Webhook URL</p>
            <div className="flex items-center gap-2 rounded-lg border border-border bg-background p-2">
              <code className="min-w-0 flex-1 text-xs break-all">{PARCELDAILY_WEBHOOK_URL}</code>
              <Button type="button" size="sm" variant="outline" className="h-8 flex-shrink-0" onClick={copyWebhook}>
                {copiedWebhook ? <><Check className="w-3.5 h-3.5 mr-1 text-green-600" /> Disalin</> : <><Copy className="w-3.5 h-3.5 mr-1" /> Salin</>}
              </Button>
            </div>
            <label className="mt-3 flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={formData.webhook_confirmed}
                onChange={(e) => setField('webhook_confirmed', e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-border accent-amber-600"
              />
              <span className="text-sm font-medium">Saya sudah setup webhook Tracking &amp; Checkout di portal ParcelDaily.</span>
            </label>
          </div>
        </div>
        )}

        <div className="border-t border-border pt-6">
          <SectionHeader icon={MapPin} tone="purple" title="Pickup / Sender Address" />
          <div className="mb-5">
            <FormLabel>Cara Serah Parcel</FormLabel>
            <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Cara serah parcel">
              {([
                [false, Truck, 'Pickup', 'Kurier datang ambil parcel di alamat bawah (anggaran 2pm – 6pm).'],
                [true, Store, 'Drop Off', 'Anda hantar sendiri parcel ke kaunter / drop point kurier.'],
              ] as const).map(([value, Icon, label, desc]) => {
                const active = formData.is_dropoff === value;
                return (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setField('is_dropoff', value)}
                    className={`flex items-start gap-3 rounded-xl border p-3 text-left transition-colors ${
                      active
                        ? 'border-primary/50 bg-primary/10 shadow-xs'
                        : 'border-border bg-background hover:bg-muted'
                    }`}
                  >
                    <IconTile icon={Icon} tone={value ? 'amber' : 'blue'} size="sm" />
                    <div className="min-w-0">
                      <p className={`text-sm font-semibold ${active ? 'text-primary' : ''}`}>{label}</p>
                      <p className="text-xs text-muted-foreground">{desc}</p>
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {isOwn
                ? 'Terpakai untuk order baru yang dihantar ke kurier anda (key-in, WooCommerce, Integration, Generate Tracking).'
                : 'Harga pos sama. Terpakai untuk order baru yang dihantar ke ParcelDaily (key-in, WooCommerce, Integration, Generate Tracking).'}
              {!formData.is_dropoff && ' Ninjavan & DHL perlukan minimum 5 parcel setiap pickup.'}
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <FormLabel required>Sender / Business Name</FormLabel>
              <Input
                value={formData.sender_name}
                onChange={(e) => setField('sender_name', e.target.value)}
                placeholder="Kedai Aqil"
              />
            </div>
            <div>
              <FormLabel required>No. Telefon Pickup</FormLabel>
              <Input
                value={formData.sender_phone}
                onChange={(e) => setField('sender_phone', e.target.value)}
                placeholder="60146674397"
              />
              <p className="text-xs text-muted-foreground mt-1">Boleh masuk 60xxxxxxxxx atau 0xxxxxxxxx — kami handle format automatik (Malaysia +60).</p>
            </div>
            <div>
              <FormLabel required>Email</FormLabel>
              <Input
                type="email"
                value={formData.sender_email}
                onChange={(e) => setField('sender_email', e.target.value)}
                placeholder="you@example.com"
              />
            </div>
            <div className="md:col-span-2">
              <FormLabel required>Address Line 1</FormLabel>
              <Input
                value={formData.sender_line1}
                onChange={(e) => setField('sender_line1', e.target.value)}
                placeholder="No. 12, Jalan Sultan"
              />
            </div>
            <div className="md:col-span-2">
              <FormLabel>Address Line 2</FormLabel>
              <Input
                value={formData.sender_line2 || ''}
                onChange={(e) => setField('sender_line2', e.target.value)}
                placeholder="Kampung Padang Landak"
              />
            </div>
            <div>
              <FormLabel required>City</FormLabel>
              <Input
                value={formData.sender_city}
                onChange={(e) => setField('sender_city', e.target.value)}
                placeholder="Jerteh"
              />
            </div>
            <div>
              <FormLabel required>Postcode</FormLabel>
              <Input
                value={formData.sender_postcode}
                onChange={(e) => setField('sender_postcode', e.target.value)}
                placeholder="22000"
                maxLength={5}
              />
            </div>
            <div className="md:col-span-2">
              <FormLabel required>State</FormLabel>
              <Select
                value={formData.sender_state}
                onValueChange={(v) => setField('sender_state', v)}
              >
                <SelectTrigger><SelectValue placeholder="Select state" /></SelectTrigger>
                <SelectContent>
                  {NEGERI_OPTIONS.map((state) => (
                    <SelectItem key={state} value={state}>{state}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        <div className="border-t border-border pt-6">
          <SectionHeader icon={SlidersHorizontal} tone="slate" title="Preferences" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {!isOwn && (
            <div>
              <FormLabel>COD Payout Schedule</FormLabel>
              <Select
                value={String(formData.is_next_day_remittance)}
                onValueChange={(v) => setField('is_next_day_remittance', v === 'true')}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="true">Next Day (faster)</SelectItem>
                  <SelectItem value="false">Standard</SelectItem>
                </SelectContent>
              </Select>
            </div>
            )}
            <div>
              <FormLabel>Default Courier (auto orders)</FormLabel>
              <Select
                value={formData.default_courier || undefined}
                onValueChange={(v) => setField('default_courier', v as ParcelDailyConfig['default_courier'])}
              >
                <SelectTrigger><SelectValue placeholder="Tiada default" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="poslaju">Poslaju</SelectItem>
                  <SelectItem value="ninjavan">Ninjavan</SelectItem>
                  <SelectItem value="jnt">JNT</SelectItem>
                  {!isOwn && <SelectItem value="dhl">DHL</SelectItem>}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">Used for WooCommerce / Shoppego auto orders</p>
            </div>
          </div>

          <div className="pt-6 mt-6 border-t border-border">
            <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-muted/20 p-4">
              <div className="flex min-w-0 items-start gap-3">
                <IconTile icon={CalendarClock} tone="indigo" size="sm" className="hidden sm:inline-flex" />
                <div className="min-w-0">
                  <FormLabel>Pospada (Booking)</FormLabel>
                  <p className="text-xs text-muted-foreground mt-1">
                    Aktifkan ciri Pospada — order boleh dijadikan booking dengan tarikh hantar. Bila off, semua
                    paparan Pospada tersembunyi (column, card, tab logistik).
                  </p>
                </div>
              </div>
              <Switch
                checked={formData.pospada_enabled}
                onCheckedChange={(v) => setField('pospada_enabled', v)}
              />
            </div>
          </div>

          <div className="pt-6 mt-6 border-t border-border">
            <FormLabel>Kurier Tersedia (untuk Key-in Order)</FormLabel>
            <p className="text-xs text-muted-foreground mt-1 mb-3">
              Pilih kurier yang boleh dipilih semasa key-in order. Jika tiada dipilih, semua kurier akan tersedia.
            </p>
            <div className="flex flex-wrap gap-2">
              {COURIER_OPTIONS.map((c) => {
                const active = formData.allowed_couriers.includes(c);
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() => toggleCourier(c)}
                    className={`px-4 py-2 rounded-lg border text-sm font-medium transition-colors ${
                      active
                        ? 'border-primary/50 bg-primary/10 text-primary shadow-xs'
                        : 'border-border bg-background text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    {c}
                  </button>
                );
              })}
            </div>
            {formData.allowed_couriers.length === 0 && (
              <p className="text-xs text-amber-600 dark:text-amber-500 mt-2">Semua kurier tersedia (tiada had).</p>
            )}
          </div>

          <div className="pt-6 mt-6 border-t border-border">
            <FormLabel>Kurier Ikut Kawasan (auto semasa Key-in)</FormLabel>
            <p className="text-xs text-muted-foreground mt-1 mb-3">
              Bila poskod / negeri pelanggan diisi, kurier ditukar automatik ikut kawasan. Marketer masih boleh tukar
              sendiri. Order WooCommerce / Integration pun ikut tetapan ni.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              {([
                ['courier_semenanjung', 'Semenanjung', 'Semua negeri Semenanjung'],
                ['courier_sabah_sarawak', 'Sabah / Sarawak', 'Sabah, Sarawak & Labuan'],
              ] as const).map(([key, label, hint]) => {
                const choices = formData.allowed_couriers.length ? COURIER_OPTIONS.filter((c) => formData.allowed_couriers.includes(c)) : COURIER_OPTIONS;
                const value = formData[key];
                return (
                  <div key={key} className="rounded-xl border border-border bg-muted/20 p-3">
                    <div className="mb-2 flex items-center gap-2">
                      <IconTile icon={MapPin} tone={key === 'courier_semenanjung' ? 'blue' : 'green'} size="sm" />
                      <div>
                        <p className="text-sm font-medium">{label}</p>
                        <p className="text-[11px] text-muted-foreground">{hint}</p>
                      </div>
                    </div>
                    <Select value={value || 'none'} onValueChange={(v) => setField(key, v === 'none' ? '' : v)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Tiada (ikut pilihan biasa)</SelectItem>
                        {choices.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {value && !choices.includes(value) && (
                      <p className="mt-1.5 text-xs text-red-600">{value} tiada dalam Kurier Tersedia — pilih semula.</p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-end sm:justify-end">
          <MissingHint
            className="sm:mr-auto sm:max-w-md"
            items={[
              ...HINT_FIELDS
                .filter(([key]) => !isOwn || (key !== 'merchant_id' && key !== 'token'))
                .map(([key, label]) => ({ label, done: !!String(formData[key] || '').trim() })),
              ...(isOwn ? [] : [{ label: 'Webhook disahkan', done: formData.webhook_confirmed }]),
            ]}
          />
          <Button onClick={handleSave} disabled={isSaving} size="lg" className="w-full sm:w-auto">
            {isSaving ? (
              <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Saving...</>
            ) : (
              <><Save className="w-4 h-4 mr-2" /> Save Settings</>
            )}
          </Button>
        </div>
      </Card>

      {/* WhatsApp Notification — the client pastes their PeningBot device
          Instance; customer notifications send through PeningBot's gateway. */}
      <Card className="p-4 sm:p-6">
        <SectionHeader icon={Bell} tone="green" title="WhatsApp Notification" />
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <p>
          Notifikasi WhatsApp ke pelanggan dihantar melalui device PeningBot anda.
          {' '}Di <span className="font-medium">peningbot.com</span>: Device Settings → Add Device → scan QR. Kemudian tekan
          {' '}<span className="font-medium">Edit</span> pada device → medan <span className="font-medium">Instance</span> → butang
          {' '}<span className="font-medium">Salin</span>, dan tampal di sini. Jangan guna medan &quot;Device ID&quot; (nama seperti IMAN01).
          </p>
        </div>
        <FormLabel>PeningBot Instance</FormLabel>
        <div className="flex flex-col sm:flex-row gap-2">
          <Input
            value={formData.whacenter_instance}
            onChange={(e) => { setField('whacenter_instance', e.target.value); setWaStatus(null); }}
            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
            className="flex-1 font-mono"
          />
          {formData.whacenter_instance.trim() ? (
            <Button type="button" variant="outline" onClick={checkWaStatus} disabled={checkingWa}>
              {checkingWa ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Radio className="w-4 h-4 mr-2" />}
              Check Status Device
            </Button>
          ) : (
            <Button type="button" onClick={() => window.open('https://www.peningbot.com/', '_blank')}>
              <ExternalLink className="w-4 h-4 mr-2" /> Register Whatsapp Notification
            </Button>
          )}
        </div>
        {waStatus && (
          <div className={`mt-2 inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium ${
            waStatus.connected
              ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
              : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
          }`}>
            <span className={`h-2 w-2 rounded-full ${waStatus.connected ? 'bg-green-500' : 'bg-red-500'}`} />
            {waStatus.connected ? 'Device CONNECTED' : `Device ${waStatus.status || 'NOT CONNECTED'}`}
          </div>
        )}
        {!formData.whacenter_instance.trim() && (
          <p className="text-xs text-amber-600 dark:text-amber-500 mt-2">
            Belum ada instance — notifikasi WhatsApp ke pelanggan tidak akan dihantar sehingga instance diisi.
          </p>
        )}

        {/* Quick test — send a test WhatsApp to any Malaysia number. */}
        {formData.whacenter_instance.trim() && (
          <div className="mt-4 pt-4 border-t border-border">
            <FormLabel>Test Hantar Mesej</FormLabel>
            <div className="flex flex-col sm:flex-row gap-2">
              <Input
                value={testPhone}
                onChange={(e) => setTestPhone(e.target.value)}
                placeholder="No. telefon (cth: 0123456789)"
                className="flex-1"
              />
              <Button type="button" variant="secondary" onClick={handleQuickTest} disabled={testingSend}>
                {testingSend ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Bell className="w-4 h-4 mr-2" />} Test Hantar
              </Button>
            </div>
            <p className="text-xs text-muted-foreground mt-1">Hantar mesej test ke mana-mana nombor Malaysia untuk sahkan device berfungsi.</p>
          </div>
        )}
      </Card>

      {/* Tracking Webhook — per-status Track / Notify. Saved to
          tracking_status_setting and read by parceldaily-webhook getTrackPref
          (owner + statusGroup); default: Track all ON, Notify on Delivered. */}
      {(
      <Card className="overflow-hidden">
        <button
          type="button"
          onClick={() => setShowTracking((v) => !v)}
          className="w-full flex items-center justify-between gap-3 p-4 text-left hover:bg-muted/40 transition-colors sm:px-6"
        >
          <div className="flex min-w-0 items-center gap-3">
            <IconTile icon={Truck} tone="blue" size="sm" />
            <div className="min-w-0">
              <span className="block text-base font-semibold">Tracking Webhook</span>
              <span className="block text-xs text-muted-foreground">Ninjavan · DHL · PosLaju · J&amp;T</span>
            </div>
          </div>
          {showTracking ? <ChevronUp className="w-5 h-5 shrink-0 text-muted-foreground" /> : <ChevronDown className="w-5 h-5 shrink-0 text-muted-foreground" />}
        </button>

        {showTracking && (
          <div className="border-t border-border px-4 pb-5 pt-4 sm:px-6">
            <div className="mb-4 flex items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <p>
              <b>Notify</b> = hantar WhatsApp ke pelanggan bila status berubah; <b>Mesej</b> = ubah ayat template. Semua status di-track automatik.
              </p>
            </div>
            <div className="hidden sm:grid grid-cols-[1fr_4rem_4rem] gap-x-4 items-center pb-1">
              <div className="section-label">Status</div>
              <div className="section-label flex items-center gap-1 justify-center"><Bell className="w-3.5 h-3.5" /> Notify</div>
              <div className="section-label text-center">Mesej</div>
            </div>
            {[{ key: 'Order Keyed In', label: 'Selepas Key-in Order', keyin: true }, ...TRACKING_STATUSES.map((s) => ({ ...s, keyin: false }))].map((s) => {
              const p = prefFor(s.key);
              const editing = editingTpl === s.key;
              return (
                <div key={s.key} className="border-t border-border/60">
                  <div className="grid grid-cols-[1fr_4rem_4rem] gap-x-2 items-center py-2.5 sm:gap-x-4">
                    <div className="text-sm">
                      {s.label}
                      {s.keyin && <span className="ml-2 text-[10px] uppercase bg-primary/10 text-primary px-1.5 py-0.5 rounded">baru</span>}
                    </div>
                    <div className="flex justify-center">
                      <Switch checked={p.notify} onCheckedChange={(v) => toggleTrack(s.key, 'notify', v)} />
                    </div>
                    <div className="flex justify-center">
                      <button type="button" onClick={() => (editing ? setEditingTpl(null) : openTpl(s.key))}
                        className={`text-xs font-medium hover:underline ${p.template ? 'text-primary' : 'text-muted-foreground'}`}>
                        {editing ? 'Tutup' : (p.template ? 'Edit ✎' : 'Mesej')}
                      </button>
                    </div>
                  </div>
                  {editing && (
                    <div className="pb-4">
                      <Textarea value={tplDraft} onChange={(e) => setTplDraft(e.target.value)} rows={7}
                        className="text-sm" placeholder="Taip mesej WhatsApp untuk status ini..." />
                      <div className="mt-2">
                        <p className="text-[11px] text-muted-foreground mb-1">Klik untuk masukkan variable:</p>
                        <div className="flex flex-wrap gap-1.5">
                          {TEMPLATE_VARS.map((v) => (
                            <button key={v.tag} type="button" title={v.desc}
                              onClick={() => setTplDraft((t) => t + v.tag)}
                              className="text-[11px] font-mono bg-muted hover:bg-muted/70 border border-border rounded px-1.5 py-0.5">
                              {v.tag} <span className="text-muted-foreground">{v.desc}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Gambar (pilihan): hantar gambar+teks, teks sahaja, atau gambar sahaja */}
                      <div className="mt-3">
                        <p className="text-[11px] text-muted-foreground mb-1">Gambar (pilihan) — boleh hantar gambar + teks, teks sahaja, atau gambar sahaja:</p>
                        {tplImage ? (
                          <div className="flex items-start gap-3">
                            <img src={tplImage} alt="preview" className="w-28 h-28 object-cover rounded-lg border border-border" />
                            <div className="flex flex-col gap-1.5">
                              <span className="text-[11px] text-muted-foreground">Gambar akan dihantar bersama mesej ini.</span>
                              <Button size="sm" variant="outline" onClick={() => setTplImage('')}>
                                <X className="w-3.5 h-3.5 mr-1" /> Buang gambar
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <label className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer rounded-md border border-dashed border-border px-3 py-2 hover:bg-muted/40">
                            {uploadingImg ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />}
                            {uploadingImg ? 'Memuat naik...' : 'Muat naik gambar'}
                            <input type="file" accept="image/*" className="hidden" disabled={uploadingImg}
                              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleImageUpload(f); e.currentTarget.value = ''; }} />
                          </label>
                        )}
                      </div>

                      {/* Preview mesej */}
                      <div className="mt-3 rounded-lg border border-border bg-[#e5ddd5] dark:bg-muted/30 p-3">
                        <p className="text-[11px] text-muted-foreground mb-1.5">Preview WhatsApp:</p>
                        <div className="max-w-xs rounded-lg bg-white dark:bg-card shadow-sm p-2 text-sm">
                          {tplImage && <img src={tplImage} alt="preview" className="w-full rounded mb-1.5" />}
                          {tplDraft.trim()
                            ? <p className="whitespace-pre-wrap break-words">{tplDraft}</p>
                            : (!tplImage && <p className="text-muted-foreground italic">(guna ayat default)</p>)}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 mt-3">
                        <Button size="sm" onClick={() => saveTemplate(s.key)} disabled={savingTpl}>
                          {savingTpl ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Save className="w-4 h-4 mr-1" />} Simpan
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setTplDraft(defaultTemplate(s.key))}>Reset ke default</Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditingTpl(null)}>Batal</Button>
                        {/* Test-send — only when a PeningBot instance is configured. */}
                        {formData.whacenter_instance.trim() && (
                          <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
                            <Input
                              value={testPhone}
                              onChange={(e) => setTestPhone(e.target.value)}
                              placeholder="No. telefon test"
                              className="h-9 flex-1 sm:w-40 sm:flex-none"
                            />
                            <Button size="sm" variant="secondary" onClick={handleTestSend} disabled={testingSend}>
                              {testingSend ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Bell className="w-4 h-4 mr-1" />} Test
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            <p className="text-xs text-muted-foreground mt-3">Template kosong = guna ayat default.</p>
          </div>
        )}
      </Card>
      )}

      {/* Rate Kurier modal — shows the full courier rate card image */}
      <Dialog open={showRates} onOpenChange={setShowRates}>
        <DialogContent className="sm:max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><IconTile icon={Calculator} tone="blue" size="sm" /> Rate Kurier</DialogTitle>
            <DialogDescription>Harga penghantaran ParcelDaily mengikut kurier &amp; berat.</DialogDescription>
          </DialogHeader>
          <img src="/courier-rates.png" alt="Rate Kurier ParcelDaily" className="w-full rounded-lg border border-border" />
        </DialogContent>
      </Dialog>

      {/* Rate COD modal — shows the exclusive COD charges rate card */}
      <Dialog open={showCod} onOpenChange={setShowCod}>
        <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><IconTile icon={Banknote} tone="green" size="sm" /> Rate COD — Exclusive</DialogTitle>
            <DialogDescription>Kadar COD eksklusif merentas semua kurier ParcelDaily.</DialogDescription>
          </DialogHeader>
          <img src="/cod-charges.png" alt="COD Charges — Exclusive (Sales team)" className="w-full rounded-lg border border-border" />
        </DialogContent>
      </Dialog>

      {/* Rate Return modal — return-shipping charge policy */}
      <Dialog open={showReturn} onOpenChange={setShowReturn}>
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><IconTile icon={RotateCcw} tone="amber" size="sm" /> Rate Return</DialogTitle>
            <DialogDescription>Caj kos penghantaran untuk parcel yang di-return.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div className="rounded-xl border border-green-300 bg-green-50 dark:border-green-500/30 dark:bg-green-950/30 px-4 py-3">
              <p className="font-semibold text-green-700 dark:text-green-400">Return Semenanjung (West Malaysia)</p>
              <p className="text-muted-foreground">TIADA caj return — semua kurier (PERCUMA).</p>
            </div>
            <div className="rounded-xl border border-amber-300 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-950/30 px-4 py-3">
              <p className="font-semibold text-amber-700 dark:text-amber-400">Return Sabah / Sarawak (East Malaysia)</p>
              <p className="text-muted-foreground">Dicaj untuk <b>semua kurier</b> — <b>kecuali Poslaju</b>.</p>
            </div>
            <div className="rounded-xl border border-blue-300 bg-blue-50 dark:border-blue-500/30 dark:bg-blue-950/30 px-4 py-3">
              <p className="font-semibold text-blue-700 dark:text-blue-400">Poslaju</p>
              <p className="text-muted-foreground">TIADA caj return dari East &amp; West Malaysia (PERCUMA sepenuhnya).</p>
            </div>
            <p className="text-xs text-muted-foreground">
              Ringkasan: hanya <b>Poslaju</b> tidak dikenakan caj return dari mana-mana. Kurier lain percuma return dari
              Semenanjung tetapi dikenakan caj return dari Sabah/Sarawak.
            </p>
          </div>
        </DialogContent>
      </Dialog>

      {/* Get Key SOP modal */}
      <Dialog open={showGetKey} onOpenChange={setShowGetKey}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><IconTile icon={KeyRound} tone="blue" size="sm" /> Setup ParcelDaily (Key + Webhook)</DialogTitle>
            <DialogDescription>Ikut 3 langkah ini untuk sambung akaun ParcelDaily anda.</DialogDescription>
          </DialogHeader>
          <div className="space-y-5">
            {GET_KEY_STEPS.map((s, i) => (
              <div key={i} className="space-y-2">
                <div className="flex items-start gap-2">
                  <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-brand text-xs font-bold text-primary-foreground">{i + 1}</span>
                  <p className="text-sm">{s.text}</p>
                </div>
                <img
                  src={s.img}
                  alt={`Step ${i + 1}`}
                  loading="lazy"
                  className="w-full rounded-lg border border-border"
                />
              </div>
            ))}

            {/* Step 3 — register the webhook so status/waybill/COD flow back automatically */}
            <div className="space-y-2">
              <div className="flex items-start gap-2">
                <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-brand text-xs font-bold text-primary-foreground">3</span>
                <p className="text-sm">
                  Di portal ParcelDaily (<span className="font-medium">Integrations → Webhook</span>), tampal URL di bawah untuk kedua-dua
                  <span className="font-medium"> Tracking</span> &amp; <span className="font-medium">Checkout</span> webhook. Ini yang buatkan status penghantaran, no. tracking, waybill, berat &amp; COD masuk automatik ke PeningOrder.
                </p>
              </div>
              <p className="section-label ml-8">Webhook URL</p>
              <div className="ml-8 flex items-center gap-2 rounded-lg border border-border bg-muted/40 p-2">
                <Webhook className="w-4 h-4 flex-shrink-0 text-primary" />
                <code className="min-w-0 flex-1 text-xs break-all">{PARCELDAILY_WEBHOOK_URL}</code>
                <Button type="button" size="sm" variant="outline" className="h-8 flex-shrink-0" onClick={copyWebhook}>
                  {copiedWebhook ? <><Check className="w-3.5 h-3.5 mr-1 text-green-600" /> Disalin</> : <><Copy className="w-3.5 h-3.5 mr-1" /> Salin</>}
                </Button>
              </div>
            </div>

            <a
              href={PARCELDAILY_SIGNUP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline"
            >
              <ExternalLink className="w-4 h-4" /> Buka portal ParcelDaily
            </a>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CourierSettings;
