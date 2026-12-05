const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');
const config = require('../config');

// Keep NUMERIC as strings so money never passes through floating point.
types.setTypeParser(1700, v => v);
// BIGINT counts as numbers
types.setTypeParser(20, v => Number(v));

const pool = new Pool({ connectionString: config.databaseUrl, max: 20 });

async function query(text, params) {
  return pool.query(text, params);
}

async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);
}

module.exports = { pool, query, tx, migrate };
