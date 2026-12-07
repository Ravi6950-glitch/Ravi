'use strict';
// Database-backed auth. The cryptographic decisions live in packages/core;
// this file is the storage and policy layer around them.

const otp = require('../../../packages/core/src/auth/otp');
const sessions = require('../../../packages/core/src/auth/session');
const { normaliseIndianMobile, maskPhone } = require('../../../packages/core/src/phone');
const { checkAll, OTP_LIMITS } = require('../../../packages/core/src/ratelimit');

const WELCOME_PAISE = 2000;   // 20 coins

/** Past OTP send times, used as the rate-limit history. */
async function recentSendTimes(pool, { phone, ip }) {
  const [byPhone, byIp] = await Promise.all([
    pool.query(
      `SELECT created_at FROM otp_challenge
        WHERE phone_e164 = $1 AND created_at > now() - interval '24 hours'`, [phone]),
    ip ? pool.query(
      `SELECT created_at FROM otp_challenge
        WHERE ip = $1 AND created_at > now() - interval '24 hours'`, [ip]) : { rows: [] },
  ]);
  const ms = (rows) => rows.map((r) => new Date(r.created_at).getTime());
  return { phone: ms(byPhone.rows), ip: ms(byIp.rows) };
}

/**
 * Issue a login code. Returns { ok, code, phone } — `code` is returned so the
 * caller can send it by SMS, and must never be put in an HTTP response.
 */
async function sendOtp(pool, { phoneInput, ip, secret, now = Date.now() }) {
  const phone = normaliseIndianMobile(phoneInput);
  // `reason` is for the log line, never for the browser: the caller refuses
  // with `error` and records `reason`. No phone here — the input was unparseable.
  if (!phone) {
    return { ok: false, status: 400, reason: 'INVALID_NUMBER', error: 'Enter a valid Indian mobile number.' };
  }

  const history = await recentSendTimes(pool, { phone, ip });
  const gate = checkAll([
    { name: 'perPhonePerHour', timestamps: history.phone, ...OTP_LIMITS.perPhonePerHour },
    { name: 'perPhonePerDay', timestamps: history.phone, ...OTP_LIMITS.perPhonePerDay },
    { name: 'perIpPerHour', timestamps: history.ip, ...OTP_LIMITS.perIpPerHour },
  ], now);

  if (!gate.allowed) {
    return {
      ok: false, status: 429, reason: 'RATE_LIMITED', rule: gate.rule, phone,
      retryAfterSec: Math.ceil(gate.retryAfterMs / 1000),
      error: 'Too many codes requested. Try again a little later.',
    };
  }

  const { code, row } = otp.createChallenge({ phone, secret, now });
  await pool.query(
    `INSERT INTO otp_challenge (phone_e164, code_hash, expires_at, ip)
     VALUES ($1,$2,$3,$4)`,
    [phone, row.codeHash, row.expiresAt, ip || null]
  );
  return { ok: true, code, phone, expiresInSec: Math.floor(otp.TTL_MS / 1000) };
}

/**
 * Check a code and, on success, provision the workspace and open a session.
 * Attempts are written back even on failure, which is what makes the cap real.
 */
async function verifyOtp(pool, { phoneInput, code, businessName, secret, now = Date.now() }) {
  const phone = normaliseIndianMobile(phoneInput);
  if (!phone) {
    return { ok: false, status: 400, reason: 'INVALID_NUMBER', error: 'Enter a valid Indian mobile number.' };
  }

  const { rows } = await pool.query(
    `SELECT id, code_hash, expires_at, attempts, consumed_at
       FROM otp_challenge
      WHERE phone_e164 = $1 AND consumed_at IS NULL
      ORDER BY created_at DESC LIMIT 1`,
    [phone]
  );
  const stored = rows[0];
  const row = stored && {
    codeHash: stored.code_hash,
    expiresAt: stored.expires_at,
    attempts: stored.attempts,
    consumedAt: stored.consumed_at,
  };

  const result = otp.verifyChallenge({ row, code, phone, secret, now });

  if (stored) {
    await pool.query(
      `UPDATE otp_challenge
          SET attempts = $2, consumed_at = CASE WHEN $3 THEN now() ELSE consumed_at END
        WHERE id = $1`,
      [stored.id, result.attempts, result.burnt]
    );
  }

  if (!result.ok) {
    const messages = {
      NO_CHALLENGE: 'Ask for a new code.',
      EXPIRED: 'That code expired. Ask for a new one.',
      ALREADY_USED: 'That code was already used. Ask for a new one.',
      TOO_MANY_ATTEMPTS: 'Too many wrong attempts. Ask for a new code.',
      MALFORMED: 'Enter the six-digit code.',
      WRONG_CODE: 'That code is not right.',
    };
    return {
      ok: false, status: 400, reason: result.reason, phone, attempts: result.attempts,
      error: messages[result.reason] || 'Could not sign you in.',
    };
  }

  const { rows: provisioned } = await pool.query(
    'SELECT * FROM provision_workspace($1,$2,$3)',
    [phone, businessName || '', WELCOME_PAISE]
  );
  const { user_id: userId, workspace_id: workspaceId, created } = provisioned[0];

  const { token, row: sessionRow } = sessions.createSession({ userId, workspaceId, now });
  await pool.query(
    `INSERT INTO session (token_hash, user_id, workspace_id, expires_at)
     VALUES ($1,$2,$3,$4)`,
    [sessionRow.tokenHash, userId, workspaceId, sessionRow.expiresAt]
  );

  return { ok: true, token, userId, workspaceId, isNewAccount: created, phone };
}

/** Resolve the session cookie to a workspace, or null. */
async function currentSession(pool, cookieHeader, now = Date.now()) {
  const token = sessions.parseCookies(cookieHeader)[sessions.COOKIE_NAME];
  if (!token) return null;
  const { rows } = await pool.query(
    `SELECT token_hash, user_id, workspace_id, expires_at, revoked_at
       FROM session WHERE token_hash = $1`,
    [sessions.hashToken(token)]
  );
  const row = rows[0];
  if (!row) return null;
  const shaped = { expiresAt: row.expires_at, revokedAt: row.revoked_at };
  if (!sessions.isSessionValid(shaped, now)) return null;
  return { userId: row.user_id, workspaceId: row.workspace_id };
}

async function revokeSession(pool, cookieHeader) {
  const token = sessions.parseCookies(cookieHeader)[sessions.COOKIE_NAME];
  if (!token) return;
  await pool.query('UPDATE session SET revoked_at = now() WHERE token_hash = $1',
    [sessions.hashToken(token)]);
}

module.exports = { sendOtp, verifyOtp, currentSession, revokeSession, maskPhone, WELCOME_PAISE };
