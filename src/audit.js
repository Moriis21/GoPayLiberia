const db = require('./db');

// Append-only audit trail (G2P-17). The table rejects UPDATE and DELETE.
async function audit(actor, action, entity, entityId, details, client) {
  const q = client || db;
  await q.query(
    'INSERT INTO audit_log (actor, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5)',
    [actor, action, entity, String(entityId), details ? JSON.stringify(details) : null]
  );
  require('./live/bus').signal('audit', { action, entity });   // live updates (MOBILE_DEVICE_MODE): only a signal, never waits
}

module.exports = { audit };
