// Mojaloop and application error codes mapped to plain language (CR-03).
// The original code is always stored next to the message for support.
const MESSAGES = {
  '2001': 'The payment network had an internal error. Please try again later.',
  '2003': 'The payment service is temporarily unavailable. Please try again later.',
  '2004': 'The payment timed out and was not completed. No money was taken.',
  '3100': 'The payment details were not accepted by the network.',
  '3200': 'The recipient could not be found.',
  '3204': 'This mobile number or reference is not registered.',
  '3300': 'The payment request expired before it was completed. No money was taken.',
  '3303': 'The payment timed out and was not completed. No money was taken.',
  '4000': 'The paying bank or wallet could not process the payment.',
  '4001': 'The paying account does not have enough funds for this payment.',
  '4200': 'The payment is over the paying account’s limit.',
  '5000': 'The receiving bank or wallet could not process the payment.',
  '5100': 'The receiving bank or wallet declined the payment.',
  '5101': 'The receiving bank or wallet declined the payment.',
  '5104': 'The receiving bank or wallet declined the payment.',
  '5105': 'The receiving bank or wallet declined the payment.',
  'APP-DFSP-MISMATCH': 'The account is held at a different bank or wallet than the one in the file.',
  'APP-REF-UNKNOWN': 'This reference was not found. Check the number on your payment notice.',
  'APP-REF-PAID': 'This reference has already been paid.',
  'APP-REF-TYPE': 'This reference does not belong to the payment type you chose.',
  'APP-REF-CANCELLED': 'This reference was cancelled by the agency. Ask the agency for a new payment notice.',
  'APP-REF-BUSY': 'A payment for this reference is already in progress. Please wait a few minutes.',
  'APP-AMOUNT-MISMATCH': 'The amount does not match the amount due for this reference.',
  'APP-CURRENCY-MISMATCH': 'The currency does not match the currency of this reference.',
  'APP-INSUFFICIENT-BALANCE': 'Your account does not have enough money for this payment.',
  // The switch stopped the transfer and gave no reason code (seen live: Pivotal state ABORTED with no error).
  'APP-HUB-ABORTED': 'The payment network did not accept this payment (for example, a limit was reached).',
};

function plainMessage(code, fallback) {
  if (!code) return fallback || 'The payment could not be completed.';
  const c = String(code);
  if (MESSAGES[c]) return MESSAGES[c];
  if (/^2\d{3}$/.test(c)) return MESSAGES['2001'];
  if (/^3\d{3}$/.test(c)) return MESSAGES['3100'];
  if (/^4\d{3}$/.test(c)) return MESSAGES['4000'];
  if (/^5\d{3}$/.test(c)) return MESSAGES['5000'];
  return fallback || 'The payment could not be completed.';
}

class HttpError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

module.exports = { plainMessage, HttpError, MESSAGES };
