<p><img src="brand/GoPay%20Logo.png" alt="GoPay Liberia" width="220"></p>

# Track 1 brief audit: GoPay Liberia (Loop Masters)

Checked line by line against the **Track 1 Execution Brief** (sections 4 to 8) on 4 December 2026.
"Mock" means the built-in simulated hub. "Live" means the hackathon environment through Pivotal (`MOJALOOP_MODE=pivotal`).
Updated on 5 December 2026 after the live runs on the hackathon hub (DFSPs `team5` and `wallet5`), and on 6 December 2026 with a payment made by a mentor from a wallet outside our app and payment B (customs under rule version 2), and on 7 December 2026 with more live G2P batches and P2G payments. Screen files named below are in `docs/App Screens`.

## Live results on the hackathon hub (5 to 7 December 2026)

| Run | Pivotal transfer ID | Result |
| --- | --- | --- |
| G2P, 1 LRD team5 to wallet5 | `01M933QA1CM2JK7EVX0H5YHTES` | COMMITTED |
| G2P batch, 3 x 1 LRD | `01M934S2W8G1KJSBFJ3RGR3QX6`, `01M934S2W2YAPA60K1VT6SGJ2R`, `01M934SEB704B8TWC6BG6CC566` | All COMMITTED and reconciled |
| P2G test, LRD 1.00, LRA-D-EB0624 | `01M93DVW0RBM25KZP0YA25SHG3` | COMMITTED, split recorded |
| P2G customs, USD 48.75, LRA-C-0001 | `01M93HRTH9VZ9AE2FGFGEP30A1` | COMMITTED, split matches brief 5.4 to the cent |
| P2G licence, LRD 2,500.00, LRA-D-0001 | `01M93HT80X8JXGHWJVT86EXNCS` | COMMITTED, split matches brief 5.4 to the cent |
| P2G-E1, E2, E3 and P2G-04 refusals | none | Each refused before any transfer; no new transfer in the hub; reference left unpaid |
| G2P-E1, batch #4, invalid number 70000001 | none for row 2 | Row 2 failed at lookup, code 3204; row 1 (LRD 1.00) paid; PARTIALLY_COMPLETED |
| G2P-E2, batch #5, LRD 1,000,001.00 | none | Held before any transfer, short by 6.00. Do not press "Re-check funds and run" on batch #5 |
| P2G-E4, LRD 5,000,000.00 from wallet5 | none in the hub ledger | LRD 5,000,000.00 attempt at 22:19 UTC refused by Pivotal (code 5000, before the agency was asked for the fee); a USD 48.75 attempt at 22:23 UTC was refused the same way, so the cap is not proven as the reason. No transfer was recorded in the hub ledger (checked in the Operation Portal transfer list). |
| P2G BIZ-REG USD 48.75, LRA-D-2203E2, tried once more at 23:09:20 UTC | `01M947G532H4WBWP9SZX9FYKQ0` (not committed) | Refused by Pivotal: HTTP 500, code 5000, inner code 3000 "Something went wrong", at the accept-party step, before our connector was asked for the fee. Reference left unpaid (paid the next morning by a mentor, next row). Customs USD 10.00 (LRA-C-125158) not tried. Asked the mentors |
| P2G BIZ-REG USD 48.75, LRA-D-2203E2, 6 December, committed 11:08:54 UTC, paid by a mentor from wallet5 MSISDN 999267688 with the mentor's own tool (not Sapo Wallet) | `01M95GMVDDSHD45C23CTK4D556` | COMMITTED through the hub. Our connector answered find_user_quote (11:08:29), calculate_fee (11:08:41, which reserved the bill) and credit_amount (11:08:57). Reference PAID, split under BIZ-REG v1 (worked example 1): G 48.75, A 4.88, B 0.98, C 42.89, hub 0.21, DFSP 0.50, N 42.18. Payer DFSP shows "Via Mojaloop hub" (correct: our app did not start it, see RS-09). An earlier try at amount 1.00 (10:58:40) was refused by our calculate_fee with APP-AMOUNT-MISMATCH (P2G-06). Live P2G Mentor Payment.png |
| P2G payment B, customs USD 10.00, LRA-C-125158, from Sapo Wallet (wallet5 89898989), clicked once at 16:06:37 UTC on 6 December | `01M961PYD83STDT9HY5Q6YQ2B4` | **Committed at the hub, not credited to the agency.** Pivotal transferStatus: COMPLETED, USD 10, possibleDispute true. The hub called find_user_quote (16:06:41) and calculate_fee (16:06:46, bill reserved), but its connector never sent credit_amount. The hold lapsed; the reference is UNPAID again with no split. Our reconciliation flags it (USD −10.00, Live Reconciliation Flags Missing Credit.png). Asked the mentors to resend credit_amount. Do not pay or cancel LRA-C-125158 |

