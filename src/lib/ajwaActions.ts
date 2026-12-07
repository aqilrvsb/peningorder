// AJWA buttons in Logistic → Pending (owner 2026-12-07): Cancel and Reprocess.
// Both act on the order's Bizapp order and run in the ajwa-cancel edge function, which asks Bizapp for a
// tracking first (the automation only checks every 6 hours).
//   Cancel    — tracked: tracking written, cannot cancel; untracked: "BATAL - JANGAN PROSES" note for HQ.
//   Reprocess — valid for three: the old order has the BATAL note (Cancel pressed), HQ cancelled it (CBS), or the
//               order was returned. A NEW Bizapp order is keyed in at once and its id put on this order.

type OrderLike = {
  seos?: string | null;
  bizapp_order_id?: string | null;
  tracking_number?: string | null;
  bizapp_keyin?: Record<string, unknown> | null;
  bundle?: { name?: string | null } | null;
  delivery_status?: string | null;
};

// Logistic → Return: a returned AJWA order can be reprocessed (a NEW Bizapp order, sent again).
export function ajwaReturnReprocess(order: OrderLike): boolean {
  return /ajwa/i.test(String(order.bundle?.name || '')) && order.delivery_status === 'Return';
}

// The Bizapp order both buttons act on, or '' = no buttons: AJWA, Pending, no tracking yet, keyed into Bizapp.
// Same rule as supabase/functions/ajwa-keyin logic.ts cancelTarget; ajwa-cancel re-checks everything.
export function ajwaCancelTarget(order: OrderLike): string {
  if (!/ajwa/i.test(String(order.bundle?.name || '')) || order.delivery_status !== 'Pending') return '';
  if (String(order.tracking_number || '').trim()) return '';
  const id = String(order.bizapp_order_id || '');
  if (/^[0-9]+$/.test(id)) return id;
  if (id) return ''; // LOCK: being keyed in right now
  const m = /Dah key in Bizapp #([0-9]+)/i.exec(String(order.seos || ''));
  if (m) return m[1];
  const old = order.bizapp_keyin?.rekey_of; // released by a Reprocess whose key-in has not happened yet
  return old === undefined || old === null || old === '' ? '' : String(old);
}
