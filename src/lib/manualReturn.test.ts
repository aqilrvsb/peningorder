// Run: node --test src/lib/manualReturn.test.ts  (fake data only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { successToReturnPatch } from './manualReturn.ts';

// Susu Ajwa 07/12 #8: a Success turned back into Return by hand must not stay collected — a COD's date_payment
// and remit flag are cleared (Finance / Collection read date_payment); a CASH order was paid, so it keeps it.
test('successToReturnPatch: a COD loses date_payment + cod_remit_manual and is marked manual', () => {
  assert.deepEqual(successToReturnPatch({ type_payment: 'COD', kurier: 'JNT COD' }, '2026-12-07'), {
    delivery_status: 'Return', seos: 'Return', seo: null, date_return: '2026-12-07', delivery_status_manual: true,
    date_payment: null, cod_remit_manual: false,
  });
});

test('successToReturnPatch: a CASH order keeps its payment', () => {
  const p = successToReturnPatch({ type_payment: 'CASH', kurier: 'JNT' }, '2026-12-07');
  assert.equal('date_payment' in p, false);
  assert.equal(p.delivery_status, 'Return');
});

test('successToReturnPatch: COD by courier name only still counts as COD', () => {
  assert.equal(successToReturnPatch({ type_payment: null, kurier: 'NINJA COD' }, '2026-12-07').date_payment, null);
});
