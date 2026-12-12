// Customer TikTok: how many orders arrived with full vs masked buyer data. Works on FLAGS only
// (tiktok_orders.buyer_data_status), never on buyer values. Run tests: node --test src/lib/tiktokBuyerSummary.test.ts

export type BuyerStatus = 'full' | 'partial' | 'masked' | 'pending';
export type BuyerCounts = Record<BuyerStatus, number>;
export type BuyerSummary = BuyerCounts & {
  total: number;
  /** full ÷ (full + partial + masked), as a whole %; pending orders have no address yet. null = nothing evaluated. */
  pctFull: number | null;
  byShipping: Record<string, BuyerCounts>;
  byFulfillment: Record<string, BuyerCounts>;
};

type Row = { buyer_data_status: string | null; shipping_type: string | null; fulfillment_type: string | null };

export const BUYER_STATUSES: BuyerStatus[] = ['full', 'partial', 'masked', 'pending'];

export function fulfillmentLabel(t: string | null | undefined): string {
  if (!t) return '—';
  if (t === 'FULFILLMENT_BY_SELLER') return 'FBS';
  if (t === 'FULFILLMENT_BY_TIKTOK') return 'FBT';
  return t;
}

/** null / unknown status = not evaluated yet → pending. */
export const buyerStatusOf = (s: string | null | undefined): BuyerStatus =>
  (BUYER_STATUSES as string[]).includes(String(s)) ? (s as BuyerStatus) : 'pending';

const zero = (): BuyerCounts => ({ full: 0, partial: 0, masked: 0, pending: 0 });

export function summarizeBuyerData(rows: Row[]): BuyerSummary {
  const all = zero();
  const byShipping: Record<string, BuyerCounts> = {};
  const byFulfillment: Record<string, BuyerCounts> = {};
  for (const r of rows) {
    const st = buyerStatusOf(r.buyer_data_status);
    all[st] += 1;
    const sk = r.shipping_type || '—';
    const fk = fulfillmentLabel(r.fulfillment_type);
    (byShipping[sk] ??= zero())[st] += 1;
    (byFulfillment[fk] ??= zero())[st] += 1;
  }
  const evaluated = all.full + all.partial + all.masked;
  return {
    ...all, total: rows.length, byShipping, byFulfillment,
    pctFull: evaluated ? Math.round((all.full / evaluated) * 100) : null,
  };
}
