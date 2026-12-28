// Salary page — bundles paid on their own Profit Sharing % (akhirulnaim: Susu Ajwa / Al Kaussar 30%).
// One aggregate per staff per %; the page adds each order and reads the commission from it.
//
// Rules (owner):
//  - Commission = % × Collection − the full postage of the collected orders (2026-12-04).
//  - The owner's "NETT TAX" per order = (HQ % − team %) × sale + its postage.
//  - A returned COD is not a sale. A tenant may still charge part of its postage (`returnPostageRate`,
//    0 = none): off the team's commission and into the owner's NETT TAX, with no %
//    (2026-12-28: "return sepatutnya cas ... only cas half of postage" -> 0.5 for akhirulnaim).

export type BundleAgg = {
  sales: number;      // every order
  ret: number;        // returned COD
  coll: number;       // collected: Cash (even if returned) + COD Success
  cnt: number;        // collected orders
  post: number;       // postage of the collected orders
  postReturn: number; // the part of the returned COD orders' postage that is charged
  cntReturn: number;  // returned COD orders charged
  postAll: number;    // postage of every order counted as a sale (+ charged returns) — Nett Sales figures
  tax: number;        // owner's NETT TAX from collected orders (+ charged return postage)
  taxAll: number;     // the same on every order counted as a sale — NETT TAX Combine
};

export const emptyBundleAgg = (): BundleAgg =>
  ({ sales: 0, ret: 0, coll: 0, cnt: 0, post: 0, postReturn: 0, cntReturn: 0, postAll: 0, tax: 0, taxAll: 0 });

export type BundleOrder = {
  sale: number;
  postage: number;
  collected: boolean;     // counts as Collection (the page's isCollected)
  codReturn: boolean;     // a returned COD (the page's isSalaryReturn)
  ownerMarginPct: number; // HQ % − team %, 0 when the owner keeps no margin
};

export function addBundleOrder(a: BundleAgg, o: BundleOrder, returnPostageRate: number): void {
  const tax = (o.sale * o.ownerMarginPct) / 100 + o.postage;
  a.sales += o.sale;
  if (o.codReturn) {
    a.ret += o.sale;
    if (returnPostageRate > 0) {
      const charge = o.postage * returnPostageRate;
      a.postReturn += charge; a.cntReturn += 1;
      a.postAll += charge;
      a.tax += charge; a.taxAll += charge;
    }
  } else {
    a.postAll += o.postage; a.taxAll += tax;
  }
  if (o.collected) { a.coll += o.sale; a.cnt += 1; a.post += o.postage; a.tax += tax; }
}

/** The paid commission: % × Collection − postage of collected orders − postage of charged returns. */
export const bundleCommission = (a: BundleAgg, percent: number): number =>
  (a.coll * percent) / 100 - a.post - a.postReturn;

/** The Nett Sales commission: % × (sales − return) − postage; `add` = open Pospada bookings. */
export const bundleNettCommission = (a: BundleAgg | undefined, percent: number, add?: { sales: number; post: number }): number => {
  const sales = (a ? a.sales - a.ret : 0) + (add ? add.sales : 0);
  const post = (a ? a.postAll : 0) + (add ? add.post : 0);
  return (sales * percent) / 100 - post;
};

/** A tenant's returned-COD rule: charge `rate` of the postage on orders dated `from` (YYYY-MM-DD) or later. */
export type ReturnPostageRule = { rate: number; from: string };

/** The rate for one order: 0 before the rule starts, with no order date, or with no rule. */
export const returnPostageRateFor = (rule: ReturnPostageRule | undefined, dateOrder: string | null | undefined): number => {
  const d = String(dateOrder || '').slice(0, 10);
  return rule && d && d >= rule.from ? rule.rate : 0;
};
