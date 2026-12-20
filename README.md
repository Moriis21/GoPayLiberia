<p><img src="docs/brand/GoPay%20Official%20Logo.png" alt="GoPay Liberia: Pay every citizen. Collect every fee." width="440"></p>

# GoPay Liberia: G2P disbursement and P2G collection with revenue split

**Team Loop Masters** · Mojaloop Liberia Hackathon 2026 · Track 1

## The problem

Source: Track 1 Execution Brief, section 1 (Mojaloop Hackathon in Liberia).

Liberia has a national payment switch, IIPS (Pay Na-Na), connecting banks and mobile wallets. But two of the highest-impact payment flows in the country both involve government, and both still depend on cheques, cash, manual files and reconciliation by hand.

### G2P: government cannot connect to the switch on its own

Ministries pay civil servant wages, pensions, social benefits, scholarships and grants every month, prepared by the Treasury in IFMIS. These systems can export a payment list in Excel or CSV, but they cannot call the Mojaloop APIs, look up parties, handle quotes or track each transfer. Building an API integration for every ministry would be slow and expensive. The ministry reports:

- Delayed payments, especially to beneficiaries in remote and rural areas
- High transaction and handling costs
- Little transparency, and difficulty reconciling what was paid against what was intended
- Limited reach to underserved people, and the safety risks of handling cash

### P2G: citizens cannot easily pay government, and revenue is shared by hand

Fees for business registration, licences, permits, certificates and customs are paid in cash or at one specific bank branch, which means travel, queues and the risk of leakage. One fee also belongs to several parties: the collecting agency, a service partner and the national treasury, while the hub and the DFSP charge their own fees. Today that split is worked out manually after the fact: slow, error-prone and hard to audit.

### What is missing

Mojaloop already provides party lookup, quotes, transfers and settlement. What is missing is the application layer that turns these into simple, trusted products for government and citizens.

## Our answer: GoPay Liberia

One portal between government and the switch: an agency uploads its usual payroll file and a second officer approves it, and GoPay pays every person (UC-1). A citizen pays a fee from their own wallet by reference or QR, and each payment is split to the cent between the agency, the service partner, the hub and DFSP fees, and the treasury (UC-2).

| Problem from the brief | How GoPay solves it | Proven |
| --- | --- | --- |
| Ministry systems cannot call the switch | Upload the existing payroll file or build the list in the portal; GoPay does lookup, quotes and transfers | Live |
| Delayed payments, limited reach | Pays any wallet or bank on any connected DFSP (wallet5 and team8 proven); USSD for basic phones with no internet | Live |
| Little transparency, hard reconciliation | Status, code and reason per record; reconciliation with the switch; caught 1 missing credit (USD 10.00) | Live |
| Fraud and ghost workers | Maker-checker, nobody approves their own batch; ghost-worker check against the real account holder before payment | Practice and live |
| Cash, queues, one bank branch | Pay by reference from any wallet, QR code, or USSD pay code; official receipt by SMS and email with a verify QR | Live |
| Split done by hand after the fact | Automatic split engine with configurable, versioned rules; brief worked examples match to the cent; split records cannot be edited | Live |
| Hard to audit | Role dashboards, downloadable reports, audit log of every sign-in and action | Live |

Who uses it: Agency makers and checkers (for example the Ministry of Finance), revenue officers (for example the Liberia Revenue Authority), the portal administrator, and citizens paying from any DFSP.

## Proven live on the Mojaloop hub

Through Pivotal, 5 to 8 December 2026. Our DFSPs: `team5` (government: pays G2P, collects P2G) and `wallet5` (citizens). `team8`, another team's DFSP, was a second payee.

| Use case | Committed at the hub | Recorded by GoPay | Payee DFSP |
| --- | --- | --- | --- |
| G2P | 26 payments: LRD 326.00 (23) and USD 8.50 (3) | All 26, reconciled with the switch. Plus 1 failed on purpose (unregistered number), 1 batch held for funds | wallet5: LRD 322.00 (21), USD 8.50 (3). team8: LRD 4.00 (2) |
| P2G | 18 payments: LRD 12,501.00 (6) and USD 341.50 (12) | 17: LRD 12,501.00 (6) and USD 331.50 (11), split to the cent. 1 (USD 10.00) flagged by our reconciliation: the hub never sent its credit | team5 (paid from wallet5) |

**One transfer per citizen payment.** In Sapo Wallet, "Find my bill" starts the citizen's own Pivotal transfer and holds it at party confirmation; "Confirm and pay" completes that same transfer. Cancel, or 180 seconds without confirming, declines it and nothing moves. Proven live on 7 December: LRD433 and TM52026 paid on their held transfer, a Cancel test declined its held transfer, and an expiry test declined the held transfer and paid with exactly one fresh transfer.

| What it proves | Pivotal transfer ID |
| --- | --- |
| First live G2P payment, team5 to wallet5, LRD 1.00 | `01M933QA1CM2JK7EVX0H5YHTES` |
| G2P batch #12 to a second payee DFSP (team8), sent by the command line API | `01M98JY1EVDRW9J6GXAH83PKWG` |
| P2G domestic: driver's licence LRD 2,500.00, split A 375.00, B 100.00, hub 10.00, DFSP 20.25, N 1,994.75 | `01M93HT80X8JXGHWJVT86EXNCS` |
| P2G customs USD 30.00, 100% to the treasury (rule version 2) | `01M9809QG4VZN78TG2G665952Z` |
| P2G from a wallet outside our app: a mentor's own tool paid LRA-D-2203E2, USD 48.75 | `01M95GMVDDSHD45C23CTK4D556` |
| P2G paid by scanning the QR on the printed notice, USD 60.00 | `01M980AVF222S6WR8HG7AN2T5A` |

Automated tests: 196 (153 API tests and 43 browser tests), 0 failing; the 5,000-record load test runs separately ([latest run](docs/Test%20Results.txt)).

Every brief ID, its status and its evidence: **[requirements checklist](docs/requirements-checklist.md)** (54 Done, 3 Partly done, none Not done).

## What makes GoPay different

