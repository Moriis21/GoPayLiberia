// In-memory signals for live updates (MOBILE_DEVICE_MODE). Only says "something happened": the pages then read the
// usual endpoints, which apply their own rules. A signal never throws and never holds up the code that sent it.
const { EventEmitter } = require('events');

const bus = new EventEmitter();
bus.setMaxListeners(0);

function signal(type, data) {
  try { setImmediate(() => { try { bus.emit(type, data); } catch { /* a listener failed: ignored */ } }); } catch { /* ignored */ }
}

module.exports = { bus, signal };
