# AJWA key-in + AL KAUSSAR sheet automation — design

Date: 2026-12-06 · Size: project · Status: approved by owner 2026-12-06 (CASH: key in directly, no receipt check)
· **Built 2026-12-06:** `kaussar-sheet-sync` LIVE (`kaussar_live=true`, cron `kaussar-sheet-sync-4h` `30 */4 * * *`);
`ajwa-keyin` scheduled DRY (cron `ajwa-keyin-5h` `0 */5 * * *`). `ajwa_live` waits for the owner to accept a dry report;
`notify_phone` is empty, so reports go only to `ops_automation_log` until the owner gives a number.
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
- KAUSSAR sheet `1NzczfMZzUDHHkHNNX_LncT5TkCTI844Qt4RL2WWEzvo` tab "2026" is a Sheets Table "TRACKING ORDER" (header row 6); box formulas use open ranges (E7:E); locale en_US; old dates are a mix of text and wrongly-parsed dates, so the robot writes text.

## Approaches
| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | Edge functions call the Bizapp API / Google Sheets API directly; pg_cron schedules | No browser, cheap, runs inside Supabase; must track Bizapp API changes |
| B | Run the existing Playwright scripts on a Railway worker | Re-uses proven scripts; monthly cost, heavy, breaks when Bizapp's page changes |

## Design
### 1. `ajwa-keyin` (pg_cron every 5 h)
- Picks AJWA orders of owner 95f2d1be…: `delivery_status='Pending'`, no tracking, `pospada_date is null`, not yet keyed.
- Mapping bundle → Bizapp products + AWB note = runbook A2 table, from the bundle name's box counts (ASLI/ORIGINAL = susu, COKLAT = coco). Price = total_sale exactly.
- **Held, never keyed, listed in the WhatsApp report:** unknown mix, RM0, same pack for the same phone by another agent recently (dupe), name/phone already in the Bizapp pending list. CASH orders are keyed directly (jenis POS) — owner 2026-12-06: "anggap sahaja cash, tak perlu baca".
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

### 4. CASH receipts
Decided 2026-12-06: no receipt check. CASH = jenis POS, keyed like any other order.

## Google identity (changed 2026-12-06 during build)
Google Cloud console is blocked for the owner's Google account until 2-step verification is on, so there is no service account. Instead:
- A standalone **Apps Script web app**, "PeningOrder - Kaussar Sheet Proxy", runs as the owner's Google account. It holds the Sheets scope only.
- It is a guarded proxy:
  - every call needs a shared secret
  - it writes only rows ≥ 7 and columns A–M, so never the box rows 1–6 or Finance N / O
  - values are RAW, so text stays text
  - new rows are appended **inside** the Sheets Table "TRACKING ORDER" (Sheets API `appendCells` with tableId), so the shared filter covers them
- `target:"test"` points it at a private copy of the sheet, used for end-to-end tests.

## Rules added from the Susu Ajwa session (2026-12-06)
- Dupe: search the phone without 60/0. Hold if another agent keyed it within 7 days, or our own USERAJWA order has the same phone and the same products within 7 days.
- Price tiers: RM100 = 4, RM150 = 6, RM200 = 8 boxes. Anything else, or RM0, is held.
- Address format: see plan Global Constraints. Bizapp # is matched by phone and name, then re-checked once HQ tracks.
- A key-in snapshot is kept, so a bundle or price change after key-in is flagged at the top of the report.
- KAUSSAR:
  - J = "Diambil J&T - hub X" after pickup.
  - After a failed attempt, K stays "Gagal hantar" until Sampai/Return.
  - Already-final rows keep their old-format J.
  - B is filled only when blank, and A is never rewritten.
  - CASH rows get ✔ CASH + "Rujuk Resit" from the moment they are added.

## Secrets
Bizapp user/password and the sheet-proxy URL + secret live only in `platform_secrets` (RLS, superadmin-only, the same place as the gateway and Meta tokens) — never in code, files, git or memory.

## Left to the builder
Exact column names, report wording, retry/back-off timings, sheet-row append position (below last data row).
