# Problem-parcel alert (blinking new problematic orders) — design

Date: 2026-12-04 · Size: small change · Status: awaiting owner approval

## Intent and why
When a courier update (ParcelDaily / Ninja Van / Pos Laju webhook, or the 4-hourly J&T sync) turns a
Shipped order's courier status into a problem (failed attempt, no one home, reschedule, return…), the
marketer must notice it fast and call the customer the same day. Goal: **lower the return rate**.

## Goals
- Each order that *newly* became problematic blinks in Logistic → Pending Tracking until that person
  has opened the tab once; then it goes back to normal.
- A later problem update on the same order (status text changes again) makes it blink again.
- The sidebar menu "Pending Tracking" shows a red blinking badge with the number of new problem
  parcels, visible from any page right after login (owner picked option B).

## Non-goals
- No WhatsApp / push notification (could come later).
- No change to what counts as "problematic" (same word list as today).

## Anti-goals
- Must not blink for orders that are no longer in Pending Tracking (Success / Return / Cancelled).
- One person opening the tab must not clear the alert for another (owner opening ≠ marketer saw it).

## Approaches considered
| | Approach | Trade-off |
|---|---|---|
| A | Blink inside the tab only | Simplest, but a marketer who never opens the tab never knows |
| **B (picked)** | **Blink inside the tab + blinking count badge on the sidebar menu** | Slightly more work; reaches the marketer anywhere in the app |

## Design (decided)
1. **When it became a problem** — new column `customer_purchases.problem_at timestamptz`. A DB trigger
   (BEFORE UPDATE OF seos) sets `problem_at = now()` when `seos` changes to a different text that
   matches the problem word list. One trigger covers every writer (webhooks, J&T sync, manual sync
   button) without touching the edge functions.
2. **What each person has seen** — new column `profiles.problem_seen_at timestamptz`, set to now() by a
   small SECURITY DEFINER RPC `mark_problems_seen()` (own row only).
3. **"New" problem** = `delivery_status = 'Shipped'` and `problem_at > problem_seen_at` (or seen is null),
   within the orders that person can see in Pending Tracking (marketer: own orders; owner/logistic: all).
4. **Pending Tracking tab** — on open, keep the previous `problem_seen_at` for this visit, highlight new
   rows (pulsing red background + "BARU" pill, `motion-safe` so reduced-motion users get a static
   highlight), show "N baru" on the Total Problematic box, then call `mark_problems_seen()`.
5. **Sidebar badge** — red pill with the count, pulsing, on "Pending Tracking"; refreshes every 5 min and
   on window focus; on mobile the menu button also shows a red dot.

## Builder's calls (owner can override)
- **Launch:** backfill `problem_at` for the orders that are problematic right now (5 Shipped orders
  today) so they blink once for everyone on first open.
- Badge refresh every 5 minutes (not realtime) — enough for a 4-hour J&T cycle and cheap.
- Applies to every tenant (SaaS feature), not only akhirulnaim.
- The problem word list now lives in the trigger too — keep it in sync with the three client copies.
