// Basic phone realism (extra, BASIC_PHONE_REALISM_ENABLED): the keypad rules shared by /ussd.html and the basic phone in
// /phone.html, and the network status bar settings.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const K = require('../public/keypad-core');

// A clock the test moves by hand, so multi-tap timing is exact.
function entry(kind) {
  let t = 1000;
  const e = K.Entry({ now: () => t });
  e.setKind(kind);
  const wait = (ms = K.TAP_MS) => { t += ms; };
  const keys = (s, gap = 100) => { for (const k of s) { e.press(k); t += gap; } };
  return { e, wait, keys, tick: ms => { t += ms; } };
}

test('delete: one character per press, and clear all', () => {
  const { e, keys } = entry('dial');
  keys('*227*48');
  e.del();
  assert.equal(e.text, '*227*4');
  e.del(); e.del();
  assert.equal(e.text, '*227');
  e.clear();
  assert.equal(e.text, '');
  e.del();   // nothing left: still empty
  assert.equal(e.text, '');
});

test('multi-tap: the same key within 0.8 s cycles the letter, a pause confirms it', () => {
  const { e, wait, keys } = entry('text');
  assert.equal(e.mode, 'ABC', 'the reference field starts in capitals');
  keys('555', 200);                 // J K L -> L
  assert.equal(e.text, 'L');
  assert.equal(e.view().pendingAt, -1 + 1, 'L is still being chosen (underlined)');
  wait();
  assert.equal(e.view().pendingAt, -1, 'the pause confirms it');
  keys('777', 200); wait();         // P Q R -> R
  keys('2'); wait();                // A
  assert.equal(e.text, 'LRA');
  // Two different keys in a row do not cycle each other.
  keys('23'); wait();
  assert.equal(e.text, 'LRAAD');
  // After a pause the same key starts a new letter.
  keys('2'); wait(); keys('2'); wait();
  assert.equal(e.text, 'LRAADAA');
  // Delete removes the letter being chosen.
  keys('99'); e.del();
  assert.equal(e.text, 'LRAADAA');
  // 7 and 9 have four letters, and cycle back to the first.
  keys('77777'); wait();
  assert.equal(e.text, 'LRAADAAP');
});

test('# cycles 123 -> abc -> Abc -> ABC -> 123; 0 is a space and 1 gives . , - in letter modes', () => {
  const { e, wait, keys } = entry('text');
  const seen = [e.mode];
  for (let i = 0; i < 4; i++) { e.press('#'); seen.push(e.mode); }
  assert.deepEqual(seen, ['ABC', '123', 'abc', 'Abc', 'ABC']);
  e.press('#');                      // 123
  keys('83'); assert.equal(e.text, '83', '123 mode types digits');
  keys('0'); assert.equal(e.text, '830', '0 is 0 in 123 mode');
  e.press('#');                      // abc
  keys('44'); wait(); keys('0'); wait();
  assert.equal(e.text, '830h ');
  e.press('#');                      // Abc: capital at the start of a word
  keys('2'); wait(); keys('2'); wait();
  assert.equal(e.text, '830h Aa');
  e.press('#');                      // ABC
  keys('1'); wait(); keys('11'); wait(); keys('111'); wait();
  assert.equal(e.text, '830h Aa.,-');
  assert.equal(e.view().mode, 'ABC');
});

test('* opens the symbols list; choosing 1 inserts a dash; a whole reference like LRA-D-83DB2E can be typed', () => {
  const { e, wait, keys } = entry('text');
  e.press('*');
  assert.ok(e.symbolsOpen);
  assert.deepEqual(e.view().symbols.list, ['-', '/', '.', '@', '_', '+', ',', ':', '?']);
  e.press('1');
  assert.equal(e.text, '-'); assert.ok(!e.symbolsOpen);
  // Arrow keys move the highlight and Send picks it; Back closes the list without typing.
  e.press('*'); e.moveSymbol(1); e.moveSymbol(1); e.pickSymbol();
  assert.equal(e.text, '-.');
  e.press('*'); e.del();
  assert.equal(e.text, '-.'); assert.ok(!e.symbolsOpen);
  // LRA-D-83DB2E
  const r = entry('text');
  const L = s => { r.keys(s, 150); r.wait(); };
  L('555'); L('777'); L('2'); r.e.press('*'); r.e.press('1'); L('3'); r.e.press('*'); r.e.press('1');
  r.e.press('#');               // 123
  L('83');
  r.e.press('#'); r.e.press('#'); r.e.press('#');   // abc, Abc, ABC
  L('3'); L('22'); r.e.press('#'); L('2'); r.e.press('#'); r.e.press('#'); r.e.press('#'); L('33');
  assert.equal(r.e.text, 'LRA-D-83DB2E');
});

