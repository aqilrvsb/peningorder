# AJWA key-in + AL KAUSSAR sheet automation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two scheduled edge functions replace the manual "process": `ajwa-keyin` keys pending AJWA orders into Bizapp (every 5 h), `kaussar-sheet-sync` keeps the AL KAUSSAR Google Sheet in step (every 4 h).

**Architecture:** Pure rules live in a `logic.ts` per function, written in erasable-only TypeScript so `node --test` runs them locally and Deno runs them in Supabase. `index.ts` does the I/O: DB, Bizapp form-API, the Apps Script sheet proxy, tracking.my, PeningBot WhatsApp. pg_cron calls each function with `x-cron-secret`. Every run writes one row to `ops_automation_log`.

**Tech Stack:** Supabase Edge Functions (Deno, supabase-js 2), pg_cron + pg_net, Bizapp `apigeneratorweb.php` form API, Google Apps Script web app (Sheets API v4 advanced service), node:test for local tests.

**Spec:** `docs/superpowers/specs/2026-12-06-ajwa-kaussar-automation-design.md`. The rules come from `E:\Project\Project-SusuAjwa\kerja\PROCESS_RUNBOOK.md` (Parts A, B, C).

## Global Constraints

- Owner `95f2d1be-6608-4456-a721-9c0b6807bc63` only. AJWA = bundle name `ilike '%ajwa%'` and `skip_courier=true`. KAUSSAR = bundle name `ilike '%kaussar%'`.
- Bizapp `pid=2305002`. Our own Bizapp orders have `createdbypenggunaid='USERAJWA'`.
- Price sent = `total_sale` exactly (2 decimals). Never add postage.
- AWB note = the exact PeningOrder mix, `"<S>susu <C>coco"` (drop a 0 part, e.g. `"8 coco"`). Empty when the combo already equals the mix. ASLI/ORIGINAL = susu, COKLAT = coco; never swap them.
- COD → `jenispenghantaran=CODK`, `kosposaddtosellingprice_checkbox=1`. CASH → `POS`, checkbox `0`. No receipt check (owner 2026-12-06).
- Bizapp name = name_customer, uppercase, trimmed, with spaces collapsed (nothing else changed).
- hpno = digits only, starting `60`.
- Address is one uppercase line, keeping all content, cleaned in this order:
  - newlines → `", "`
  - `" , "` / `","` → `", "`
  - trailing `MALAYSIA` and dots removed
  - postcode: if present, make sure it is preceded by `", "`; if missing, insert it before the city (or append `", <postcode> <city>"`)
  - state: if present (with aliases, e.g. PULAU PINANG/PENANG, KUALA LUMPUR), make sure it is preceded by `", "`; otherwise append `", <state>"`
  - (Susu Ajwa session, 2026-12-06, real examples in the Task 1 tests)
- Price tiers: RM100 = 4 boxes, RM150 = 6, RM200 = 8. A box count/price pair outside this, or `total_sale <= 0`, is held (never guessed).
- Dupe search keyword = the phone without the `60`/`0` prefix. Hold when either is found:
  - a done-list order by another agent (`createdbypenggunaid != 'USERAJWA'`) within 7 days
  - a USERAJWA order with the same phone and the same products within 7 days
- Also hold when the name or phone is already in our pending list.
- Sheet: tab `2026`, Table "TRACKING ORDER" (header row 6). Never write rows 1–6, column N (Finance) or O. The proxy enforces this too. Values are written RAW: dates as text `dd/mm/yyyy`, phone as text `60…`, Jualan as a number.
- Secrets only in `platform_secrets` (RLS, superadmin-only): `bizapp_ajwa {username,password}`, `kaussar_sheet {url,secret}`. Config row `ajwa_kaussar_automation {notify_phone, ajwa_live, kaussar_live}`. Never in code, git, files or memory.
- Auth: header `x-cron-secret` = `platform_secrets.cron_secret.secret`. `?dry=1` forces dry. When the live flag is false, the run is dry.

## Review Focus

