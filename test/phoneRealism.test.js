// Phone realism (PHONE_SOUNDS_ENABLED): sounds, power button, Home and Back. Look and sound only, so these tests need no
// database: the power and navigation rules, the sound rules and the setting. The USSD payment flow keeps its own tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const R = require('../public/phone-realism-core');

const msgs = ids => ids.map(id => ({ id, channel: 'SMS', type: 'BILL_ISSUED' }));

test('power off holds every new message; power on delivers them all, once, and nothing is lost', () => {
  const p = R.Power();
  assert.deepEqual(p.arrive(msgs([10, 9])), [], 'what was there before the page opened is not announced');
  assert.deepEqual(p.arrive(msgs([11, 10, 9])).map(m => m.id), [11]);
  p.off();
  assert.equal(p.state, 'off');
  assert.deepEqual(p.arrive(msgs([12, 11, 10])), [], 'nothing is announced while off');
  assert.deepEqual(p.arrive(msgs([14, 13, 12, 11])), []);
  assert.deepEqual(p.arrive(msgs([14, 13, 12, 11])), [], 'the same message is not held twice');
  assert.deepEqual(p.held().map(m => m.id), [14, 13, 12]);
  assert.deepEqual(p.on().map(m => m.id), [14, 13, 12], 'all held messages are delivered on power on');
  assert.equal(p.state, 'on');
  assert.deepEqual(p.held(), []);
  assert.deepEqual(p.arrive(msgs([14, 13, 12, 11])), [], 'and never announced a second time');
  assert.deepEqual(p.arrive(msgs([15, 14])).map(m => m.id), [15]);
  // A locked screen still announces (sound and badge), like a real phone; unlock goes back to on.
  p.lock(); assert.equal(p.state, 'locked');
  assert.deepEqual(p.arrive(msgs([16, 15])).map(m => m.id), [16]);
  p.unlock(); assert.equal(p.state, 'on');
  // Power off from the lock screen, then on: still nothing lost.
  p.lock(); p.off(); p.arrive(msgs([17, 16])); assert.deepEqual(p.on().map(m => m.id), [17]);
});

test('navigation: Back from every screen leads step by step to the home screen, and Home always ends there', () => {
  for (const app of ['home', 'messages', 'thread', 'email', 'mail', 'dialler', 'wallet', 'profile', 'something-new']) {
    const path = R.homePath(app);
    assert.equal(path[path.length - 1], 'home', app);
    assert.ok(path.length <= 4, `${app}: ${path.join(' > ')}`);
  }
  assert.equal(R.backOf('thread'), 'messages');
  assert.equal(R.backOf('mail'), 'email');
  assert.equal(R.backOf('wallet'), 'home');
  assert.equal(R.backOf('home'), null);
});

test('sounds: standard keypad tones, our own short chimes, and silence whenever any switch says so', () => {
  assert.deepEqual(R.dtmf('1'), [697, 1209]);
  assert.deepEqual(R.dtmf('5'), [770, 1336]);
  assert.deepEqual(R.dtmf('0'), [941, 1336]);
  assert.deepEqual(R.dtmf('#'), [941, 1477]);
  assert.deepEqual(R.dtmf('*'), [941, 1209]);
  assert.equal(R.dtmf('x'), null);
  assert.ok(R.DTMF_SECONDS >= 0.1 && R.DTMF_SECONDS <= 0.15, 'about 120 ms');
  assert.ok(R.VOLUME > 0 && R.VOLUME <= 0.2, 'moderate volume');
  for (const k of ['sms', 'email', 'beep', 'click']) {
    const end = Math.max(...R.SOUNDS[k].map(n => n.at + n.len));
    assert.ok(end < 0.5, `${k} is short`);
  }
  assert.notDeepEqual(R.SOUNDS.sms, R.SOUNDS.email, 'SMS and email sound different');
  assert.equal(R.SOUNDS.beep.length, 2, 'basic phone: beep-beep');
  const on = { enabled: true, toggle: true, unlocked: true, power: 'on' };
  assert.equal(R.canPlay(on), true);
  assert.equal(R.canPlay({ ...on, enabled: false }), false, 'setting off: silent');
  assert.equal(R.canPlay({ ...on, toggle: false }), false, 'speaker toggle off: silent');
  assert.equal(R.canPlay({ ...on, unlocked: false }), false, 'before the first tap: silent');
  assert.equal(R.canPlay({ ...on, power: 'off' }), false, 'phone off: silent');
  assert.equal(R.canPlay({ ...on, power: 'locked' }), true, 'locked screen still rings');
  assert.equal(R.HOLD_MS, 1500);
  assert.equal(R.bootSteps('Orange Liberia')[1].text, 'Orange Liberia');
  assert.equal(R.bootSteps('')[1].text, 'GoPay Demo');
});

test('setting: PHONE_SOUNDS_ENABLED is on by default and false switches it off', async () => {
  const request = require('supertest');
  const express = require('express');
  const routes = require('../src/phone/routes');
  const app = express(); app.use('/api/phone', routes.api);
  const was = process.env.PHONE_SOUNDS_ENABLED;
  try {
    delete process.env.PHONE_SOUNDS_ENABLED;
    assert.deepEqual((await request(app).get('/api/phone/realism')).body, { sounds: true });
    process.env.PHONE_SOUNDS_ENABLED = 'false';
    assert.deepEqual((await request(app).get('/api/phone/realism')).body, { sounds: false });
    process.env.PHONE_SOUNDS_ENABLED = 'true';
    assert.deepEqual((await request(app).get('/api/phone/realism')).body, { sounds: true });
  } finally { if (was === undefined) delete process.env.PHONE_SOUNDS_ENABLED; else process.env.PHONE_SOUNDS_ENABLED = was; }
});

test('no audio files and no payment code in the realism scripts; the USSD flow files do not load them', () => {
  const pub = path.join(__dirname, '..', 'public');
  const js = fs.readFileSync(path.join(pub, 'phone-realism.js'), 'utf8') + fs.readFileSync(path.join(pub, 'phone-realism-core.js'), 'utf8');
  assert.doesNotMatch(js, /\.(mp3|wav|ogg|m4a)\b/i, 'sounds are generated, not downloaded');
  assert.doesNotMatch(js, /\/api\/(citizen|ussd)\b/, 'no payment or USSD endpoint is called');
  assert.match(js, /\/api\/phone\/realism/);
  for (const f of ['ussd-core.js', 'ussd.js', 'citizen.js']) assert.doesNotMatch(fs.readFileSync(path.join(pub, f), 'utf8'), /PhoneRealism/, f);
});
