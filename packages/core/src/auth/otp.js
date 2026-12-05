'use strict';
// Phone OTP. Indian SMB users expect this instead of a password.
//
// Design decisions that matter:
//  - The code is never stored. Only an HMAC of it, keyed by a server secret,
//    so a database leak does not hand an attacker working login codes.
//  - Comparison is timing-safe.
//  - Attempts are capped, because a 6-digit code is only 10^6 and an
//    uncapped endpoint is brute-forceable in minutes.
//  - A code is single-use: consumed on success AND burnt when attempts run out.

const crypto = require('node:crypto');

const CODE_LENGTH = 6;
const TTL_MS = 5 * 60 * 1000;      // 5 minutes
const MAX_ATTEMPTS = 5;

class OtpError extends Error {
  constructor(message, code) { super(message); this.name = 'OtpError'; this.code = code; }
}

/** Cryptographically random numeric code. Math.random() is not acceptable here. */
function generateCode(length = CODE_LENGTH) {
  let out = '';
  while (out.length < length) {
    // Rejection sampling keeps every digit equally likely.
    const byte = crypto.randomBytes(1)[0];
    if (byte < 250) out += String(byte % 10);
  }
  return out;
}

/** HMAC the code with the server secret, bound to the phone number. */
function hashCode({ code, phone, secret }) {
  if (!secret) throw new OtpError('OTP_SECRET is not configured', 'NO_SECRET');
  return crypto.createHmac('sha256', secret).update(`${phone}:${code}`).digest('hex');
}

function timingSafeEqualHex(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/** Build a challenge row. The plain code is returned once, to be sent by SMS. */
function createChallenge({ phone, secret, now = Date.now(), ttlMs = TTL_MS }) {
  const code = generateCode();
  return {
    code,
    row: {
      phone,
      codeHash: hashCode({ code, phone, secret }),
      expiresAt: new Date(now + ttlMs),
      attempts: 0,
      consumedAt: null,
    },
  };
}

/**
 * Verify a submitted code against a stored challenge row.
 * Returns { ok, reason, attempts, burnt }. `burnt` means the row must be
 * marked consumed even on failure, so the code cannot be tried again.
 */
function verifyChallenge({ row, code, phone, secret, now = Date.now(), maxAttempts = MAX_ATTEMPTS }) {
  if (!row) return { ok: false, reason: 'NO_CHALLENGE', attempts: 0, burnt: false };
  if (row.consumedAt) return { ok: false, reason: 'ALREADY_USED', attempts: row.attempts, burnt: false };
  if (new Date(row.expiresAt).getTime() <= now) {
    return { ok: false, reason: 'EXPIRED', attempts: row.attempts, burnt: true };
  }
  if (row.attempts >= maxAttempts) {
    return { ok: false, reason: 'TOO_MANY_ATTEMPTS', attempts: row.attempts, burnt: true };
  }

  const submitted = String(code || '').trim();
  // Check shape before hashing so obvious junk does not count as a real guess.
  if (!/^\d{6}$/.test(submitted)) {
    return { ok: false, reason: 'MALFORMED', attempts: row.attempts + 1, burnt: false };
  }

  const expected = hashCode({ code: submitted, phone, secret });
  if (!timingSafeEqualHex(expected, row.codeHash)) {
    const attempts = row.attempts + 1;
    return {
      ok: false,
      reason: 'WRONG_CODE',
      attempts,
      burnt: attempts >= maxAttempts,
    };
  }
  return { ok: true, reason: null, attempts: row.attempts, burnt: true };
}

module.exports = {
  CODE_LENGTH, TTL_MS, MAX_ATTEMPTS, OtpError,
  generateCode, hashCode, createChallenge, verifyChallenge, timingSafeEqualHex,
};