1. A save whose result is unclear (timeout, non-JSON) must never be retried automatically. The row stays locked (`bizapp_order_id='LOCK:<run>'`), and the next runs report it as a hold, never re-key it.
2. A bundle name in an unexpected word order or with Malay number words (`AJWA 4 KOTAK COKLAT 2 KOTAK ASLI`, `AJWA COKLAT EMPAT KOTAK`, `AJWA ORIGINAL 6 KOTAK COKLAT 2 KOTAK`) must parse to the right mix. Anything that doesn't parse is held, never guessed.
3. An order already in Bizapp (pending list, or the done list by phone within 3 days by USERAJWA) must not be keyed again, even when our DB missed the update.
4. Someone edits the sheet while the sync runs, or the Table has trailing blank rows: rows are matched by tracking in column C. The append refuses when the Table end ≠ the last data row, and the run reports it.
5. A KAUSSAR parcel that failed and was then delivered must show `Sampai … - selepas gagal hantar Nx (dates)`, not `Gagal hantar`. A remitted COD gets `✔ COD` plus the remit time in M in the same write.

---

### Task 1: AJWA rules (`logic.ts`)

**Files:**
- Create: `supabase/functions/ajwa-keyin/logic.ts`
- Test: `supabase/functions/ajwa-keyin/logic.test.ts` (run with `node --test`)

**Interfaces:**
- Produces:
  - `parseMix(bundleName: string): { susu: number; coco: number } | null`
  - `planCombo(mix): { products: string[]; note: string } | null`
    - Product ids: COMBO A `16573902`, C `16675224`, D `16675720`, F `16675227`, AT-K2 `16573882`, AT-K2-COCO `16573885`.
  - `bzName(s)`, `bzPhone(s): string | null`, `bzAddress(row: {address_customer, postcode_customer, city_customer, state_customer}): string`
  - `saveForm(o: SaveInput): Record<string,string>`
    - `SaveInput = {name, address, hpno, products, note, price, cod, agent, weight, date: 'dd/mm/yyyy', token, rand}`
    - Returns all fields exactly as in the captured request: productid/quantity 1..20 with empty strings for unused slots, `quantity<n>='1'` for used slots.
  - `dupeHits(list: BzOrder[], phone, products: string[], now: Date): BzOrder[]`
    - `BzOrder = {id, customername, hpno, transactiondate, trackingno, productid, productid2, productname, createdbypenggunaid, noteonawb}`
    - `transactiondate` looks like `'06/12/2026 11:58 AM'`
  - `phoneKey(p): string` gives the phone without the `60`/`0` prefix
  - `tierOk(mix, price): boolean`

