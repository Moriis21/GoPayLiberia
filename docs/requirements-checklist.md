<p><img src="brand/GoPay%20Logo.png" alt="GoPay Liberia" width="220"></p>

# Requirements checklist

Status of every requirement in the Track 1 brief. **Where to see it** points to the demo step, the screen, and the automated test (`test/e2e.test.js`, `test/unit.test.js`).

Status key: **Done** means it works end to end against the built-in mock hub and is covered by a test unless noted. **Partly** means it is built but needs the provided Mojaloop environment to show it in full. **Live** means it was shown on the hackathon Mojaloop hub through Pivotal between 5 and 7 December 2026. The G2P hub screenshots named below are kept in the team's evidence folder, not in this repository.

## UC-1: G2P bulk disbursement

| ID | Status | Where to see it |
| --- | --- | --- |
| G2P-01 | Done | D-01 · Admin → Agencies · test "D-01" |
| G2P-02 | Done | D-01 · Admin → Users; maker and checker see different menus and actions · test "D-01" |
| G2P-03 | Done | Every query is scoped to the user's agency · test "G2P-03" |
| G2P-04 | Done | New payment batch → Download CSV / Excel template |
| G2P-05 | Done | New payment batch form (programme, period, control count, totals per currency). The batch is created as Uploaded; the maker selects Validate file |
| G2P-06 | Done | D-02 · upload `data/payroll-nov-2026-BAD.csv` · test "D-02", unit "G2P-06" |
| G2P-07 | Done | D-03 · the maker cannot approve; the checker cannot approve a batch they uploaded or submitted; rejection needs a reason |
| G2P-08 | Done (mock and live) | Mock: lookup, bulk quote, bulk transfer per payee DFSP. Pivotal: one signed sendmoney per record with party, quote and transfer stages · test "G2P through Pivotal". Live batch of 3: `01M934S2W8G1KJSBFJ3RGR3QX6`, `01M934S2W2YAPA60K1VT6SGJ2R`, `01M934SEB704B8TWC6BG6CC566` (Live Batch Hub Transfer List.jpg) |
| G2P-09 | Done (mock) · Partly (pivotal) | D-03 · upload `data/pension-arrears-OVER-LIMIT.csv` · test "G2P-E2". In pivotal mode the limit is `PIVOTAL_FUNDS_<CURRENCY>` (set it from the position shown in the hub Operation Portal) unless the central ledger API is reachable |
| G2P-10 | Done | D-04 · Export failed records → Resubmit corrected records (linked batch; rows already paid are refused) · test "D-04" |
| G2P-11 | Done | Batch → Records tab (status, Mojaloop code, plain-language reason) |
| G2P-12 | Done | Batch page tiles, by-DFSP and by-status tables · test "D-03" · Live: Live G2P Pension Run Dashboard.png (batch #6 by status and payee DFSP) |
| G2P-13 | Done | Batch → Notifications tab (simulated SMS log at each payee DFSP). In pivotal mode the portal logs the SMS once the switch confirms the credit · test "G2P through Pivotal" |
| G2P-14 | Done | Batch → Disbursement report (CSV / PDF) |
| G2P-15 | Done | Batch → Reconciliation tab · test "D-04" |
| G2P-16 | Done (mock) · Partly (pivotal) | Settlement summary screen. In pivotal mode, figures are confirmed with the switch through transferStatus (window `PIVOTAL`), or the hub reporting API when available · Live, window PIVOTAL, payer team5: wallet5 LRD 14 / 230.00 and USD 3 / 8.50, matching the switch (Live G2P Settlement By DFSP.png). One payee DFSP only (no registered number at another DFSP was given to us) |
| G2P-17 | Done | Batch → Audit trail; the database rejects UPDATE and DELETE · test "D-04" |
| G2P-E1 | Done (mock and live) | Row 13 of the corrected file (unregistered MSISDN) → Failed 3204. Live: batch #4 "Live exception invalid number", row 2 (70000001) failed at the hub lookup with code 3204, row 1 paid; PARTIALLY_COMPLETED (Live G2P Exception Invalid Number.png) |
| G2P-E2 | Done (mock and live) | Over-limit batch held with required, available and shortfall. Live: batch #5 LRD 1,000,001.00 held before any transfer, short by 6.00 (Live G2P Exception Insufficient Funds.png). Do not press "Re-check funds and run" on batch #5 |
| G2P-E3 | Done (mock) | Rows 14 (payee rejects, 5101) and 15 (timeout, 3303). Live: waiting on the mentors |
| G2P-B1 | Done | Upload `data/ifmis-export-nov-2026.csv`; the portal asks you to map the columns · test "G2P-B1" |
| G2P-B2 | Done (checked by hand, no automated test) | "Run at" on the upload form; the scheduler checks every 15 s and repeats the funds check |
| G2P-B3 | Done | 5,000 records · test "G2P-B3" · result in `docs/load-test-result.txt`; scaling note in README |
| G2P-B4 | Done | `POST /api/g2p/api/batches` with a bearer token; same validation and approval · test "G2P-B4" |

## UC-2: P2G collection with revenue split

Live evidence is from the hackathon hub on 5 December 2026: citizen wallet `wallet5` paying the agency at `team5` through Sapo Wallet. Screen files are in `docs/App Screens`. Live transfers: customs USD 48.75 `01M93HRTH9VZ9AE2FGFGEP30A1`, licence LRD 2,500.00 `01M93HT80X8JXGHWJVT86EXNCS`, test LRD 1.00 `01M93DVW0RBM25KZP0YA25SHG3`.

On 6 December 2026, after the hub error 3000 of the evening before was resolved on the hub side (by 11:08 UTC):
- **A wallet outside our app** paid a GoPay reference: a mentor paid LRA-D-2203E2 (BIZ-REG USD 48.75) from wallet5 MSISDN 999267688 with the mentor's own tool, `01M95GMVDDSHD45C23CTK4D556`, committed 11:08:54 UTC. calculate_fee reserved the bill, credit_amount recorded it; split G 48.75, A 4.88, B 0.98, C 42.89, hub 0.21, DFSP 0.50, N 42.18; payer DFSP "Via Mojaloop hub" (correct, our app did not start it). Live P2G Mentor Payment.png.
- **Payment B**, customs USD 10.00 (LRA-C-125158) from Sapo Wallet under customs rule version 2 (Treasury only), `01M961PYD83STDT9HY5Q6YQ2B4`: committed at the hub (transferStatus COMPLETED, possibleDispute true) but the hub's connector never sent credit_amount, so GoPay has no split for it and the reference shows UNPAID. Our reconciliation flags it (Live Reconciliation Flags Missing Credit.png). Waiting for the mentors to resend credit_amount; do not pay or cancel LRA-C-125158.
- **Live totals (7 December 2026, 10:25 UTC):** G2P 17 payments committed and recorded (LRD 230.00 in 14, USD 8.50 in 3), all to payee DFSP wallet5. P2G 11 committed at the hub (LRD 7,501.00 in 4, USD 237.50 in 7), of which 10 recorded by GoPay (LRD 7,501.00, USD 227.50); 1 (payment B, USD 10.00) flagged by reconciliation.

On 7 December 2026 more live transactions were run (details in the README):
- **G2P:** batches #6 to #8, December Pension Run 1 to 3 of 3 (LRD 80.00, 85.00, 60.00), and #9, December Grants (USD 8.50): 12 rows to 89898989, 181818118 and 28282828 at wallet5, all COMPLETED and reconciled with the switch.
- **P2G:** six references paid in Sapo Wallet from three wallet5 numbers, two by scanning the notice QR: customs USD 15.00 and 30.00 (rule v2, N = G), business registration USD 25.00 and 60.00, driver's licence LRD 2,500.00 twice. Every credit_amount arrived and every split matches the rule.

| ID | Status | Where to see it | Live evidence |
| --- | --- | --- | --- |
| P2G-01 | Done (mock and live) · alias not registered in the hub | Aliases `LRA-DOM` / `LRA-CUS`. Live: the payee ID is alias plus reference (`LRACUSLRAC0001`) at the agency's DFSP, answered by `/pivotal-backend/find_user_quote` · test "P2G through Pivotal" | Live P2G Hub Customs Transfer.png (payee team5, ACCOUNT_ID LRACUSLRAC0001, name Kpoto Trading Inc.). A wallet outside our app paid through the hub: the mentor's payment on LRA-D-2203E2 from wallet5 MSISDN 999267688 (`01M95GMVDDSHD45C23CTK4D556`, Live P2G Mentor Payment.png) |
| P2G-02 | Done | Services and split rules screen | Live P2G Customs Split.png and Live P2G Licence Split.png (services CUS-DUTY and DL-FEE, rule version 1) |
| P2G-03 | Done | Payment references screen | Live P2G Customs Split.png (reference list with paid and unpaid rows) |
| P2G-04 | Done (mock and live) | `/citizen` (Sapo Wallet). The payment type is shown on the confirm screen and the receipt; a reference of the wrong type is refused before any transfer · tests "D-07", "P2G through Pivotal" | Live P2G Exception Wrong Type.png (LRA-D-0002 under Customs, connector answered APP-REF-TYPE, no transfer); Citizen Wallet Confirm After.png |
| P2G-05 | Done (mock and live) | Reference in the payee ID and the transfer note; see Trace · test "D-06" | Live P2G Hub Licence Transfer.png (ID value LRADOMLRAD0001, transfer `01M93HT80X8JXGHWJVT86EXNCS`) |
| P2G-06 | Done (mock and live) | Sapo Wallet → Test options → change the amount → refused at quote · test "D-07" | Live P2G Exception Wrong Amount.png (2,499.00 for 2,500.00, APP-AMOUNT-MISMATCH, reference still unpaid). From a wallet outside our app: the mentor's tool sent 1.00 for LRA-D-2203E2 (6 December 10:58:40 UTC), calculate_fee refused it with HTTP 400, code 5101, APP-AMOUNT-MISMATCH |
| P2G-07 | Done (mock and live) | Pay the same reference twice · test "D-07" | Live P2G Exception Already Paid.png (LRA-D-EB0624, APP-REF-PAID) |
| P2G-08 | Done (mock and live) | Citizen receipt screen; agency receipts under Payment references | Live P2G Customs Receipt.png (RC-20261205-C91825, agency RA-20261205-D57D1A); Live P2G Licence Receipt.png (RC-20261205-C23AB6, agency RA-20261205-1D17BE) |
| RS-01 | Done | Services and split rules → select a service. Ready-made rules: Treasury only (100%), Worked example 1, Worked example 2; every value stays editable · unit "RS-01 customs treasury-only rule" | Live P2G Customs Split.png (rule version 1 applied). Mentors' correction: the split applies only to domestic payments; customs goes 100% to the treasury (CUS-DUTY version 2, Treasury only, live from 22:14:00 UTC; Rule Versions Customs.png, P2G Customs Rule Treasury Only.png). Worked example 1 is now a domestic example (BIZ-REG, Business registration fee, rule version 1); live on LRA-D-2203E2 (Live P2G Mentor Payment.png) |
| RS-02 | Done | Try A = 100%, B = 10% → refused · unit tests "RS-02" | Portal only, same in both modes |
| RS-03 | Done | Hub fee and DFSP fee: flat or % of C | Live P2G Customs Split.png (hub 0.21, DFSP 0.50); Live P2G Licence Split.png (hub 10.00, DFSP 20.25) |
| RS-04 | Done (mock and live) | Both worked examples match to the cent · unit "RS-04", test "D-06". Official test set: Reports → Test set (RS-04) · test "RS-04 official test set". Example set: worked example 1 (domestic USD), worked example 2 (domestic LRD), customs USD 120.00 treasury only, rounding; all Match on both apps (P2G Split Test Set Customs Correction.png) | Live, to the cent: `01M93HRTH9VZ9AE2FGFGEP30A1` A 4.88, B 0.98, hub 0.21, DFSP 0.50, N 42.18; `01M93HT80X8JXGHWJVT86EXNCS` A 375.00, B 100.00, hub 10.00, DFSP 20.25, N 1,994.75 |
| RS-05 | Done (mock and live) | Failed payments leave no split record · test "D-07" | The four live exception checks created no transfer and no split (journal stayed at 7 transfers) |
| RS-06 | Done (mock and live) | `split_record` is insert-only (database trigger); Reports → split report | On the live database an UPDATE of a split row was refused: "split_record is insert-only" |
| RS-07 | Done | Save a new rule version; earlier payments keep version 1 · tests "D-07", "RS-07 customs rule version 2 (treasury only, 100%) applies only to payments committed after it" | Each live split records rule version 1 (Live P2G Customs Split.png). LRA-C-0001 was split under customs rule v1 before the mentors' correction; v2 now applies to new customs payments (Rule Versions Customs.png). The old split is not changed. Payment B (LRA-C-125158, USD 10.00, 6 December) was committed at the hub under v2 but not yet credited to the agency, so its split (N 10.00) is not recorded yet |
| RS-08 | Done | Reports → Transaction split report (filters + CSV) | Rows for `01M93HRTH9VZ9AE2FGFGEP30A1` and `01M93HT80X8JXGHWJVT86EXNCS` |
| RS-09 | Done (mock and live) | Reports → Distribution report (per party, hub fees, DFSP fees per payer DFSP). Live: the payer DFSP is recorded from our citizen app when the connector does not send it; otherwise "Via Mojaloop hub" · test "payer DFSP on paid references" | Live P2G Customs Split.png (Payer DFSP wallet5). A payment our app did not start shows "Via Mojaloop hub": LRA-D-2203E2, paid by a mentor's tool (Live P2G Mentor Payment.png); Live P2G Distribution Report.png (7 December, per party and per payer DFSP) |
| RS-10 | Done (mock and live) | P2G dashboard | Live P2G Dashboard.png (LRD 2,501.00 from 2 payments, USD 48.75 from 1, balanced); Live P2G Dashboard After.png (6 December: LRD 2,501.00 from 2, USD 97.50 from 2, balanced); Live P2G Collections Dashboard Busy.png (7 December: LRD 7,501.00 from 4, USD 227.50 from 6, balanced) |
| RS-B1 | Done (mock) | Distribution screen → Execute distribution · test "RS-B1" | Not run live |
| RS-B2 | Done | Payment notice with QR (`/api/p2g/obligations/<ref>/notice`), QR in the portal reference window, Scan QR in Sapo Wallet (camera or photo) · test "RS-B2" · P2G Payment Notice QR Mobile.png, Citizen Wallet QR Filled.png | Live (7 December): LRA-D-D9DFC9 and LRA-D-502E5B paid by scanning the QR on the printed notice |
| RS-B3 | Done (mock and live) | Reports → Reconciliation; "Demo: seed a mismatch" flags it (mock only) · test "D-08" | Live P2G Dashboard.png (collections balanced with the switch, 5 December). 6 December: a real difference caught live, payment B committed at the switch (USD 10.00, `01M961PYD83STDT9HY5Q6YQ2B4`) but not credited by the hub's connector; flagged with LRA-C-125158 (Live Reconciliation Flags Missing Credit.png) |
| P2G-E1 | Done (mock and live) | Unknown reference · test "D-07" | Live P2G Exception Unknown Reference.png (LRA-C-9999, APP-REF-UNKNOWN, no transfer) |
| P2G-E2 | Done (mock and live) | Reference already paid · test "D-07" | Live P2G Exception Already Paid.png |
| P2G-E3 | Done (mock and live) | Amount does not match · test "D-07" | Live P2G Exception Wrong Amount.png |
| P2G-E4 | Done (mock) · live refusal shown | Wallet `231555000002` (low balance), `231555000003` (times out) and `231555000004` (switch stops the transfer with no reason: APP-HUB-ABORTED): citizen informed, reference stays unpaid, no split · tests "D-07", "P2G-E4 the switch stops a transfer with no reason code". Every failed citizen payment is written to the audit log with Pivotal's full answer (CITIZEN_PAYMENT_FAILED) · test "CR-03 a failed citizen payment keeps the switch answer" | Wallet level: P2G Exception Insufficient Funds Wallet.png. Live: LRD 5,000,000.00 attempt at 22:19 UTC refused by Pivotal (code 5000, before the agency was asked for the fee); a USD 48.75 attempt at 22:23 UTC was refused the same way, so the cap is not proven as the reason. No transfer was recorded in the hub ledger (checked in the Operation Portal transfer list). (Live P2G Exception Insufficient Funds.png). Practice view of the new message: P2G Exception Hub Stopped Practice.png |
| P2G-E5 | Done | Invalid split rule refused with its reason · test "P2G-E5" | Portal only, same in both modes |

## Common requirements

| ID | Status | Where to see it |
| --- | --- | --- |
| CR-01 | Done (live) | Pivotal mode (`MOJALOOP_MODE=pivotal`) on the hackathon hub with two DFSPs. UC-1: team5 paid wallet5 (`01M933QA1CM2JK7EVX0H5YHTES` and a batch of 3). UC-2: citizen at wallet5, agency at team5 (`01M93HRTH9VZ9AE2FGFGEP30A1`, `01M93HT80X8JXGHWJVT86EXNCS`), and from a wallet outside our app: a mentor's own tool, wallet5 MSISDN 999267688, LRA-D-2203E2 (`01M95GMVDDSHD45C23CTK4D556`, Live P2G Mentor Payment.png). Evidence: Live P2G Hub Customs Transfer.png, Live P2G Hub Licence Transfer.png, Live P2G Hub Positions After.png, Live Payment Hub Transfer Details.jpg |
| CR-02 | Done (live) | Trace a payment: batch:row, reference or transfer ID. Live: reference LRA-C-0001 shows transfer ID 01a2471c-6a29-dfd2-a709-f07c1d618141, which is Pivotal `01M93HRTH9VZ9AE2FGFGEP30A1` in the hub (same 128 bits) · Live P2G Customs Split.png, Live P2G Hub Customs Transfer.png |
| CR-03 | Done | `src/errors.js`; code kept on every record |
| CR-04 | Done | Roles enforced on the server; all secrets from the environment (`.env.example`); `.env` is git-ignored |
| CR-05 | Done | Only fictional seed data; no real personal data |
| CR-06 | Done | `docs/diagrams.md`: Pivotal architecture and one Pivotal sequence per use case with every API call (used in the live demo), plus the SDK adapter versions |
| CR-07 | Done | Portal on a laptop; Sapo Wallet (`/citizen`) at phone width (see `docs/screenshots` and `docs/App Screens`) |
