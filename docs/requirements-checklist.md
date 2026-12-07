<p><img src="brand/GoPay%20Logo.png" alt="GoPay Liberia" width="220"></p>

# Requirements checklist

Every ID in the Track 1 brief, with its status and a link to the evidence.

**Summary:** 57 IDs. 54 Done, 3 Partly done. Nothing is marked Not done.

**Shown:** *Live* = run on the hackathon Mojaloop hub through Pivotal (5 to 7 December 2026, team5 and wallet5, plus team8 as a second payee DFSP). *Practice* = run on the built-in mock hub. *Code* = enforced in the code and covered by an automated test.

**One transfer per P2G payment:** "Find my bill" starts the citizen's transfer and "Confirm and pay" completes the same one; Cancel or 180 s without confirming declines it. Cancel and expiry were both tested live on 7 December (LRA-D-4865C2 declined, LRA-D-B5CB18 paid with one fresh transfer `01M98QH08XNGA8KZYNEACGZEVK`). The declined-lookup "errors" on the wallet5 Pivotal dashboard before 15:17 UTC on 7 December came from the old lookup method (a lookup transfer declined on purpose, then a second transfer to pay), not from failed payments.

Screenshots are in [evidence](evidence), reports in [Demo Reports](Demo%20Reports), all 54 automated tests in [Test Results.txt](Test%20Results.txt); the 5,000-record load test has its own [result](load-test-result.txt).

## UC-1: G2P bulk disbursement

