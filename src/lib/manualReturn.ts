// Logistic → Success: reverse a wrongly-marked Success back to Return (the parcel actually bounced).
// Susu Ajwa 07/12 #8: a returned COD was never paid, so its date_payment / cod_remit_manual are cleared —
// otherwise Finance (Success COD Collection) still counts it. A CASH order was paid and keeps its payment.
// delivery_status_manual marks it as a staff decision, so no sync changes it again.
export function successToReturnPatch(o: { type_payment?: string | null; kurier?: string | null }, today: string) {
  const isCod = o.type_payment === 'COD' || (o.kurier || '').toUpperCase().includes('COD');
  return {
    delivery_status: 'Return',
    seos: 'Return',
    seo: null,
    date_return: today,
    delivery_status_manual: true,
    ...(isCod ? { date_payment: null, cod_remit_manual: false } : {}),
  } as Record<string, unknown>;
}
