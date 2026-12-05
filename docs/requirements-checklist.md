<p><img src="brand/GoPay%20Logo.png" alt="GoPay Liberia" width="220"></p>

# Requirements checklist

Status of every requirement in the Track 1 brief. **Where to see it** points to the demo step, the screen, and the automated test (`test/e2e.test.js`, `test/unit.test.js`).

Status key: **Done** means it works end to end against the built-in mock hub and is covered by a test unless noted. **Partly** means it is built but needs the provided Mojaloop environment to show it in full. Pivotal mode is tested against a local stand in for the Pivotal API; the live run needs our DFSP IDs and keys.

## UC-1: G2P bulk disbursement

| ID | Status | Where to see it |
| --- | --- | --- |
| G2P-01 | Done | D-01 · Admin → Agencies · test "D-01" |
| G2P-02 | Done | D-01 · Admin → Users; maker and checker see different menus and actions · test "D-01" |
| G2P-03 | Done | Every query is scoped to the user's agency · test "G2P-03" |
| G2P-04 | Done | New payment batch → Download CSV / Excel template |
| G2P-05 | Done | New payment batch form (programme, period, control count, totals per currency) |
| G2P-06 | Done | D-02 · upload `data/payroll-nov-2026-BAD.csv` · test "D-02", unit "G2P-06" |
| G2P-07 | Done | D-03 · the maker cannot approve; the checker cannot approve a batch they uploaded or submitted; rejection needs a reason |
| G2P-08 | Done (mock and pivotal) | Mock: lookup, bulk quote, bulk transfer per payee DFSP. Pivotal: one signed sendmoney per record with party, quote and transfer stages · test "G2P through Pivotal" |
| G2P-09 | Done (mock) · Partly (pivotal) | D-03 · upload `data/pension-arrears-OVER-LIMIT.csv` · test "G2P-E2". In pivotal mode the limit is `PIVOTAL_FUNDS_<CURRENCY>` (set it from the position shown in the hub Operation Portal) unless the central ledger API is reachable |
| G2P-10 | Done | D-04 · Export failed records → Resubmit corrected records (linked batch; rows already paid are refused) · test "D-04" |
| G2P-11 | Done | Batch → Records tab (status, Mojaloop code, plain-language reason) |
| G2P-12 | Done | Batch page tiles, by-DFSP and by-status tables · test "D-03" |
| G2P-13 | Done | Batch → Notifications tab (simulated SMS log at each payee DFSP). In pivotal mode the portal logs the SMS once the switch confirms the credit · test "G2P through Pivotal" |
| G2P-14 | Done | Batch → Disbursement report (CSV / PDF) |
| G2P-15 | Done | Batch → Reconciliation tab · test "D-04" |
| G2P-16 | Done (mock) · Partly (pivotal) | Settlement summary screen. In pivotal mode, figures are confirmed with the switch through transferStatus (window `PIVOTAL`), or the hub reporting API when available |
| G2P-17 | Done | Batch → Audit trail; the database rejects UPDATE and DELETE · test "D-04" |
| G2P-E1 | Done | Row 13 of the corrected file (unregistered MSISDN) → Failed 3204 |
| G2P-E2 | Done | Over-limit batch held with required, available and shortfall |
| G2P-E3 | Done | Rows 14 (payee rejects, 5101) and 15 (timeout, 3303) |
| G2P-B1 | Done | Upload `data/ifmis-export-nov-2026.csv`; the portal asks you to map the columns · test "G2P-B1" |
| G2P-B2 | Done (checked by hand, no automated test) | "Run at" on the upload form; the scheduler checks every 15 s and repeats the funds check |
| G2P-B3 | Done | 5,000 records · test "G2P-B3" · result in `docs/load-test-result.txt`; scaling note in README |
| G2P-B4 | Done | `POST /api/g2p/api/batches` with a bearer token; same validation and approval · test "G2P-B4" |

## UC-2: P2G collection with revenue split

| ID | Status | Where to see it |
| --- | --- | --- |
| P2G-01 | Done (mock and pivotal) | Aliases `LRA-DOM` / `LRA-CUS`. Pivotal: the reference is the payee ID (`LRAC0001`) at the agency's collection DFSP, answered by `/pivotal-backend/find_user_quote` · test "P2G through Pivotal" |
| P2G-02 | Done | Services and split rules screen |
| P2G-03 | Done | Payment references screen |
| P2G-04 | Done | `/citizen` (phone layout); a reference from the wrong payment type is refused · test "D-07". In pivotal mode the alias travels in the payee ID (`LRACUSLRAC0001`) and the agency backend refuses the wrong type · test "P2G through Pivotal" |
| P2G-05 | Done | `paymentReference` in quote and transfer extensions and the transfer note; see Trace · test "D-06" |
| P2G-06 | Done | Citizen app → "Test only: let me change the amount" → refused at quote · test "D-07" |
| P2G-07 | Done | Pay the same reference twice · test "D-07" |
| P2G-08 | Done | Citizen receipt screen; agency receipts under Payment references (select a paid row) |
| RS-01 | Done | Services and split rules → select a service |
| RS-02 | Done | Try A = 100%, B = 10% → refused · unit tests "RS-02" |
| RS-03 | Done | Hub fee and DFSP fee: flat or % of C |
| RS-04 | Done | Both worked examples match to the cent · unit "RS-04", test "D-06". For the judges' official test set: Reports → Test set (RS-04), upload the CSV, each line shows Match or Mismatch · example `data/split test set example.csv` · test "RS-04 official test set" |
| RS-05 | Done | Failed payments leave no split record · test "D-07" |
| RS-06 | Done | `split_record` is insert-only (database trigger); Reports → split report |
| RS-07 | Done | Save a new rule version; earlier payments keep version 1 · test "D-07" |
| RS-08 | Done | Reports → Transaction split report (filters + CSV) |
| RS-09 | Done (mock) · Partly (pivotal) | Reports → Distribution report (per party, hub fees, DFSP fees per payer DFSP). In pivotal mode `credit_amount` does not carry the payer DFSP, so DFSP fees show under `unknown` |
| RS-10 | Done | P2G dashboard |
| RS-B1 | Done | Distribution screen → Execute distribution; transfers go through the switch · test "RS-B1" |
| RS-B2 | Not done | QR code on the payment notice is not built |
| RS-B3 | Done | Reports → Reconciliation; "Demo: seed a mismatch" flags it · test "D-08" |
| P2G-E1 to E5 | Done | test "D-07", "P2G-E5" |

## Common requirements

| ID | Status | Where to see it |
| --- | --- | --- |
| CR-01 | Ready, to confirm live | Pivotal mode (`MOJALOOP_MODE=pivotal`) speaks the hackathon environment's Pivotal API and is tested end to end in `test/pivotal.test.js`. Needs our DFSP IDs, keys and the connector's backend URL from the trainers |
| CR-02 | Done | Trace a payment: batch:row, reference or transfer ID |
| CR-03 | Done | `src/errors.js`; code kept on every record |
| CR-04 | Done | Roles enforced on the server; all secrets from the environment (`.env.example`); `.env` is git-ignored |
| CR-05 | Done | Only fictional seed data; no real personal data |
| CR-06 | Done | `docs/diagrams.md`: Pivotal architecture and one Pivotal sequence per use case with every API call (used in the live demo), plus the SDK adapter versions |
| CR-07 | Done | Portal on a laptop; `/citizen` at phone width (see `docs/screenshots`) |