- [ ] **Step 1: Write the failing tests**
  - `parseMix`:
    - `'AJWA 4 KOTAK ASLI 2 KOTAK COKLAT'` → `{susu:4,coco:2}`; `'AJWA 4 KOTAK COKLAT 2 KOTAK ASLI'` → `{4 coco,2 susu}`
    - `'AJWA 5 ORIGINAL 3 COKLAT'` → 5/3; `'AJWA ORIGINAL 6 KOTAK COKLAT 2 KOTAK'` → 6/2
    - `'AJWA COKLAT EMPAT KOTAK'` → 0/4; `'AJWA ORIGINAL ENAM KOTAK'` → 6/0
    - `'AJWA SPECIAL'` → `null`
  - `planCombo` returns every row of runbook table A2:
    - 4/0 → A, `''`; 2/2 → C, `''`; 3/1 → C, `'3susu 1coco'`; 0/4 → C, `'4 coco'`
    - 6/0 → D, `''`; 3/3 → F, `''`; 5/1 → D, `'5susu 1coco'`; 4/2 → F, `'4susu 2coco'`; 0/6 → F, `'6 coco'`
    - 8/0 → D+AT-K2, `''`; 7/1 → D+AT-K2; 6/2 → D+AT-K2-COCO; 5/3 → F+AT-K2; 4/4 → F+AT-K2-COCO; 0/8 → F+AT-K2-COCO, `'8 coco'`
    - 3/5 → `null`; 2/0 → `null`
  - `bzPhone`: `'0123456789'` → `'60123456789'`, `'+60 12-345 6789'` → `'60123456789'`, `'12345'` → `null`
  - `phoneKey('60123000001')` → `'123000001'`
  - `bzAddress` (the Susu Ajwa examples):
    - `'23 TAMAN X,LORONG Y 3,JALAN KUALA KEDAH\nALOR SETAR,KEDAH,MALAYSIA'` with postcode `05400`, city `Alor Setar`, state `Kedah` → `'23 TAMAN X, LORONG Y 3, JALAN KUALA KEDAH, 05400 ALOR SETAR, KEDAH'`
    - `'NO 1 BLOK Z X JALAN Y,31000 BATU GAJAH ,PERAK '` → `'NO 1 BLOK Z X JALAN Y, 31000 BATU GAJAH, PERAK'`
    - `'PT 1 TAMAN X KAMPUNG Q 16450 KETEREH KELANTAN'` → `'PT 1 TAMAN X KAMPUNG Q, 16450 KETEREH, KELANTAN'`
    - `'NO 1 JALAN A'` with 43000/Kajang/Selangor → `'NO 1 JALAN A, 43000 KAJANG, SELANGOR'`
  - `tierOk({susu:6,coco:2}, 200)` → true; `tierOk({susu:4,coco:2}, 100)` → false; `tierOk(_, 0)` → false
  - `saveForm`: COD → `CODK`/`'1'`, CASH → `POS`/`'0'`; `sellingprice='200.00'`; `productid2='16573882'`, `quantity2='1'`, `productid3=''`, `quantity3=''`; `totalweight='2300'` for D+AT-K2
  - `dupeHits`:
    - keeps another agent's order with the same phone tail from 3 days ago
    - drops one from 10 days ago
    - keeps a USERAJWA order with the same products from 2 days ago
    - drops a USERAJWA order with different products

- [ ] **Step 2: Run** `node --test supabase/functions/ajwa-keyin/` → FAIL (module missing)
- [ ] **Step 3: Implement `logic.ts`**
  - `parseMix`: tokenise and drop `AJWA`/`KOTAK`. Map the Malay numbers SATU..LAPAN. If the first token is a number, pairs are (NUM, FLAVOUR); otherwise (FLAVOUR, NUM). It must alternate exactly, or return null.
- [ ] **Step 4: Run** `node --test supabase/functions/ajwa-keyin/` → all PASS
- [ ] **Step 5: Commit** `feat(ajwa-keyin): pure key-in rules + tests`

### Task 2: KAUSSAR rules (`logic.ts`)

**Files:**
- Create: `supabase/functions/kaussar-sheet-sync/logic.ts`
- Test: `supabase/functions/kaussar-sheet-sync/logic.test.ts`

**Interfaces:**
- Produces:
  - `parcelState(ev: Ev[], remit: Remit | null, failReason: string | null, payment: 'COD'|'CASH'): { B: string; J: string; K: string; L: string; M: string }`
    - `Ev = {sg, st, at: Date}` (STATUS_UPDATED only); `Remit = {at: Date}` (remittedAt).
  - `newRow(o: KOrder, s: ParcelState): (string|number)[]` returns 13 values, A..M.
  - `cellPatches(rowNo: number, current: string[], want: ParcelState): {row, col, values}[]` covers only B and J..M that differ. It never emits col ≥ 14 and never emits a block for rows < 7.
