<p><img src="brand/GoPay%20Logo.png" alt="GoPay Liberia" width="220"></p>

# Architecture and sequence diagrams (CR-06)

These diagrams render on GitHub and in most Markdown viewers that support Mermaid. They match sections 3 and 8 of the Track 1 specification.

Images and sources are also in [diagrams](diagrams): [complete architecture](diagrams/Architecture.png), [architecture on Pivotal](diagrams/Architecture%20Pivotal.png), [UC-1 G2P sequence](diagrams/UC-1%20G2P%20Sequence.png) and [UC-2 P2G sequence](diagrams/UC-2%20P2G%20Sequence.png), each Pivotal diagram with its `.mmd` source.

The hackathon environment is reached through Pivotal, so the two **Pivotal** sequence diagrams below are the ones used in the live demo. The SDK adapter diagrams further down describe the alternative `sdk` mode.

## Architecture in the hackathon environment (pivotal mode)

```mermaid
flowchart LR
  subgraph App["GoPay Liberia (Node.js + PostgreSQL)"]
    G[G2P portal]
    P[P2G service and split engine]
    CA[Citizen app]
    PB["/pivotal-backend<br/>find_user_quote, calculate_fee, credit_amount"]
    PC[pivotalClient<br/>signed RS256 requests]
  end
  subgraph Pivotal["Pivotal (ThitsaWorks)"]
    PO[Pivotal Connector API<br/>/secured/sendmoney, /secured/transferStatus]
    PW[ThitsaWallet connector<br/>of the collection DFSP]
  end
  HUB[(IIPS Pay Na-Na hub<br/>ALS, quoting, central ledger, settlement)]
  BEN[Payee DFSPs<br/>beneficiary wallets]
  G --> PC
  CA --> PC
  P --> PC
  PC -- "sendmoney as the payer DFSP" --> PO
  PO -- "FSPIOP: /parties, /quotes, /transfers" --> HUB
  HUB -- "FSPIOP" --> BEN
  HUB -- "NATS: parties, quotes, transfers" --> PW
  PW -- "REST" --> PB
  PB --> P
```

## UC-1 in pivotal mode: one signed sendmoney per beneficiary

```mermaid
sequenceDiagram
  autonumber
  participant Portal as GoPay portal
  participant PV as Pivotal Connector API
  participant Hub as IIPS hub
  participant Payee as Payee DFSP
  Portal->>PV: POST /secured/sendmoney (from gov payer DFSP, to MSISDN, amount, GOVERNMENT_TO_PERSON)
  PV->>Hub: GET /parties/MSISDN/{id}
  Hub->>Payee: GET /parties/MSISDN/{id}
  Payee-->>Hub: PUT /parties/MSISDN/{id} (name, fspId)
  Hub-->>PV: PUT /parties/MSISDN/{id}
  PV-->>Portal: WAITING_FOR_PARTY_ACCEPTANCE (party name and DFSP)
  alt Party DFSP differs from the file
    Portal->>PV: PUT /secured/sendmoney/{id} acceptParty false
    Note over Portal: Record Failed: APP-DFSP-MISMATCH
  else Party matches
    Portal->>PV: PUT /secured/sendmoney/{id} acceptParty true, amount
    PV->>Hub: POST /quotes
    Hub->>Payee: POST /quotes
    Payee-->>Hub: PUT /quotes/{id}
    Hub-->>PV: PUT /quotes/{id}
    PV-->>Portal: WAITING_FOR_QUOTE_ACCEPTANCE
    Portal->>PV: PUT /secured/sendmoney/{id} acceptQuote true
    PV->>Hub: POST /transfers
    Hub->>Payee: POST /transfers
    Payee-->>Hub: PUT /transfers/{id} (COMMITTED)
    Hub-->>PV: PUT /transfers/{id}
    Hub->>Payee: PATCH /transfers/{id} (commit notification)
    PV-->>Portal: COMPLETED (or PENDING)
    opt PENDING or no answer
      Portal->>PV: GET /secured/transferStatus/{id} (signed GET, until COMPLETED or ABORTED)
    end
    Note over Portal: Record Completed, beneficiary SMS logged (G2P-13)
  end
  Note over Portal,PV: Reconciliation and settlement summary confirm each transfer with GET /secured/transferStatus/{id}
```

## UC-2 in pivotal mode: citizen at one DFSP pays the agency at another

```mermaid
sequenceDiagram
  autonumber
  participant Cit as Citizen app (wallet DFSP)
  participant PV as Pivotal Connector API
  participant Hub as IIPS hub
  participant AC as Agency DFSP ThitsaWallet connector
  participant BE as GoPay /pivotal-backend
  Cit->>PV: POST /secured/sendmoney (to alias plus reference e.g. LRACUSLRAC0001, PERSON_TO_GOVERNMENT)
  PV->>Hub: GET /parties/{type}/LRACUSLRAC0001
  Hub->>AC: GET /parties (NATS fspiop.connector.get.parties)
  AC->>BE: POST find_user_quote?mobile=LRACUSLRAC0001
  BE-->>AC: taxpayer name, amount due (or 3204: unknown, wrong payment type, already paid)
  AC-->>Hub: PUT /parties
  Hub-->>PV: PUT /parties
  PV-->>Cit: WAITING_FOR_PARTY_ACCEPTANCE (taxpayer name)
  Cit->>PV: PUT /secured/sendmoney/{id} acceptParty true, amount
  PV->>Hub: POST /quotes
  Hub->>AC: POST /quotes (NATS post.quotes)
  AC->>BE: POST calculate_fee {mobile, amount}
  BE-->>AC: fee 0 and reference reserved (or refused: wrong amount, already paid)
  AC-->>Hub: PUT /quotes/{id}
  Hub-->>PV: PUT /quotes/{id}
  PV-->>Cit: WAITING_FOR_QUOTE_ACCEPTANCE
  Cit->>PV: PUT /secured/sendmoney/{id} acceptQuote true
  PV->>Hub: POST /transfers
  Hub->>AC: POST /transfers (NATS post.transfers)
  AC-->>Hub: PUT /transfers/{id} (fulfil)
  Hub->>AC: PATCH /transfers/{id} COMMITTED (NATS patch.transfers)
  AC->>BE: POST credit_amount {mobile, amount, mojaloopTransferId}
  Note over BE: Reference marked Paid, two receipts issued, split recorded (A, B, C, fees, N)
  PV-->>Cit: COMPLETED, citizen receipt shown
```


