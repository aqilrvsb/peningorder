# AJWA key-in + AL KAUSSAR sheet automation — design

Date: 2026-12-06 · Size: project · Status: awaiting owner approval
Source of rules: `E:\Project\Project-SusuAjwa\kerja\PROCESS_RUNBOOK.md` (Parts A, B, C). This design turns that
runbook into PeningOrder edge functions + pg_cron so no one has to type "process".

## Why
The owner (akhirulnaim) runs "process" by hand: key AJWA orders into Bizapp, then update the AL KAUSSAR Google
Sheet. Goal: PeningOrder does it on a schedule; the owner only decides the held cases.

## Already automatic (verified 2026-12-06, no work)
- AJWA tracking: `jnt-track-sync` every 4 h (8/8 recent runs succeeded, 0 errors).
- KAUSSAR status in PeningOrder: ParcelDaily webhooks (42/42 Success orders came from a Delivered webhook, 23 remitted).

## Verified facts (Playwright recon 2026-12-06, no order created — save requests were intercepted and aborted)
- Bizapp API base: `POST https://web.bizapp.my/jomtrack_web/www/jomtrack/examples/inline-pages/apigeneratorweb.php?api_name=<NAME>&TX=<rand>`, form-urlencoded, responses may start with a BOM.
- Login: `TRACK_LOGIN` (DOMAIN, username, password, platform=BROWSER, regid) → `MYTOKEN`, `MYTOKEN2`. Token changes every login → log in once per run.
- Save: `TRACK_SAVE_ORDER_MULTIPLE_NEW` with pid=2305002, name, address, hpno, productid1..20, quantity1..20, sellingprice,
  actualpaidtostockistprice = shouldpayingprice = Σ agentprice, totalweight = Σ weight, noteawb, jenispenghantaran
  (CODK for COD, POS for CASH), kosposaddtosellingprice_checkbox (1 for CODK, 0 for POS), tarikhsubmit dd/mm/yyyy,
  RANDOMBATCHSUBMISSION `<pid>_<rand>`, TOKEN; all other fields empty/0 as captured.
- Product data: `TRACK_GET_PRODUCT_INFO` (pid, productid, TOKEN) → agentprice + weight. Today: COMBO A/C 61/800, COMBO D/F 91/1900, AT-K2 / AT-K2-COCO 31/400.
- Pending list: `TRACK_LIST_PENDINGTRACKINGNO_1000RECORDS`; done list by keyword: `TRACK_LIST_DONETRACKINGNO_BYKEYWORD` (dupe check, HQ tracking).
- KAUSSAR sheet `1NzczfMZzUDHHkHNNX_LncT5TkCTI844Qt4RL2WWEzvo` tab "2026" is editable by link; the robot needs a Google identity.

## Approaches
| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | Edge functions call the Bizapp API / Google Sheets API directly; pg_cron schedules | No browser, cheap, runs inside Supabase; must track Bizapp API changes |
| B | Run the existing Playwright scripts on a Railway worker | Re-uses proven scripts; monthly cost, heavy, breaks when Bizapp's page changes |

## Design
### 1. `ajwa-keyin` (pg_cron every 5 h)
- Picks AJWA orders of owner 95f2d1be…: `delivery_status='Pending'`, no tracking, `pospada_date is null`, not yet keyed.
- Mapping bundle → Bizapp products + AWB note = runbook A2 table, from the bundle name's box counts (ASLI/ORIGINAL = susu, COKLAT = coco). Price = total_sale exactly.
- **Held, never keyed, listed in the WhatsApp report:** unknown mix, RM0, same pack for the same phone by another agent recently (dupe), CASH until the owner approves the receipt (see 4), name/phone already in the Bizapp pending list.
- Duplicate-safety: lock the order row before the save call; after save find the Bizapp # in the pending list by name + phone; a save with an unclear result is never retried automatically — it is held for the owner.
- After a key-in (runbook A4): Shipped, date_processed today, seos "Dah key in Bizapp #id - tunggu tracking HQ"; Bizapp # stored in a new column.
- Every run also does A5: keyed orders without tracking → look up HQ tracking in Bizapp → write tracking_number (then `jnt-track-sync` takes over).
- Rollout: first runs are **dry** (report what it would key, no save); the owner compares, then it goes live.

### 2. `kaussar-sheet-sync` (pg_cron every 4 h)
- Google Sheets API with a service account; rows matched by tracking (col C); writes exact cells, so sheet filters don't matter.
- Appends new shipped KAUSSAR orders (A–I); updates J/K/L/M per runbook B1 rules from `webhook_logs`; J&T failure reasons via tracking.my (same code as `jnt-track-sync`).
- Never writes rows 1–3, column N (Finance) or O; verifies the box maths after writing.

### 3. Report
One WhatsApp to the owner per run (PeningBot gateway): holds needing a decision, call list, keyed table, remit batch, new sheet rows, HQ issues. Format = runbook Part C.

### 4. CASH receipts (owner decides: a or b)
- (a) recommended: CASH AJWA orders show a "Resit OK → Key-in" button in PeningOrder; tapping it keys that order in at once.
- (b) AI reads the receipt (amount = total_sale, payee KDV HOLDING) and only holds mismatches.

## Secrets
Bizapp user/password and the Google service-account key live only in Supabase edge-function secrets — never in code, files or memory.

## Left to the builder
Exact column names, report wording, retry/back-off timings, sheet-row append position (below last data row).
