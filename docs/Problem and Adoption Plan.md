<p><img src="brand/GoPay%20Logo.png" alt="GoPay Liberia" width="220"></p>

# Problem and adoption plan

GoPay Liberia, Team Loop Masters, Mojaloop Liberia Hackathon 2026, Track 1 (G2P and P2G). Source: [the pitch deck](GoPay%20Liberia%20Pitch.pdf).

## The problem: government money still moves by hand

**Paying citizens (G2P)**
- Ministry systems can export a payroll file, but they cannot call the national switch.
- Wages, pensions and grants arrive late, especially in rural counties.
- Nobody can easily prove who was paid what.

**Collecting fees (P2G)**
- Citizens travel and queue at one bank branch to pay a licence fee or a duty.
- Cash creates leakage and safety risks.
- The agency, partner and treasury shares are worked out by hand, after the fact.

Liberia's national switch, IIPS (Pay Na-Na), already exists and runs on Mojaloop. What is missing is the application layer that government and citizens can actually use.

## Intended users

| User | What they do in GoPay |
| --- | --- |
| Portal administrator (switch operator or Ministry of Finance) | Registers agencies and their users, traces any payment, sees all reports |
| Agency maker (payroll officer) | Uploads the payroll file the ministry already exports and submits it |
| Agency checker (approving officer) | Approves or rejects a batch. Cannot approve their own upload |
| Revenue administrator (for example the Liberia Revenue Authority) | Sets up services, fees and split rules, issues payment references, reads collection and distribution reports |
| Citizen | Pays a government fee from their own bank or wallet app by typing or scanning a reference, and gets a receipt |

## Value proposition

- **Pay citizens in bulk.** An agency uploads its usual payroll file, a second officer approves it, and GoPay pays every person at any bank or wallet on the switch, tracking each one. No API work for the ministry.
- **Citizens pay from any wallet.** A citizen opens their own bank or wallet app, enters or scans the fee reference, sees the amount and pays. Both the citizen and the agency get a receipt. No new app for the citizen.
- **Every payment is split automatically.** The agency share, partner share, hub fee, DFSP fee and treasury share are calculated to the cent, with configurable rules that are versioned. Customs goes 100% to the treasury.
- **Every cent can be traced.** Reports reconcile with the switch, any batch row or reference traces to its Mojaloop transfer ID and back, and the audit trail and split records cannot be edited.

Faster for citizens. Cheaper for government. Every cent traceable.

## Adoption plan for Liberia

| Phase | When | What happens |
| --- | --- | --- |
| **1. Pilot** | 3 months | One ministry payroll or pension run. One domestic LRA fee. Two DFSPs on IIPS: one bank and one mobile money provider. Measure the time to pay, the cost and the error rate |
| **2. Scale** | 6 to 12 months | More ministries, each using its IFMIS export as it is (field mapping, G2P-B1). All DFSPs connected to IIPS. A QR code on every payment notice (RS-B2). Partner and agency shares paid out through the switch (RS-B1) |
| **3. National** | Year 2 | Agencies that become API-capable connect directly (G2P-B4). County and municipal fees. Real-time dashboards for the treasury. Hosted in a government data centre |

**Partners:** the Ministry of Finance and Development Planning, the Liberia Revenue Authority, the switch operator and the DFSPs.

## Sustainability

The service partner share (B) is configured per service in the split rules, as a flat amount or a percentage. It is taken from every committed payment and reported per period in the distribution report (RS-09), so the cost of running GoPay is covered per payment rather than by a separate budget line. Hub and DFSP fees are configured the same way, so every party's share is visible and agreed in advance.

## What is already proven

The prototype runs both use cases live on the hackathon Mojaloop hub. See [Proven live on the Mojaloop hub](../README.md#proven-live-on-the-mojaloop-hub) for the live totals and transfer IDs, and the [requirements checklist](requirements-checklist.md) for every brief ID.