- **One transfer per citizen payment.** The bill lookup holds the citizen's own transfer and "Confirm and pay" completes it. No lookup transfer, no second debit.
- **Splits you can prove.** Every committed payment is split to the cent by a versioned rule, stored insert-only, and reconciled with the switch. Our reconciliation caught a real gap on the live hub.
- **Any phone can pay.** A citizen without a smartphone or internet dials a USSD code, enters the reference and confirms with the wallet PIN, through the same switch and the same checks ([USSD](#ussd-for-feature-phones)).
- **Ghost workers get caught before the money leaves.** The checker sees shared phone numbers, changed numbers, possible double payments and unusual amounts, and can compare every payroll name with the account holder name at the switch ([integrity check](#payroll-integrity-check-ghost-workers)). It flags only; people decide.
- **Paying takes one tap or one dial.** Every bill message starts with the reference and carries a 6-digit pay code, a Pay now link and, on a basic phone, `*227*<code>#` ([pay codes](#pay-codes-and-pay-now-links)).
- **A receipt anyone can check.** The QR on each receipt opens a public page that says Valid or Not found, without personal details ([receipt verification](#receipt-verification)).
- **Nobody is left wondering.** Citizens get the bill, reminders and the receipt by SMS or email. Checkers are told when a batch waits for them, and makers are told how it ended. Anyone can report a problem, including the citizen from the wallet, and gets the reply where they are ([notifications](#notifications-and-support)).
- **Built for agencies without IT teams.** Upload the payroll file you already have, approve with a second officer, and get reports a ministry accountant can read.

Every extra is additive and has its own switch, so the payment path the brief asks for is unchanged.

## Quick start

The practice version uses the built-in mock hub, so it needs no Mojaloop environment. You only need [Docker Desktop](https://www.docker.com/products/docker-desktop).

**Windows:** double click **Setup GoPay.cmd**. It makes a `.env` with fresh secrets, starts the app and its database, loads the demo data and opens the portal.

**Any system:**

```bash
git clone https://github.com/Moriis21/GoPayLiberia.git && cd GoPayLiberia
cp .env.example .env    # set JWT_SECRET, DEMO_PASSWORD (10+ characters) and add POSTGRES_PASSWORD
docker compose up --build -d
docker compose run --rm app node scripts/seed.js --demo
```

Open http://localhost:3000 for the landing page, http://localhost:3000/portal for the portal (with `LANDING_PAGE_ENABLED=false` the portal stays at http://localhost:3000) and http://localhost:3000/citizen (in a phone-sized window) for Sapo Wallet, the citizen app.

| Login | Role |
| --- | --- |
| `admin` | Portal administrator: agencies, users, trace a payment, all reports |
| `mof.maker` | Maker, Ministry of Finance (Demo): uploads and submits payroll files |
| `mof.checker` | Checker, Ministry of Finance (Demo): approves or rejects batches |
| `lra.revenue` | Revenue administrator, Liberia Revenue Authority (Demo): services, split rules, references, reports |

Every login uses the password in `DEMO_PASSWORD` in your `.env`. It is never written in this repository.

## Demo walkthrough D-01 to D-09

| Step | What to show | Screen to open |
| --- | --- | --- |
| D-01 | Register an agency with its maker and checker | `admin`: Agencies, then Users |
| D-02 | Upload the bad file and see each error on its row, then the corrected file | `mof.maker`: New payment batch |
| D-03 | Approve and pay; dashboard and SMS log; a batch over the funds is held | `mof.checker`: Waiting for approval, then the batch page |
| D-04 | Disbursement report, reconciliation, settlement, audit trail; resubmit failed records | Batch tabs, Settlement summary |
| D-05 | Services, fees and the split rules (domestic, and customs 100% to the treasury) | `lra.revenue`: Services and split rules |
| D-06 | Citizen pays a domestic and a customs reference; receipts and splits | `/citizen` (Sapo Wallet), then Payment references |
| D-07 | P2G exceptions, and a rule change that creates a new version | Sapo Wallet, then a rule's New version |
| D-08 | Split, distribution and reconciliation reports; collections dashboard; test set | `lra.revenue`: Reports, Distribution, Dashboard |
| D-09 | Bonus items: IFMIS mapping, scheduling, API, distribution, QR, 5,000 records | See the checklist; [Problem and Adoption Plan](docs/Problem%20and%20Adoption%20Plan.md) |

Files and values for each step: [demo script in detail](#demo-script-in-detail).

## Links

| | |
| --- | --- |
| Requirements checklist, every brief ID with evidence | [docs/requirements-checklist.md](docs/requirements-checklist.md) |
| Architecture and one sequence diagram per use case (CR-06) | [docs/diagrams](docs/diagrams) and [docs/diagrams.md](docs/diagrams.md) |
| Reports exported from the live app (G2P batches #1 to #13, settlement, P2G split, distribution, reconciliation) | [docs/Demo Reports](docs/Demo%20Reports) |
| One screenshot per requirement group | [docs/evidence](docs/evidence) |
| API spec of the agency backend the hub calls | [docs/GoPay Pivotal Backend API.yaml](docs/GoPay%20Pivotal%20Backend%20API.yaml) |
| Pitch deck | [docs/GoPay Liberia Pitch.pdf](docs/GoPay%20Liberia%20Pitch.pdf) |
| Problem, users, value and adoption plan | [docs/Problem and Adoption Plan.md](docs/Problem%20and%20Adoption%20Plan.md) |
| Automated tests: 196, 0 failing | [docs/Test Results.txt](docs/Test%20Results.txt) |
| 5,000-record run (G2P-B3) | [docs/load-test-result.txt](docs/load-test-result.txt) |

## Team: Loop Masters

| Name | Role |
| --- | --- |
| Diamond D. Sulonteh | Project Lead |
| Herbert Topoh | Lead Developer and System Administrator |
| Abba A. Mondyu | System Architect |
| Morris L. Dorley Jr | System Administrator and Developer |

## Contents

1. [The problem](#the-problem)
2. [Our answer: GoPay Liberia](#our-answer-gopay-liberia)
3. [Proven live on the Mojaloop hub](#proven-live-on-the-mojaloop-hub)
4. [What makes GoPay different](#what-makes-gopay-different)
5. [Quick start](#quick-start)
6. [Demo walkthrough D-01 to D-09](#demo-walkthrough-d-01-to-d-09)
7. [Links](#links)
8. [Team: Loop Masters](#team-loop-masters)
9. [How it works](#how-it-works)
10. [Live results in detail](#live-results-in-detail)
11. [Demo script in detail](#demo-script-in-detail)
12. [Run it: more options](#run-it-more-options)
13. [Connecting to the hackathon environment (pivotal mode)](#connecting-to-the-hackathon-environment-pivotal-mode)
14. [Notifications and support](#notifications-and-support)
15. [USSD for feature phones](#ussd-for-feature-phones)
16. [Payroll integrity check (ghost workers)](#payroll-integrity-check-ghost-workers)
17. [Receipt verification](#receipt-verification)
18. [Pay codes and Pay now links](#pay-codes-and-pay-now-links)
19. [Citizen phone simulator](#citizen-phone-simulator)
20. [Real phones](#real-phones)
21. [Use it on a real phone](#use-it-on-a-real-phone)
22. [Landing page](#landing-page)
23. [Tests, scaling and project layout](#tests)
24. [Known limits and open items](#known-limits-and-open-items)

## How it works

- **UC-1 G2P bulk disbursement portal.** An agency with no API-capable system uploads a payroll file. A checker approves it, and the portal pays every beneficiary through the switch, with status per record, notifications, reconciliation, a settlement summary and an audit trail.
- **UC-2 P2G collection with revenue split.** A citizen pays a government fee from any DFSP using a reference. Each committed payment is split between the agency (A), the service partner (B), the hub and DFSP fees, and the treasury (N), using versioned rules. Reports reconcile to the cent.

| Mode | What it talks to | Use it for |
| --- | --- | --- |
| `MOJALOOP_MODE=pivotal` | The hackathon environment, through the Pivotal Connector API (outbound) and the Pivotal ThitsaWallet connector (inbound) | The live demo on the provided environment (CR-01) |
| `MOJALOOP_MODE=mock` (default) | A built-in simulated hub with five DFSPs, positions, settlement windows and test behaviours | Practice, tests, and a full demo without a Mojaloop environment |
| `MOJALOOP_MODE=sdk` | A Mojaloop hub through SDK scheme adapters and the hub admin APIs | Deployments that use SDK scheme adapters instead of Pivotal |

**Stack:** Node.js 20+, Express, PostgreSQL 16, and plain JavaScript in the browser with no build step. Money is always decimal, never floating point (SP-02). Audit, split record and split rule tables are insert-only (database triggers).

## Live results in detail

All on the hackathon hub through Pivotal. The hub's Operation Portal shows each transfer as COMMITTED.

**G2P batches** (maker uploads or the API submits, checker approves once)

| Batch | Programme | Total | Result | Pivotal transfer IDs |
| --- | --- | --- | --- | --- |
| #1 | Live test | LRD 1.00 | FAILED, 3102 (first connection test) | |
| #2 | Live test 2 | LRD 1.00 | COMPLETED | `01M933QA1CM2JK7EVX0H5YHTES` |
| #3 | December pension live | LRD 3.00 | COMPLETED 3 of 3 | `01M934S2W8G1KJSBFJ3RGR3QX6`, `01M934S2W2YAPA60K1VT6SGJ2R`, `01M934SEB704B8TWC6BG6CC566` |
| #4 | Live exception invalid number (G2P-E1) | LRD 2.00 | PARTIALLY_COMPLETED: row 2 (70000001) failed at lookup, 3204 | |
| #5 | Live exception insufficient funds (G2P-E2) | LRD 1,000,001.00 | HELD before any transfer, short by 6.00 | |
| #6 to #8 | December Pension Run 1 to 3 of 3 | LRD 80.00, 85.00, 60.00 | COMPLETED 9 of 9 | `01M97ZZ718K1ZRM5C8N20YAKRC`, `01M97ZZ7156P7PHNKVAMF4CAQB`, `01M97ZZMWN6P0R6YZPDB9HR1S4`, `01M9800XF4RPXSSMQSGED869H2`, `01M9800XS221YY9YWRB9PZ3C40`, `01M9801AR9E3GN1T7G0D46W4N4`, `01M9802DT40HD3RJJWC1YVTGAV`, `01M9802DSY7J0AAHE54GSMHCTD`, `01M9802VGJ0BR2T626VD5HPZG9` |
| #9 | December Grants | USD 8.50 | COMPLETED 3 of 3 | `01M9803WMPD7CPJKXCVSJYQZT8`, `01M9803WMM22TWNRR3SJ041A11`, `01M98047G5CP65DC8AQTSDAQGJ` |
| #10 | Test Payroll, through the API (command line) | LRD 45.00 | COMPLETED 3 of 3 | `01M986YJWSZQKA9FEBEEZ51B69`, `01M986YJWP4MZDJRFX4G13PC4D`, `01M986Z1NPFC2E2BH6Z3ZHQH1R` |
| #11 | ZTE Payment for December, portal upload | LRD 45.00 | COMPLETED 3 of 3 | `01M98B960386CJ6M25S10VR5E6`, `01M98B960M61X27VACSQN51ERH`, `01M98B9K68NNC38YD53Q7KAMRZ` |
| #12 | Other DFSP Payroll, through the API: 2 rows to team8, 1 to wallet5 | LRD 6.00 | COMPLETED 3 of 3 | `01M98JY1EVDRW9J6GXAH83PKWG`, `01M98JY1EXCR687QWXQ8HRPTDD`, `01M98JYFEXV5QC5WYK5YHTXSHH` |
| #13 | Test payroll, bad file (G2P-06) | USD 50.00 | VALIDATION_ERRORS, nothing sent | |

Settlement summary, window PIVOTAL, payer team5: team8 LRD 2 / 4.00; wallet5 LRD 21 / 322.00 and USD 3 / 8.50, all matching the switch ([report](docs/Demo%20Reports/G2P%20Settlement%20Summary%20PIVOTAL.json)).

**P2G payments** (citizen pays from wallet5, the agency collects at team5)

| Date | Reference | Service (rule) | Amount | How | Pivotal transfer ID | Split A / B / hub / DFSP / N |
| --- | --- | --- | --- | --- | --- | --- |
| 5 Dec | LRA-D-EB0624 | Live test fee | LRD 1.00 | Sapo Wallet | `01M93DVW0RBM25KZP0YA25SHG3` | 0.10 / 0.02 / 0 / 0 / 0.88 |
| 5 Dec | LRA-C-0001 | Customs (v1, before the correction) | USD 48.75 | Sapo Wallet | `01M93HRTH9VZ9AE2FGFGEP30A1` | 4.88 / 0.98 / 0.21 / 0.50 / 42.18 |
| 5 Dec | LRA-D-0001 | Driver's licence | LRD 2,500.00 | Sapo Wallet | `01M93HT80X8JXGHWJVT86EXNCS` | 375.00 / 100.00 / 10.00 / 20.25 / 1,994.75 |
| 6 Dec | LRA-D-2203E2 | Business registration (worked example 1) | USD 48.75 | **A mentor's own tool**, wallet5 999267688 | `01M95GMVDDSHD45C23CTK4D556` | 4.88 / 0.98 / 0.21 / 0.50 / 42.18 |
| 6 Dec | LRA-C-125158 | Customs (v2, treasury only) | USD 10.00 | Sapo Wallet | `01M961PYD83STDT9HY5Q6YQ2B4` | **Not credited**: committed at the hub, credit_amount never arrived; flagged by RS-B3 |
| 7 Dec | LRA-C-EB64DD | Customs (v2) | USD 15.00 | typed | `01M9807FSNX5JW7CR4JHV8V7P2` | 0 / 0 / 0 / 0 / 15.00 |
| 7 Dec | LRA-D-15EE18 | Business registration | USD 25.00 | typed | `01M9808RGWX761KFRCG3NJYKV3` | 2.50 / 0.50 / 0.11 / 0.50 / 21.39 |
| 7 Dec | LRA-C-7E2486 | Customs (v2) | USD 30.00 | typed | `01M9809QG4VZN78TG2G665952Z` | 0 / 0 / 0 / 0 / 30.00 |
| 7 Dec | LRA-D-D9DFC9 | Business registration | USD 60.00 | **QR** | `01M980AVF222S6WR8HG7AN2T5A` | 6.00 / 1.20 / 0.26 / 0.50 / 52.04 |
| 7 Dec | LRA-D-9991DB | Driver's licence | LRD 2,500.00 | typed | `01M980BT8KANV9XSBVZW0KJNHQ` | 375.00 / 100.00 / 10.00 / 20.25 / 1,994.75 |
| 7 Dec | LRA-D-502E5B | Driver's licence | LRD 2,500.00 | **QR** | `01M980CSJS046N75FN6KB99BHC` | 375.00 / 100.00 / 10.00 / 20.25 / 1,994.75 |
| 7 Dec | LRD433 | Business registration | USD 100.00 | typed, one-transfer flow | `01M98HGRTPSS1Q5EW4844YAZVM` | 10.00 / 2.00 / 0.44 / 0.50 / 87.06 |
| 7 Dec | TM52026 | Driver's licence | LRD 2,500.00 | typed, one-transfer flow | `01M98HPPQ4Z82B3KWZQQPPR2GA` | 375.00 / 100.00 / 10.00 / 20.25 / 1,994.75 |
| 7 Dec | LRA-D-4865C2 | Business registration | USD 1.00 | Cancel test: Find my bill, then Cancel | `01M98QAG7XDSP7V1DRGM7Q630A` declined (4101) | Not paid, reference UNPAID, no split |
| 7 Dec | LRA-D-B5CB18 | Business registration | USD 1.00 | Expiry test: held `01M98QAWTZMDG1Z0KDSSG5B4QY` declined after 180 s, then paid | `01M98QH08XNGA8KZYNEACGZEVK` | 0.10 / 0.02 / 0 / 0.50 / 0.38 |
| 7 Dec | LRA-D-106C4C | Business registration | USD 1.00 | USSD (live, basic phone) | `01M99AX3SX6PFM5QWJDR62PV6K` | 0.10 / 0.02 / 0 / 0.50 / 0.38 |
| 7 Dec | LRA-D-2569FC | Business registration | USD 1.00 | Phone simulator | `01M99DT1YYF39DYW507C03KHEP` | 0.10 / 0.02 / 0 / 0.50 / 0.38 |
| 8 Dec | CUS-0824 | Driver's licence | LRD 2,500.00 | not recorded | `01M99FNSVFJJRKP654KNHVRFFY` | 375.00 / 100.00 / 10.00 / 20.25 / 1,994.75 |
| 8 Dec | LRA-D-21F7A4 | Business registration | USD 1.00 | **USSD** | `01M99M2DEV03NAXZP7D8AWPKY5` | 0.10 / 0.02 / 0 / 0.50 / 0.38 |

- For each payment the hub called our agency backend three times: find_user_quote, calculate_fee (checks the amount and reserves the bill) and credit_amount (records the payment, its split and both receipts).
- **Mentors' correction (5 December):** the split applies to domestic payments only; customs goes 100% to the treasury. Customs got rule version 2, *Treasury only (100%)*. LRA-C-0001 keeps its version 1 split, because split records never change (RS-07).
- **Payment from outside our app (6 December):** a mentor paid LRA-D-2203E2 with their own tool. Earlier the same tool sent 1.00 for that reference, and our calculate_fee refused it (5101, APP-AMOUNT-MISMATCH): the P2G-06 check works for any wallet. The payer DFSP shows "Via Mojaloop hub", because the connector does not send it.
- **Payment B (6 December):** LRA-C-125158, USD 10.00. Pivotal reports the transfer COMPLETED, but its credit_amount never reached GoPay, so the reference stays UNPAID with no split. Our reconciliation flags USD −10.00 against the switch. We asked the mentors to resend the credit.
- **One-transfer flow (7 December):** since 15:17 UTC every P2G payment used exactly one Pivotal transfer (checked in `logs/pivotal.log` and the transfer journal). The declined-lookup "errors" on the wallet5 Pivotal dashboard before 15:17 UTC on 7 December (ABORTED, 4101 "Payer rejected party confirmation") came from the old lookup method, which started a transfer at "Find my bill" and declined it on purpose before paying with a second one. They are not failed payments, and no money moved.
- **Exceptions refused live before any transfer:** unknown reference (P2G-E1), already paid (P2G-E2), wrong amount (P2G-E3), a domestic reference under customs (P2G-04). An LRD 5,000,000.00 payment was refused by Pivotal, but the net debit cap is not proven as the reason (P2G-E4).
- On the evening of 5 December Pivotal refused citizen payments to team5 with code 5000 (inner 3000) before asking our backend. The hub side was fixed by the next morning. Our requests did not change.

## Demo script in detail

| Step | Do this | Files and values |
| --- | --- | --- |
| D-01 | As `admin`: Agencies → Register agency (payer DFSP `gov-payer-dfsp`, funding account `MOF-PAYROLL`), then Users → add a maker and a checker | |
| D-02 | As the maker: New payment batch → upload the bad file (status Uploaded) → Validate file. 7 rows are flagged with the row number and reason. Then upload the corrected file | Bad: `data/payroll-nov-2026-BAD.csv`, control count 16, USD 1,863.75. Corrected: `data/payroll-nov-2026-corrected.csv`, 16, USD 2,390.50 |
| D-03 | Maker submits; the checker approves. Show the dashboard and the Notifications tab. Upload the over-limit file, approve it: it is held | `data/pension-arrears-OVER-LIMIT.csv`, 10, USD 25,000.00 |
| D-04 | Disbursement report (CSV, PDF), Reconciliation tab, Settlement summary, Audit trail. Export the failed records, fix the unregistered number, resubmit as a linked batch | |
| D-05 | As `lra.revenue`: Services and split rules. Customs duty is Treasury only (100%); Business registration fee shows versions 1 and 2 | |
| D-06 | Open `/citizen` on a phone. Pay `LRA-D-0001` (LRD 2,500.00), `LRA-D-0010` (USD 48.75) and `LRA-C-0001` (customs USD 48.75). Show the receipts, then Reports → split report | Licence = worked example 2, business registration = worked example 1, customs N = G |
| D-07 | Unknown reference, the same reference twice, a changed amount (Test options), wallet `231555000002` (too little money). Then save a new rule version and pay `LRA-D-0002` under it | |
| D-08 | Reports → split, distribution, reconciliation; Dashboard. "Demo: seed a mismatch" shows RS-B3 flagging (practice only). Reports → Test set runs the official test set line by line | `data/split test set example.csv` |
| D-09 | IFMIS mapping, scheduling ("Run at"), the API, distribution, QR notice, 5,000 records | `data/ifmis-export-nov-2026.csv` (6 rows, USD 1,395.00) |

The corrected payroll file keeps four rows that fail at execution on purpose: row 13 is unregistered (3204), row 14 is rejected by the payee (5101), row 15 times out (3303), and row 16 is held at a different DFSP from the one in the file. Practice wallets: `231555000001` has money, `231555000002` has too little, `231555000003` times out, `231555000004` is stopped by the switch with no reason code.

**Command line (G2P-B4 and P2G):** `scripts/cli/G2P Pay File.ps1` submits a payment file through the API with the same validation and maker-checker approval, and `scripts/cli/P2G Issue And Pay.ps1` issues a reference and pays it from Sapo Wallet. Both default to http://localhost:3000 and ask for the password; they never store it. The files used on the live hub are in `data/demo` and `data/live`.

## Run it: more options

**Windows, every day after setup:** **Start GoPay.cmd** and **Stop GoPay.cmd** (Docker Desktop must be open). Your demo data is kept between starts. If Windows shows "Windows protected your PC", click **More info**, then **Run anyway**: the files only run Docker commands in this folder.

| Problem | What to do |
| --- | --- |
| "Docker Desktop is not running" | Open Docker Desktop, wait for **Engine running**, run the file again |
| "port is already allocated" | Another program is using port 3000. Close it and start again |
| "The demo data did not load" | Wait one minute and run **Setup GoPay.cmd** again. It is safe to run twice |
| Wrong username or password | Use the `DEMO_PASSWORD` line in `.env` |
| A clean start | In Docker Desktop, delete the **gopay** containers and the **gopay_pgdata** volume, then run setup again |

**Windows PowerShell by hand:** `powershell -ep Bypass -File scripts\make-env.ps1`, then the three `docker compose` lines above. `docker compose logs -f app` shows the app's messages; `docker compose down -v` wipes everything.

**Without Docker:** install Node.js 20.6+ and PostgreSQL 16, create a database, copy `.env.example` to `.env` and set `DATABASE_URL`, `JWT_SECRET` and `DEMO_PASSWORD`, then `npm ci`, `node --env-file=.env scripts/seed.js --demo` and `node --env-file=.env src/server.js`. `npm run seed` without `--demo` starts clean, with only the admin user, which suits a live D-01.

Never share `.env`, never commit it, and never put a password or key in a screenshot or slide.

## Connecting to the hackathon environment (pivotal mode)

The hackathon hub is reached through Pivotal. `test/pivotal.test.js` runs both use cases against a local stand-in that enforces the Pivotal API v1.0.3 rules and checks every signature.

| Step | G2P (we pay) | P2G (citizens pay us) |
| --- | --- | --- |
| Discovery | `POST /secured/sendmoney` per record. The party that comes back is checked against the DFSP in the file; a mismatch is declined with `acceptParty: false` before any quote | The connector calls our `find_user_quote?mobile=<alias+reference>` |
| Agreement | `PUT /secured/sendmoney/{id}` with `acceptParty: true` | The connector calls our `calculate_fee`: the amount must equal the amount due (P2G-06), and the reference is reserved (P2G-07) |
| Transfer | `PUT /secured/sendmoney/{id}` with `acceptQuote: true`. A `PENDING` answer is followed up with `GET /secured/transferStatus/{id}` | After the hub commits, the connector calls our `credit_amount`: the reference is marked Paid, receipts are issued and the split is recorded |

- Every call is signed: a raw RS256 JWT in `Authorization`, whose payload is the request body. `GET transferStatus` uses a signed protected header (`uri`, `method`, `date`, a fresh `nonce`). `fspiop-source` is always the payer DFSP.
- Pivotal accepts letters and digits only in `idValue`, so a P2G payee ID is the agency alias plus the reference: `LRA-CUS` with `LRA-C-0001` travels as `LRACUSLRAC0001`. This is how the payment type reaches the agency backend, which refuses a reference of the wrong type (P2G-04).
- Pivotal transfer IDs are ULIDs. The database stores UUIDs; each ULID converts to the UUID with the same 128 bits, exactly and reversibly (CR-02).
- A transfer with no final answer stays In progress. It is never reported as failed, so it is never paid twice. Pivotal has no bulk call, so G2P sends one payment per record, `G2P_CONCURRENCY` at a time.
- Reconciliation and the settlement summary confirm each transfer with `GET /secured/transferStatus` and use one window, `PIVOTAL`, because the hub's reporting and settlement APIs are not open to teams. The funds check (G2P-09) uses `PIVOTAL_FUNDS_<CURRENCY>` (net debit cap minus position, read in the Operation Portal) minus what GoPay has sent since.
- `P2G_SINGLE_TRANSFER` (default `true`) gives one transfer per citizen payment, as described above. `false` restores the old lookup method (a declined lookup transfer, then a second transfer to pay).

**Set up:** copy `.env.example` to `.env`, set `MOJALOOP_MODE=pivotal` and `PIVOTAL_URL`, and list each DFSP's private key (kept outside the project) in `PIVOTAL_SIGNING_KEYS`. Register the agencies with the DFSP IDs from the trainers. Ask the trainers to point the collection DFSP's connector at `<this app>/pivotal-backend/<collection DFSP>/<PIVOTAL_BACKEND_TOKEN>/`, and restrict that path with the token or `PIVOTAL_BACKEND_ALLOW_IPS`. The backend API is described in [docs/GoPay Pivotal Backend API.yaml](docs/GoPay%20Pivotal%20Backend%20API.yaml).

**sdk mode** connects through Mojaloop SDK scheme adapters (`SDK_*` and `HUB_*` settings in `.env.example`). It is written against the SDK Outbound and Backend APIs but was not run against a live hub; for the hackathon, use pivotal mode.

## Notifications and support

An extra beyond the brief. GoPay sends messages on events it already records (the audit log), so the payment path does not change. Every message is idempotent, plain text, and SMS stays under 160 characters.

| Event | Who hears | Channel |
| --- | --- | --- |
| Reference issued with a phone or email | Citizen: service, amount, due date, reference (email carries the QR notice) | SMS, email |
| Reminder: button, X days before the due date (per agency, default 2) and on the due date | Citizen, never for paid or cancelled references | SMS, email |
| Payment committed | Citizen (receipt number) and the revenue officers | SMS, email, in-app |
| Committed at the switch but not credited (reconciliation) | Revenue officers | In-app |
| Batch submitted | Checkers of the agency | In-app, email copy |
| Approved, rejected (with reason), held, completed, partly completed, failed; failed records ready to resubmit | The maker, with a link | In-app, email copy |
| Issue opened, replied to, status changed | The other side; the citizen by SMS or email | In-app, SMS, email |

- **In the portal:** a bell with the unread count; a Messages list on every reference, batch and issue (recipients masked, for example ****8989 and m***@example.org); an admin notification log filterable by channel and type.
- **Issues:** opened from a failed batch record, a reference, or "Report a problem" in Sapo Wallet (on the receipt and on error screens). Open, In progress, Resolved, with a message thread and every change audited. Agencies see their own issues; the admin sees all.
- **Settings per agency:** SMS and email on or off, reminder days, support phone and email (shown to citizens), and the sender name.
- **Delivery:** SMS is simulated and logged. Email goes to an outbox unless `SMTP_HOST` is set in `.env` (see `.env.example`). The beneficiary SMS of G2P-13 is unchanged.

Screenshots: [bill](docs/evidence/Bill%20Notification%20SMS%20and%20Email.png), [payment received](docs/evidence/Payment%20Received%20Notification.png), [checker task](docs/evidence/Checker%20Task%20Notification.png), [maker outcome](docs/evidence/Maker%20Batch%20Outcome%20Notification.png), [issue thread](docs/evidence/Issue%20Ticket%20Thread.png), [citizen report](docs/evidence/Citizen%20Report%20A%20Problem.png), [settings](docs/evidence/Notification%20Settings.png).

## USSD for feature phones

An extra beyond the brief, off unless `USSD_ENABLED=true`. Open `/ussd.html`: a basic-phone screen with a keypad (keyboard works too). Choose the SIM (the citizen's wallet number), dial `*227#`, then 1 Pay government, 1 Domestic fee or 2 Customs duty, enter the reference, check the agency, service, name and amount (fee 0.00), press 1 to confirm and enter the wallet PIN. Also 2 Check a bill (shows amount and status, never pays) and 3 My last receipt.

- **Same payment path.** The phone calls the same citizen endpoints as Sapo Wallet (`/api/citizen/billers`, `/lookup`, `/pay`, `/release`, `/receipts`): same checks, same plain errors (shortened for the screen), same "payment received" messages. Cancel, End and the 180-second session timeout release a held transfer exactly like Sapo Wallet's Cancel.
- **Demo code.** `*227#` is a demo short code. In production the short code is assigned by the mobile network operator or a USSD aggregator (`USSD_SHORT_CODE`).
- **Demo PIN.** The PIN check is a demo only: set `USSD_DEMO_PIN` in your own `.env`; without it any 4 digits are accepted and the phone says "demo PIN". In production the citizen's own DFSP checks the PIN. Five wrong PINs per number lock it for 5 minutes.
- **In the bill messages.** When USSD is on and the agency's "Show USSD instructions" setting is on (default), bills and reminders send a second short SMS ("No smartphone? Dial *227#, ...") and the email gets a "Ways to pay" section.

Screenshots: [menu](docs/evidence/USSD%20Menu.png), [bill](docs/evidence/USSD%20Bill%20Confirm.png), [paid](docs/evidence/USSD%20Payment%20Successful.png), [SMS](docs/evidence/Bill%20SMS%20With%20USSD%20Instructions.png).

## Payroll integrity check (ghost workers)

An extra beyond the brief. While a batch waits for approval, the checker sees a "Payroll integrity check" panel. It **only flags**: it never blocks, edits or pays anything, and Approve and Reject work exactly as before.

- **Layer 1, on GoPay's own records** (this agency, last 90 days, no switch calls): the same phone number under a different name; the same beneficiary ID with a new phone number; the same person already paid in the same programme and period (possible double payment); an amount more than 3 times the person's usual amount. Each flag names the row, the reason and the earlier batch.
- **Layer 2, "Verify names on the switch"** (checker): the existing party lookup for every record, and the account holder name compared with the payroll name, ignoring case, spaces, titles and the order of names. Match 90% and above, possible match 75 to 89%, mismatch below 75%, or not registered (with the Mojaloop code). Saved with the batch. On a live switch the checker confirms first, because each lookup shows on the switch dashboard.
- **Acting on it.** The checker ticks rows and presses "Exclude selected and send back to maker": the decision goes in the audit trail and the batch goes back through the existing Reject, with the rows in the reason. After payment, the records list shows the switch's account name next to the payroll name when they differ.
- **Settings per agency** (portal administrator, Notification settings page): Layer 1 on or off, Layer 2 on or off; both on by default. The "Waiting for approval" list shows flagged batches.
- **Practice data:** [data/demo/Ghost Worker Demo.csv](data/demo/Ghost%20Worker%20Demo.csv), uploaded as "December Teachers Payroll", period 2026-12, 8 records, USD 1,746.25, after the November payroll file has been paid for that period.

Screenshots: [flags](docs/evidence/Ghost%20Worker%20Check%20Flags.png), [name verification](docs/evidence/Ghost%20Worker%20Name%20Verification.png).

## Receipt verification

An extra beyond the brief, off unless `RECEIPT_VERIFY_ENABLED=true`. Every Sapo Wallet receipt carries a QR code that opens the public page `/verify/<receipt number>`. Anyone (a clerk at a counter, a police officer at a checkpoint) can see whether GoPay issued that receipt: **Valid** or **Not found**, with the agency, service, amount, date, reference and a short transfer ID. No names, phone numbers or emails are shown. Checks are limited to 30 a minute from one address. The QR points to `PUBLIC_BASE_URL` when it is set, otherwise to the address the receipt was opened on.

Screenshots: [valid](docs/evidence/Receipt%20Verification%20Valid.png), [not found](docs/evidence/Receipt%20Verification%20Not%20Found.png), [QR on the receipt](docs/evidence/Receipt%20Verification%20QR%20On%20Receipt.png).

## Pay codes and Pay now links

An extra beyond the brief, off unless `PAY_CODES_ENABLED=true`. It changes only the messages and adds shortcuts; every payment still goes through the same lookup, quote and transfer.

- **Reference first.** Every citizen SMS and email starts with the payment reference, for example `Ref LRA-D-57841C: LRA Business registration fee USD 48.75 ...`, so the citizen and the help desk can find it at a glance.
- **6-digit pay code.** Each bill gets a random 6-digit code, easier to type on any phone than the reference. Reminders reuse the same code.
- **Pay now link.** The SMS and email carry `<PUBLIC_BASE_URL>/p/<code>`. The page shows the bill (agency, service, amount, due date, reference; no name, phone or email) and opens the wallet with the bill filled in. The citizen still checks the amount before paying. Code lookups are limited to 30 a minute from one address.
- **USSD direct dial.** With USSD on, `*227*<code>#` goes straight to the bill, ready to confirm with the wallet PIN. The code can also be typed at the reference prompt.
- **QR optional.** A per-agency setting, "Attach the QR payment notice to emails" (on by default). Off: the email has no QR attachment and the steps leave the QR out.
- The SMS keeps the code and the link whole: if the text is too long, only the start is shortened.

**Dates and times.** Everything people read (SMS, email, portal, receipts, payment notices, the Pay now page and USSD) is shown in one time zone, `APP_TIMEZONE` (default `Africa/Monrovia`), not the clock of the computer the app runs on. A due date is a calendar day and never moves. Stored values are unchanged.

Screenshots: [messages](docs/evidence/Bill%20Messages%20With%20Pay%20Code.png), [Pay now page](docs/evidence/Pay%20Now%20Page.png), [wallet filled in](docs/evidence/Pay%20Now%20Wallet%20Filled%20In.png), [USSD direct dial](docs/evidence/USSD%20Direct%20Dial%20Pay%20Code.png).

## Citizen phone simulator

An extra for the demo, off unless `PHONE_SIMULATOR_ENABLED=true`. `/phone.html` (no login) is the citizen's phone, in a phone frame on a laptop or full screen on a real phone. Choose a demo SIM number (and optionally an email) and a smartphone or a basic keypad phone.

- **Smartphone:** Messages, Email, Sapo Wallet and Phone apps with unread badges. New SMS and email slide down as a notification (the phone checks every 5 seconds). A Pay now link opens Sapo Wallet inside the phone with the bill filled in; the citizen still checks and confirms. A `*227*<code>#` in a message opens the dialler; USSD answers appear as pop-up dialogs. The email shows the reference and pay code, a Pay now button and the QR notice as an attachment.
- **USSD pop-ups** have an on-screen keypad (1 to 9, *, 0, #, Delete) and quick-answer buttons for menu choices such as "1 Confirm"; a laptop keyboard works too (Enter sends, Escape cancels), and on a real phone the reply field opens the number pad.
- **How it works** (`HOW_IT_WORKS_ENABLED`, on with the simulator): beside the phone on a laptop, or full screen from the "How it works" button on a phone, a diagram (citizen phone, citizen's DFSP, Mojaloop hub, agency's DFSP connector, GoPay backend, revenue split, receipts) and the eight steps of the current payment: discovery, agreement, citizen confirms, transfer, credit, COMMITTED, split and receipts. Each step lights with its real time from GoPay's own records (the wallet's lookup and pay calls, the audit log, the transfer, the split record, the receipts and messages); a refused step turns red with the plain reason and the Mojaloop code. Read-only, demo SIMs only. [Mid-payment](docs/evidence/Phone%20Simulator%20How%20It%20Works.png), [complete](docs/evidence/Phone%20Simulator%20How%20It%20Works%20Complete.png).
- **Basic phone:** the keypad phone with a "new message" alert on the idle screen, messages on the small screen, and "4. Messages" in the USSD menu.
- **Same payment path.** Sapo Wallet is the existing page in a frame (allowed on the same site only, and only while the simulator is on) and the dialler runs the existing USSD session, so paying uses the same lookup, quote and transfer.
- **Privacy.** Only the demo SIM numbers (the same list Sapo Wallet offers) can be chosen. An email is shown only when it was sent about a bill for that SIM, so typing someone else's address shows nothing. The inbox is read-only and limited to 40 calls a minute.
- **From the portal:** admins and revenue officers have "Citizen phone" in the sidebar, which opens the phone in its own phone-sized window (a normal tab on a phone) to put beside the agency screen; an open phone window is reused. On Issue reference, "Demo citizen" fills a demo SIM and the demo email in one click. After issuing, a box shows the reference, the pay code and "Open on citizen phone", which switches the phone to that citizen and opens the new SMS. "Open citizen phone" on a payment reference does the same for an existing bill. [Screenshot](docs/evidence/Admin%20Opens%20Citizen%20Phone.png).

Screenshots: [home](docs/evidence/Phone%20Simulator%20Home.png), [SMS notification](docs/evidence/Phone%20Simulator%20SMS%20Notification.png), [email](docs/evidence/Phone%20Simulator%20Email.png), [Pay now in the wallet](docs/evidence/Phone%20Simulator%20Pay%20Now%20Wallet.png), [USSD dialog](docs/evidence/Phone%20Simulator%20USSD%20Dialog.png), [basic phone SMS](docs/evidence/Phone%20Simulator%20Basic%20Phone%20SMS.png).

### Basic phone realism (extra)

Behind `BASIC_PHONE_REALISM_ENABLED` (on by default), the same on `/ussd.html` and the basic phone in `/phone.html` (shared rules in `public/keypad-core.js`):

- **Delete:** C deletes one character per press; holding it for 0.8 seconds clears the entry. While typing, the right soft key shows "Back" and also deletes; on an empty field it goes back a screen. Backspace on a laptop still works.
- **Text modes** (reference field only): # cycles 123, abc, Abc, ABC, shown at the top right of the screen. Letters by multi-tap (2 = a b c ... 9 = w x y z): the same key within 0.8 seconds cycles the letter, which is underlined until a pause confirms it. * opens a symbols list (- / . @ _ + , : ?); 0 is a space and 1 gives . , - in letter modes. The reference field starts in ABC, so a reference such as LRA-D-83DB2E can be typed in full; the PIN and menu answers take digits only. Dialling from the idle screen types * and # as they are. [Screenshot](docs/evidence/Basic%20Phone%20Text%20Mode.png).
- **Network status bar** on both phones: the operator of the chosen SIM (`PHONE_NETWORKS`, plain names only, no logos), 4 signal bars with a small flicker between 3 and 4, the network type (basic phone `PHONE_BASIC_NETWORK_TYPE` 2G or 3G, default 3G; smartphone 4G), battery and the time in APP_TIMEZONE. It stays visible during a USSD session. [Screenshot](docs/evidence/Phone%20Status%20Bar.png).

### Phone sounds, power button and navigation (extra)

Behind `PHONE_SOUNDS_ENABLED` (on by default; `false` turns it all off), on `/phone.html` and `/ussd.html`. Look and sound only: no key changes what it does, and nothing here touches a payment.
- Sounds made in the browser with Web Audio, no audio files: a two-note chime for a new SMS, a softer one for email, beep-beep on the basic phone, standard keypad tones (DTMF, about 120 ms) on every keypad and a small click on soft keys. A "Tap to turn on sound" pill shows until the first tap, as browsers require; a speaker toggle in the status bar is remembered for the session. The phone shakes when a message arrives.
- Power: a side button, and the red key on the basic phone, held 1.5 s. "Power off?" then a black screen; keys do nothing. Held again: the GoPay Liberia boot screen, the SIM's network name (`PHONE_NETWORKS`), then home. Messages that arrive while off are kept and announced, with sound, after power on. A short press on the smartphone's side button locks and unlocks the screen.
- Navigation: the home bar always returns home; Sapo Wallet has Home, Pay bill, Receipts and Profile tabs; every screen has a back arrow and Escape goes back; receipts and attachments open inside the phone with a back arrow.

### Official receipt (extra)

One official receipt for every channel, behind `OFFICIAL_RECEIPTS_ENABLED` (on by default). An A5 PDF in GoPay colours with the GoPay Liberia logo and the agency name: receipt number, reference, pay code, service, payment type, taxpayer, amount, fee 0.00, date and time (APP_TIMEZONE), paid from (wallet DFSP and the number masked, for example ****8989), payment channel (Wallet app, USSD or Pay now), the short Mojaloop transfer ID, and a QR code and line to verify it at `/verify/<receipt no>`. The agency copy is the same receipt marked "Agency copy". [Example](docs/evidence/Official%20Receipt%20PDF.png).

- **Secure link:** `/r/<token>` opens the PDF. The token is 22 random characters (not the receipt number), the link is limited to 30 opens a minute from one address, and a wrong token gives 404. `/verify` stays minimal, with no personal data.
- **Sapo Wallet** (also when opened from a Pay now link): "Download receipt" downloads this PDF. When the switch is off it prints the screen as before.
- **USSD:** the final screen says "Paid. Receipt <no>. Official receipt sent by SMS." The payment-received SMS is unchanged; a second SMS carries the receipt number and the link, under 160 characters. [Screenshot](docs/evidence/USSD%20Receipt%20SMS.png).
- **Email:** the payment-received email has the PDF attached and the link in the text.
- **Phone simulator:** the SMS link, the email attachment and the wallet's "Download receipt" open the PDF inside the phone screen.
- **Portal:** on a PAID reference, revenue officers and admins have "Print official receipt", for citizens who come to an office.

### Email check (extra)

In Notification settings, admins see whether real email is ON (with the mail server's name) or OFF, and can send a short test email to an address they type (`EMAIL_TEST_ENABLED`, on by default). With SMTP off it says "Real email is off: messages go to the GoPay outbox" and shows the outbox entry; with SMTP on it says whether the mail server accepted it. The SMTP user and password are never shown. At most 5 test emails a minute; each one is in the audit log. In the phone simulator's Email app, attachments open when tapped (the QR notice as a picture, the receipt as a PDF). [Screenshot](docs/evidence/Email%20Check.png).

## Real phones

The demo can run on real phones that judges hold. Every part is off by default and set in `.env` only; with nothing set, GoPay works exactly as before. All settings, with step-by-step setup: [docs/Configuration.md](docs/Configuration.md).

**What works without any extra hardware**

- **Device mode** (`DEVICE_MODE_ENABLED`): opened on a real phone, the smartphone, basic phone, USSD phone and Sapo Wallet fill the screen with no drawn frame; on a laptop the drawn phone stays. The phone really vibrates when a bill arrives, keys give a short buzz, sounds start after the first tap, the phone's own keyboard opens for typing, and the QR scan uses the real camera (with photo and typing as fallback). [Smartphone](docs/evidence/Device%20Mode%20Smartphone.png), [basic phone](docs/evidence/Device%20Mode%20Basic%20Phone.png).
- **Install as an app** (`PWA_ENABLED`): Sapo Wallet, the citizen phone and the USSD phone can be added to the home screen and open full screen like an app. The service worker never stores payments, bills or receipts.
- **Demo devices** (`DEMO_DEVICES_ENABLED`, admin): one QR code per phone page with the demo number already chosen. Judges scan it and the phone page opens on their own phone. [Screenshot](docs/evidence/Demo%20Devices%20QR.png).
- **USSD callback test** (`USSD_PROVIDER=aggregator`, admin): sends the same requests a USSD aggregator sends and shows every raw `CON` or `END` reply. [Screenshot](docs/evidence/USSD%20Callback%20Test.png).

**What needs hardware or an operator**

- **Real SMS** (`SMS_PROVIDER=android_gateway`): needs a spare Android phone with a SIM and the free "SMS Gateway for Android" app. SMS go only to real numbers listed in `PHYSICAL_DEVICE_MAP` (the allow list), at most 20 an hour, and still appear in the simulator. Delivery status (Sent, Delivered, Failed) shows in the Notification log. If the gateway is down the SMS stays simulated and a payment never waits. Africa's Talking and Twilio adapters are ready and need an account. Optional: a mapped phone texts `BILL <pay code>` and gets the bill and a Pay now link back; a PIN is never accepted by SMS.
- **Real email** (`EMAIL_PROVIDER=smtp`): needs a mail account (for example Gmail with an app password). Email goes only to `EMAIL_ALLOW_LIST`, with the branded receipt PDF.
- **Real USSD**: dialling `*code#` on a physical phone needs Lonestar Cell MTN, Orange Liberia or an aggregator to route a short code to GoPay. The callback is built and tested; what to ask for is in [docs/Real USSD Setup.md](docs/Real%20USSD%20Setup.md).

**Run the demo on real phones (practice app)**

1. Start the practice app on port 3001 and an HTTPS tunnel to it (ngrok). Put the HTTPS address in `PUBLIC_BASE_URL` and restart.
2. In `.env` turn on `DEVICE_MODE_ENABLED`, `PWA_ENABLED` and `DEMO_DEVICES_ENABLED`.
3. Sign in as admin, open **Demo devices**, choose the demo number and show the QR codes. Each judge scans one with the phone camera.
4. Tap once on the phone to turn on sound. Optional: Install (Android) or Share, Add to Home Screen (iPhone).
5. On the laptop, sign in as the revenue officer and issue a bill to the demo number. The SMS (and email) arrive on the phone pages within 5 seconds, with a vibration.
6. Pay it on the phone: Pay now in the SMS, the pay code in Sapo Wallet, the QR, or `*227#` on the basic or USSD phone. The receipt opens on the phone, and the bill shows Paid with its split in the portal.
7. For SMS on the judge's own SIM: set up the SMS gateway phone and add the judge's number to `PHYSICAL_DEVICE_MAP` (see docs/Configuration.md).

## Use it on a real phone

Branch `mobile-ready`. The phone simulators open on real phones (Android and iPhone) and feel like real apps. **Everything is simulated**: the mock switch, practice wallets, simulated SMS and email. No real money, no hackathon hub, no SMS or USSD operator. The setting is `MOBILE_DEVICE_MODE` (on unless set to `false`; with `false` GoPay behaves exactly as before). All settings: [docs/Configuration.md](docs/Configuration.md).

**What a phone gets**

- **Full screen like an app.** No drawn frame on a phone (it stays on a laptop), safe areas for the notch, no sideways scroll, no zoom when typing, buttons of at least 44 px, no tap delay. Portrait and landscape. [Smartphone](docs/evidence/Mobile%20Smartphone%20Home.png), [basic phone](docs/evidence/Mobile%20Basic%20Phone.png).
- **Real phone moves.** The phone's Back button or back gesture goes back inside the app. Swipe up from the bottom edge (or the Home bar) goes home. On the basic phone the keypad fills the bottom half, keys act the moment a finger lands, holding a key repeats or deletes all, holding 0 types +, and each key gives a short vibration and a keypad tone.
- **Live.** A bill issued on the laptop reaches the phone in well under 2 seconds (about 0.2 s on Wi-Fi) with the message sound and a vibration. When the citizen pays, the portal list and How it works update by themselves. If the connection drops the phone shows "Reconnecting", then "Back online", and catches up on everything it missed. Several phones can be used at once.
- **Pay every way.** Sapo Wallet (Pay now, pay code, receipts), the QR code by camera with "Type the reference instead" as a fallback, and USSD `*227#` on the basic phone or the USSD phone. The receipt opens on the phone. [Pay](docs/evidence/Mobile%20Sapo%20Wallet%20Pay.png), [receipt](docs/evidence/Mobile%20Receipt.png).
- **Install.** Add to the home screen: icons in every size, an iPhone icon, a splash colour, full screen with no browser bar, and an "Install the app" hint on the first visit. The app shell is cached, so it opens fast on slow 3G. Payments, bills and receipts are never cached.
- **Three demo numbers.** 89898989 (Comfort Kollie), 181818118 (James Sumo) and 28282828 (Hawa Kamara) are added as practice wallets (USD 1,000 and LRD 100,000 each). Each phone picks its number once and remembers it.
- **Demo devices** (admin). A large QR code for the smartphone and the basic phone for each demo number, and one for the USSD phone. A green dot shows which phones are open right now, and **Send test message** proves a phone receives live. [Screenshot](docs/evidence/Demo%20Devices%20QR.png).

**Open it on a phone over Wi-Fi (simplest, no install or camera)**

1. Phone and laptop on the **same Wi-Fi**.
2. Start the practice app (port 3001). In a PowerShell window in the app folder:
   `$env:PORT="3001"; node --env-file=.env --env-file=.env.practice src/server.js`
3. Find the laptop's address: run `ipconfig` and read **IPv4 Address** under "Wireless LAN adapter Wi-Fi" (for example `192.168.0.6`).
4. Allow port 3001 through the Windows firewall, once, in PowerShell **as administrator**:
   `New-NetFirewallRule -DisplayName "GoPay practice 3001" -Direction Inbound -Protocol TCP -LocalPort 3001 -Action Allow -Profile Private,Public`
   (Remove it later with `Remove-NetFirewallRule -DisplayName "GoPay practice 3001"`.)
5. On the phone, open `http://<laptop address>:3001/phone.html` (for example `http://192.168.0.6:3001/phone.html`).
6. Better: in `.env.practice` set `PUBLIC_BASE_URL=http://<laptop address>:3001`, restart, then sign in as admin on the laptop, open **Demo devices** and scan a code with the phone camera.

Plain `http://` on Wi-Fi opens every page, and live updates and payments work. Phones only allow **install, the camera and vibration on HTTPS**, so use the next way for the full experience.

**Open it with an HTTPS address (install, camera, vibration)**

A tunnel gives the practice app a public `https://` address. Two free choices:

- **Cloudflare quick tunnel** (no account): install once with `winget install --id Cloudflare.cloudflared`, then run `cloudflared tunnel --url http://localhost:3001`. It prints an address like `https://something.trycloudflare.com`. A new address each time you start it, so update `PUBLIC_BASE_URL` and restart. Some networks hold the live stream back through this tunnel; the phone then notices and checks every 3 seconds, so a bill arrives in about 3 to 4 seconds instead of under 1.
- **ngrok**: `ngrok http 3001`. Note: a free ngrok account has one fixed domain. If that domain is already the `PUBLIC_BASE_URL` of the live app, do not use it for practice; use cloudflared instead.

Then put the HTTPS address in `PUBLIC_BASE_URL` in `.env.practice`, restart the practice app, and show **Demo devices**.

**Run the demo with real phones**

1. Start the practice app and the HTTPS tunnel (above). Sign in as admin on the laptop and open **Demo devices**.
2. Each judge scans one code with the phone camera: a smartphone or basic phone for a demo number, or the USSD phone. The dot turns green.
3. On the phone: tap once to turn on sound and vibration. To keep it: Install (Android Chrome) or Share, Add to Home Screen (iPhone Safari).
4. Optional check: press **Send test message** under that phone. It arrives within a second.
5. On the laptop, sign in as the revenue officer, issue a bill to that demo number (Demo citizen list). The SMS and email reach the phone within 2 seconds with a sound and a vibration.
6. Pay on the phone: **smartphone**: Messages, Pay now, Confirm and pay (or Sapo Wallet, Pay bill, Scan QR or type the reference). **Basic phone**: dial `*227*<pay code>#`, 1 to confirm, then the demo PIN (`USSD_DEMO_PIN` in your own `.env.practice`; without it any 4 digits). **USSD phone**: same code.
7. The receipt opens on the phone. The laptop shows the bill as Paid with its split, and How it works fills in, without a reload.

**Free hosting (optional, mock mode only, not done)**

To let judges open it without the laptop, it can run on a free host. Nothing has been deployed; ask first.

- **Render**: New, PostgreSQL (free plan), copy its Internal Database URL. New, Web Service from the GitHub repository, branch `mobile-ready`, build `npm ci`, start `node src/server.js`. Environment: `DATABASE_URL` (that URL), `MOJALOOP_MODE=mock`, `JWT_SECRET` and `DEMO_PASSWORD` (your own random values), `PUBLIC_BASE_URL` (the `https://...onrender.com` address), `USSD_ENABLED=true`, `PAY_CODES_ENABLED=true`. After the first start, open the Shell and run `node scripts/seed.js --demo` once. Free services sleep after 15 minutes idle and take about a minute to wake.
- **Railway**: New project, Deploy from GitHub (branch `mobile-ready`), add the PostgreSQL plugin, set the same variables (`DATABASE_URL` from the plugin), Generate Domain for the HTTPS address, then run `node scripts/seed.js --demo` once. Railway gives a small free credit, then charges.

Never set `MOJALOOP_MODE=pivotal`, a real SMS provider or real secrets on a free host.

## Landing page

Branch `mobile-ready`. A public front page for GoPay at `/`, with the portal moved to `/portal`. The setting is `LANDING_PAGE_ENABLED` (on unless set to `false`; with `false`, `/` is the portal exactly as before). Old links such as `/#/batches` open `/portal#/batches`.

- **One page, no frameworks:** `public/landing.html`, `landing.css` and `landing.js`, with the portal's fonts and icons. The page goes out compressed (brotli or gzip) with its styles written in, so the first screen needs one trip; screenshots are WebP and load as you scroll.
- **Sections:** hero with a real Sapo Wallet screenshot, live hub results (26 G2P and 17 P2G payments), about, six features, How it works (for government and for citizens, with real screenshots), security, FAQ, and "See it on your own phone" with a QR code.
- **On your phone:** **Try it on your phone** shows a QR code to the phone simulator; **Add to Home screen** installs it (on iPhone it shows the Share steps). The QR codes use `PUBLIC_BASE_URL`, so open the page through the HTTPS tunnel address (see [Use it on a real phone](#use-it-on-a-real-phone)).
- **Quality:** Lighthouse mobile 99 to 100 for Performance and 100 for Accessibility, Best Practices and SEO ([report](docs/evidence/Landing%20Lighthouse%20Mobile.html)); checked at 360, 390, 768, 1024 and 1440 px; respects reduced motion. Screenshots: [desktop](docs/evidence/Landing%20Desktop.png), [mobile](docs/evidence/Landing%20Mobile.png).
- **Images:** `node scripts/make-landing-images.js <folder of PNG captures>` turns captures of the app (demo data only) into the WebP files in `public/landing`.

## Create batch, dashboards and reports (extras)

Portal extras, each behind its own setting and off unless set to `true`. With all of them off the portal is exactly as before.

- **Create batch in the portal** (`MANUAL_BATCH_ENABLED`, makers only). "Create batch" sits next to the file upload. The maker enters the batch name, purpose, period, currency (LRD or USD) and sees the funding account, then types the rows (beneficiary name, mobile number, receiving DFSP from the connected list, amount, note) or pastes them from a spreadsheet (tab or comma separated). Add, remove and duplicate rows; copy the rows of a previous batch. Every change is checked by the same validation as the CSV import, with a live footer of rows, total and errors. A maker keeps several drafts (edit, delete, submit). On submit the rows become exactly the records an uploaded template file produces and go through the same import, validation and submit functions, so ghost-worker check, maker-checker approval, funds check, payment, notifications and audit are unchanged. The batch list and audit trail show the source: Portal or File. [Screenshot](docs/evidence/Create%20Batch%20Form.png).
- **Role dashboards** (`DASHBOARDS_ENABLED`). "My dashboard" for each role with a period switch (today, this week, this month, this year, custom range, in APP_TIMEZONE) and every figure compared with the period before. Maker: batches, records, amount sent, success rate, failed records to fix, drafts, amount paid per day, paid against failed, payments by receiving DFSP. Checker: waiting for approval, approved, rejected, ghost-worker flags, average approval time. Revenue (LRA): bills issued, collected, outstanding, collection rate, paid on time, average days late, the revenue split, issued against collected against outstanding, cash arriving, outstanding and collection rate by service, paid and unpaid by service, bills by status, "Who has paid and who still owes" (sortable, with a risk column) and the biggest debtors. Administrator: all of these for every agency plus Treasury (received by split rule, split totals, reconciliation gaps against the switch, missing credits counted as they are) and Auditor (payment channels, notifications sent, failed transfers by error code). Real data only, LRD and USD only, charts drawn by the app itself (no outside library or CDN). [Maker](docs/evidence/Maker%20Dashboard.png), [Checker](docs/evidence/Checker%20Dashboard.png), [LRA](docs/evidence/LRA%20Dashboard.png).
- **Download report** (`REPORTS_ENABLED`). On every dashboard and on the batch, bills and splits lists, following the chosen period and currency: CSV, a branded PDF (logo, agency, title, period, generated by and when, totals, page numbers) and Excel. Reports: G2P batch summary, G2P record detail, approvals log (makers, checkers, admin); P2G collections, outstanding bills, revenue split by rule, reconciliation (revenue officers, admin). Each user gets only their own agency; every download is in the audit log. [Example PDF](docs/evidence/Report%20PDF.png).
- **Dashboard on every main page** (`PAGE_DASHBOARDS_ENABLED`). A compact strip above the list on Users, Payment batches (administrator, maker and checker each see their own figures), Payment references, Reports and the Audit log page: tiles compared with the previous period, one or two small charts, the same period switch and LRD/USD switch, and "Download report" for that page. The list below is unchanged. Users and sign-ins and Report downloads are two extra reports here. GoPay does not lock accounts automatically, so there is no locked-accounts tile. [Users](docs/evidence/Users%20Dashboard.png), [Disbursements](docs/evidence/Disbursements%20Dashboard.png), [Payment references](docs/evidence/Payment%20References%20Dashboard.png), [Reports](docs/evidence/Reports%20Dashboard.png), [Maker](docs/evidence/Maker%20Batches%20Dashboard.png), [Checker](docs/evidence/Checker%20Batches%20Dashboard.png).
- **Full audit log** (`AUDIT_LOG_UI_ENABLED`). Sign-in, failed sign-in (the username tried and why: unknown username, wrong password, no password, account disabled), sign-out, expired session and failed password change; refused actions and refused report downloads; user email edits with a masked before and after; receipts opened (SMS or email link, wallet, portal); and each payment step before money moves, linked to the bill: Find my bill, amount checked against the bill, citizen confirms, transfer started, then COMMITTED or failed with its code, with the channel (Wallet app, Pay now, USSD, phone simulator). These go into a new insert-only `activity_log`; everything the existing audit trail already records (batches, approvals, bills, reminders, split rules, downloads) is read from it as it is, so older days are not empty and nothing is recorded twice or invented. The log is written after the fact and never waits: if a write fails the action carries on and the error goes to the server log. Passwords, PINs, tokens and keys are never written; phone numbers and emails are masked. The "Audit log" page filters by period or dates, user, role, type, action, result, bill or batch and free text; an entry opens its details; a bill or batch opens its whole timeline in order (actions, switch, split, receipts and messages); the filtered log downloads as CSV, PDF and Excel and the download is logged. An administrator sees every agency, everyone else only their own. [Audit log](docs/evidence/Audit%20Log.png), [Payment timeline](docs/evidence/Payment%20Timeline.png).

Demo history for the charts on the practice app: `node --env-file=.env scripts/seed-dashboard-demo.js http://localhost:3001`. It refuses to run against a live database, outside mock mode or against a non-local app, uses the app's own flows, and keeps payments, splits, receipts and the audit trail at their real times.

## Tests

```bash
TEST_DATABASE_URL=postgres://user:password@localhost:5432/gopay_test npm test
```

Use an empty throwaway database: the end-to-end test wipes it. Set `SKIP_LOAD_TEST=true` to skip the 5,000-record batch. 153 tests (latest run: 152 pass, 0 failing, the 5,000-record load test skipped and run separately): the demo order D-01 to D-08, every exception scenario, the bonus items including a 5,000-record batch, both use cases through the Pivotal stand-in, and the split engine against both worked examples, the rounding rule and about 200 generated amounts per rule that must add back to G exactly, plus tests for the extras: 11 for notifications and issues, 6 for USSD, 7 for the integrity check, 5 for receipt verification, 8 for pay codes, 2 for dates in the app's time zone, 9 for the phone simulator, 6 for creating batches in the portal, 5 for dashboards and reports, 8 for the audit log and page dashboards, 5 for phone sounds, power and navigation, and 14 for real phones (allow lists, hourly limit, gateway down or slow, delivery status, inbound BILL, email allow list and receipt PDF, device mode and install files, the USSD callback, and settings off = as before), and 8 for mobile device mode (the switch, demo wallets, live updates to the right phone only, the portal stream, connected phones, test message, install files, settings off = as before), and 4 for the landing page (routes, old portal links, compressed files, QR codes, setting off = as before). Browser tests: `npm run test:browser` drives every phone simulator in Chromium with Playwright (43 tests: lock screen, apps, wallet tabs, QR, receipts, keypad, text modes, USSD menus, wrong code, wrong PIN, timeout, cancel, already paid, amount mismatch, device mode and install, and 9 in iPhone 14 and Pixel 7 sizes with touch: full screen, a bill in under 2 seconds, paying by Sapo Wallet, QR and USSD, the receipt, the portal following live, a dropped connection, a tunnel that holds the stream back, Back and swipe up, Demo devices; and 7 for the landing page at 360, iPhone 14, 768 and 1440 px: no errors or sideways scroll, menu links scroll to their sections, the phone menu, the stats, the How it works tabs, the QR window, old portal links and the setting off). Latest run: [docs/Test Results.txt](docs/Test%20Results.txt).

**Scaling (G2P-B3).** On the mock hub, 5,000 records validate in about 6 s and execute in about 2.5 minutes, about 35 payments a second ([result](docs/load-test-result.txt)). 70,000 beneficiaries a month is about 1 payment a second over a working day. To go further: more concurrent lookups (`G2P_CONCURRENCY`), several bulk calls per large batch, and execution in a separate worker reading from a queue. One row per record, keyed by transfer ID, already supports this.

**Project layout**

```
src/            app.js, server.js, config.js, auth.js, audit.js, errors.js, money.js
  db/           schema.sql (audit, split and rule tables are insert-only)
  mojaloop/     mockHub.js (simulated IIPS), pivotalClient.js (hackathon hub), sdkClient.js (SDK adapters)
  g2p/          template and parsing, validation, batch workflow, reports, routes
  p2g/          split engine, agency backend (/pivotal-backend, /sdk-backend), citizen API, reports
  admin/        agencies, users, hub views
public/         portal and Sapo Wallet (citizen app)
scripts/        seed.js, make-env.ps1, live-setup.js, cli/ (command line G2P and P2G)
data/           demo payment files; demo/ and live/ hold the files used on the live hub
docs/           checklist, evidence, diagrams, reports, API spec, pitch, adoption plan, test results
test/           unit, end-to-end and Pivotal tests
```

## Known limits and open items

| Item | Status |
| --- | --- |
| G2P-E3 (payee DFSP rejects or times out) on the live hub | Shown on the mock hub only; waiting on the mentors for a DFSP that rejects |
| Payment B, LRA-C-125158 USD 10.00, committed at the hub but not credited | Flagged by our reconciliation; waiting on the mentors to resend credit_amount |
| G2P-16 settlement window | One window, `PIVOTAL`, confirmed per transfer; the hub's settlement API is not open to teams |
| P2G-01 alias in the hub account lookup | Lookup is directed to the agency DFSP; the alias is not registered in the hub |
| Unknown reference: the hub does not relay our refusal | When our backend refuses an unknown reference (3204), the hub does not pass the refusal back and lets the transfer time out (2004 after 30 s). Sapo Wallet then shows "This reference was not found", about 30 seconds after Find my bill. Seen live for LRACUSC2353 and LRACUSLRAD0010 on 7 December |
| Refusal reasons for wallets at other DFSPs (CR-03) | The hub does not pass the agency's reason on; only Sapo Wallet can show it. Other wallets see a timeout |
| Payer DFSP for payments our app did not start (RS-09) | The connector does not send it, so they show "Via Mojaloop hub" |
| Currency at the quote | `calculate_fee` carries no currency, so the right number in the wrong currency is not caught there |
| Security | No rate limiting or MFA; sessions are a 12-hour JWT cookie. Fine for the sandbox, not for production |
| QR camera | Needs https or localhost; on plain http the wallet offers a photo or typing instead |
| Real USSD on a physical phone | Needs an operator (Lonestar Cell MTN, Orange Liberia) or an aggregator to route a short code; GoPay's callback is ready ([setup](docs/Real%20USSD%20Setup.md)) |
| Real SMS | Needs a spare Android phone with a SIM running SMS Gateway for Android, or an Africa's Talking or Twilio account |

## Brand and licence

Logo, colours and fonts are in [docs/brand](docs/brand) (start with `GoPay Brand Guide.png`). Licensed under Apache 2.0, see [LICENSE](LICENSE); third-party components are listed in [Third Party Notices.md](Third%20Party%20Notices.md).
