// Edit an order's Parcel Status (seos) from Logistic → Pending.
//
// Owner 2026-12-07: clearing the parcel status of an order already keyed into Bizapp (AJWA) means "key it in
// again as a NEW order". The order is released for the ajwa-keyin automation: the Bizapp id and the old
// tracking are cleared, and the old Bizapp id is kept in bizapp_keyin.rekey_of. The automation keys it in on its
// next run without duplicate checks (supabase/functions/ajwa-keyin logic.ts rekeyOf) and writes the new
// Bizapp id + tracking as usual.

type OrderLike = {
  seos?: string | null;
  bizapp_order_id?: string | null;
  tracking_number?: string | null;
  bizapp_keyin?: Record<string, unknown> | null;
};

// Owner 2026-12-07: Logistic → Pending → Cancel (AJWA only, no tracking yet). Returns the Bizapp order the
// button acts on, or '' = no button. Same rule as supabase/functions/ajwa-keyin logic.ts cancelTarget; the
// ajwa-cancel edge function re-checks everything (and asks Bizapp for a tracking first).
export function ajwaCancelTarget(order: OrderLike & { bundle?: { name?: string | null } | null; delivery_status?: string | null }): string {
  if (!/ajwa/i.test(String(order.bundle?.name || '')) || order.delivery_status !== 'Pending') return '';
  if (String(order.tracking_number || '').trim()) return '';
  const id = String(order.bizapp_order_id || '');
  if (/^\d+$/.test(id)) return id;
  if (id) return ''; // LOCK: being keyed in right now
  const m = /Dah key in Bizapp #(\d+)/i.exec(String(order.seos || ''));
  if (m) return m[1];
  const old = order.bizapp_keyin?.rekey_of;
  return old === undefined || old === null || old === '' ? '' : String(old);
}

export type ParcelStatusEdit ={ patch: Record<string, unknown>; rekeyOf: string | null; blocked?: string };

export function parcelStatusEdit(order: OrderLike, text: string, nowIso: string): ParcelStatusEdit {
  const bizId = String(order.bizapp_order_id || '');
  if (bizId.startsWith('LOCK:')) {
    return { patch: {}, rekeyOf: null, blocked: 'Order ini sedang di-key in Bizapp oleh automation. Cuba lagi selepas 5 minit.' };
  }
  const t = String(text ?? '').trim();
  if (t) return { patch: { seos: t }, rekeyOf: null };

  const oldId = /^\d+$/.test(bizId) ? bizId : (/Dah key in Bizapp #(\d+)/i.exec(order.seos || '') || [])[1] || '';
  if (!oldId) return { patch: { seos: null }, rekeyOf: null };
  return {
    patch: {
      seos: null,
      bizapp_order_id: null,
      tracking_number: '',
      bizapp_keyin: { ...(order.bizapp_keyin || {}), rekey_of: oldId, rekey_at: nowIso },
    },
    rekeyOf: oldId,
  };
}
