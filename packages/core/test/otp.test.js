'use strict';
const test = require('node:test');
const assert = require('node:assert');
const otp = require('../src/auth/otp');

const SECRET = 'otp_secret_for_tests';
const PHONE = '+919876543210';

test('codes are six digits and vary', () => {
  const seen = new Set();
  for (let i = 0; i < 300; i++) {
    const c = otp.generateCode();
    assert.match(c, /^\d{6}$/);
    seen.add(c);
  }
  assert.ok(seen.size > 250, `only ${seen.size} distinct codes in 300 draws`);
});

test('digits are evenly distributed, so no digit is easier to guess', () => {
  const counts = new Array(10).fill(0);
  for (let i = 0; i < 2000; i++) for (const ch of otp.generateCode()) counts[Number(ch)]++;
  const total = counts.reduce((a, b) => a + b, 0);
  for (let d = 0; d < 10; d++) {
    const share = counts[d] / total;
    assert.ok(share > 0.07 && share < 0.13, `digit ${d} share ${share.toFixed(3)}`);
  }
});

test('the plain code is never in the stored row', () => {
  const { code, row } = otp.createChallenge({ phone: PHONE, secret: SECRET });
  assert.ok(!JSON.stringify(row).includes(code), 'stored row must not contain the code');
  assert.match(row.codeHash, /^[0-9a-f]{64}$/);
});

test('the hash is bound to the phone number', () => {
  // A code captured for one number must not verify for another.
  const h1 = otp.hashCode({ code: '123456', phone: '+919876543210', secret: SECRET });
  const h2 = otp.hashCode({ code: '123456', phone: '+919999999999', secret: SECRET });
  assert.notStrictEqual(h1, h2);
});

test('a different secret yields a different hash', () => {
  assert.notStrictEqual(
    otp.hashCode({ code: '123456', phone: PHONE, secret: 'a' }),
    otp.hashCode({ code: '123456', phone: PHONE, secret: 'b' })
  );
});

test('a missing secret fails loudly instead of hashing with undefined', () => {
  assert.throws(() => otp.hashCode({ code: '1', phone: PHONE, secret: '' }),
    (e) => e.code === 'NO_SECRET');
});

test('the right code verifies', () => {
  const { code, row } = otp.createChallenge({ phone: PHONE, secret: SECRET });
  const res = otp.verifyChallenge({ row, code, phone: PHONE, secret: SECRET });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.burnt, true, 'a used code must be burnt');
});

test('a wrong code fails and counts an attempt', () => {
  const { code, row } = otp.createChallenge({ phone: PHONE, secret: SECRET });
  const wrong = code === '000000' ? '111111' : '000000';
  const res = otp.verifyChallenge({ row, code: wrong, phone: PHONE, secret: SECRET });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'WRONG_CODE');
  assert.strictEqual(res.attempts, 1);
});

test('brute force is stopped after five attempts', () => {
  const { code, row } = otp.createChallenge({ phone: PHONE, secret: SECRET });
  const wrong = code === '000000' ? '111111' : '000000';
  let state = { ...row };
  for (let i = 1; i <= 5; i++) {
    const r = otp.verifyChallenge({ row: state, code: wrong, phone: PHONE, secret: SECRET });
    assert.strictEqual(r.ok, false);
    state.attempts = r.attempts;
    if (i === 5) assert.strictEqual(r.burnt, true, 'must burn on the last attempt');
  }
  // Even the correct code is now refused.
  const after = otp.verifyChallenge({ row: state, code, phone: PHONE, secret: SECRET });
  assert.strictEqual(after.ok, false);
  assert.strictEqual(after.reason, 'TOO_MANY_ATTEMPTS');
});

test('an expired code is refused even when correct', () => {
  const now = Date.now();
  const { code, row } = otp.createChallenge({ phone: PHONE, secret: SECRET, now });
  const res = otp.verifyChallenge({
    row, code, phone: PHONE, secret: SECRET, now: now + otp.TTL_MS + 1,
  });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'EXPIRED');
});

test('a code valid one millisecond before expiry still works', () => {
  const now = Date.now();
  const { code, row } = otp.createChallenge({ phone: PHONE, secret: SECRET, now });
  const res = otp.verifyChallenge({ row, code, phone: PHONE, secret: SECRET, now: now + otp.TTL_MS - 1 });
  assert.strictEqual(res.ok, true);
});

test('a consumed code cannot be replayed', () => {
  const { code, row } = otp.createChallenge({ phone: PHONE, secret: SECRET });
  const used = { ...row, consumedAt: new Date() };
  const res = otp.verifyChallenge({ row: used, code, phone: PHONE, secret: SECRET });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, 'ALREADY_USED');
});

test('a code for one phone does not verify for another', () => {
  const { code, row } = otp.createChallenge({ phone: PHONE, secret: SECRET });
  const res = otp.verifyChallenge({ row, code, phone: '+919999999999', secret: SECRET });
  assert.strictEqual(res.ok, false);
});

test('malformed input is rejected without a hash comparison', () => {
  const { row } = otp.createChallenge({ phone: PHONE, secret: SECRET });
  for (const bad of ['', '12345', '1234567', 'abcdef', '12 34 56', null, undefined]) {
    const r = otp.verifyChallenge({ row, code: bad, phone: PHONE, secret: SECRET });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'MALFORMED', `for ${JSON.stringify(bad)}`);
  }
});

test('a missing challenge is handled, not thrown', () => {
  const r = otp.verifyChallenge({ row: null, code: '123456', phone: PHONE, secret: SECRET });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'NO_CHALLENGE');
});

test('comparison of unequal-length values does not throw', () => {
  assert.strictEqual(otp.timingSafeEqualHex('abc', 'abcdef'), false);
  assert.strictEqual(otp.timingSafeEqualHex('', 'a'), false);
  assert.strictEqual(otp.timingSafeEqualHex('same', 'same'), true);
});
