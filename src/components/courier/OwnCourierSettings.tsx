import React, { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/hooks/use-toast';
import { IconTile, type Tone } from '@/components/common/SoftUI';
import { Check, Copy, Loader2, PlugZap, Save, Truck, Webhook } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { OWN_COURIERS, type OwnCourier } from '@/hooks/useCourierProvider';

// Couriers whose booking is live (keep in sync with OWN_COURIER_READY in
// supabase/functions/_shared/own-couriers.ts). Others can be filled in but not switched on yet.
const READY: Record<OwnCourier, boolean> = { ninjavan: true, poslaju: true, jnt: true };
// No sandbox (J&T): switched on only after its own keys passed Test Connection — the server checks the
// same (jntBookingAllowed). Changing a key clears the last test, so it must pass again.
const NEEDS_TEST: Record<OwnCourier, boolean> = { ninjavan: false, poslaju: false, jnt: true };

type Field = { key: keyof Row; label: string; secret?: boolean; placeholder?: string; optional?: boolean };
const META: Record<OwnCourier, {
  name: string; tone: Tone; fields: Field[]; sandboxLabel: string; note?: string; webhookHelp: string; credHelp: string;
  /** No sandbox and no status webhook (J&T's blibli API): hide Environment + Webhook URL. */
  productionOnly?: boolean;
}> = {
  ninjavan: {
    name: 'Ninja Van', tone: 'red',
    fields: [
      { key: 'client_id', label: 'Client ID', placeholder: 'Dari Ninja Van (akses API)' },
      { key: 'client_secret', label: 'Client Secret', secret: true },
    ],
    sandboxLabel: 'Sandbox (test)',
    credHelp: 'Client ID & Secret diberi oleh Ninja Van bila akses API diaktifkan (bukan password dashboard). Akaun production perlu lulus semakan integrasi Ninja Van.',
    webhookHelp: 'Daftar URL ini di Ninja Van (Webhook) untuk semua status — status order akan masuk automatik.',
  },
  poslaju: {
    name: 'Pos Laju', tone: 'blue',
    fields: [
      { key: 'client_id', label: 'Client ID' },
      { key: 'client_secret', label: 'Client Secret', secret: true },
      { key: 'account_number', label: 'Account Number' },
      { key: 'subscription_code', label: 'Subscription Code' },
    ],
    sandboxLabel: 'Staging (test)',
    credHelp: 'Production: dapatkan di SendParcel Pro → Store Integration. Staging: dari pasukan integrasi Pos. Subscription Code = kod tracking subscription yang anda buat di SendParcel Pro.',
    webhookHelp: 'Masukkan URL ini dalam tracking subscription di SendParcel Pro — status order dan COD (Remittance) akan masuk automatik.',
  },
  jnt: {
    name: 'J&T Express', tone: 'orange',
    // Column mapping (see supabase/functions/_shared/jnt-legacy.ts): api_account = Username,
    // customer_code = cuscode, password = API Key, private_key = Signing Key.
    fields: [
      { key: 'api_account', label: 'Username (API)', placeholder: 'Username API dari IT J&T' },
      { key: 'password', label: 'API Key (pilihan)', secret: true, optional: true, placeholder: 'Kosongkan — guna API Key tetap PeningOrder' },
      { key: 'customer_code', label: 'Customer Code (Cuscode)', placeholder: 'cth: JTMYxxxxxx' },
      { key: 'private_key', label: 'Signing Key (pilihan)', secret: true, optional: true, placeholder: 'Kosongkan — guna kunci tetap J&T' },
    ],
    sandboxLabel: 'Production sahaja',
    productionOnly: true,
    note: 'Cara aktifkan: isi Username + Customer Code → tekan Test Connection → bila berjaya, hidupkan Aktif dan Simpan. Tempahan, label, batal dan status parcel (Success / Return) berjalan automatik.',
    credHelp: 'Minta dari IT / sales J&T anda: Username API dan Customer Code (cuscode). API Key dan Signing Key tak perlu diisi — PeningOrder guna kunci tetap. Isi API Key hanya jika J&T beri API Key khas untuk akaun anda.',
    webhookHelp: 'J&T tiada webhook — status parcel dikemas kini automatik melalui tracking J&T (setiap beberapa jam), termasuk WhatsApp pelanggan ikut tetapan status anda.',
  },
};

interface Row {
  id?: string;
  courier: OwnCourier;
  enabled: boolean;
  environment: 'sandbox' | 'production';
  client_id: string;
  client_secret: string;
  account_number: string;
  subscription_code: string;
  api_account: string;
  private_key: string;
  customer_code: string;
  password: string;
  webhook_token?: string;
  last_test_at?: string | null;
  last_test_ok?: boolean | null;
  last_test_message?: string | null;
}
const emptyRow = (courier: OwnCourier): Row => ({
  courier, enabled: false, environment: 'production',
  client_id: '', client_secret: '', account_number: '', subscription_code: '',
  api_account: '', private_key: '', customer_code: '', password: '',
});
const SECRET_FIELDS: (keyof Row)[] = ['client_id', 'client_secret', 'account_number', 'subscription_code', 'api_account', 'private_key', 'customer_code', 'password'];

const webhookUrl = (courier: OwnCourier, token?: string) =>
  token ? `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/courier-webhook?c=${courier}&t=${token}` : '';

/** BYOC Courier Settings: the tenant's own Ninja Van / Pos Laju / J&T accounts (ParcelDaily is not used). */
export default function OwnCourierSettings() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<Record<OwnCourier, Row>>(() =>
    Object.fromEntries(OWN_COURIERS.map((c) => [c, emptyRow(c)])) as Record<OwnCourier, Row>);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<OwnCourier | null>(null);
  const [testing, setTesting] = useState<OwnCourier | null>(null);
  // The keys as last loaded from the database: a changed key means the last Test Connection no longer counts.
  const loaded = useRef<Partial<Record<OwnCourier, Row>>>({});
  const [copied, setCopied] = useState<OwnCourier | null>(null);

  const load = async () => {
    const { data, error } = await (supabase as any).from('own_courier_config').select('*');
    if (error) toast({ title: 'Gagal muat kurier', description: error.message, variant: 'destructive' });
    setRows((prev) => {
      const next = { ...prev };
      for (const r of (data || []) as Row[]) {
        const clean = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, SECRET_FIELDS.includes(k as keyof Row) ? (v ?? '') : v]));
        next[r.courier] = { ...emptyRow(r.courier), ...(clean as unknown as Row) };
        loaded.current[r.courier] = next[r.courier];
      }
      return next;
    });
    setLoading(false);
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const setField = (c: OwnCourier, key: keyof Row, value: unknown) =>
    setRows((prev) => ({ ...prev, [c]: { ...prev[c], [key]: value } }));

  const credsChanged = (c: OwnCourier) => META[c].fields.some((f) =>
    String(rows[c][f.key] || '').trim() !== String(loaded.current[c]?.[f.key] || '').trim());
  // J&T: only a passed Test Connection on the saved keys lets it be switched on.
  const canEnable = (c: OwnCourier) => READY[c] && (!NEEDS_TEST[c] || (rows[c].last_test_ok === true && !credsChanged(c)));

  const refreshGates = () => {
    queryClient.invalidateQueries({ queryKey: ['courier-provider'] });
    queryClient.invalidateQueries({ queryKey: ['courier-configured'] });
  };

  const save = async (c: OwnCourier, quiet = false): Promise<boolean> => {
    const r = rows[c];
    const missing = META[c].fields.filter((f) => !f.optional && !String(r[f.key] || '').trim()).map((f) => f.label);
    if (r.enabled && missing.length) {
      toast({ title: 'Maklumat belum lengkap', description: `Sila isi: ${missing.join(', ')}`, variant: 'destructive' });
      return false;
    }
    if (!user?.id) return false;
    const changed = credsChanged(c);
    const enable = r.enabled && canEnable(c);
    setSaving(c);
    try {
      const payload: Record<string, unknown> = {
        owner_user_id: user.id,
        courier: c,
        enabled: enable,
        environment: META[c].productionOnly ? 'production' : r.environment,
        updated_at: new Date().toISOString(),
        // a changed key: the last Test Connection was for the old keys
        ...(changed ? { last_test_ok: null, last_test_message: null, last_test_at: null } : {}),
      };
      for (const f of META[c].fields) payload[f.key] = String(r[f.key] || '').trim() || null;
      const { error } = await (supabase as any).from('own_courier_config').upsert(payload, { onConflict: 'owner_user_id,courier' });
      if (error) throw error;
      if (!quiet) {
        toast(r.enabled && !enable
          ? { title: 'Disimpan — belum aktif', description: `Tekan Test Connection dulu. ${META[c].name} boleh diaktifkan selepas sambungan berjaya.` }
          : { title: 'Disimpan', description: `${META[c].name} dikemaskini.` });
      }
      await load();
      refreshGates();
      return true;
    } catch (err: any) {
      toast({ title: 'Gagal simpan', description: err.message, variant: 'destructive' });
      return false;
    } finally {
      setSaving(null);
    }
  };

  const test = async (c: OwnCourier) => {
    // Test what is on screen: unsaved keys are saved first (switched off until the test passes).
    if (credsChanged(c) && !(await save(c, true))) return;
    setTesting(c);
    try {
      const { data, error } = await supabase.functions.invoke('own-courier-test', { body: { courier: c } });
      if (error) throw error;
      toast({
        title: data?.ok ? 'Sambungan berjaya' : 'Sambungan gagal',
        description: data?.ok && NEEDS_TEST[c] && !rows[c].enabled
          ? `${data?.message || ''} Sekarang hidupkan Aktif dan tekan Simpan.` : (data?.message || ''),
        variant: data?.ok ? undefined : 'destructive',
      });
      await load();
    } catch (err: any) {
      toast({ title: 'Test gagal', description: err.message, variant: 'destructive' });
    } finally {
      setTesting(null);
    }
  };

  const copy = async (c: OwnCourier, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(c); setTimeout(() => setCopied(null), 2000); } catch { /* ignore */ }
  };

  if (loading) {
    return <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Memuat kurier…</div>;
  }

  return (
    <div className="space-y-4">
      {OWN_COURIERS.map((c) => {
        const m = META[c];
        const r = rows[c];
        const saved = !!r.id;
        const hook = webhookUrl(c, r.webhook_token);
        return (
          <div key={c} className="rounded-xl border border-border bg-muted/20 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <IconTile icon={Truck} tone={m.tone} size="sm" />
                <div className="min-w-0">
                  <p className="font-semibold">{m.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {!READY[c] ? 'Akan datang'
                      : r.last_test_ok ? '✓ Sambungan berjaya'
                      : r.last_test_ok === false ? 'Sambungan gagal — semak maklumat'
                      : saved ? 'Belum test' : 'Belum disetup'}
                  </p>
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <span className="text-muted-foreground">Aktif</span>
                <Switch checked={canEnable(c) && r.enabled} disabled={!canEnable(c)} onCheckedChange={(v) => setField(c, 'enabled', v)} />
              </label>
            </div>

            {m.note && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">{m.note}</p>}
            <p className="mt-3 text-xs text-muted-foreground">{m.credHelp}</p>

            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
              {m.fields.map((f) => (
                <div key={f.key}>
                  <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{f.label}</label>
                  <Input
                    type={f.secret ? 'password' : 'text'}
                    autoComplete="off"
                    value={String(r[f.key] || '')}
                    placeholder={f.placeholder}
                    onChange={(e) => setField(c, f.key, e.target.value)}
                  />
                </div>
              ))}
              {!m.productionOnly && (
                <div>
                  <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Environment</label>
                  <Select value={r.environment} onValueChange={(v) => setField(c, 'environment', v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="production">Production (live)</SelectItem>
                      <SelectItem value="sandbox">{m.sandboxLabel}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>

            {r.last_test_message && (
              <p className={`mt-3 text-xs ${r.last_test_ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600'}`}>{r.last_test_message}</p>
            )}

            {m.productionOnly && <p className="mt-3 text-xs text-muted-foreground">{m.webhookHelp}</p>}
            {saved && hook && !m.productionOnly && (
              <div className="mt-3">
                <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"><Webhook className="h-3.5 w-3.5" /> Webhook URL</p>
                <p className="mt-1 text-xs text-muted-foreground">{m.webhookHelp}</p>
                <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-border bg-background p-2">
                  <code className="min-w-0 flex-1 break-all text-xs">{hook}</code>
                  <Button type="button" size="sm" variant="outline" className="h-8 flex-shrink-0" onClick={() => copy(c, hook)}>
                    {copied === c ? <><Check className="mr-1 h-3.5 w-3.5 text-green-600" /> Disalin</> : <><Copy className="mr-1 h-3.5 w-3.5" /> Salin</>}
                  </Button>
                </div>
              </div>
            )}

            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" disabled={(!saved && !credsChanged(c)) || testing === c || saving === c} onClick={() => test(c)}>
                {testing === c ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <PlugZap className="mr-2 h-4 w-4" />} Test Connection
              </Button>
              <Button type="button" disabled={saving === c} onClick={() => save(c)}>
                {saving === c ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />} Simpan {m.name}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