test('dialling and PIN: * and # type normally while dialling; the PIN and menu answers take digits only', () => {
  const d = entry('dial');
  d.keys('*227*482913#');
  assert.equal(d.e.text, '*227*482913#');
  assert.equal(d.e.view().mode, null, 'no text mode while dialling');
  const p = entry('number');
  p.keys('1#2*3');
  assert.equal(p.e.text, '123');
  // Which kind each USSD screen asks for.
  assert.equal(K.kindFor(null), 'dial');
  assert.equal(K.kindFor({ step: 'ref' }, { mask: false }), 'text');
  assert.equal(K.kindFor({ step: 'pin' }, { mask: true }), 'number');
  assert.equal(K.kindFor({ step: 'main' }, {}), 'number');
  assert.equal(K.kindFor({ step: 'confirm' }, {}), 'number');
});

test('status bar: each demo SIM has its operator; 3 or 4 bars', () => {
  const net = { networks: { 89898989: 'Lonestar Cell MTN', 181818118: 'Orange Liberia', 28282828: 'Lonestar Cell MTN' }, fallback: 'GoPay Demo' };
  assert.equal(K.operatorFor(net, '89898989'), 'Lonestar Cell MTN');
  assert.equal(K.operatorFor(net, '181818118'), 'Orange Liberia');
  assert.equal(K.operatorFor(net, '28282828'), 'Lonestar Cell MTN');
  assert.equal(K.operatorFor(net, '231555000001'), 'GoPay Demo');
  assert.equal(K.bars(() => 0.1), 3); assert.equal(K.bars(() => 0.9), 4);
});

const DB = process.env.TEST_DATABASE_URL;
test('the networks setting: defaults, PHONE_NETWORKS, 2G/3G for the basic phone and 4G for the smartphone, off switch', { skip: !DB && 'set TEST_DATABASE_URL' }, async () => {
  Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'keypad-secret', MOJALOOP_MODE: 'mock' });
  for (const k of ['PHONE_NETWORKS', 'PHONE_BASIC_NETWORK_TYPE', 'BASIC_PHONE_REALISM_ENABLED']) delete process.env[k];
  const request = require('supertest');
  const app = require('../src/app').buildApp();
  const get = async () => (await request(app).get('/api/ussd/networks').expect(200)).body;
  assert.deepEqual(await get(), { enabled: true, fallback: 'GoPay Demo', basic: '3G', smart: '4G',
    networks: { 89898989: 'Lonestar Cell MTN', 181818118: 'Orange Liberia', 28282828: 'Lonestar Cell MTN' } });
  process.env.PHONE_NETWORKS = '89898989=Orange Liberia, 28282828 = <b>Test Net</b>';
  process.env.PHONE_BASIC_NETWORK_TYPE = '2g';
  const b = await get();
  assert.deepEqual(b.networks, { 89898989: 'Orange Liberia', 28282828: 'bTest Netb' }, 'plain text only');
  assert.equal(b.basic, '2G');
  process.env.PHONE_BASIC_NETWORK_TYPE = '5G';
  assert.equal((await get()).basic, '3G', 'no 5G');
  process.env.BASIC_PHONE_REALISM_ENABLED = 'false';
  assert.deepEqual(await get(), { enabled: false });
  for (const k of ['PHONE_NETWORKS', 'PHONE_BASIC_NETWORK_TYPE', 'BASIC_PHONE_REALISM_ENABLED']) delete process.env[k];
  await require('../src/db').pool.end();
});
