<p><img src="brand/GoPay%20Logo.png" alt="GoPay Liberia" width="220"></p>

# Track 1 brief audit: GoPay Liberia (Loop Masters)

Checked line by line against the **Track 1 Execution Brief** (sections 4 to 8) on 4 December 2026.
"Mock" means the built-in simulated hub. "Live" means the hackathon environment through Pivotal (`MOJALOOP_MODE=pivotal`).
Live has been tested only against a local stand-in that enforces the Pivotal API v1.0.3 rules, **not yet against the real hub**.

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
| G2P-05 | Done | Done | The brief says the batch is created with status "Uploaded". The app validates on upload and shows Validated; the audit trail records UPLOADED first. Say this in the demo |
| G2P-06, G2P-07 | Done | Done | Portal only |
| G2P-08 | Done | Ready, to prove | One signed sendmoney per record. The brief requires explaining the choice: Pivotal has no bulk call. Transfers must be shown in the hub Operation Portal |
| G2P-09 | Done | Partly | Live limit comes from `PIVOTAL_FUNDS_<CURRENCY>`, not the hub's net debit cap, unless the central ledger API is reachable. Copy the figure from the Operation Portal |
| G2P-10 to G2P-12 | Done | Done | |
| G2P-13 | Done | Done | Simulated SMS log, as the brief allows |
| G2P-14, G2P-15 | Done | Ready, to prove | Reconciliation confirms each transfer with Pivotal transferStatus |
| G2P-16 | Done | Partly | The brief wants per-DFSP totals that agree with the hub settlement report for the window. Live uses one window named PIVOTAL. Show the hub's settlement report in the Operation Portal next to it |
| G2P-17 | Done | Done | Insert-only audit table |
| G2P-B1 to B4 | Done | B3 timing is on the mock only | |
| G2P-E1 to E3 | Done | Ready, to prove | |
| P2G-01 | Done | Partly | Live lookups are directed straight to the agency's DFSP, so no alias is registered in the hub's account lookup service. The brief's step 1 says "agency alias registered for lookup". Ask the mentors if directed lookup is acceptable |
| P2G-02, P2G-03 | Done | Done | |
| P2G-04 to P2G-08 | Done | Ready, to prove | |
| RS-01 to RS-08, RS-10 | Done | Done | Split engine is the same in both modes |
| RS-09 | Done | Partly | Live: payer DFSP arrives as `unknown`, so DFSP fees per payer DFSP cannot be split out |
| RS-B1 | Done | Ready, to prove | |
| RS-B2 | Not done | Not done | QR code on the payment notice (bonus) |
| RS-B3 | Done | Ready, to prove | The "seed a mismatch" button works on the mock only |
| P2G-E1 to E5 | Done | Ready, to prove | |
| CR-01 | Done on mock | **Not yet shown** | The biggest risk. Needs the Pivotal API address and our DFSP roles |
| CR-02 to CR-05, CR-07 | Done | Done | |
| CR-06 | Done | Done | |

## Deliverables (section 7)

| Item | Status |
| --- | --- |
| Working solution on the provided environment | Not yet run live |
| Architecture and sequence diagrams | Done |
| Input files and reports produced | Input files in `data/`. Export the reports after the live run |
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
| Repository URL and commit reference | To do: push the app to the team repository |
| README with prerequisites, setup and run | Done |
| Problem statement, intended users, value proposition | To write, with the adoption plan |
| Architecture diagram and description of Mojaloop developments | Done (`docs/diagrams.md`, PNGs in `04 Diagrams`) |
| Working prototype with a sample test scenario | Done on mock; live run pending |
| Test evidence, known limitations, dependencies, assumptions | Tests and limits in README and this audit; export the test run as evidence |
| Presentation slides or demo outline, optional backup video | To do |
| Open source licence and third party attribution | Done: `LICENSE` (Apache 2.0) and `Third Party Notices.md` |

Mentor office hours include **Saturday 5 December, 9:00 to 14:00**.
