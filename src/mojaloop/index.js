// Picks the Mojaloop connector. Both expose the same interface:
//   lookupParty, getLiquidity, disburse, transfer, settlementWindows, hubTransfers, settlementReport
// The mock additionally exposes closeWindow, settleWindow, seedMismatch.
const config = require('../config');

const connectors = { mock: './mockHub', sdk: './sdkClient', pivotal: './pivotalClient' };
if (!connectors[config.mojaloopMode]) throw new Error(`Unknown MOJALOOP_MODE "${config.mojaloopMode}" (use mock, sdk or pivotal)`);

module.exports = require(connectors[config.mojaloopMode]);