**A wallet outside our app paid through the hub (6 December).** A mentor paid reference LRA-D-2203E2 (USD 48.75) from wallet5 MSISDN 999267688 using the mentor's own tool. GoPay and Sapo Wallet did not start it: the hub sent the payment to team5 (payee ACCOUNT_ID `LRADOMLRAD2203E2`), called our agency connector (calculate_fee reserved the bill, credit_amount recorded the payment), and committed the transfer at 11:08:54 UTC. This is the evidence for P2G-01 and CR-01 that a wallet outside our app can pay a GoPay reference through the hub, not only our own citizen app. Evidence: Live P2G Mentor Payment.png, the live database (receipts RC-20261206-0EEA79 and RA-20261206-B893EB) and the insert-only audit log (QUOTE_RESERVED, PAID_AND_SPLIT).

**Hub error resolved on the hub side.** The refusals from about 22:00 UTC on 5 December (HTTP 500, code 5000, inner code 3000 "Something went wrong", before our connector was asked for the fee) stopped by 11:08 UTC on 6 December, when the mentor's payment went through. Nothing changed in our app or in the hub or portal settings.

**Payment B (6 December): customs 100% to the treasury, committed at the hub but not credited.** LRA-C-125158 (customs USD 10.00) was paid once from Sapo Wallet under customs rule version 2 (Treasury only, 100%; the split will be N 10.00, all else 0). The hub committed it (`01M961PYD83STDT9HY5Q6YQ2B4`, possibleDispute true) but its connector did not send credit_amount, so GoPay holds no split for it and the reference shows UNPAID. Our reconciliation (RS-B3) flags the USD 10.00 difference against the switch. Waiting for the mentors to resend credit_amount.

**More live transactions (7 December).** G2P: batches #6, #7 and #8 (December Pension Run 1 to 3 of 3, LRD 80.00, 85.00 and 60.00) and #9 (December Grants, USD 8.50), 3 rows each to wallet5 (89898989, 181818118, 28282828), maker uploads and checker approves once. All 12 rows COMPLETED, every batch reconciled with the switch (difference 0.00). P2G: six references issued by lra.revenue and paid one at a time in Sapo Wallet from three wallet5 numbers, two by scanning the notice QR: customs USD 15.00 (LRA-C-EB64DD) and 30.00 (LRA-C-7E2486) under rule v2 with N = G; business registration USD 25.00 (LRA-D-15EE18) and 60.00 (LRA-D-D9DFC9, QR); driver's licence LRD 2,500.00 (LRA-D-9991DB) and LRD 2,500.00 (LRA-D-502E5B, QR). Every credit_amount arrived within 15 seconds and every split matches the rule to the cent. Screens: Live G2P Pension Run Dashboard.png, Live G2P Settlement By DFSP.png, Live P2G Collections Dashboard Busy.png, Live P2G Distribution Report.png.

**Live totals (7 December, 10:25 UTC).**

| Use case | Committed at the hub | Recorded by GoPay | Payee DFSP |
| --- | --- | --- | --- |
| G2P | 17: LRD 230.00 (14), USD 8.50 (3) | 17, reconciled | wallet5 |
| P2G | 11: LRD 7,501.00 (4), USD 237.50 (7) | 10 (LRD 7,501.00, USD 227.50); 1 flagged by reconciliation (payment B, USD 10.00) | team5 |

