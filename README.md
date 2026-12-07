<p><img src="docs/brand/GoPay%20Official%20Logo.png" alt="GoPay Liberia: Pay every citizen. Collect every fee." width="440"></p>

# GoPay Liberia: G2P disbursement and P2G collection with revenue split

**Team Loop Masters** · Mojaloop Liberia Hackathon 2026 · Track 1

A hackathon build of both Track 1 use cases from the ThitsaWorks brief, following the Track 1 specification:

- **UC-1 G2P bulk disbursement portal.** An agency with no API-capable system uploads a payroll file. A checker approves it, and the portal pays every beneficiary through the switch. It covers per-record status, notifications, reconciliation, the settlement summary and an audit trail.
- **UC-2 P2G collection with revenue split.** A citizen pays a government fee from any DFSP using a reference. Each committed payment is split between the agency (A), the service partner (B), hub and DFSP fees, and the treasury (N), using versioned rules. Reports reconcile to the cent.

It runs in three modes:

| Mode | What it talks to | Use it for |
| --- | --- | --- |
| `MOJALOOP_MODE=pivotal` | The hackathon environment, through the Pivotal Connector API (outbound) and the Pivotal ThitsaWallet connector (inbound) | The live demo on the provided environment (CR-01) |
| `MOJALOOP_MODE=mock` (default) | A built-in simulated hub with five DFSPs, positions, settlement windows and test behaviours | Development, testing, and a full demo without any Mojaloop environment |
| `MOJALOOP_MODE=sdk` | A Mojaloop hub through Mojaloop SDK scheme adapters and the hub admin APIs | Any deployment that uses SDK scheme adapters instead of Pivotal |

**Stack:** Node.js 20+, Express, PostgreSQL 16, and vanilla JavaScript in the browser with no build step. Money is always handled as decimal: never as floating point (spec SP-02).

## Team: Loop Masters

| Name | Role |
| --- | --- |
| Diamond D. Sulonteh | Project Lead |
| Herbert Topoh | Lead Developer and System Administrator |
| Abba A. Mondyu | System Architect |
| Morris L. Dorley Jr | System Administrator and Developer |

## Contents

