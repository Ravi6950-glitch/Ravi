'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { verifySignature, parsePaymentEvent } = require('../src/razorpay');

const SECRET = 'whsec_test_123';
const sign = (body, secret = SECRET) =>
  crypto.createHmac('sha256', secret).update(body).digest('hex');

test('a correctly signed body verifies', () => {
  const raw = JSON.stringify({ event: 'payment.captured' });
  assert.strictEqual(verifySignature({ rawBody: raw, signature: sign(raw), secret: SECRET }), true);
});

test('a tampered body is rejected', () => {
  const raw = JSON.stringify({ event: 'payment.captured', amount: 100 });
  const sig = sign(raw);
  const tampered = JSON.stringify({ event: 'payment.captured', amount: 100000 });
  assert.strictEqual(verifySignature({ rawBody: tampered, signature: sig, secret: SECRET }), false);
});

test('the wrong secret is rejected', () => {
  const raw = '{"event":"payment.captured"}';
  assert.strictEqual(verifySignature({ rawBody: raw, signature: sign(raw, 'other'), secret: SECRET }), false);
});

test('missing pieces are rejected rather than thrown', () => {
  const raw = '{}';
  assert.strictEqual(verifySignature({ rawBody: raw, signature: null, secret: SECRET }), false);
  assert.strictEqual(verifySignature({ rawBody: null, signature: sign(raw), secret: SECRET }), false);
  assert.strictEqual(verifySignature({ rawBody: raw, signature: sign(raw), secret: '' }), false);
});

test('a short or malformed signature does not throw', () => {
  const raw = '{"a":1}';
  assert.strictEqual(verifySignature({ rawBody: raw, signature: 'abc', secret: SECRET }), false);
  assert.strictEqual(verifySignature({ rawBody: raw, signature: 'z'.repeat(64), secret: SECRET }), false);
});

test('re-serialised JSON fails, proving raw bytes are required', () => {
  // The classic bug: verifying JSON.stringify(parsedBody) instead of the raw body.
  const raw = '{"b":2,"a":1}';
  const reserialised = JSON.stringify(JSON.parse(raw)); // -> {"b":2,"a":1} order may change
  const sig = sign(raw);
  if (reserialised !== raw) {
    assert.strictEqual(verifySignature({ rawBody: reserialised, signature: sig, secret: SECRET }), false);
  }
  assert.strictEqual(verifySignature({ rawBody: raw, signature: sig, secret: SECRET }), true);
});

test('a captured payment parses into ledger fields', () => {
  const evt = {
    event: 'payment.captured',
    payload: { payment: { entity: {
      id: 'pay_abc123', amount: 50000, method: 'upi',
      notes: { workspace_id: '11111111-1111-1111-1111-111111111111' },
    } } },
  };
  const out = parsePaymentEvent(evt);
  assert.strictEqual(out.paymentId, 'pay_abc123');
  assert.strictEqual(out.amountPaise, 50000);
  assert.strictEqual(out.workspaceId, '11111111-1111-1111-1111-111111111111');
});

test('non-payment events are ignored', () => {
  assert.strictEqual(parsePaymentEvent({ event: 'payment.failed' }), null);
  assert.strictEqual(parsePaymentEvent({ event: 'order.paid' }), null);
  assert.strictEqual(parsePaymentEvent(null), null);
  assert.strictEqual(parsePaymentEvent({}), null);
});

test('a zero or negative amount is refused', () => {
  const mk = (amount) => ({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'p', amount } } },
  });
  assert.strictEqual(parsePaymentEvent(mk(0)), null);
  assert.strictEqual(parsePaymentEvent(mk(-500)), null);
  assert.strictEqual(parsePaymentEvent(mk(1.5)), null);
});

test('a payment with no workspace note yields null workspace, not a crash', () => {
  const out = parsePaymentEvent({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'p1', amount: 1000 } } },
  });
  assert.strictEqual(out.workspaceId, null);
});