**Mentors' correction (evening of 5 December).** The revenue split applies only to domestic payments; a customs payment goes 100% to the government treasury. Rules stay configurable. Customs got rule version 2, Treasury only (100%), live from 22:14:00 UTC. LRA-C-0001 was split under customs rule v1 before the correction and keeps that record; v2 applies to customs payments committed after it (RS-07). Worked example 1 is now a domestic example (Business registration fee, BIZ-REG). New rule versions can start from a ready-made rule: Treasury only (100%), Worked example 1 or Worked example 2.

Found during the live run and fixed: the hub does not pass the agency's refusal reason back to the payer, so the citizen saw only "timed out". Our agency connector now notes its reason and Sapo Wallet shows it (test "the citizen sees the agency reason even when the hub only times out"). Wallets at other DFSPs would still see only the timeout.

## Fixed during this audit

| ID | Problem found | Fix |
| --- | --- | --- |
| G2P-13 | In live mode no beneficiary notification was recorded: only the mock hub wrote them | The portal now logs the SMS for each beneficiary once the switch confirms the credit. Covered by a test |
| P2G-04 | In live mode a domestic reference entered under the customs payment type was accepted | The agency alias now travels in the payee ID (`LRACUSLRAC0001`) and the agency backend refuses the wrong type. Covered by a test |
| RS-04 | Judges run an "official test set" of payments through the engine; the app had no way to do this without paying | New **Reports → Test set (RS-04)** tab: upload a CSV, every line is split and compared with the expected values (Match or Mismatch), nothing is paid or stored. Example file: `data/split test set example.csv`. Covered by a test |
| CR-06 | Sequence diagrams showed the SDK adapter route, not Pivotal | Added the Pivotal architecture and one Pivotal sequence per use case, showing every API call (`docs/diagrams.md`, PNGs in `04 Diagrams`) |

## Status of every requirement

