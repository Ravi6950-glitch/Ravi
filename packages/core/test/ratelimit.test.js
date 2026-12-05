'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { checkWindow, checkAll, DEMO_LIMITS, OTP_LIMITS } = require('../src/ratelimit');

const MIN = 60 * 1000;

test('an empty history is allowed', () => {
  const r = checkWindow({ timestamps: [], limit: 3, windowMs: 60 * MIN });
  assert.strictEqual(r.allowed, true);
  assert.strictEqual(r.remaining, 2);
});

test('the limit blocks exactly at the threshold', () => {
  const now = Date.now();
  const ts = [now - 1000, now - 2000];
  assert.strictEqual(checkWindow({ timestamps: ts, limit: 3, windowMs: 60 * MIN, now }).allowed, true);
  assert.strictEqual(checkWindow({ timestamps: [...ts, now - 3000], limit: 3, windowMs: 60 * MIN, now }).allowed, false);
});

test('events outside the window do not count', () => {
  const now = Date.now();
  const old = [now - 90 * MIN, now - 80 * MIN, now - 70 * MIN];
  const r = checkWindow({ timestamps: old, limit: 3, windowMs: 60 * MIN, now });
  assert.strictEqual(r.allowed, true);
  assert.strictEqual(r.used, 0);
});

test('retryAfter points at when the oldest event leaves the window', () => {
  const now = Date.now();
  const ts = [now - 50 * MIN, now - 10 * MIN, now - 5 * MIN];
  const r = checkWindow({ timestamps: ts, limit: 3, windowMs: 60 * MIN, now });
  assert.strictEqual(r.allowed, false);
  assert.strictEqual(r.retryAfterMs, 10 * MIN);
});

test('a zero limit blocks everything', () => {
  const r = checkWindow({ timestamps: [], limit: 0, windowMs: MIN });
  assert.strictEqual(r.allowed, false);
});

test('bad configuration throws rather than silently allowing', () => {
  assert.throws(() => checkWindow({ limit: -1, windowMs: MIN }));
  assert.throws(() => checkWindow({ limit: 1, windowMs: 0 }));
  assert.throws(() => checkWindow({ limit: 1, windowMs: -5 }));
});

test('unsorted timestamps are handled', () => {
  const now = Date.now();
  const r = checkWindow({ timestamps: [now - 5 * MIN, now - 50 * MIN, now - 20 * MIN], limit: 3, windowMs: 60 * MIN, now });
  assert.strictEqual(r.allowed, false);
  assert.strictEqual(r.retryAfterMs, 10 * MIN);
});

test('checkAll reports which rule blocked', () => {
  const now = Date.now();
  const r = checkAll([
    { name: 'perPhone', timestamps: [], limit: 2, windowMs: 60 * MIN },
    { name: 'perIp', timestamps: [now - MIN, now - 2 * MIN, now - 3 * MIN], limit: 3, windowMs: 60 * MIN },
  ], now);
  assert.strictEqual(r.allowed, false);
  assert.strictEqual(r.rule, 'perIp');
});

test('checkAll passes when every rule passes', () => {
  const r = checkAll([
    { name: 'a', timestamps: [], limit: 2, windowMs: MIN },
    { name: 'b', timestamps: [], limit: 5, windowMs: MIN },
  ]);
  assert.strictEqual(r.allowed, true);
  assert.strictEqual(r.rule, null);
});

test('demo limits are tight enough to stop a robocall gun', () => {
  // The demo places a real outbound call, so these caps are a money and abuse
  // control, not a nicety.
  assert.ok(DEMO_LIMITS.perPhonePerDay.limit <= 3, 'a stranger must not be callable repeatedly');
  assert.ok(DEMO_LIMITS.perIpPerHour.limit <= 5);
  assert.ok(DEMO_LIMITS.globalPerDay.limit <= 1000, 'a daily ceiling caps the worst-case spend');
  assert.ok(DEMO_LIMITS.globalPerHour.limit < DEMO_LIMITS.globalPerDay.limit);
});

test('worst-case daily demo spend stays bounded', () => {
  // 300 calls * 2 min * Rs 5.00 = Rs 3,000/day maximum exposure.
  const worstCasePaise = DEMO_LIMITS.globalPerDay.limit * 2 * 500;
  assert.ok(worstCasePaise <= 500000, `worst case Rs ${worstCasePaise / 100} is too high`);
});

test('otp limits allow a genuine retry but stop sms pumping', () => {
  assert.ok(OTP_LIMITS.perPhonePerHour.limit >= 3, 'a real user may need a resend');
  assert.ok(OTP_LIMITS.perPhonePerHour.limit <= 6, 'but not unlimited');
  assert.ok(OTP_LIMITS.perPhonePerDay.limit >= OTP_LIMITS.perPhonePerHour.limit);
});
