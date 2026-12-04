# Problem-parcel Alert Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Newly problematic Shipped orders blink in Logistic → Pending Tracking until that person opens the tab, and a blinking count badge on the sidebar "Pending Tracking" menu shows how many are new.

**Architecture:** A Postgres trigger stamps `customer_purchases.problem_at` whenever `seos` changes to a problem text (covers every webhook / sync writer). Each user's last visit is `profiles.problem_seen_at`, set by RPC `mark_problems_seen()` which returns the previous value. A React Query hook counts new problems for the sidebar; the tab highlights rows with `problem_at > previous seen`.

**Tech Stack:** Supabase Postgres (trigger, SQL function), React 18 + TanStack Query + Tailwind (shadcn tokens).

**Spec:** docs/superpowers/specs/2026-12-04-problem-parcel-alert-design.md

## Global Constraints

- Problem word list (identical to the 3 client copies): `problem|failed|gagal|unsuccess|unable|reject|reschedul|not available|no answer|wrong address|attempt|tidak dapat|return` (case-insensitive).
- "New" = `delivery_status = 'Shipped'` AND `problem_at` not null AND (`problem_seen_at` is null OR `problem_at > problem_seen_at`).
- Marketer: own orders only (`marketer_id_staff = profile.idstaff`); client (owner) and logistic: all tenant orders (RLS scopes the tenant).
- Badge refresh: every 5 minutes + on window focus. Blink respects `prefers-reduced-motion` (`motion-safe:`).
- Launch backfill: current Shipped + problematic orders get `problem_at = now()`.
- No test runner in this repo: DB behaviour is verified with SQL in a rolled-back `DO` block; UI with `npx tsc`, `npx eslint <file>` (no new problems vs HEAD) and `npx vite build`.

## Review Focus

1. A new problem order dated **before the tab's date range** (e.g. 28 Nov opened on 2 Dec) — must still appear and blink, otherwise opening the tab silently marks it seen. → Task 3 merges new-problem orders regardless of date range.
2. React StrictMode double-running the mount effect — the second `mark_problems_seen()` call would return "now" and nothing would blink. → Task 3 guards with a ref.
3. Pending Tracking item hidden inside a **collapsed group / collapsed sidebar / mobile drawer** — badge must still be visible. → Task 2 shows the count on the group header, the collapsed icon and the mobile menu button.
4. Same text re-sent by a webhook — must NOT re-blink. → Task 1 trigger fires only when `seos IS DISTINCT FROM OLD.seos`.
5. Order goes Success/Return after being flagged — must stop counting. → `delivery_status = 'Shipped'` in both the count and the tab.

---

### Task 1: Database — problem_at stamp, seen marker, RPC, backfill

**Files:**
- Create: `supabase/migrations/20261204120000_problem_parcel_alert.sql` (applied via Supabase MCP `apply_migration`; if the panel declines, give the owner the SQL for the SQL Editor)

**Interfaces:**
- Produces: column `customer_purchases.problem_at timestamptz`; column `profiles.problem_seen_at timestamptz`; `public.mark_problems_seen() returns timestamptz` (returns the PREVIOUS value, sets now()); partial index on `problem_at`.

- [ ] **Step 1:** Write the migration: two `add column if not exists`; trigger function `public.stamp_problem_at()` (BEFORE UPDATE OF seos, FOR EACH ROW: if `NEW.seos IS DISTINCT FROM OLD.seos AND coalesce(NEW.seos,'') ~* '<word list>'` then `NEW.problem_at := now()`); `mark_problems_seen()` as `language sql security definer set search_path = public` using a data-modifying CTE on `profiles where id = auth.uid()`; `revoke ... from public, anon; grant execute ... to authenticated`; `create index if not exists ... (problem_at) where problem_at is not null`; backfill `update customer_purchases set problem_at = now() where delivery_status='Shipped' and seos ~* '<word list>'` (expect 5 rows today).
- [ ] **Step 2:** Apply it, then verify in a rolled-back block on one Shipped non-problem order: set seos to `'J&T: Failed delivery attempt 1x: test'` → `problem_at` not null; set it again to the same text → `problem_at` unchanged; set to `'In transit'` → unchanged. `RAISE EXCEPTION` with the three values so nothing is kept.
  Expected: `stamped=<ts> same=<same ts> nonproblem=<same ts>`.
- [ ] **Step 3:** `select count(*) from customer_purchases where problem_at is not null` → 5.
- [ ] **Step 4:** Commit the migration file.

### Task 2: Sidebar badge

**Files:**
- Create: `src/hooks/useNewProblemCount.ts`
- Modify: `src/components/layout/Sidebar.tsx` (group items render ~l.389-399, group header ~l.369-385)
- Modify: `src/components/layout/DashboardLayout.tsx` (mobile menu button ~l.71-77)

**Interfaces:**
- Produces: `useNewProblemCount(): number` — React Query key `['new-problem-count', userId]`, `refetchInterval: 300_000`, `refetchOnWindowFocus: true`, enabled only for roles client / marketer / logistic. Reads `profiles.problem_seen_at` for `user.id`, then `customer_purchases` `select('id', { count: 'exact', head: true })` with the Global "New" rule (+ marketer filter). Exported const `NEW_PROBLEM_QUERY_KEY = 'new-problem-count'` for invalidation.
- Produces: `PENDING_TRACKING_PATH = '/dashboard/logistics/pending-tracking'`.

- [ ] **Step 1:** Implement the hook.
- [ ] **Step 2:** Sidebar: on the Pending Tracking item show a red pill `count` with `motion-safe:animate-pulse` when count > 0; on its group header show the same pill when the group is collapsed or the sidebar is collapsed (as a dot on the icon when collapsed).
- [ ] **Step 3:** DashboardLayout: red dot on the mobile Menu button when count > 0.
- [ ] **Step 4:** `npx tsc --noEmit -p tsconfig.app.json | grep -E "useNewProblemCount|Sidebar|DashboardLayout"` → nothing; `npx eslint` on the 3 files → no new problems vs HEAD.
- [ ] **Step 5:** Commit.

### Task 3: Pending Tracking — blink new rows, include out-of-range ones, mark seen

**Files:**
- Modify: `src/components/logistic/LogisticPendingTracking.tsx`
- Modify: `tailwind.config.ts` (keyframes `problem-blink`: background `hsl(var(--destructive) / 0.15)` ↔ transparent, 1.2s infinite; animation `problem-blink`)

**Interfaces:**
- Consumes: `mark_problems_seen()` (Task 1), `NEW_PROBLEM_QUERY_KEY` (Task 2).

- [ ] **Step 1:** On mount (ref-guarded), `rpc('mark_problems_seen')` → store result in state `visitSeenAt: string | null | undefined` (undefined = loading), then `invalidateQueries({ queryKey: [NEW_PROBLEM_QUERY_KEY] })`.
- [ ] **Step 2:** Second query (enabled when `visitSeenAt !== undefined`): Shipped orders with `problem_at` newer than `visitSeenAt` (or not null if null), same select as the main query, no date filter; merge into `orders` by `id`.
- [ ] **Step 3:** `isNew(o)` per the Global rule against `visitSeenAt`; new rows get `motion-safe:animate-problem-blink` + a small red "BARU" pill by the status; new rows sort first; the Total Problematic box shows `(<n> baru)` when n > 0.
- [ ] **Step 4:** tsc / eslint (no new problems vs HEAD) / `npx vite build` → `✓ built`.
- [ ] **Step 5:** Commit, push, confirm the live chunk contains `mark_problems_seen`.