| ID | Mock | Live | Note |
| --- | --- | --- | --- |
| G2P-01 to G2P-04 | Done | Done | Portal only, no switch involved |
| G2P-05 | Done | Done | The batch is created with status Uploaded, as the brief says; the maker then selects Validate file. API clients validate in the same call |
| G2P-06, G2P-07 | Done | Done | Portal only |
| G2P-08 | Done | Done (live) | One signed sendmoney per record. The brief requires explaining the choice: Pivotal has no bulk call. Transfers must be shown in the hub Operation Portal |
| G2P-09 | Done | Partly | Live limit comes from `PIVOTAL_FUNDS_<CURRENCY>`, not the hub's net debit cap, unless the central ledger API is reachable. Copy the figure from the Operation Portal |
| G2P-10 to G2P-12 | Done | Done (live) | G2P-12: batch dashboard by status and by payee DFSP (Live G2P Pension Run Dashboard.png). Live payments reach one payee DFSP (wallet5): no registered number at another DFSP was given to us |
| G2P-13 | Done | Done | Simulated SMS log, as the brief allows |
| G2P-14, G2P-15 | Done | Done (live) | Reconciliation confirms each transfer with Pivotal transferStatus |
| G2P-16 | Done | Partly | The brief wants per-DFSP totals that agree with the hub settlement report for the window. Live uses one window named PIVOTAL. Show the hub's settlement report in the Operation Portal next to it. 7 December: settlement summary for window PIVOTAL, payer team5: wallet5 LRD 14 / 230.00 and USD 3 / 8.50, all matching the switch (Live G2P Settlement By DFSP.png) |
| G2P-17 | Done | Done | Insert-only audit table |
| G2P-B1 to B4 | Done | B3 timing is on the mock only | |
| G2P-E1 to E3 | Done | E1 and E2 done (live), E3 waiting on the mentors | E1 batch #4, code 3204 (Live G2P Exception Invalid Number.png); E2 batch #5 held (Live G2P Exception Insufficient Funds.png); do not press "Re-check funds and run" on batch #5 |
| P2G-01 | Done | Partly (payments work live, also from a wallet outside our app) | A mentor's own tool paid LRA-D-2203E2 from wallet5 MSISDN 999267688 through the hub (`01M95GMVDDSHD45C23CTK4D556`, 6 December), so a wallet other than Sapo Wallet can find and pay a GoPay reference (Live P2G Mentor Payment.png). Live lookups are still directed straight to the agency's DFSP, so no alias is registered in the hub's account lookup service. The brief's step 1 says "agency alias registered for lookup". Ask the mentors if directed lookup is acceptable |
| P2G-02, P2G-03 | Done | Done (live) | Live P2G Customs Split.png, Live P2G Licence Split.png |
| P2G-04 to P2G-08 | Done | Done (live) | P2G-04 Live P2G Exception Wrong Type.png; P2G-05 Live P2G Hub Licence Transfer.png; P2G-06 Live P2G Exception Wrong Amount.png, and on 6 December a mentor's tool sent amount 1.00 for LRA-D-2203E2, refused by calculate_fee with APP-AMOUNT-MISMATCH; P2G-07 Live P2G Exception Already Paid.png; P2G-08 Live P2G Customs Receipt.png, Live P2G Licence Receipt.png |
| RS-01 to RS-08, RS-10 | Done | Done (live) | Split engine is the same in both modes. Live splits on `01M93HRTH9VZ9AE2FGFGEP30A1` and `01M93HT80X8JXGHWJVT86EXNCS`; RS-06 the live database refused an UPDATE of a split row; RS-10 Live P2G Dashboard.png and Live P2G Dashboard After.png (6 December: LRD 2,501.00 from 2 payments, USD 97.50 from 2, balanced). 7 December: six more live splits, all to the cent; customs under rule v2 (N = G) on LRA-C-EB64DD and LRA-C-7E2486; RS-10 Live P2G Collections Dashboard Busy.png; RS-09 Live P2G Distribution Report.png |
| RS-09 | Done | Done (live) | The connector does not send the payer DFSP, so our citizen app records it (wallet5 on the live payments); a payment from another wallet shows "Via Mojaloop hub". Seen live: the mentor's payment on LRA-D-2203E2 (wallet5 MSISDN 999267688, own tool) shows "Via Mojaloop hub", as designed. Live P2G Customs Split.png |
| RS-B1 | Done | Ready, to prove | |
| RS-B2 | Done | **Done (live)** | Payment notice with QR, Scan QR in Sapo Wallet. Live on 7 December: LRA-D-D9DFC9 (USD 60.00) and LRA-D-502E5B (LRD 2,500.00) paid by scanning the QR on the printed notice (photo). Checked at 390 px on the simulated switch (camera and photo). P2G Payment Notice QR Mobile.png, Citizen Wallet QR Filled.png |
| RS-B3 | Done | Done (live) | Live collections balanced with the switch on 5 December (Live P2G Dashboard.png). On 6 December the live reconciliation caught a real difference: payment B (`01M961PYD83STDT9HY5Q6YQ2B4`, USD 10.00) committed at the switch but never credited to the agency; flagged with LRA-C-125158 (Live Reconciliation Flags Missing Credit.png). The "seed a mismatch" button works on the mock only |
| P2G-E1 to E5 | Done | E1 to E3 done (live), E4 at wallet level and refused live, E5 portal only | E1 Live P2G Exception Unknown Reference.png; E2 Live P2G Exception Already Paid.png; E3 Live P2G Exception Wrong Amount.png; E4 P2G Exception Insufficient Funds Wallet.png and Live P2G Exception Insufficient Funds.png (LRD 5,000,000.00 attempt at 22:19 UTC refused by Pivotal (code 5000, before the agency was asked for the fee); a USD 48.75 attempt at 22:23 UTC was refused the same way, so the cap is not proven as the reason. No transfer was recorded in the hub ledger (checked in the Operation Portal transfer list).); E5 is the same in both modes |
| CR-01 | Done | **Done (live)** | UC-1 team5 to wallet5; UC-2 citizen at wallet5, agency at team5, from Sapo Wallet and, on 6 December, from a mentor's own tool (wallet5 MSISDN 999267688, LRA-D-2203E2, `01M95GMVDDSHD45C23CTK4D556`, Live P2G Mentor Payment.png). Live P2G Hub Customs Transfer.png, Live P2G Hub Licence Transfer.png, Live P2G Hub Positions After.png |
| CR-03 | Done | Done | In this demo the citizen wallet simulator and the agency backend are the same app, so the wallet can show the agency's refusal reason. The hub does not forward that reason, so a wallet at another DFSP would see a general 'payment not completed, no money taken' message. Live P2G Exception Unknown Reference.png, Already Paid, Wrong Amount, Wrong Type |
| CR-02, CR-04, CR-05, CR-07 | Done | Done | CR-02 live: LRA-C-0001 traces to 01a2471c-6a29-dfd2-a709-f07c1d618141 = Pivotal `01M93HRTH9VZ9AE2FGFGEP30A1` |
| CR-06 | Done | Done | |