- Rules (runbook B + Susu Ajwa 2026-12-06; times = `webhook_logs.created_at` in MYT, hub code taken from the status text):
  - No event → J `'Menunggu pickup J&T'`, K `'Menunggu pickup'`.
  - Picked up → B = first pickup `dd/mm/yyyy`. B is written only when the sheet cell is blank. Latest event Picked up → J `'Diambil J&T - hub X (dd/mm HH:MM)'`, K `'Dalam perjalanan'`.
  - On Delivery again after a failure → J `'Sedang dihantar hari ini dd/mm (cubaan ke-N+1). Gagal hantar Nx: <reason> (dates)'`; K stays `'Gagal hantar'`.
  - Return → J `'Return dd/mm: <reason>'`, M `''`.
  - Rows already final in the sheet (K `Sampai` or `Return`) keep their J (old format allowed); only L/M are patched. Column A of existing rows is never rewritten.
  - `In transit` "arrived hub X" → `'Sampai di hub X (dd/mm HH:MM)'`; "departed to hub X" → `'Dalam perjalanan - ke hub X (dd/mm HH:MM)'`; K `'Dalam perjalanan'`.
  - `On Delivery` → `'Sedang dihantar hari ini dd/mm (HH:MM)'`, K `'Dalam perjalanan'`.
  - `Delivered` → `'Sampai dd/mm (HH:MM)'`, plus `' - selepas gagal hantar Nx (dd/mm, …)'` when any failure came first; K `'Sampai'`.
  - A `Problematic Processing` with no later Delivered → `'Gagal hantar Nx: <reason> (dates)'`, with `' - <DP>'` when the reason gives one; K `'Gagal hantar'`.
  - Return group → K `'Return'`, L `'-'`.
  - L: CASH `'✔ CASH'`; COD delivered `'Tunggu remit'`; remitted `'✔ COD'`; else `''`.
  - M: `✔ COD` → remit `dd/mm/yyyy HH:MM` (MYT); `✔ CASH` → `'Rujuk Resit'`; else `''`.
- [ ] **Step 1: Write the failing tests**
  - one test per rule above, using event fixtures shaped like the real `webhook_logs` rows (e.g. `st: 'Parcel has arrived hub PJS900'`)
  - `cellPatches` leaves a matching row untouched (`[]`) and never returns col 14/15
  - `newRow` gives G `'60…'` text, E a number, I `receipt_payment_url` for CASH else `'-'`
- [ ] **Step 2: Run** `node --test supabase/functions/kaussar-sheet-sync/` → FAIL
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** → PASS
- [ ] **Step 5: Commit** `feat(kaussar-sheet-sync): sheet status rules + tests`

### Task 3: DB + secrets

**Files:**
- Create: `supabase/migrations/20261206120000_ajwa_kaussar_automation.sql`

