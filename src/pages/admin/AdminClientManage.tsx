import React, { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/lib/utils';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/hooks/use-toast';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  UsersRound, UserPlus, Search, Loader2, KeyRound, CalendarPlus, Trash2, LogIn, Mail, Send, Copy,
  Users, Briefcase, UserCog,
} from 'lucide-react';
import { PageHeader, StatCard, TableSkeleton, EmptyState, MissingHint } from '@/components/common/SoftUI';

// No 'trial': an account is only ever put on a real plan (owner 31/12/2026).
const PLAN_OPTIONS = ['starter', 'growth', 'scale', 'byoc'];

interface ClientRow {
  id: string;
  email: string;
  full_name: string | null;
  business_name: string | null;
  idstaff: string | null;
  plan: string | null;
  plan_expires_at: string | null;
  is_active: boolean | null;
  whatsapp: string | null;
  parent_user_id: string | null;
}

const AdminClientManage: React.FC = () => {
  const { profile } = useAuth();
  const isSuperadmin = profile?.role === 'superadmin';

  const [clients, setClients] = useState<ClientRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'all' | 'client' | 'staff'>('all');
  const [clientFilter, setClientFilter] = useState<string>('all'); // 'all' or a client id
  const [busyId, setBusyId] = useState<string | null>(null);

  // create dialog
  const [createOpen, setCreateOpen] = useState(false);
  const [cForm, setCForm] = useState({ email: '', password: '', full_name: '', business_name: '', plan: 'growth', days: '30' });
  const [creating, setCreating] = useState(false);

  // plan/expiry dialog
  const [editing, setEditing] = useState<ClientRow | null>(null);
  const [editPlan, setEditPlan] = useState('growth');
  const [extendDays, setExtendDays] = useState('30');
  const [savingPlan, setSavingPlan] = useState(false);

  // password dialog
  const [pwClient, setPwClient] = useState<ClientRow | null>(null);
  const [newPw, setNewPw] = useState('');
  const [savingPw, setSavingPw] = useState(false);

  // email dialog
  const [emailClient, setEmailClient] = useState<ClientRow | null>(null);
  const [newEmail, setNewEmail] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);

  // send-credentials dialog
  const [sendClient, setSendClient] = useState<ClientRow | null>(null);
  const [sendPw, setSendPw] = useState('');
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<{ sent: boolean; phone: string | null; email: string; password: string } | null>(null);

  // delete confirm
  const [delClient, setDelClient] = useState<ClientRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = async () => {
    setLoading(true);
    const { data, error } = await fetchAllRows(() => supabase
      .from('profiles')
      .select('id, email, full_name, business_name, idstaff, plan, plan_expires_at, is_active, whatsapp, parent_user_id')
      .order('created_at', { ascending: false }), 'id').then((data) => ({ data, error: null as any }), (error) => ({ data: null as any, error }));
    if (error) toast({ title: 'Load failed', description: error.message, variant: 'destructive' });
    setClients(((data || []) as ClientRow[]).filter((c) => c.plan !== 'superadmin'));
    setLoading(false);
  };

  useEffect(() => { if (isSuperadmin) load(); }, [isSuperadmin]);

  const callAdmin = async (body: Record<string, unknown>) => {
    const { data, error } = await supabase.functions.invoke('admin-users', { body });
    if (error) throw new Error(error.message);
    if (data?.error) throw new Error(data.detail || data.error);
    return data;
  };

  const handleCreate = async () => {
    setCreating(true);
    try {
      await callAdmin({
        action: 'create',
        email: cForm.email.trim(),
        password: cForm.password,
        full_name: cForm.full_name.trim(),
        business_name: cForm.business_name.trim(),
        plan: cForm.plan,
        days: parseInt(cForm.days, 10) || 30,
      });
      toast({ title: 'Client created', description: cForm.email });
      setCreateOpen(false);
      setCForm({ email: '', password: '', full_name: '', business_name: '', plan: 'growth', days: '30' });
      load();
    } catch (e: any) {
      toast({ title: 'Create failed', description: e.message, variant: 'destructive' });
    } finally { setCreating(false); }
  };

  const openEdit = (c: ClientRow) => {
    setEditing(c);
    setEditPlan(PLAN_OPTIONS.includes(c.plan || '') ? (c.plan as string) : 'growth');
    setExtendDays('30');
  };

  const savePlan = async () => {
    if (!editing) return;
    setSavingPlan(true);
    try {
      const days = parseInt(extendDays, 10) || 0;
      const base = editing.plan_expires_at && new Date(editing.plan_expires_at) > new Date()
        ? new Date(editing.plan_expires_at) : new Date();
      const newExpiry = new Date(base.getTime() + days * 86400000);
      const { error } = await supabase.from('profiles')
        .update({ plan: editPlan, plan_expires_at: newExpiry.toISOString() })
        .eq('id', editing.id);
      if (error) throw error;
      toast({ title: 'Updated', description: `${editing.email} → ${editPlan}, expiry ${newExpiry.toLocaleDateString('en-MY')}` });
      setEditing(null);
      load();
    } catch (e: any) {
      toast({ title: 'Update failed', description: e.message, variant: 'destructive' });
    } finally { setSavingPlan(false); }
  };

  const savePassword = async () => {
    if (!pwClient) return;
    if (newPw.length < 6) { toast({ title: 'Too short', description: 'Min 6 characters', variant: 'destructive' }); return; }
    setSavingPw(true);
    try {
      await callAdmin({ action: 'set_password', user_id: pwClient.id, password: newPw });
      toast({ title: 'Password reset', description: pwClient.email });
      setPwClient(null); setNewPw('');
    } catch (e: any) {
      toast({ title: 'Reset failed', description: e.message, variant: 'destructive' });
    } finally { setSavingPw(false); }
  };

  const saveEmail = async () => {
    if (!emailClient) return;
    const email = newEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast({ title: 'Invalid email', description: 'Enter a valid email address', variant: 'destructive' });
      return;
    }
    setSavingEmail(true);
    try {
      await callAdmin({ action: 'set_email', user_id: emailClient.id, email });
      toast({ title: 'Email updated', description: `${emailClient.email} → ${email}` });
      setEmailClient(null); setNewEmail('');
      load();
    } catch (e: any) {
      toast({ title: 'Update failed', description: e.message, variant: 'destructive' });
    } finally { setSavingEmail(false); }
  };

  const openSend = (c: ClientRow) => { setSendClient(c); setSendPw(''); setSendResult(null); };

  const sendCredentials = async () => {
    if (!sendClient) return;
    const pw = sendPw.trim();
    if (pw && pw.length < 6) { toast({ title: 'Too short', description: 'Password min 6 characters (or leave blank to auto-generate)', variant: 'destructive' }); return; }
    setSending(true);
    try {
      const data = await callAdmin({ action: 'send_credentials', user_id: sendClient.id, ...(pw ? { password: pw } : {}) });
      setSendResult({ sent: !!data.sent, phone: data.phone ?? null, email: data.email, password: data.password });
      toast({
        title: data.sent ? 'Credentials sent' : 'Password set — WhatsApp not delivered',
        description: data.sent ? `WhatsApp sent to ${data.phone}` : (data.phone ? 'Send failed — copy & share manually' : 'No WhatsApp number — copy & share manually'),
        variant: data.sent ? undefined : 'destructive',
      });
    } catch (e: any) {
      toast({ title: 'Send failed', description: e.message, variant: 'destructive' });
    } finally { setSending(false); }
  };

  const confirmDelete = async () => {
    if (!delClient) return;
    setDeleting(true);
    try {
      await callAdmin({ action: 'delete', user_id: delClient.id });
      toast({ title: 'Client deleted', description: delClient.email });
      setDelClient(null);
      load();
    } catch (e: any) {
      toast({ title: 'Delete failed', description: e.message, variant: 'destructive' });
    } finally { setDeleting(false); }
  };

  // Login as client — click the email. Mints a client session and reloads.
  const loginAsClient = async (c: ClientRow) => {
    setBusyId(c.id);
    try {
      const data = await callAdmin({ action: 'impersonate', user_id: c.id });
      const { error } = await supabase.auth.verifyOtp({ token_hash: data.token_hash, type: 'magiclink' });
      if (error) throw error;
      toast({ title: 'Logged in as client', description: c.email });
      window.location.href = '/dashboard';
    } catch (e: any) {
      toast({ title: 'Login-as failed', description: e.message, variant: 'destructive' });
      setBusyId(null);
    }
  };

  if (!isSuperadmin) return <div className="p-6 text-muted-foreground">Not authorized.</div>;

  const now = new Date();
  const isStaff = (c: ClientRow) => !!c.parent_user_id;

  // Client lookup: id -> client row (to label a staff's parent) + the dropdown list.
  const clientById = new Map(clients.map((c) => [c.id, c] as const));
  const clientLabel = (c: ClientRow) => c.business_name || c.full_name || c.email;
  const clientList = clients
    .filter((c) => !isStaff(c))
    .sort((a, b) => clientLabel(a).localeCompare(clientLabel(b)));

  // Search first, then client filter, then tab — so the summary boxes count what
  // the search + client filter narrowed to.
  const searched = clients.filter((c) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return [c.email, c.full_name, c.business_name, c.idstaff].some((v) => (v || '').toLowerCase().includes(q));
  });
  // A selected client scopes to that client + all of their staff.
  const clientScoped = searched.filter((c) =>
    clientFilter === 'all' ? true : (c.id === clientFilter || c.parent_user_id === clientFilter),
  );
  const counts = {
    all: clientScoped.length,
    client: clientScoped.filter((c) => !isStaff(c)).length,
    staff: clientScoped.filter((c) => isStaff(c)).length,
  };
  const filtered = clientScoped.filter((c) => tab === 'all' || (tab === 'staff' ? isStaff(c) : !isStaff(c)));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Client Management"
        description={<>Register clients, reset passwords, set plan &amp; expiry, or log in as a client.</>}
        icon={Users}
        tone="brand"
        actions={<Button onClick={() => setCreateOpen(true)}><UserPlus className="w-4 h-4 mr-2" /> New Client</Button>}
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 max-w-2xl">
        {([
          { key: 'all', label: 'All', value: counts.all, accent: 'text-primary', icon: UsersRound, tone: 'indigo' },
          { key: 'client', label: 'Client', value: counts.client, accent: 'text-emerald-600 dark:text-emerald-400', icon: Briefcase, tone: 'green' },
          { key: 'staff', label: 'Staff', value: counts.staff, accent: 'text-blue-600 dark:text-blue-400', icon: UserCog, tone: 'blue' },
        ] as const).map((b) => (
          <StatCard
            key={b.key}
            icon={b.icon}
            tone={b.tone}
            label={b.label}
            value={<span className={b.accent}>{b.value}</span>}
            onClick={() => setTab(b.key)}
            active={tab === b.key}
          />
        ))}
      </div>

      <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
        <div className="relative w-full flex-1 sm:max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input placeholder="Search email / name / business / PO-id" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2">
          <Label className="whitespace-nowrap">Filter by Client:</Label>
          <Select value={clientFilter} onValueChange={setClientFilter}>
            <SelectTrigger className="w-full sm:w-56"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Clients</SelectItem>
              {clientList.map((c) => (
                <SelectItem key={c.id} value={c.id}>{clientLabel(c)}{c.idstaff ? ` (${c.idstaff})` : ''}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="bg-card border border-border/80 rounded-xl shadow-sm overflow-hidden">
        {loading ? (
          <TableSkeleton rows={6} cols={6} className="p-4" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/40">
                <tr>
                  <th className="p-3 text-left">ID</th>
                  <th className="p-3 text-left">Client (click to login as)</th>
                  <th className="p-3 text-left">Name</th>
                  <th className="p-3 text-left">Plan</th>
                  <th className="p-3 text-left">Expiry</th>
                  <th className="p-3 text-left">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => {
                  const expired = !c.plan_expires_at || new Date(c.plan_expires_at) <= now;
                  return (
                    <tr key={c.id} className="border-t border-border hover:bg-muted/40">
                      <td className="p-3 font-mono whitespace-nowrap">{c.idstaff}</td>
                      <td className="p-3">
                        <button onClick={() => loginAsClient(c)} disabled={busyId === c.id}
                          className="text-left font-medium text-primary hover:underline inline-flex items-center gap-1.5" title="Login as this client">
                          {busyId === c.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
                          {c.email}
                        </button>
                        <p className="text-xs text-muted-foreground">{[c.business_name, c.whatsapp].filter(Boolean).join(' · ') || '-'}</p>
                      </td>
                      <td className="p-3">
                        <div className="font-medium">{c.full_name || c.business_name || '-'}</div>
                        {isStaff(c) && c.parent_user_id && clientById.get(c.parent_user_id) && (
                          <div className="text-xs text-muted-foreground">↳ {clientLabel(clientById.get(c.parent_user_id)!)}</div>
                        )}
                      </td>
                      <td className="p-3 capitalize">{c.plan || '-'}</td>
                      <td className="p-3 whitespace-nowrap"><span className={expired ? 'text-red-500 font-medium' : ''}>{c.plan_expires_at ? new Date(c.plan_expires_at).toLocaleDateString('en-MY') : '-'}</span></td>
                      <td className="p-3">
                        <div className="flex gap-1 flex-wrap">
                          <Button size="sm" variant="outline" onClick={() => openEdit(c)}><CalendarPlus className="w-3.5 h-3.5 mr-1" /> Plan</Button>
                          <Button size="sm" variant="outline" onClick={() => { setEmailClient(c); setNewEmail(c.email || ''); }}><Mail className="w-3.5 h-3.5 mr-1" /> Email</Button>
                          <Button size="sm" variant="outline" onClick={() => { setPwClient(c); setNewPw(''); }}><KeyRound className="w-3.5 h-3.5 mr-1" /> Password</Button>
                          <Button size="sm" variant="outline" onClick={() => openSend(c)} title="Resend login (email + password) via WhatsApp"><Send className="w-3.5 h-3.5 mr-1" /> Send Login</Button>
                          <Button size="sm" variant="ghost" onClick={() => setDelClient(c)} title="Delete client"><Trash2 className="w-4 h-4 text-red-500" /></Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && <tr><td colSpan={6} className="text-muted-foreground"><EmptyState icon={Users} title="No clients found" /></td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>New Client</DialogTitle><DialogDescription>Creates a confirmed account. They can log in immediately.</DialogDescription></DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5"><Label>Email</Label><Input type="email" value={cForm.email} onChange={(e) => setCForm({ ...cForm, email: e.target.value })} placeholder="client@email.com" /></div>
              <div className="space-y-1.5"><Label>Password</Label><Input type="text" value={cForm.password} onChange={(e) => setCForm({ ...cForm, password: e.target.value })} placeholder="min 6 characters" /></div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5"><Label>Full Name</Label><Input value={cForm.full_name} onChange={(e) => setCForm({ ...cForm, full_name: e.target.value })} /></div>
              <div className="space-y-1.5"><Label>Business</Label><Input value={cForm.business_name} onChange={(e) => setCForm({ ...cForm, business_name: e.target.value })} /></div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5"><Label>Plan</Label>
                <Select value={cForm.plan} onValueChange={(v) => setCForm({ ...cForm, plan: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{PLAN_OPTIONS.map((p) => <SelectItem key={p} value={p} className="capitalize">{p}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5"><Label>Days valid</Label><Input type="number" value={cForm.days} onChange={(e) => setCForm({ ...cForm, days: e.target.value })} /></div>
            </div>
            <MissingHint items={[{ label: 'Email', done: !!cForm.email }, { label: 'Password (min 6)', done: cForm.password.length >= 6 }]} />
          </div>
          <DialogFooter>
            <Button onClick={handleCreate} disabled={creating || !cForm.email || cForm.password.length < 6}>
              {creating && <Loader2 className="w-4 h-4 mr-2 animate-spin" />} Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Plan/expiry */}
      <Dialog open={!!editing} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Update Plan</DialogTitle><DialogDescription>{editing?.email}</DialogDescription></DialogHeader>
          <div className="space-y-4">
            <div><Label>Plan</Label>
              <Select value={editPlan} onValueChange={setEditPlan}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>{PLAN_OPTIONS.map((p) => <SelectItem key={p} value={p} className="capitalize">{p}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Extend expiry by (days)</Label><Input type="number" value={extendDays} onChange={(e) => setExtendDays(e.target.value)} className="mt-1" />
              <p className="text-xs text-muted-foreground mt-1">Current: {editing?.plan_expires_at ? new Date(editing.plan_expires_at).toLocaleDateString('en-MY') : '-'} — adds on top if still valid, else from today.</p>
            </div>
            <Button className="w-full" onClick={savePlan} disabled={savingPlan}>{savingPlan && <Loader2 className="w-4 h-4 mr-2 animate-spin" />} Save</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Send login credentials (WhatsApp) */}
      <Dialog open={!!sendClient} onOpenChange={(o) => { if (!o) { setSendClient(null); setSendResult(null); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Resend Login</DialogTitle>
            <DialogDescription>{sendClient?.email}{sendClient?.whatsapp ? ` · ${sendClient.whatsapp}` : ' · no WhatsApp on file'}</DialogDescription>
          </DialogHeader>
          {!sendResult ? (
            <div className="space-y-4">
              <div>
                <Label>Password to send</Label>
                <Input type="text" value={sendPw} onChange={(e) => setSendPw(e.target.value)} placeholder="leave blank to auto-generate" className="mt-1" />
                <p className="text-xs text-muted-foreground mt-1">The current password can't be retrieved, so this <b>sets</b> the password and WhatsApps it to the client. Type the existing one to resend it unchanged, or leave blank for a new random one.</p>
              </div>
              <MissingHint items={[{ label: 'Password min 6 (or blank)', done: !sendPw.trim() || sendPw.trim().length >= 6 }]} />
              <Button className="w-full" onClick={sendCredentials} disabled={sending}>
                {sending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />} <Send className="w-4 h-4 mr-2" /> Set &amp; Send via WhatsApp
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className={`rounded-lg border p-3 text-sm ${sendResult.sent ? 'border-emerald-300 bg-emerald-50 dark:bg-emerald-950/20' : 'border-amber-300 bg-amber-50 dark:bg-amber-950/20'}`}>
                {sendResult.sent
                  ? <p className="text-emerald-700 dark:text-emerald-400 font-medium">WhatsApp sent to {sendResult.phone}.</p>
                  : <p className="text-amber-700 dark:text-amber-400 font-medium">{sendResult.phone ? 'WhatsApp delivery failed' : 'No WhatsApp number on file'} — share these manually:</p>}
              </div>
              <div className="rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs space-y-1 break-all">
                <div>Email: {sendResult.email}</div>
                <div>Password: {sendResult.password}</div>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => { navigator.clipboard?.writeText(`Email: ${sendResult.email}\nPassword: ${sendResult.password}\nLogin: https://peningorder.com/auth`); toast({ title: 'Copied' }); }}>
                  <Copy className="w-4 h-4 mr-2" /> Copy
                </Button>
                <Button className="flex-1" onClick={() => { setSendClient(null); setSendResult(null); }}>Done</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Email */}
      <Dialog open={!!emailClient} onOpenChange={(o) => { if (!o) setEmailClient(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Change Email</DialogTitle><DialogDescription>Current: {emailClient?.email}</DialogDescription></DialogHeader>
          <div className="space-y-4">
            <div><Label>New email</Label><Input type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="client@email.com" className="mt-1" /></div>
            <p className="text-xs text-muted-foreground">The client logs in with this email immediately after saving. Their ID staff and password stay the same.</p>
            <MissingHint items={[{ label: 'Valid email', done: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail.trim()) }]} />
            <Button className="w-full" onClick={saveEmail} disabled={savingEmail || !newEmail.trim() || newEmail.trim().toLowerCase() === (emailClient?.email || '').toLowerCase()}>
              {savingEmail && <Loader2 className="w-4 h-4 mr-2 animate-spin" />} Save email
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Password */}
      <Dialog open={!!pwClient} onOpenChange={(o) => { if (!o) setPwClient(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Reset Password</DialogTitle><DialogDescription>{pwClient?.email}</DialogDescription></DialogHeader>
          <div className="space-y-4">
            <div><Label>New password</Label><Input type="text" value={newPw} onChange={(e) => setNewPw(e.target.value)} placeholder="min 6 characters" className="mt-1" /></div>
            <MissingHint items={[{ label: 'Password (min 6)', done: newPw.length >= 6 }]} />
            <Button className="w-full" onClick={savePassword} disabled={savingPw}>{savingPw && <Loader2 className="w-4 h-4 mr-2 animate-spin" />} Set password</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete */}
      <AlertDialog open={!!delClient} onOpenChange={(o) => { if (!o) setDelClient(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete client?</AlertDialogTitle>
            <AlertDialogDescription>This permanently deletes <b>{delClient?.email}</b> and all their orders, leads, spend, products and config. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); confirmDelete(); }} disabled={deleting} className="bg-red-600 hover:bg-red-700">
              {deleting && <Loader2 className="w-4 h-4 mr-2 animate-spin" />} Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default AdminClientManage;