## Deliverables (section 7)

| Item | Status |
| --- | --- |
| Working solution on the provided environment | Done: both use cases run live (see Live results above) |
| Architecture and sequence diagrams | Done |
| Input files and reports produced | Input files in `data/`. Live reports exported on 6 December (16:24 UTC) to `docs/Demo Reports`: split, distribution and reconciliation (reconciliation shows payment B's USD 10.00 difference) |
| Requirements checklist | `docs/requirements-checklist.md` |
| Presentation, at most 10 minutes plus 5 minutes of questions | To prepare. D-09 also needs the adoption plan for Liberia |

## Still to get from the trainers

1. The Pivotal Connector API address and which DFSP plays each role (government payer, citizen, agency collection).
2. The official "bad file", the official payment test set (RS-04) and any other kick-off files. Our files in `data/` are our own versions.
3. Whether directed lookup is acceptable for P2G-01, or whether the agency alias must be registered in the hub.
4. Read access to the hub's settlement report and participant positions (G2P-09, G2P-16).
5. That the collection DFSP's Pivotal connector can call our `/pivotal-backend`.

## Participant guide: extra rules and two conflicts

The Hackathon Participant Guide applies to every track and adds rules the Track 1 brief does not have.

**Conflicts to settle with the trainers**

| Topic | Track 1 Execution Brief | Participant Guide |
| --- | --- | --- |
| Demo time | 10 minutes plus 5 minutes of questions | 7 minutes (problem, solution, live demo, impact) plus 3 minutes of questions |
| Scoring | UC-1 35%, UC-2 35%, common 10%, usability and adoption 20%, bonus up to 10% | Problem relevance 25, technical 30, innovation 15, usability and adoption 20, demo and documentation 10 |

Prepare the demo for **7 minutes** and keep a 10 minute version ready. Make the pitch cover problem relevance and innovation, which only the guide scores.

**Mandatory submission package (guide section 7)**

| Item | Status |
| --- | --- |
| Repository URL and commit reference | https://github.com/Moriis21/GoPayLiberia |
| README with prerequisites, setup and run | Done |
| Problem statement, intended users, value proposition | To write, with the adoption plan |
| Architecture diagram and description of Mojaloop developments | Done (`docs/diagrams.md`, PNGs in `04 Diagrams`) |
| Working prototype with a sample test scenario | Done on mock and live |
| Test evidence, known limitations, dependencies, assumptions | Tests and limits in README and this audit; export the test run as evidence |
| Presentation slides or demo outline, optional backup video | To do |
| Open source licence and third party attribution | Done: `LICENSE` (Apache 2.0) and `Third Party Notices.md` |

Mentor office hours include **Saturday 5 December, 9:00 to 14:00**.