- [ ] **Step 1: Write the migration**
  - `customer_purchases.bizapp_order_id text` (null = not keyed; `'LOCK:<run>'` = save in flight/unclear; else the Bizapp #)
  - `customer_purchases.bizapp_keyin jsonb`, a snapshot `{bundle_id, products, note, price, jenis, keyed_at}`. Each run flags rows whose `bundle_id` or `total_sale` changed since key-in (top of the report).
  - table `ops_automation_log(id bigserial pk, job text, dry bool, summary jsonb, created_at timestamptz default now())` with RLS on and no policies
- [ ] **Step 2: Apply.** Try `apply_migration`. If the panel declines, the owner runs the file in the SQL Editor ([[reference_supabase_mcp_confirm]]).
- [ ] **Step 3: Insert the secret and config rows with `execute_sql`.**
  - Values come from the runbook env line and the proxy secret file; never echo them.
  - Live flags start `false`.
- [ ] **Step 4: Verify.** `select key from platform_secrets` lists the 3 keys; the column and the table exist.
- [ ] **Step 5: Commit** the migration.

### Task 4: `ajwa-keyin` edge function

**Files:**
- Create: `supabase/functions/ajwa-keyin/index.ts`

**Interfaces:**
- Consumes: Task 1 exports.
- Produces: `POST /ajwa-keyin[?dry=1]`, which returns `{dry, keyed[], held[], tracking[], errors[], report}`.

- [ ] **Step 1: Implement the run, in this order.**
  1. Auth.
  2. Load config.
  3. `TRACK_LOGIN` once.
  4. Run A5 first: for each row with `bizapp_order_id` set (not LOCK) and no tracking, call `TRACK_LIST_DONETRACKINGNO_BYKEYWORD` with the Bizapp #. A row with `id` = that # and a 12-digit `trackingno` → write `tracking_number` (guard: owner, empty tracking, status in Pending/Shipped).
  5. Pick the candidates: `delivery_status='Pending'`, empty tracking, `pospada_date is null`, `bizapp_order_id is null`.
  6. For each candidate:
     - Hold if: parse/plan null; `total_sale<=0`; bad phone; a same-phone order in the pending list; a USERAJWA done-list order for the phone in the last 3 days; `sameDayDupe` hits.
     - Otherwise, if dry, report what it would key.
     - If live:
       - set `bizapp_order_id='LOCK:'+run`, guarded `is null`, and require 1 row
       - `TRACK_GET_PRODUCT_INFO` for each product, then sum the agentprice and weight
       - `TRACK_SAVE_ORDER_MULTIPLE_NEW`
       - find the new # in the pending list by phone, then name
       - on success: write `bizapp_order_id`, `delivery_status='Shipped'`, `date_processed=today MYT`, `seos='Dah key in Bizapp #<id> - tunggu tracking HQ'`
       - on an unclear result: keep the LOCK and add a hold
  7. Write the log row, then send WhatsApp when the run has anything to report.
- [ ] **Step 2: Deploy** (verify_jwt false; own cron auth). Run `?dry=1` and check its list against the live pending AJWA orders by hand (bundle → combo/note, price, CODK/POS).
- [ ] **Step 3: Regression against history.**
  - Send `POST ?dry=1&verify=1` with body `{"pairs":[[id_sale, bizId], …]}`, built from `kerja\day3\known.json` entries keyed since 01/11/2026 (after HQ's last combo-id change). Batch them so each call stays under 150 s.
  - The function rebuilds each order's form from today's DB row and compares it with the Bizapp done-list record: name, hpno, productid/productid2, noteonawb, actualsellingprice, jenispenghantaran.
  - It returns mismatch counts plus field-level diffs, with letters/digits masked, so no customer data leaves Supabase.
  - Target: 0 unexplained mismatches. Allowed exceptions are mix changed after key-in, owner special notes, and orders edited later.
- [ ] **Step 3: Commit** `feat(ajwa-keyin): scheduled Bizapp key-in (dry by default)`

### Task 5: `kaussar-sheet-sync` edge function

**Files:**
- Create: `supabase/functions/kaussar-sheet-sync/index.ts`

**Interfaces:**
- Consumes: Task 2 exports. Proxy ops `read` / `write {blocks}` / `append {rows}`, plus `target:'test'` for the private test copy.
- Produces: `POST /kaussar-sheet-sync[?dry=1][&target=test]`, which returns `{appended[], patched[], box, errors[]}`.

- [ ] **Step 1: Implement.**
  1. Auth.
  2. Read the sheet.
  3. Load the KAUSSAR orders with tracking (not Cancelled), their webhook events and their remits.
  4. Pull tracking.my reasons only for parcels whose latest group is Problematic Processing.
  5. Build appends for trackings not in column C, and `cellPatches` for existing rows.
  6. When live: append, then write.
  7. Re-read and check the box: `Total = Σ E`; `Collection = CASH + COD Sampai`; `Remaining = COD not Sampai/Return`.
  8. Write the log, then send WhatsApp.
- [ ] **Step 2: Deploy. Run `?target=test` (live on the test copy).** Confirm:
  - the new rows sit inside the Table
  - `✔` renders correctly
  - N/O are untouched
  - the box maths match
- [ ] **Step 3: Commit** `feat(kaussar-sheet-sync): scheduled sheet sync via Apps Script proxy`

### Task 6: Go live + schedule

- [ ] **Step 1:** Schedule the cron jobs:
  - `ajwa-keyin-5h` at `0 */5 * * *`, timeout 150000
  - `kaussar-sheet-sync-4h` at `30 */4 * * *` (offset from `jnt-track-sync`, which shares tracking.my)
- [ ] **Step 2:** Turn on `kaussar_live` once the test copy passes. Turn on `ajwa_live` once the owner accepts a dry report.
- [ ] **Step 3:** Update the runbook pointer, the memory, and the spec status. Delete `.playwright-mcp/bz_*` and the test sheet copy.
- [ ] **Step 4:** Commit and push.
