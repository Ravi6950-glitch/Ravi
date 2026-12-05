'use strict';
// Razorpay webhook verification.
//
// A payment webhook credits a wallet, so an unverified request is a free top-up
// for anyone who finds the URL. Every webhook goes through verifySignature
// before it reaches the ledger, and comparison is timing-safe.

const crypto = require('node:crypto');

/**
 * Razorpay signs the raw request body with the webhook secret (HMAC SHA256)
 * and sends it in x-razorpay-signature. Verify against the RAW bytes:
 * re-serialising the parsed JSON changes key order and breaks the digest.
 */
function verifySignature({ rawBody, signature, secret }) {
  if (!rawBody || !signature || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  if (a.length !== b.length) return false;         // timingSafeEqual throws on length mismatch
  return crypto.timingSafeEqual(a, b);
}

/**
 * Pull the fields the ledger needs out of a payment event.
 * Returns null for events that are not a captured payment.
 */
function parsePaymentEvent(body) {
  if (!body || body.event !== 'payment.captured') return null;
  const p = body.payload && body.payload.payment && body.payload.payment.entity;
  if (!p || !p.id) return null;
  const amount = Number(p.amount);
  if (!Number.isInteger(amount) || amount <= 0) return null;
  return {
    paymentId: p.id,
    amountPaise: amount,                            // Razorpay amounts are already paise
    workspaceId: (p.notes && p.notes.workspace_id) || null,
    method: p.method || null,
  };
}

module.exports = { verifySignature, parsePaymentEvent };