| ID | Requirement | Status | Shown | Evidence |
| --- | --- | --- | --- | --- |
| G2P-01 | Register an agency | Done | Live | [G2P-01 Agency Registered](evidence/G2P-01%20Agency%20Registered.png) · [test "D-01"](../test/e2e.test.js#L48) |
| G2P-02 | Maker and checker roles per agency | Done | Live | [G2P-02 Maker and Checker Users](evidence/G2P-02%20Maker%20and%20Checker%20Users.png) · [test "D-01"](../test/e2e.test.js#L48) |
| G2P-03 | Agency users see only their own data | Done | Code | [test "G2P-03"](../test/e2e.test.js#L105) |
| G2P-04 | Downloadable template (CSV, XLSX) | Done | Practice | [template routes](../src/g2p/routes.js#L15) · [payroll-nov-2026-corrected.csv](../data/payroll-nov-2026-corrected.csv) |
| G2P-05 | Upload with programme, period and control totals | Done | Live | [G2P Batch 13 Audit Trail.csv](Demo%20Reports/G2P%20Batch%2013%20Audit%20Trail.csv) · [test "G2P-05"](../test/e2e.test.js#L71) |
| G2P-06 | Every row validated before the switch | Done | Live | Batch #13 "Live Demo Bad File" rejected at validation, 7 December · [G2P-06 Bad File Errors By Row](evidence/G2P-06%20Bad%20File%20Errors%20By%20Row.png) · [G2P Batch 13 Disbursement Report.csv](Demo%20Reports/G2P%20Batch%2013%20Disbursement%20Report.csv) · [demo/Live Demo Bad File.csv](../data/demo/Live%20Demo%20Bad%20File.csv) · [test "G2P-06"](../test/unit.test.js#L62) |
| G2P-07 | Submit, approve or reject; no self-approval | Done | Live | [G2P Batch 6 Audit Trail.csv](Demo%20Reports/G2P%20Batch%206%20Audit%20Trail.csv) · [test "D-03"](../test/e2e.test.js#L111) |
| G2P-08 | Each payment through IIPS (lookup, quote, transfer) | Done | Live | First live payment `01M933QA1CM2JK7EVX0H5YHTES` · [G2P Batch 12 Disbursement Report.csv](Demo%20Reports/G2P%20Batch%2012%20Disbursement%20Report.csv) · [test "G2P through Pivotal"](../test/pivotal.test.js#L197) |
| G2P-09 | Funds check before execution | Done | Live | Batch #5 held, short by LRD 6.00. The figure comes from `PIVOTAL_FUNDS_LRD` (net debit cap minus position, read in the Operation Portal): Pivotal gives teams no balance API · [G2P-09 G2P-E2 Batch Held For Funds Live](evidence/G2P-09%20G2P-E2%20Batch%20Held%20For%20Funds%20Live.png) · [test "G2P-09"](../test/pivotal.test.js#L240) |
| G2P-10 | Export failed records and resubmit, linked, without re-paying | Done | Practice | [G2P-15 Batch Reconciliation](evidence/G2P-15%20Batch%20Reconciliation.png) · [test "D-04"](../test/e2e.test.js#L147) |
| G2P-11 | Status per record, with Mojaloop code and plain reason | Done | Live | [G2P-E1 Invalid Number Failed Live](evidence/G2P-E1%20Invalid%20Number%20Failed%20Live.png) · [G2P Batch 4 Disbursement Report.csv](Demo%20Reports/G2P%20Batch%204%20Disbursement%20Report.csv) |
| G2P-12 | Batch dashboard by status and payee DFSP | Done | Live | Batch #12 paid two payee DFSPs (team8 and wallet5) · [G2P-12 Batch Dashboard Live](evidence/G2P-12%20Batch%20Dashboard%20Live.png) · [G2P Batch 12 Reconciliation.json](Demo%20Reports/G2P%20Batch%2012%20Reconciliation.json) |
| G2P-13 | Notification to each paid beneficiary | Done | Practice and code | Simulated SMS log, written once the switch confirms the credit · [test "D-03"](../test/e2e.test.js#L111) · [test "G2P through Pivotal"](../test/pivotal.test.js#L197) |
| G2P-14 | Disbursement report per batch | Done | Live | [G2P Batch 10 Disbursement Report.pdf](Demo%20Reports/G2P%20Batch%2010%20Disbursement%20Report.pdf) · [G2P Batch 10 Disbursement Report.csv](Demo%20Reports/G2P%20Batch%2010%20Disbursement%20Report.csv) |
| G2P-15 | Batch reconciliation (counts and value vs the switch) | Done | Live | [G2P Batch 12 Reconciliation.json](Demo%20Reports/G2P%20Batch%2012%20Reconciliation.json) · [G2P-15 Batch Reconciliation](evidence/G2P-15%20Batch%20Reconciliation.png) |
| G2P-16 | Settlement summary per payee DFSP for the window | Partly done | Live | Per hub window: the hub settlement API is not open to teams, so GoPay uses one window, `PIVOTAL`, and confirms each transfer with Pivotal transferStatus. team8 LRD 2 / 4.00, wallet5 LRD 21 / 322.00 and USD 3 / 8.50, all matching the switch · [G2P Settlement Summary PIVOTAL.json](Demo%20Reports/G2P%20Settlement%20Summary%20PIVOTAL.json) · [G2P-16 Settlement By Payee DFSP Live](evidence/G2P-16%20Settlement%20By%20Payee%20DFSP%20Live.png) |
| G2P-17 | Audit trail that cannot be edited | Done | Live | [G2P Batch 12 Audit Trail.csv](Demo%20Reports/G2P%20Batch%2012%20Audit%20Trail.csv) · [insert-only trigger](../src/db/schema.sql#L212) · [test "D-04"](../test/e2e.test.js#L147) |
| G2P-B1 | IFMIS-style export with field mapping | Done | Practice | [ifmis-export-nov-2026.csv](../data/ifmis-export-nov-2026.csv) · [test "G2P-B1"](../test/e2e.test.js#L189) |
| G2P-B2 | Schedule a batch | Done | Practice | Checked by hand; no automated test · [scheduler](../src/g2p/service.js#L237) |
| G2P-B3 | 5,000 records | Done | Practice | [load-test-result.txt](load-test-result.txt) · [test "G2P-B3"](../test/e2e.test.js#L349) |
| G2P-B4 | API for agencies, same validation and approval | Done | Live | Batches #10 and #12 were submitted through the API by the command line script · [G2P Pay File.ps1](../scripts/cli/G2P%20Pay%20File.ps1) · [G2P Batch 10 Audit Trail.csv](Demo%20Reports/G2P%20Batch%2010%20Audit%20Trail.csv) · [test "G2P-B4"](../test/e2e.test.js#L342) |
| G2P-E1 | Unregistered or invalid MSISDN | Done | Live | Batch #4 row 2 failed with 3204, row 1 paid · [G2P-E1 Invalid Number Failed Live](evidence/G2P-E1%20Invalid%20Number%20Failed%20Live.png) · [G2P Batch 4 Failed Records.csv](Demo%20Reports/G2P%20Batch%204%20Failed%20Records.csv) |
| G2P-E2 | Insufficient funds for the batch | Done | Live | [G2P-09 G2P-E2 Batch Held For Funds Live](evidence/G2P-09%20G2P-E2%20Batch%20Held%20For%20Funds%20Live.png) · [test "D-03 held"](../test/e2e.test.js#L137) |
| G2P-E3 | Payee DFSP rejects or times out | Partly done | Practice | Not shown live: waiting on the mentors for a DFSP that rejects. Practice rows 14 (5101) and 15 (3303) · [payroll-nov-2026-corrected.csv](../data/payroll-nov-2026-corrected.csv) · [test "D-03"](../test/e2e.test.js#L111) |

## UC-2: P2G collection with revenue split

| ID | Requirement | Status | Shown | Evidence |
| --- | --- | --- | --- | --- |
| P2G-01 | Agency payee with alias; references resolve through party lookup | Done | Live | Lookup is directed to the agency DFSP (team5, ACCOUNT_ID alias plus reference). The alias is not registered in the hub account lookup service. A wallet outside our app paid this way · [CR-01 External Wallet Payment Live](evidence/CR-01%20External%20Wallet%20Payment%20Live.png) · [test "P2G through Pivotal"](../test/pivotal.test.js#L254) |
| P2G-02 | Service catalogue | Done | Live | [P2G-02 Services Catalogue](evidence/P2G-02%20Services%20Catalogue.png) |
| P2G-03 | Payment obligation with unique reference | Done | Live | [RS-04 Licence Split To The Cent Live](evidence/RS-04%20Licence%20Split%20To%20The%20Cent%20Live.png) · [test "D-05"](../test/e2e.test.js#L199) |
| P2G-04 | Citizen chooses payment type, enters reference, sees the bill | Done | Live | [P2G-04 Citizen Confirms Bill Mobile](evidence/P2G-04%20Citizen%20Confirms%20Bill%20Mobile.png) · [P2G-04 Wrong Payment Type Refused Live](evidence/P2G-04%20Wrong%20Payment%20Type%20Refused%20Live.png) |
| P2G-05 | Paid through IIPS, reference travels with the transfer | Done | Live | One Pivotal transfer per payment: the citizen confirms on the same transfer that "Find my bill" started (LRD433 `01M98HGRTPSS1Q5EW4844YAZVM`, TM52026 `01M98HPPQ4Z82B3KWZQQPPR2GA`). Payee ID value `LRADOMLRAD0001` · [CR-01 Hub Transfer P2G Committed](evidence/CR-01%20Hub%20Transfer%20P2G%20Committed.png) · [test "P2G_SINGLE_TRANSFER"](../test/pivotal.test.js#L430) |
| P2G-06 | Fixed fee cannot change; wrong amount refused before transfer | Done | Live | [P2G-E3 Wrong Amount Refused Live](evidence/P2G-E3%20Wrong%20Amount%20Refused%20Live.png) · [test "D-07"](../test/e2e.test.js#L252) |
| P2G-07 | Paid reference cannot be paid again | Done | Live | [P2G-E2 Already Paid Refused Live](evidence/P2G-E2%20Already%20Paid%20Refused%20Live.png) · [test "D-07"](../test/e2e.test.js#L252) |
| P2G-08 | Receipt for citizen and agency | Done | Live | [P2G-08 Receipts Live](evidence/P2G-08%20Receipts%20Live.png) · [test "D-06"](../test/e2e.test.js#L231) |
| RS-01 | Split rule per service (A, B, flat or percent) | Done | Live | Customs is Treasury only (100%) from rule version 2 · [P2G-02 Services Catalogue](evidence/P2G-02%20Services%20Catalogue.png) · [test "RS-01"](../test/unit.test.js#L96) |
| RS-02 | Rules validated before saving | Done | Code | [test "RS-02 refuses 110%"](../test/unit.test.js#L42) · [test "RS-02 flat share"](../test/unit.test.js#L46) · [test "RS-02 one remainder"](../test/unit.test.js#L50) |
| RS-03 | Hub fee and DFSP fee, flat or percent of C | Done | Live | [RS-04 Licence Split To The Cent Live](evidence/RS-04%20Licence%20Split%20To%20The%20Cent%20Live.png) |
| RS-04 | Split calculated per committed transfer, to the cent | Done | Live | Licence LRD 2,500.00: A 375.00, B 100.00, hub 10.00, DFSP 20.25, N 1,994.75 · [RS-04 Test Set All Match](evidence/RS-04%20Test%20Set%20All%20Match.png) · [RS-04 Licence Split To The Cent Live](evidence/RS-04%20Licence%20Split%20To%20The%20Cent%20Live.png) · [P2G Split Report.csv](Demo%20Reports/P2G%20Split%20Report.csv) · [test "RS-04 worked example 1"](../test/unit.test.js#L15) · [test "RS-04 official test set"](../test/pivotal.test.js#L307) |
| RS-05 | Only committed transfers are split | Done | Live | Refused and aborted live payments left no split record · [P2G Split Report.csv](Demo%20Reports/P2G%20Split%20Report.csv) · [test "D-07"](../test/e2e.test.js#L252) |
| RS-06 | Split record cannot be edited | Done | Live | [insert-only trigger](../src/db/schema.sql#L220) · [P2G Split Report.csv](Demo%20Reports/P2G%20Split%20Report.csv) |
| RS-07 | Rule versions with effective date | Done | Live | [RS-07 Rule Versions Customs](evidence/RS-07%20Rule%20Versions%20Customs.png) · [test "RS-07"](../test/e2e.test.js#L390) |
| RS-08 | Transaction split report | Done | Live | [P2G Split Report.csv](Demo%20Reports/P2G%20Split%20Report.csv) |
| RS-09 | Distribution report per party and payer DFSP | Done | Live | [RS-09 Distribution Report Live](evidence/RS-09%20Distribution%20Report%20Live.png) · [P2G Distribution Report.csv](Demo%20Reports/P2G%20Distribution%20Report.csv) |
| RS-10 | Collections dashboard | Done | Live | [RS-10 Collections Dashboard Live](evidence/RS-10%20Collections%20Dashboard%20Live.png) |
| RS-B1 | Execute the distribution through the switch | Done | Practice | Not run live · [test "RS-B1"](../test/e2e.test.js#L335) |
| RS-B2 | QR on the payment notice | Done | Live | LRA-D-D9DFC9 `01M980AVF222S6WR8HG7AN2T5A` and LRA-D-502E5B `01M980CSJS046N75FN6KB99BHC` paid by scanning the notice · [RS-B2 Payment Notice QR](evidence/RS-B2%20Payment%20Notice%20QR.png) · [test "RS-B2"](../test/e2e.test.js#L284) |
| RS-B3 | Reconciliation of G with the switch | Done | Live | Caught a real gap: payment B, LRA-C-125158 USD 10.00 `01M961PYD83STDT9HY5Q6YQ2B4`, committed at the hub but its credit_amount never reached GoPay. Flagged as USD −10.00; LRD matches · [RS-B3 Reconciliation Flags Missing Credit Live](evidence/RS-B3%20Reconciliation%20Flags%20Missing%20Credit%20Live.png) · [P2G Reconciliation Report.json](Demo%20Reports/P2G%20Reconciliation%20Report.json) |
| P2G-E1 | Unknown or mistyped reference | Done | Live | Refused by our backend (3204) before any money moves. Known hub limit: the hub does not relay the refusal and times the transfer out, so the wallet shows the message after about 30 seconds · [P2G-E1 Unknown Reference Refused Live](evidence/P2G-E1%20Unknown%20Reference%20Refused%20Live.png) · [test "D-07"](../test/e2e.test.js#L252) |
| P2G-E2 | Reference already paid | Done | Live | [P2G-E2 Already Paid Refused Live](evidence/P2G-E2%20Already%20Paid%20Refused%20Live.png) |
| P2G-E3 | Amount does not match | Done | Live | [P2G-E3 Wrong Amount Refused Live](evidence/P2G-E3%20Wrong%20Amount%20Refused%20Live.png) |
| P2G-E4 | Payer has too little money or the transfer fails | Partly done | Practice | Practice wallet refuses a citizen with too little money; reference stays unpaid, no split. Live: a LRD 5,000,000.00 attempt was refused by Pivotal, but the net debit cap is not proven as the reason · [test "P2G-E4"](../test/pivotal.test.js#L386) · [test "D-07"](../test/e2e.test.js#L252) |
| P2G-E5 | Invalid split rule refused | Done | Code | [test "P2G-E5"](../test/e2e.test.js#L223) |

## Common requirements

| ID | Requirement | Status | Shown | Evidence |
| --- | --- | --- | --- | --- |
| CR-01 | Both use cases end to end on the provided environment, two or more DFSPs | Done | Live | G2P team5 to wallet5 and team8; P2G wallet5 to team5, including a mentor's own tool `01M95GMVDDSHD45C23CTK4D556` · [CR-01 Hub Transfer P2G Committed](evidence/CR-01%20Hub%20Transfer%20P2G%20Committed.png) · [CR-01 External Wallet Payment Live](evidence/CR-01%20External%20Wallet%20Payment%20Live.png) |
| CR-02 | Trace from business record to transfer ID and back | Done | Live | Reference LRA-D-0001 shows transfer ID 01a2471d-…, which is Pivotal `01M93HT80X8JXGHWJVT86EXNCS` (same 128 bits) · [CR-02 Trace A Payment](evidence/CR-02%20Trace%20A%20Payment.png) · [RS-04 Licence Split To The Cent Live](evidence/RS-04%20Licence%20Split%20To%20The%20Cent%20Live.png) |
| CR-03 | Plain-language errors, original code kept | Done | Live | [G2P-E1 Invalid Number Failed Live](evidence/G2P-E1%20Invalid%20Number%20Failed%20Live.png) · [src/errors.js](../src/errors.js) · [test "CR-03"](../test/pivotal.test.js#L405) |
| CR-04 | Role-based access; no hard-coded secrets | Done | Code | [src/auth.js](../src/auth.js) · [.env.example](../.env.example) |
| CR-05 | Only fictional data | Done | Code | [scripts/seed.js](../scripts/seed.js) |
| CR-06 | Architecture and one sequence per use case, every API call | Done | Docs | [Architecture](diagrams/Architecture.png) · [UC-1 sequence](diagrams/UC-1%20G2P%20Sequence.png) · [UC-2 sequence](diagrams/UC-2%20P2G%20Sequence.png) · [sources](diagrams.md) |
| CR-07 | Laptop browser; citizen screens on mobile | Done | Live | [P2G-04 Citizen Confirms Bill Mobile](evidence/P2G-04%20Citizen%20Confirms%20Bill%20Mobile.png) · [RS-10 Collections Dashboard Live](evidence/RS-10%20Collections%20Dashboard%20Live.png) |

## Extras beyond the brief

Not required by Track 1. Built on events GoPay already records; the payment path is unchanged. Shown on the practice app (mock hub).

| Extra | What it does | Evidence |
| --- | --- | --- |
| Notifications on events that already happen | Bill issued (SMS, and email with the QR notice); reminders by button, X days before and on the due date, never for paid or cancelled; payment received to the citizen and the agency. Recipients masked, SMS under 160 characters | [Bill Notification SMS and Email](evidence/Bill%20Notification%20SMS%20and%20Email.png) · [Payment Received Notification](evidence/Payment%20Received%20Notification.png) · [test "bill issued"](../test/notify.test.js#L53) · [test "payment received"](../test/notify.test.js#L80) · [test "reminders"](../test/notify.test.js#L101) |
| Staff tasks and outcomes | Batch submitted goes to the checkers; approved, rejected with reason, held, completed, partly completed, failed and failed records ready to resubmit go to the maker, with a link. Bell with unread count; optional email copy | [Checker Task Notification](evidence/Checker%20Task%20Notification.png) · [Maker Batch Outcome Notification](evidence/Maker%20Batch%20Outcome%20Notification.png) · [test "batch submitted"](../test/notify.test.js#L126) · [test "batch outcome"](../test/notify.test.js#L145) |
| Reconciliation alert | A payment committed at the switch but not credited raises an in-app alert to the revenue officer | [test "reconciliation flag"](../test/notify.test.js#L241) |
| Issues | Tickets from a failed batch record, a reference or Sapo Wallet. Open, In progress, Resolved; message thread; every change audited; agency scope, admin sees all. Replies reach the other side, the citizen by SMS or email | [Issue Ticket Thread](evidence/Issue%20Ticket%20Thread.png) · [Citizen Report A Problem](evidence/Citizen%20Report%20A%20Problem.png) · [test "ticket created and replied"](../test/notify.test.js#L172) · [test "citizen reports a problem"](../test/notify.test.js#L202) |
| Notification settings and log | Per agency: SMS and email on or off, reminder days, support phone and email, sender name. Admin log filterable by channel and type. Email goes to an outbox unless SMTP is configured | [Notification Settings](evidence/Notification%20Settings.png) · [test "settings"](../test/notify.test.js#L224) · [test "admin notification log"](../test/notify.test.js#L251) |
