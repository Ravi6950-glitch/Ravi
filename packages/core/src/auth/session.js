'use strict';
// Sessions. A bearer token in a cookie, stored only as a hash.
//
// The token is high-entropy random rather than a signed JWT so that a session
// can actually be revoked: deleting the row ends it immediately.

const crypto = require('node:crypto');

const TOKEN_BYTES = 32;                       // 256 bits
const TTL_MS = 30 * 24 * 60 * 60 * 1000;      // 30 days
const COOKIE_NAME = 'sid';

function generateToken() {
  return crypto.randomBytes(TOKEN_BYTES).toString('base64url');
}

/** Plain SHA-256: the token already has full entropy, so no salt or KDF is needed. */
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function createSession({ userId, workspaceId, now = Date.now(), ttlMs = TTL_MS }) {
  const token = generateToken();
  return {
    token,
    row: { userId, workspaceId, tokenHash: hashToken(token), expiresAt: new Date(now + ttlMs) },
  };
}

function isSessionValid(row, now = Date.now()) {
  if (!row) return false;
  if (row.revokedAt) return false;
  return new Date(row.expiresAt).getTime() > now;
}

/**
 * Cookie attributes. HttpOnly keeps it away from scripts, SameSite=Lax blocks
 * cross-site form posts (which is also our CSRF defence), Secure outside dev.
 */
function buildCookie(token, { secure = true, maxAgeMs = TTL_MS } = {}) {
  const parts = [
    `${COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function clearCookie({ secure = true } = {}) {
  const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

module.exports = {
  TOKEN_BYTES, TTL_MS, COOKIE_NAME,
  generateToken, hashToken, createSession, isSessionValid,
  buildCookie, clearCookie, parseCookies,
};