## Architecture

```mermaid
flowchart TB
  subgraph Users
    M[Agency maker and checker]
    R[Revenue administrator]
    A[Portal administrator]
    CZ[Citizen, using a phone]
  end
  subgraph App["This application (Node.js + PostgreSQL)"]
    G[G2P portal<br/>upload, validate, approve, execute]
    P[P2G service<br/>references, receipts, split engine]
    RP[Reporting<br/>dashboards, reconciliation, audit]
    CA[Citizen app<br/>payer DFSP simulator UI]
    PB["/sdk-backend<br/>payee DFSP backend"]
  end
  subgraph Hub["IIPS (Pay Na-Na) or the built-in mock hub"]
    GOV[Government payer DFSP<br/>SDK scheme adapter]
    SW[Switch: ALS, quotes, transfers,<br/>bulk, settlement windows]
    PAY[Payee DFSPs<br/>beneficiary wallets]
    CD[Citizen payer DFSP<br/>SDK scheme adapter]
    AG[Agency payee DFSP<br/>SDK scheme adapter]
  end
  M --> G
  R --> P
  A --> G
  CZ --> CA
  G -->|lookup, bulk quote, bulk transfer| GOV --> SW --> PAY
  CA -->|lookup, quote, transfer| CD --> SW --> AG -->|parties, quoterequests, transfers| PB --> P
  RP -.->|transfers, positions, windows| SW
```

## UC-1: G2P bulk disbursement

```mermaid
sequenceDiagram
  autonumber
  participant Portal as G2P portal
  participant SDK as Gov payer DFSP SDK
  participant Hub as IIPS switch
  participant Payee as Payee DFSPs
  Portal->>Hub: GET /participants/{dfsp}/limits, /positions (funds check)
  Note over Portal: Batch held if total > NDC - position
  loop each record (verify accounts)
    Portal->>SDK: GET /parties/MSISDN/{id}
    SDK->>Hub: GET /parties
    Hub->>Payee: GET /parties
    Payee-->>Hub: PUT /parties (or 3204)
    Hub-->>SDK: PUT /parties
    SDK-->>Portal: party + fspId (checked against file)
  end
  Portal->>SDK: POST /bulkTransactions (skipPartyLookup, auto-accept)
  SDK->>Hub: POST /bulkQuotes (one per payee DFSP)
  Hub->>Payee: POST /bulkQuotes
  Payee-->>SDK: PUT /bulkQuotes (via hub)
  SDK->>Hub: POST /bulkTransfers
  Hub->>Payee: POST /bulkTransfers
  Payee-->>SDK: PUT /bulkTransfers (COMMITTED per record, via hub)
  Note over Payee: credit wallet, send SMS
  SDK-->>Portal: PUT /sdk-backend/bulkTransactions/{id} (per-record results)
  Portal->>Hub: settlement windows + committed transfers (reconciliation)
```

## UC-2: P2G collection with revenue split

```mermaid
sequenceDiagram
  autonumber
  participant App as Citizen app (payer DFSP)
  participant Hub as IIPS switch
  participant SDK as Agency payee DFSP SDK
  participant Svc as P2G service (/sdk-backend)
  App->>Hub: GET /parties/BUSINESS/{alias}/{reference}
  Hub->>SDK: GET /parties (ALS routes alias to agency DFSP)
  SDK->>Svc: GET /parties/{type}/{alias}/{reference}
  Svc-->>SDK: taxpayer, amount due, service (or unknown / paid / wrong type)
  SDK-->>App: PUT /parties (via hub)
  App->>Hub: POST /quotes (amount, paymentReference)
  Hub->>SDK: POST /quotes
  SDK->>Svc: POST /quoterequests
  Svc-->>SDK: accept and reserve reference, or reject (amount mismatch)
  SDK-->>App: PUT /quotes (via hub)
  App->>Hub: POST /transfers (reference in note and extensions)
  Hub->>SDK: POST /transfers
  SDK->>Svc: POST /transfers (final check)
  Svc-->>SDK: ok
  SDK-->>Hub: PUT /transfers (fulfil)
  Hub-->>App: PUT /transfers (COMMITTED)
  Hub->>SDK: PATCH /transfers (COMMITTED notification)
  SDK->>Svc: PUT /transfers/{id} (COMPLETED)
  Note over Svc: mark Paid, issue 2 receipts, split with rule in force (A, B, C, fees, N)
```
