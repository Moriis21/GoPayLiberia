// Every [pivotal] line goes to the server window and is appended to logs/pivotal.log (or PIVOTAL_LOG_FILE),
// so Pivotal's answers can be read after the window is closed. logs/ is git-ignored.
// Lines are cleaned before they are shown or written: no keys, tokens, signatures or passwords.
const fs = require('node:fs');
const path = require('node:path');

const SECRET_KEYS = 'authorization|signature|jws|token|password|secret|apikey|api_key|privatekey|private_key|cookie';

function redact(text) {
  return String(text)
    // PEM blocks (private or public keys)
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, '[key removed]')
    // "authorization": "...", "signature":"..." and similar JSON fields
    .replace(new RegExp(`("(?:${SECRET_KEYS})[^"]*"\\s*:\\s*)"[^"]*"`, 'gi'), '$1"[removed]"')
    // authorization=..., token: ... outside JSON
    .replace(new RegExp(`\\b((?:${SECRET_KEYS})\\w*\\s*[=:]\\s*)(?!")[^\\s,;&}]+`, 'gi'), '$1[removed]')
    // Bearer tokens and bare JWTs (three base64url parts)
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [removed]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[jwt removed]')
    // the private token in our backend path: /pivotal-backend/<fsp>/<token>/
    .replace(/(\/pivotal-backend\/[^/\s]+\/)[^/\s]+(?=\/)/g, '$1[token removed]');
}

function logFile() {
  const f = process.env.PIVOTAL_LOG_FILE;
  if (f === 'off') return null;
  return f || path.join(__dirname, '..', '..', 'logs', 'pivotal.log');
}

function pivotalLog(message) {
  const line = redact(`[pivotal] ${message}`);
  console.warn(line);
  const file = logFile();
  if (!file) return line;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch (e) {
    console.warn(`[pivotal] could not write ${file}: ${e.message}`);
  }
  return line;
}

module.exports = { pivotalLog, redact };
