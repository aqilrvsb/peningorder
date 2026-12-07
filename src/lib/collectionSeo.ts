// `seo` = "Successful Delivery" is what Dashboard → Total Collection counts.
// Key-in rule (OrderForm): CASH / Pickup are paid, so collected at once; COD only once delivered
// (courier webhook, jnt-track-sync, Logistic buttons).

// Susu Ajwa 07/12: an order edited COD -> CASH kept seo empty (ON-00003231), so Total Collection missed it.
// The edit form now applies the key-in rule. A delivered COD (Success) returns undefined = leave seo alone.
export function editSeo(payment: string | null | undefined, status: string | null | undefined): string | null | undefined {
  if (payment === 'CASH' || payment === 'Pickup') return 'Successful Delivery';
  if (status === 'Success') return undefined;
  return null;
}

// Susu Ajwa 07/12: a Rejected / Cancelled order never ships — it is not collected even if seo was set.
export function dashboardCollected(o: { seo?: string | null; delivery_status?: string | null }): boolean {
  return o.seo === 'Successful Delivery' && o.delivery_status !== 'Rejected' && o.delivery_status !== 'Cancelled';
}
