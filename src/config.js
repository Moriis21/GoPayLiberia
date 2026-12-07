// All settings come from the environment (CR-04: no secrets in source).
function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name} (see .env.example)`);
  return v;
}

const config = {
  port: Number(process.env.PORT || 3000),
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: required('JWT_SECRET'),
  publicBaseUrl: process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`,

  // 'mock' = in-process simulated hub and DFSPs; 'sdk' = real Mojaloop via SDK scheme adapters;
  // 'pivotal' = the hackathon environment through the Pivotal connector (src/mojaloop/pivotalClient.js)
  mojaloopMode: process.env.MOJALOOP_MODE || 'mock',
  // G2P execution in sdk mode: 'bulk' (SDK /bulkTransactions) or 'single' (SDK /transfers per record)
  g2pExecutionMode: process.env.G2P_EXECUTION_MODE || 'bulk',
  g2pConcurrency: Number(process.env.G2P_CONCURRENCY || 8),

  sdk: {
    // Outbound API of the government's payer DFSP SDK scheme adapter (G2P)
    govOutboundUrl: process.env.SDK_GOV_OUTBOUND_URL,
    // Outbound API of the citizen's payer DFSP SDK scheme adapter (P2G demo payer)
    citizenOutboundUrl: process.env.SDK_CITIZEN_OUTBOUND_URL,
    // Hub admin APIs (central ledger, central settlement) for liquidity and settlement data
    centralLedgerAdminUrl: process.env.HUB_CENTRAL_LEDGER_ADMIN_URL,
    centralSettlementUrl: process.env.HUB_CENTRAL_SETTLEMENT_URL,
    // Reporting API that lists transfers in a window (hub operator reporting)
    reportingUrl: process.env.HUB_REPORTING_URL,
    hubAuthToken: process.env.HUB_AUTH_TOKEN,
    timeoutMs: Number(process.env.SDK_TIMEOUT_MS || 60000),
  },

  pivotal: {
    // Base URL of the Pivotal Connector API (POST /secured/sendmoney and friends)
    url: (process.env.PIVOTAL_URL || '').replace(/\/+$/, ''),
    // Private signing keys (PKCS#8 PEM), one per DFSP this app acts for.
    //   PIVOTAL_SIGNING_KEYS = "gov-payer-dfsp=/keys/gov.pem;citizen-dfsp=/keys/citizen.pem"
    // or a folder holding <dfsp>-privatekey.pem files (PIVOTAL_KEY_DIR). Keys are never committed.
    signingKeys: Object.fromEntries((process.env.PIVOTAL_SIGNING_KEYS || '').split(';').map(x => x.trim()).filter(Boolean)
      .map(x => [x.slice(0, x.indexOf('=')).trim(), x.slice(x.indexOf('=') + 1).trim()])),
    keyDir: process.env.PIVOTAL_KEY_DIR,
    timeoutMs: Number(process.env.PIVOTAL_TIMEOUT_MS || 60000),
    pollAttempts: Number(process.env.PIVOTAL_POLL_ATTEMPTS || 15),
    pollIntervalMs: Number(process.env.PIVOTAL_POLL_INTERVAL_MS || 2000),
    // Identifier type the citizen's DFSP uses for a P2G payment reference
    referenceIdType: process.env.PIVOTAL_REFERENCE_ID_TYPE || 'ACCOUNT_ID',
    // Payer used for the switch lookup that shows the taxpayer name before paying
    lookupMsisdn: process.env.PIVOTAL_LOOKUP_MSISDN || (process.env.CITIZEN_DEMO_MSISDNS || '').split(',')[0].trim(),
    // RECEIVE: the payee gets exactly the amount (any switch or DFSP fee is added on the payer side).
    // This keeps a beneficiary's pay and a fee's amount due exact. The organisers' reference collection uses RECEIVE.
    amountType: (process.env.PIVOTAL_AMOUNT_TYPE || 'RECEIVE').toUpperCase(),
    // Party type sent with payer and payee (CONSUMER, AGENT, BUSINESS or DEVICE); optional in the API
    partyType: process.env.PIVOTAL_PARTY_TYPE || 'CONSUMER',
    // directed: send the payee DFSP from the payment file; undirected: let the hub's oracle find it
    g2pLookup: (process.env.PIVOTAL_G2P_LOOKUP || 'directed').toLowerCase(),
    g2pSubScenario: process.env.PIVOTAL_G2P_SUBSCENARIO || 'GOVERNMENT_TO_PERSON',
    p2gSubScenario: process.env.PIVOTAL_P2G_SUBSCENARIO || 'PERSON_TO_GOVERNMENT',
    distributionSubScenario: process.env.PIVOTAL_DISTRIBUTION_SUBSCENARIO || 'BUSINESS_TO_BUSINESS',
    g2pTransactionType: process.env.PIVOTAL_G2P_TRANSACTION_TYPE || 'TRANSFER',
    p2gTransactionType: process.env.PIVOTAL_P2G_TRANSACTION_TYPE || 'PAYMENT',
    // P2G_SINGLE_TRANSFER=false (default): the flow proven on the live hub (a lookup transfer declined on purpose,
    // then a second transfer to pay). true: "Find my bill" starts the citizen's transfer and holds it at party
    // confirmation; "Confirm and pay" accepts that same transfer, so one payment is one Pivotal transfer.
    singleTransfer: String(process.env.P2G_SINGLE_TRANSFER ?? 'false').trim().toLowerCase() === 'true',
    // Seconds a held transfer waits for "Confirm and pay" before the app declines it
    holdSeconds: Number(process.env.P2G_HOLD_SECONDS || 180),
    // Funds the government may disburse per currency (G2P-09) when the hub admin API is not reachable
    funds: Object.fromEntries(Object.entries(process.env).filter(([k]) => /^PIVOTAL_FUNDS_[A-Z]{3}$/.test(k))
      .map(([k, v]) => [k.slice(-3), v])),
    // Optional: when the PIVOTAL_FUNDS figures were read from the Operation Portal (ISO time). Only GoPay payments
    // sent after this time are taken off them. Without it, every GoPay payment is taken off.
    fundsAt: process.env.PIVOTAL_FUNDS_AT || '',
    // Optional comma separated list of addresses allowed to call /pivotal-backend
    // Optional secret path segment the connector must use (recommended behind a public tunnel or proxy)
    backendToken: process.env.PIVOTAL_BACKEND_TOKEN || '',
    backendAllowIps: (process.env.PIVOTAL_BACKEND_ALLOW_IPS || '').split(',').map(x => x.trim()).filter(Boolean),
  },

  // Identifier the payer side uses for the government funding account
  govPayerIdType: process.env.GOV_PAYER_ID_TYPE || 'BUSINESS',
};

module.exports = config;