1. [Run it on your computer (Windows, step by step)](#run-it-on-your-computer-windows-step-by-step)
2. [Run it from the command line (Windows PowerShell)](#run-it-from-the-command-line-windows-powershell), or [on a Mac or Linux](#run-it-on-a-mac-or-linux)
3. [Tour of the app in 15 minutes](#tour-of-the-app-in-15-minutes)
4. [What we have done so far](#what-we-have-done-so-far)
5. [What is still open](#what-is-still-open)
6. [Brand: logo, colours and fonts](#brand)
7. [Demo script (D-01 to D-09)](#demo-script-d-01-to-d-09) and the technical reference below it

## Run it on your computer (Windows, step by step)

You only need one program: **Docker Desktop**. You do not need Node.js or PostgreSQL. Docker runs both the app and its database for you.

**Step 1. Install Docker Desktop (once)**

1. Download it from https://www.docker.com/products/docker-desktop and install it with the default options.
2. Restart the computer if the installer asks you to.
3. Open Docker Desktop and wait until the bottom left corner says **Engine running**. You can skip the sign in.

**Step 2. Unzip the project**

1. Right click `GoPay Liberia App.zip` and choose **Extract All**.
2. Put the extracted folder somewhere simple, for example `Documents\GoPay Liberia App`.

**Step 3. Run the setup (once)**

1. Open the `GoPay Liberia App` folder.
2. Double click **Setup GoPay.cmd**. A black window opens and goes through 4 steps.
3. The first time it downloads about 300 MB, so it can take 5 to 10 minutes. Leave the window open.
4. When it finishes, it shows the web address, the usernames and **your password**, and opens the portal in your browser.

The password is made fresh on your computer. It is also saved in the `.env` file in the folder, so you can open that file with Notepad and look for `DEMO_PASSWORD` if you forget it.

If Windows shows "Windows protected your PC", click **More info**, then **Run anyway**. The file only runs Docker commands in this folder.

**Step 4. Every day after that**

| To do this | Double click |
| --- | --- |
| Start the app | **Start GoPay.cmd** (Docker Desktop must be open) |
| Stop the app | **Stop GoPay.cmd** |

Your demo data is kept between starts.

**Addresses**

| What | Address |
| --- | --- |
| Government portal | http://localhost:3000 |
| Citizen payment app (open it on a phone sized window too) | http://localhost:3000/citizen |

**If something goes wrong**

| What you see | What to do |
| --- | --- |
| "Docker Desktop is not running" | Open Docker Desktop, wait for **Engine running**, run the file again |
| "port is already allocated" or the page does not load | Another program is using port 3000. Close it (or another copy of this app) and run **Start GoPay.cmd** again |
| "The demo data did not load" | Wait one minute (the database is still starting) and run **Setup GoPay.cmd** again. It is safe to run it twice |
| Wrong username or password | Use the password shown at the end of setup, or the `DEMO_PASSWORD` line in `.env` |
| You want a clean start | In Docker Desktop, delete the **gopay** container group and its **gopay_pgdata** volume, then run **Setup GoPay.cmd** again |

**Keep these private.** Never send the `.env` file to anyone, never put it on GitHub, and never put a password or key in a screenshot or slide. Each teammate gets their own `.env` from the setup file.

## Run it from the command line (Windows PowerShell)

The same result as **Setup GoPay.cmd**, typed by hand. Docker Desktop must be running. Run one line at a time:

```powershell
cd "$HOME\Documents\GoPay Liberia App"                  # 1. go to the folder
powershell -ep Bypass -File scripts\make-env.ps1          # 2. make .env with fresh secrets
docker compose up --build -d                              # 3. build and start the app and database
docker compose run --rm app node scripts/seed.js --demo   # 4. load the demo data (once)
start http://localhost:3000                               # 5. open the portal
Select-String DEMO_PASSWORD .env                          # your password
```

Every day after that: `docker compose up -d` to start, `docker compose stop` to stop, `docker compose logs -f app` to see the app's messages. `docker compose down -v` wipes everything, including the demo data.

### Without Docker (Windows PowerShell)

Install Node.js 20.6 or newer and PostgreSQL 16 first. Then:

```powershell
psql -U postgres -c "CREATE DATABASE gopay;"
Copy-Item .env.example .env
notepad .env    # set DATABASE_URL=postgres://postgres:YOUR_DB_PASSWORD@localhost:5432/gopay, JWT_SECRET and DEMO_PASSWORD
npm ci
node --env-file=.env scripts/seed.js --demo
node --env-file=.env src/server.js        # keep this window open; Ctrl + C stops it
```

Run the tests on an empty throwaway database (the end to end test wipes it):

```powershell
psql -U postgres -c "CREATE DATABASE gopay_test;"
$env:TEST_DATABASE_URL = "postgres://postgres:YOUR_DB_PASSWORD@localhost:5432/gopay_test"
npm test
```

## Run it on a Mac or Linux

Install Docker Desktop, open a terminal in the project folder, and run these one at a time:

```bash
cp .env.example .env
# open .env in a text editor and fill in:
#   JWT_SECRET=      a long random text (run: openssl rand -hex 32)
#   DEMO_PASSWORD=   at least 10 characters, this is the password for every demo user
# and add a new line:
#   POSTGRES_PASSWORD=   any long random text
docker compose up --build -d
docker compose run --rm app node scripts/seed.js --demo
```

Then open http://localhost:3000. Stop it with `docker compose stop` and start it again with `docker compose up -d`.

## Tour of the app in 15 minutes

Sign in with each account in this order. Every account uses the same password (your `DEMO_PASSWORD`). Use **Log out** in the profile menu at the top right to switch accounts.

| User | Role | What it can do |
| --- | --- | --- |
| `admin` | Portal administrator (hub operator) | Agencies, users, hub view, trace a payment, all reports |
| `mof.maker` | Maker, Ministry of Finance (Demo) | Upload a payroll file and submit it |
| `mof.checker` | Checker, Ministry of Finance (Demo) | Approve or reject a submitted batch |
| `lra.revenue` | Revenue administrator, Liberia Revenue Authority (Demo) | Services, split rules, payment references, revenue reports |

**1. Admin (3 minutes)**

1. Sign in as `admin`. The badge at the top shows **MOCK HUB**, which means the app is using its built in simulated switch and DFSPs.
2. Open **Agencies**. Use the search box, then click **Register agency** to see the form (Agency, Contact, Disbursements G2P, Collections P2G). Close it with Esc.
3. Open **Users**. Click **Add user** to see how makers and checkers are linked to an agency.

**2. Pay people: G2P (5 minutes)**

1. Log out and sign in as `mof.maker`. Open **New payment batch** and upload `data/payroll-nov-2026-BAD.csv` from this folder. The batch opens with status **Uploaded** (stored, not checked yet). Select **Validate file**: the portal lists every bad row with its row number and the reason.
2. Upload `data/payroll-nov-2026-corrected.csv` instead (control count 16, USD 2390.50) and submit it.
3. Log out and sign in as `mof.checker`. Open **Waiting for approval**, open the batch and approve it. Watch **Progress: X of Y records processed**.
4. Open the batch tabs: per record status, **Notifications** (the SMS each person received), **Reconciliation**, the settlement summary and the audit trail. Four rows fail on purpose: one unregistered number, one rejected by the wallet, one timeout, and one held at a different DFSP from the file.

**3. Collect fees and split them: P2G (5 minutes)**

1. Log out and sign in as `lra.revenue`. Open **Services and split rules**. Each service has a split rule (agency A, partner B, hub fee, DFSP fee, treasury N). Click a rule to see its versions.
2. Open **Payment references** and click one to see its status and trace.
3. Open http://localhost:3000/citizen in a phone sized window. This is **Sapo Wallet**, a fictional mobile wallet that stands in for the citizen's own DFSP app: pick a wallet, choose **Pay government**, the agency and payment type (Customs duty or Domestic fees), enter the reference, check the bill (name, payment type, service, agency, amount) and confirm. Pay `LRA-D-0001` (LRD 2,500.00), `LRA-C-0001` (customs USD 48.75, all to the treasury) and `LRA-D-0010` (business registration USD 48.75, worked example 1). You get a receipt.
4. Back in the portal as `lra.revenue`, open **Dashboard**. The split cards show A, B, the hub and DFSP fees (amber, taken out of C) and the treasury share N (green). Open **Reports** for the split report, reconciliation and the **Test set (RS-04)** tab.

**4. Try the exceptions (2 minutes)**

In the citizen app: pay an unknown reference, pay the same reference twice, or use wallet `231555000002` (not enough money). Each one is refused with a clear message and nothing is split.

Demo wallets: `231555000001` has money, `231555000002` has a low balance, and `231555000003` always times out.

The full judged order is in the [Demo script](#demo-script-d-01-to-d-09) below. Screens of every page are in `docs/App Screens`.

## What we have done so far

Chief shared the original source code (the paynana app). We kept that folder untouched and did all our work in this copy. The original already covered both use cases on its own simulated switch, with 26 passing tests and a revenue split that matched the brief. What it could not do was talk to the hackathon environment, which runs on Pivotal. Since then we have:

**Run both use cases live on the hackathon Mojaloop hub (5 December 2026)**

Our DFSPs are `team5` (government payer and agency collection) and `wallet5` (citizen wallet). Every transfer below shows COMMITTED in the hub Operation Portal.

| Use case | What was paid | Pivotal transfer ID | Evidence (`docs/App Screens`; the G2P hub screenshots are kept in the team's evidence folder, not in this repository) |
| --- | --- | --- | --- |
| G2P | 1 LRD, team5 to wallet5 MSISDN 89898989 (first live payment) | `01M933QA1CM2JK7EVX0H5YHTES` | Live Payment Hub Transfer Details.jpg |
| G2P | Batch of 3 x 1 LRD to three wallet5 numbers, all completed and reconciled | `01M934S2W8G1KJSBFJ3RGR3QX6`, `01M934S2W2YAPA60K1VT6SGJ2R`, `01M934SEB704B8TWC6BG6CC566` | Live Batch Hub Transfer List.jpg, Live Batch Hub Positions.png |
| P2G | LRD 1.00 test payment to reference LRA-D-EB0624 | `01M93DVW0RBM25KZP0YA25SHG3` | Live P2G Hub Transfer Details.png, Live P2G Revenue Split.png |
| P2G | Customs duty USD 48.75, LRA-C-0001 (Kpoto Trading Inc.), from Sapo Wallet as wallet5 | `01M93HRTH9VZ9AE2FGFGEP30A1` | Live P2G Hub Customs Transfer.png, Live P2G Customs Split.png, Live P2G Customs Receipt.png |
| P2G | Driver's licence fee LRD 2,500.00, LRA-D-0001 (Emmanuel Johnson), from Sapo Wallet as wallet5 | `01M93HT80X8JXGHWJVT86EXNCS` | Live P2G Hub Licence Transfer.png, Live P2G Licence Split.png, Live P2G Licence Receipt.png |

- Both P2G splits match the worked examples in brief section 5.4 to the cent. Customs USD 48.75: agency 4.88, partner 0.98, hub fee 0.21, DFSP fee 0.50, treasury 42.18. Licence LRD 2,500.00: agency 375.00, partner 100.00, hub fee 10.00, DFSP fee 20.25, treasury 1,994.75. LRA-C-0001 was split under customs rule version 1, before the mentors' correction below. That split record is kept as it is (split records are never changed).
- For each P2G payment the hub called our agency connector three times (find_user_quote, calculate_fee, credit_amount) through a public ngrok address, all answered 200. The payer DFSP (wallet5) is recorded on the reference and in the split.
- Exception checks on the live hub, each refused before any transfer, with no new transfer in the hub and the reference left unpaid: unknown reference LRA-C-9999 (P2G-E1), already paid LRA-D-EB0624 (P2G-E2), wrong amount 2,499.00 on LRA-D-0002 (P2G-E3), and a domestic reference under Customs (P2G-04). Screens: Live P2G Exception Unknown Reference.png, Already Paid, Wrong Amount, Wrong Type.
- Hub positions after the live runs: team5 LRD +2,497.00 and USD +48.75, wallet5 the exact opposite (Live P2G Hub Positions After.png). The GoPay collections dashboard balances (Live P2G Dashboard.png).

**Live totals on the hackathon hub (7 December 2026, 10:25 UTC)**

| Use case | Committed at the hub | Recorded by GoPay | Payee DFSP |
| --- | --- | --- | --- |
| G2P | 17 payments: LRD 230.00 (14) and USD 8.50 (3) | All 17, reconciled with the switch | wallet5 (team5 pays) |
| P2G | 11 payments: LRD 7,501.00 (4) and USD 237.50 (7) | 10: LRD 7,501.00 and USD 227.50. 1 (payment B, USD 10.00) flagged by our reconciliation: committed at the hub, credit not received from the connector | team5 (wallet5 pays) |

**More live transactions (7 December 2026)**

G2P, through the normal flow (mof.maker uploads, validates and submits; mof.checker approves once). The app refuses the same payee number twice in one batch, so the pension run went in three batches of three. Input files: `data/live pension run 1.csv` to `3.csv`, `data/live grants usd.csv`.

| Batch | Programme | Rows | Total | Result | Pivotal transfer IDs |
| --- | --- | --- | --- | --- | --- |
| #6 | December Pension Run 1 of 3 | 3 | LRD 80.00 | COMPLETED 3 of 3, reconciled | `01M97ZZ718K1ZRM5C8N20YAKRC`, `01M97ZZ7156P7PHNKVAMF4CAQB`, `01M97ZZMWN6P0R6YZPDB9HR1S4` |
| #7 | December Pension Run 2 of 3 | 3 | LRD 85.00 | COMPLETED 3 of 3, reconciled | `01M9800XF4RPXSSMQSGED869H2`, `01M9800XS221YY9YWRB9PZ3C40`, `01M9801AR9E3GN1T7G0D46W4N4` |
| #8 | December Pension Run 3 of 3 | 3 | LRD 60.00 | COMPLETED 3 of 3, reconciled | `01M9802DT40HD3RJJWC1YVTGAV`, `01M9802DSY7J0AAHE54GSMHCTD`, `01M9802VGJ0BR2T626VD5HPZG9` |
| #9 | December Grants (USD) | 3 | USD 8.50 | COMPLETED 3 of 3, reconciled | `01M9803WMPD7CPJKXCVSJYQZT8`, `01M9803WMM22TWNRR3SJ041A11`, `01M98047G5CP65DC8AQTSDAQGJ` |

- Each batch paid 89898989, 181818118 and 28282828 at wallet5 (the official wallet5 test numbers). No failed rows.
- Settlement summary, window PIVOTAL, payer team5 (G2P-16): wallet5 LRD 14 payments 230.00 and USD 3 payments 8.50, both matching the switch (Live G2P Settlement By DFSP.png). Batch dashboard by status and payee DFSP: Live G2P Pension Run Dashboard.png.
- All G2P payments went to one payee DFSP (wallet5). The official files give no registered beneficiary at another DFSP (the template's `thitsawallet1` rows and the Postman example's `wallet3` number are examples, not our test data), so none was guessed.

P2G, one at a time: lra.revenue issued each reference under Issue reference, and the citizen paid in Sapo Wallet as wallet5. Each credit_amount arrived within 15 seconds of the click and every split matches the rule to the cent.

| Reference | Service (rule) | Amount | Wallet | Entry | Pivotal transfer ID | Split (A / B / C / hub / DFSP / N) |
| --- | --- | --- | --- | --- | --- | --- |
| LRA-C-EB64DD | Customs (v2, treasury only) | USD 15.00 | 181818118 | typed | `01M9807FSNX5JW7CR4JHV8V7P2` | 0 / 0 / 15.00 / 0 / 0 / 15.00 |
| LRA-D-15EE18 | Business registration (v1) | USD 25.00 | 28282828 | typed | `01M9808RGWX761KFRCG3NJYKV3` | 2.50 / 0.50 / 22.00 / 0.11 / 0.50 / 21.39 |
| LRA-C-7E2486 | Customs (v2, treasury only) | USD 30.00 | 28282828 | typed | `01M9809QG4VZN78TG2G665952Z` | 0 / 0 / 30.00 / 0 / 0 / 30.00 |
| LRA-D-D9DFC9 | Business registration (v1) | USD 60.00 | 89898989 | **QR** | `01M980AVF222S6WR8HG7AN2T5A` | 6.00 / 1.20 / 52.80 / 0.26 / 0.50 / 52.04 |
| LRA-D-9991DB | Driver's licence (v1) | LRD 2,500.00 | 89898989 | typed | `01M980BT8KANV9XSBVZW0KJNHQ` | 375.00 / 100.00 / 2,025.00 / 10.00 / 20.25 / 1,994.75 |
| LRA-D-502E5B | Driver's licence (v1) | LRD 2,500.00 | 181818118 | **QR** | `01M980CSJS046N75FN6KB99BHC` | 375.00 / 100.00 / 2,025.00 / 10.00 / 20.25 / 1,994.75 |

- Customs payments now go 100% to the treasury live (rule version 2): LRA-C-EB64DD and LRA-C-7E2486.
- Two payments were made by scanning the QR on the printed payment notice (Scan QR, photo of the notice), the other four by typing the reference (RS-B2 live).
- 181818118 and 28282828 paid for the first time; before they had only received.
- Collections dashboard: LRD 7,501.00 from 4 payments and USD 227.50 from 6, both balanced (Live P2G Collections Dashboard Busy.png). Distribution report per party and per payer DFSP: Live P2G Distribution Report.png.
- Reconciliation: LRD matches the switch; USD still shows payment B's −10.00 (below).

**The hub error of 5 December was resolved on the hub side**
- From about 22:00 UTC on 5 December, Pivotal refused citizen payments to team5 with HTTP 500, code 5000, inner code 3000 "Something went wrong", before our connector was asked for the fee (see the exception table below). Our requests did not change.
- By 11:08 UTC on 6 December the hub accepted them again: a mentor's payment went through (below). Nothing was changed in our app or in the hub or portal settings.

**A wallet outside our app paid a GoPay reference through the hub (6 December 2026)**

| Use case | What was paid | Pivotal transfer ID | Evidence |
| --- | --- | --- | --- |
| P2G | Business registration fee USD 48.75, LRA-D-2203E2, paid by a mentor from wallet5 MSISDN 999267688 with the mentor's own tool, not Sapo Wallet. Committed at the hub at 11:08:54 UTC | `01M95GMVDDSHD45C23CTK4D556` | Live P2G Mentor Payment.png (reference, split, receipts) |

- The hub sent payee team5 ACCOUNT_ID `LRADOMLRAD2203E2` to our agency connector (all calls from the hub's connector, seen in ngrok): find_user_quote 11:08:29 UTC (200), calculate_fee 11:08:41 UTC (200, fee 0), which **reserved the bill** (audit QUOTE_RESERVED), then credit_amount 11:08:57 UTC (200) with mojaloopTransferId `01M95GMVDDSHD45C23CTK4D556`, which recorded the payment (audit PAID_AND_SPLIT). Nothing in GoPay or Sapo Wallet started this payment.
- Before that, at 10:58:40 UTC, the mentor's tool tried amount 1.00 on the same reference: our calculate_fee refused it with HTTP 400, code 5101, APP-AMOUNT-MISMATCH "Amount must be 48.75 USD". Nothing was paid. This is the P2G-06 amount check working live for a wallet outside our app.
- Reference LRA-D-2203E2 is PAID. Receipts RC-20261206-0EEA79 (citizen) and RA-20261206-B893EB (agency).
- Split under BIZ-REG rule version 1 (worked example 1, domestic), to the cent: G 48.75, A 4.88, B 0.98, C 42.89, hub fee 0.21, DFSP fee 0.50, N 42.18.
- Payer DFSP shows **Via Mojaloop hub**. That is correct: our app did not start the payment, and the Pivotal connector does not send the payer DFSP (RS-09). The payment came from wallet5.
- This is the evidence that a wallet outside our app can find and pay a GoPay reference through the hub (P2G-01, CR-01).

**Payment B: customs USD 10.00 under rule version 2, committed at the hub but not credited (6 December 2026)**

| Use case | What was paid | Pivotal transfer ID | Evidence |
| --- | --- | --- | --- |
| P2G | Customs duty USD 10.00, LRA-C-125158 (Live Customs Importer), from Sapo Wallet as wallet5 89898989. Confirm and pay clicked once at 16:06:37 UTC, no retry | `01M961PYD83STDT9HY5Q6YQ2B4` | Live P2G Customs Treasury Only.png, Live Reconciliation Flags Missing Credit.png |

- The public find_user_quote through ngrok answered 200 before the payment.
- The hub called our connector: find_user_quote 16:06:41 UTC (200) and calculate_fee 16:06:46 UTC (200, fee 0), which reserved the bill. **credit_amount never arrived.**
- Pivotal's transferStatus (read only): `currentState COMPLETED`, amount 10, USD, `possibleDispute: true`, initiated 16:06:38.760Z, no error. So the hub moved USD 10.00 from wallet5 to team5, but its connector did not tell our agency backend.
- In GoPay the 5 minute hold lapsed and LRA-C-125158 is UNPAID again, with no split and no receipt. **Do not pay it again and do not cancel it.**
- Our reconciliation (RS-B3) flags it: USD total G 97.50, committed at the switch 107.50, difference −10.00, and LRA-C-125158 "Committed at the switch but not recorded by the collection service" (Live Reconciliation Flags Missing Credit.png). LRD matches.
- Customs rule version 2 (Treasury only, 100%) is in force from 22:14:00 UTC on 5 December, so when the credit arrives the split will be N 10.00 and all else 0.
- We asked the mentors to resend credit_amount for `01M961PYD83STDT9HY5Q6YQ2B4`. Our backend then records the payment, its split and receipts, and the reconciliation matches again.
- The 417 "Payer rejected party confirmation" at 16:06:36 UTC in `logs/pivotal.log` is our own lookup (Find my bill) declining the party on purpose after reading the bill. No money moves at that step.

**Mentors' correction: customs goes 100% to the treasury (5 December 2026, evening)**
- The revenue split applies only to domestic payments. A customs payment goes 100% to the government treasury: A 0, B 0, hub fee 0, DFSP fee 0, so N = G.
- Rules stay configurable. Customs got rule version 2, **Treasury only (100%)**, effective 22:14:00 UTC on the live app (and on the practice app). Version 1 stays in the history and still explains LRA-C-0001 (RS-07: a new version applies only to payments committed after it). Screens: Rule Versions Customs.png, P2G Customs Rule Treasury Only.png, P2G Services After Customs Correction.png.
- Worked example 1 (USD 48.75: A 10%, B 2%, hub 0.5%, DFSP flat 0.50, N 42.18) is now a **domestic** example. The Business registration fee (BIZ-REG, domestic, USD, variable amount) uses it as rule version 1.
- New rule versions can start from a ready-made rule: **Treasury only (100%)**, **Worked example 1** or **Worked example 2**. A preset only fills in the form; every value stays editable and is saved as an ordinary new version.
- The split test set (`data/split test set example.csv`) now has worked example 1 as domestic, worked example 2, a customs USD 120.00 treasury-only row and the rounding row. All rows Match on both apps (P2G Split Test Set Customs Correction.png).
- A fresh install (`scripts/seed.js --demo`) starts customs duty with **Treasury only (100%)** as version 1. The versioning example (RS-07) is the Business registration fee (BIZ-REG, domestic, USD): version 1 is a launch rule (agency 8%), replaced a day later by version 2, worked example 1, which applies now. Reference `LRA-D-0010` (USD 48.75) pays under it. Running the seed again never adds rule versions. The two demo databases used on 5 December keep their history (customs v1 split, then v2 treasury only).

**Exception tests on the live hub (5 December 2026, evening)**

| Test | What happened | Evidence |
| --- | --- | --- |
| G2P-E1 invalid number | Batch #4 "Live exception invalid number", approved 22:01:08 UTC. Row 1 (wallet5 89898989, LRD 1.00) paid; row 2 (70000001) failed at the hub lookup with code 3204, party not found. Batch PARTIALLY_COMPLETED | Live G2P Exception Invalid Number.png |
| G2P-E2 not enough funds | Batch #5 "Live exception insufficient funds", LRD 1,000,001.00, approved 22:01:43 UTC. Held before any transfer: needs 1,000,001.00, available 999,995.00, short by 6.00. **Do not press "Re-check funds and run" on batch #5** | Live G2P Exception Insufficient Funds.png |
| G2P-E3 | Not run. Waiting on the mentors | |
| P2G-E4 at the wallet | A citizen with too little money (practice app) is refused in the wallet before any transfer (APP-INSUFFICIENT-BALANCE) | P2G Exception Insufficient Funds Wallet.png |
| P2G-E4 on the live hub | LRD 5,000,000.00 attempt at 22:19 UTC refused by Pivotal (code 5000, before the agency was asked for the fee); a USD 48.75 attempt at 22:23 UTC was refused the same way, so the cap is not proven as the reason. No transfer was recorded in the hub ledger (checked in the Operation Portal transfer list). The reference was then cancelled | Live P2G Exception Insufficient Funds.png |
| Live P2G after the correction | BIZ-REG USD 48.75 (LRA-D-2203E2) tried once more at 23:09:20 UTC: Pivotal answered HTTP 500, code 5000, with an inner code 3000 "Something went wrong" (Pivotal transfer 01M947G532H4WBWP9SZX9FYKQ0). The hub found the bill but never asked our connector for the fee. Nothing paid, reference unpaid at the time (a mentor paid it the next morning from their own tool, see above, after the hub side was fixed). The customs USD 10.00 payment (LRA-C-125158) was not tried. Reported to the mentors | Live P2G Retry A Result.png |

- When Pivotal stops a transfer and gives no reason code, the wallet now says "The payment network did not accept this payment (for example, a limit was reached). You have not been charged. Your reference is still unpaid." with support code APP-HUB-ABORTED, without blaming the receiving bank or wallet. Practice wallet Kebeh Tarr (231555000004) shows it (P2G Exception Hub Stopped Practice.png).
- Every failed citizen payment is now written to the audit log (CITIZEN_PAYMENT_FAILED) with Pivotal's full answer: which call, the HTTP status, the body, and the Pivotal transfer ID. The payer number is masked.

**Built Sapo Wallet, the citizen payment app**
- A fictional mobile wallet that stands in for the citizen's own DFSP app (`/citizen`): choose the agency and payment type, enter the reference, check the bill and pay, then keep or print the receipt. Phone frame on a laptop, large touch targets, readable on small screens.
- The confirm screen and the receipt show the payment type (Customs or Domestic). A reference of the wrong type is refused before any transfer.
- The hub does not pass the agency's refusal reason back to the payer, so through Pivotal the wallet only saw a timeout. Our agency connector now notes its reason (unknown, already paid, wrong amount, wrong type) and the wallet shows it, for example "This reference has already been paid."

**Connected it to the hackathon environment (Pivotal)**
- Wrote a Pivotal connector (`src/mojaloop/pivotalClient.js`) that pays each G2P record through the Pivotal Connector API, signs every call with the DFSP's private key, checks the receiving DFSP before paying, and follows up on payments that are still pending.
- Wrote the three backend routes Pivotal calls when a citizen pays us (`src/p2g/pivotalBackendRoutes.js`): find the reference, confirm the amount, and record the payment and its split after the switch commits it.
- Made the payment type reach our side so a customs reference cannot be paid as a domestic fee (P2G-04).
- Added a local stand in for Pivotal in the tests, so both use cases are tested end to end with real signatures (`test/pivotal.test.js`).

**Closed the gaps we found in the brief audit** (details in `docs/Track 1 Brief Audit.md`)
- G2P-12: batch progress shown as records processed and percent.
- G2P-13: the beneficiary SMS is logged when a payment is confirmed in live mode too.
- RS-04: a **Test set** screen that runs the judges' official split test file line by line and flags any mismatch.
- CR-06: architecture and sequence diagrams for both use cases (`docs/diagrams.md`).
- Licence and attribution: Apache 2.0 `LICENSE` and `Third Party Notices.md`.

**Redesigned the portal as GoPay Liberia**
- New name, solid colour sign in page, and a separate phone layout for sign in.
- Cleaner pages: search and filters on every list, forms in a side panel, no filler text.
- Distinct cards for fees and the treasury share on the dashboard.

**Matched the brief more closely**
- G2P-05: an uploaded file now creates the batch with status Uploaded. The maker then selects Validate file. API clients still validate in the same call.
- G2P-09: the approval screen shows the paying account and where each figure comes from (hub net debit cap, or `PIVOTAL_FUNDS_<CURRENCY>`).
- RS-B2: a printable payment notice with a QR code (`GOPAY:<agency alias>:<reference>`), also shown in the portal reference window (Open payment notice). In Sapo Wallet, Scan QR reads it with the camera, or from a photo, and fills in the agency, payment type and reference. Screens: P2G Payment Notice QR Mobile.png, P2G Reference QR Portal.png, Citizen Wallet QR Filled.png, Citizen Wallet QR Confirm.png, Citizen Wallet QR Not GoPay.png.
- An unpaid reference can be cancelled (with a reason) in the portal. A cancelled reference is refused at lookup and at payment (APP-REF-CANCELLED).

**Checked it**
- 42 automated tests pass: the original 26 plus the Pivotal, test set, change password, payer DFSP, refusal reason, Uploaded status, QR notice with cancelled reference, customs treasury-only (unit and RS-07), hub stopped transfer (APP-HUB-ABORTED), failed payment audit and Pivotal log tests.
- Every `[pivotal]` line (Pivotal's answer to a failed call, or a transfer stopped with no reason code) is also appended to `logs/pivotal.log` with a UTC time, so it survives closing the live window. Keys, tokens, signatures and the private backend token are removed first. `logs/` is not in git.
- QR check at 390 px on the simulated switch: camera scan (fake camera showing the printed notice) and photo both fill in the reference; a QR that is not a GoPay notice is refused; nothing is paid until the citizen confirms.
- The demo steps D-01 to D-09 all pass on the simulated switch.

## What is still open

| Item | Waiting on |
| --- | --- |
| Agency alias registered in the hub's account lookup (P2G-01). Live payments are directed to the agency's DFSP instead. A mentor's own wallet tool paid LRA-D-2203E2 this way on 6 December | The trainers: confirm that directed lookup is acceptable |
| Payment B (LRA-C-125158, customs USD 10.00): committed at the hub (`01M961PYD83STDT9HY5Q6YQ2B4`, possibleDispute true) but credit_amount not received, flagged by our reconciliation (USD −10.00). Do not pay or cancel the reference | The mentors: resend credit_amount for `01M961PYD83STDT9HY5Q6YQ2B4` |
| Hub Operation Portal screenshots of `01M95GMVDDSHD45C23CTK4D556` and `01M961PYD83STDT9HY5Q6YQ2B4` | The team |
| A registered beneficiary at a second payee DFSP for G2P (G2P-12, G2P-16 show one payee DFSP, wallet5) | The mentors: an MSISDN at another DFSP |
| G2P-E3 on the live hub | The mentors |
| Refusal reasons for wallets at other DFSPs. Only our own Sapo Wallet can show the agency's reason; the hub passes on a timeout | A hub change, outside our app |
| Settlement report from the hub | Access to the hub reporting API, if teams get it |
| Slides, problem statement, adoption plan, backup video, rehearsal | The team |

## Demo script (D-01 to D-09)

| Step | Do this | Files and values |
| --- | --- | --- |
| D-01 | As `admin`: Agencies → register (payer DFSP `gov-payer-dfsp`, funding account `MOF-PAYROLL`), then Users → add a maker and a checker | |
| D-02 | As the maker: New payment batch → upload the bad file (status Uploaded) → Validate file. 7 rows are flagged with the row number and reason. Then upload the corrected file | Bad file: `data/payroll-nov-2026-BAD.csv`, control count 16, USD 1863.75. Corrected: `data/payroll-nov-2026-corrected.csv`, 16, USD 2390.50 |
| D-03 | Maker submits; the checker approves. Show the dashboard and the Notifications tab. Upload the over-limit file, approve it, and it is held | `data/pension-arrears-OVER-LIMIT.csv`, 10, USD 25000.00 |
| D-04 | Disbursement report (CSV/PDF), Reconciliation tab, Settlement summary, Audit trail. Export the failed records, fix the unregistered number, and resubmit as a linked batch (Original batch = the first batch's ID) | |
| D-05 | As `lra.revenue`: Services and split rules. Aliases, services, and both rules from section 5.4 (already seeded by `--demo`). Customs duty is Treasury only (100%); Business registration fee shows v1 and v2 (RS-07) | |
| D-06 | Open `/citizen` on a phone. Pay `LRA-D-0001` (domestic, LRD 2,500.00), `LRA-D-0010` (domestic, USD 48.75) and `LRA-C-0001` (customs, USD 48.75). Show the receipts, then Reports → split report | Licence matches worked example 2, business registration matches worked example 1 (rule v2), customs N = G = 48.75 with everything else 0 |
| D-07 | Exceptions: unknown reference, paying a reference twice, the test-only changed amount, wallet `231555000002` (no funds). Then save a new rule version and pay `LRA-D-0002` to show v2 applied | |
| D-08 | Reports → split, distribution, reconciliation; Dashboard. "Demo: seed a mismatch" shows RS-B3 flagging. Reports → Test set (RS-04) runs the judges' official test set line by line | `data/split test set example.csv` |
| D-09 | Bonus items: IFMIS mapping (`data/ifmis-export-nov-2026.csv`, 6 rows, USD 1395.00), scheduling, the API, distribution, 5k throughput | See `docs/requirements-checklist.md` |

The corrected payroll file deliberately keeps four rows that fail at execution: row 13 is unregistered (3204), row 14 is rejected by the payee (5101), row 15 times out (3303), and row 16 is held at a different DFSP from the one in the file.

## Connecting to the hackathon environment (pivotal mode)

The hackathon hub is reached through Pivotal, not through SDK scheme adapters. Pivotal mode is built for that and is covered by `test/pivotal.test.js`, which runs both use cases against a local stand in that enforces the Pivotal API v1.0.3 rules.

**How each use case travels**

| Step | G2P (we pay) | P2G (citizens pay us) |
| --- | --- | --- |
| Discovery | `POST /secured/sendmoney` per record. The party that comes back is checked against the DFSP in the file; a mismatch is declined with `acceptParty: false` before any quote | The connector calls our `find_user_quote?mobile=<reference>` |
| Agreement | `PUT /secured/sendmoney/{id}` with `acceptParty: true` and the amount | The connector calls our `calculate_fee`: the amount must equal the amount due (P2G-06), and the reference is reserved (P2G-07) |
| Transfer | `PUT /secured/sendmoney/{id}` with `acceptQuote: true`. A `PENDING` answer is followed up with `GET /secured/transferStatus/{id}` | After the hub commits, the connector calls our `credit_amount`: the reference is marked Paid, receipts are issued and the split is recorded |

**Rules the connector follows**

- Every call is signed: a raw RS256 JWT in `Authorization` (no `Bearer`), whose payload is the request body. `GET transferStatus` uses the signed protected header (`uri`, `method`, `date`, a fresh `nonce`).
- `fspiop-source` is always the payer DFSP and equals `from.fspId`.
- Pivotal accepts letters and digits only in `idValue`. A P2G payee ID is the agency alias followed by the reference, so alias `LRA-CUS` with reference `LRA-C-0001` travels as `LRACUSLRAC0001`. The connector drops `idSubValue`, so this is how the payment type reaches the agency backend, which refuses a reference of the wrong type (P2G-04). `MOF-PAYROLL` travels as `MOFPAYROLL`.
- After the switch confirms a G2P credit, the portal logs the beneficiary's SMS (G2P-13, simulated SMS as the brief allows).
- Amounts are sent in canonical form: `2500.00` is sent as `2500`.
- Pivotal transfer IDs are 26 character ULIDs. The database stores UUIDs, so each ULID is converted to the UUID with the same 128 bits. The conversion is exact and reversible.
- A transfer with no final answer stays In progress. It is never reported as failed, so it is never paid twice.
- Pivotal has no bulk call, so G2P sends one payment per record with `G2P_CONCURRENCY` running at once.

**Reconciliation without hub admin access.** If `HUB_REPORTING_URL` and `HUB_CENTRAL_SETTLEMENT_URL` are set, the hub's own reports are used. If not, every transfer the app sent or received is kept in the `pivotal_transfer` table and its final state and amount are confirmed with the switch through `GET /secured/transferStatus`. The settlement summary then uses one window named `PIVOTAL`. The funds check (G2P-09) uses the hub's net debit cap when `HUB_CENTRAL_LEDGER_ADMIN_URL` is set, and `PIVOTAL_FUNDS_<CURRENCY>` minus what the app has already sent when it is not.

**Setting the funds figure for G2P-09 (live).** The Pivotal API gives the app no balance or net debit cap, so the funds check uses `PIVOTAL_FUNDS_<CURRENCY>` from `.env.live`, and the approval screen says so next to the figure. To set it:
1. Sign in to the hub Operation Portal and open **Participant → Positions** (or **DFSP Financial Positions**). Find the paying DFSP (for us `team5`) and the currency.
2. Work out **net debit cap minus current position**, for example NDC 1,000,000.00 and position 2,500.00 gives 997,500.00.
3. Put that figure in `.env.live` as `PIVOTAL_FUNDS_LRD=997500.00` (one line per currency). Optionally add `PIVOTAL_FUNDS_AT=2026-12-05T18:00:00Z`, the time you read it: GoPay then takes off only what it sends after that time.
4. Restart the live app. The batch approval screen shows "Where the LRD figure comes from" with these values.

Refresh the figure whenever money moves outside GoPay (another app, or a trainer changing the cap).

**Set up, one step at a time**

1. Copy `.env.example` to `.env`. Set `MOJALOOP_MODE=pivotal` and `PIVOTAL_URL` (from the trainers).
2. Put the private key for each DFSP the app plays in a folder outside this project, then list them in `PIVOTAL_SIGNING_KEYS`, for example `gov-payer-dfsp=C:\keys\team1-privatekey.pem;citizen-dfsp=C:\keys\wallet1-privatekey.pem`. Never commit key files.
3. As `admin` in the portal, register the agencies with the DFSP IDs the trainers gave you (payer DFSP for G2P, collection DFSP for P2G).
4. Ask the trainers to set the collection DFSP's Pivotal ThitsaWallet connector to `BACKEND_ENDPOINT=<this app>/pivotal-backend/<collection DFSP id>/`, `IS_CALCULATE_FEE=false` and `SUPPORTED_CURRENCIES=USD,LRD`. Restrict `/pivotal-backend` to the connector, or set `PIVOTAL_BACKEND_ALLOW_IPS`.
5. For the citizen demo app, set `CITIZEN_DFSP_ID` (a wallet DFSP whose key you hold) and `CITIZEN_DEMO_MSISDNS`.
6. Start the app with `npm start` and pay one small G2P batch and one P2G reference before the demo.

**Questions for the mentors before the demo**

- Which DFSP IDs are ours, and which private key belongs to each? (Only wallet1 to wallet3 keys were shared.)
- Which `idType` should a P2G payment reference use? (`PIVOTAL_REFERENCE_ID_TYPE`, default `ACCOUNT_ID`.)
- Are `AUTO_ACCEPT_PARTY` and `AUTO_ACCEPT_QUOTE` off for our DFSPs? Both work, but the DFSP mismatch check needs party acceptance to be manual.
- Can our backend URL be reached by the collection DFSP's connector, and from which address?
- Is any hub reporting or central ledger API open to teams? If yes, set the `HUB_*` URLs.
- Which transactionType and subScenario does the scheme expect for each use case?

**Known limits in pivotal mode**

- `credit_amount` does not tell us the payer DFSP, so P2G payments arrive with payer DFSP `unknown` and RS-09 cannot show DFSP fees per payer DFSP.
- `calculate_fee` and `credit_amount` carry no currency, so a payment with the right number in the wrong currency is not caught at the quote.
- A citizen whose payment fails after the quote waits for the reservation to expire (`P2G_RESERVATION_MINUTES`, default 5) before paying that reference again.
- Reconciliation confirms the transfers the app knows about. A transfer committed to us that never reached `credit_amount` is not discovered without the hub reporting API.

## Connecting through SDK scheme adapters (sdk mode)

1. Run an SDK scheme adapter for each DFSP the app plays:
   - **Government payer DFSP**: the app calls its Outbound API (`SDK_GOV_OUTBOUND_URL`). Set its `BACKEND_ENDPOINT` to `<app>/sdk-backend` so bulk results come back to `PUT /sdk-backend/bulkTransactions/{id}`.
   - **Agency payee DFSP**: set its `BACKEND_ENDPOINT` to `<app>/sdk-backend`. Turn on the commit notification so the app receives `PUT /transfers/{id}` when a payment is committed.
   - **Citizen payer DFSP** (for the demo): the citizen app calls its Outbound API (`SDK_CITIZEN_OUTBOUND_URL`). Set `CITIZEN_DFSP_ID` and `CITIZEN_DEMO_MSISDNS`.
2. Register in the hub: beneficiary MSISDNs at the payee DFSPs, the government funding party, and each agency alias (`BUSINESS` party type) against the agency's DFSP.
3. Set `HUB_CENTRAL_LEDGER_ADMIN_URL` (NDC and position for G2P-09) and `HUB_CENTRAL_SETTLEMENT_URL` (windows).
4. **Before the demo, check `hubTransfers()` in `src/mojaloop/sdkClient.js` against your hub's reporting API.** The path and fields vary by deployment, and the settlement summary and both reconciliations depend on it.
5. Set `SDK_BACKEND_TOKEN`, or restrict `/sdk-backend` at the network level so only the adapters can reach it.

The sdk connector is written against the Mojaloop SDK scheme adapter Outbound and Backend APIs and has not been run against a live hub. For the hackathon, use pivotal mode. Everything above the connector is shared with the mock and covered by tests.

## Developer setup (Node.js and PostgreSQL, without Docker)

```bash
cp .env.example .env            # set JWT_SECRET (e.g. `openssl rand -hex 32`) and DEMO_PASSWORD (10+ characters)
npm ci
createdb paynana                # or point DATABASE_URL at any PostgreSQL 14+ database
set -a; . ./.env; set +a
npm run seed:demo               # admin + mock hub + demo agencies, users, services and references
npm start                       # http://localhost:3000   citizen app: http://localhost:3000/citizen
```

Or with Docker:

```bash
cp .env.example .env            # set JWT_SECRET and DEMO_PASSWORD
docker compose up --build -d
docker compose run --rm app node scripts/seed.js --demo
```

Use `npm run seed` (no `--demo`) to start clean, with only the admin user and the mock hub. That suits the live demo, where D-01 registers the agency on stage.


## Tests

```bash
createdb paynana_test
TEST_DATABASE_URL=postgres://.../paynana_test npm test
```

`test/pivotal.test.js` runs G2P and P2G in pivotal mode against a local stand in for Pivotal that checks every signature. The end-to-end test wipes that database, then runs the official demo order (D-01 to D-08), every exception scenario, and the bonus items, including a 5,000-record batch. Unit tests check the split engine against both worked examples, the rounding rule, and about 200 generated amounts per rule that must add back to G exactly.

## Scaling note (G2P-B3)

On the mock hub, 5,000 records validate in under 1 s and execute in about 13 s (see `docs/load-test-result.txt`). That is the app's own overhead. On IIPS the switch and DFSP latency dominate, so bulk mode matters: one `/bulkTransactions` call per batch, grouped per payee DFSP by the adapter.

70,000 beneficiaries a month is about 3,500 payments per working day, or roughly 1 payment a second across an 8-hour day. To go further:
- run lookups with bounded concurrency (`G2P_CONCURRENCY`);
- split very large batches into several bulk calls;
- move execution to a separate worker process reading from a queue.

The database design (one row per record, keyed by transfer ID) already supports this.

## Project layout

```
src/
  app.js, server.js, config.js, auth.js, audit.js, errors.js, money.js
  db/schema.sql            tables; audit, split and rule tables are insert-only (triggers)
  mojaloop/                connector interface: mockHub.js (simulated IIPS), pivotalClient.js (hackathon), sdkClient.js (SDK adapters)
  g2p/                     template and parsing, validation, batch workflow, reports, routes
  p2g/                     split engine, payee backend (+ /pivotal-backend and /sdk-backend routes), admin routes, citizen API, reports
  admin/routes.js          agencies, users, hub views
public/                    portal (index.html, app.js) and citizen app (citizen.html, citizen.js)
scripts/seed.js            seeding (passwords from DEMO_PASSWORD)
data/                      demo payment files
docs/                      requirements checklist, diagrams, screenshots, load-test result
test/                      unit and end-to-end tests
```

## Known limits (hackathon scope)

- RS-B2: the live camera needs a secure (https) address or localhost. On a plain http address the wallet offers a photo of the QR or typing the reference instead.
- Sapo Wallet, the citizen app, is a payer DFSP simulator: it has no login of its own and lets you pick a demo wallet.
- Refusal reasons (CR-03): In this demo the citizen wallet simulator and the agency backend are the same app, so the wallet can show the agency's refusal reason. The hub does not forward that reason, so a wallet at another DFSP would see a general 'payment not completed, no money taken' message.
- There is no rate limiting or MFA, and sessions are a 12-hour JWT cookie. Fine for the sandbox, not for production.
- Hub and DFSP fees are configured in the split engine. They are not read from the switch's own fee settings.
- In sdk mode, a bulk record with no result before the bulk expiry stays In progress. It is deliberately never marked failed, so it cannot be paid twice. Check it in the hub before resubmitting.

## Brand

The official logo, emblem, app icons, colours and fonts are in `docs/brand`. Open `docs/brand/GoPay Brand Guide.png` before making slides or screens. Use `GoPay Official Logo.png` (with the line "Pay every citizen. Collect every fee.") on title slides and documents, and `GoPay Logo.png` in the app and small spaces. On navy or photos, place the logo on a white panel.

## Licence

Apache License 2.0, see `LICENSE`. Third party components and their licences are listed in `Third Party Notices.md`.
