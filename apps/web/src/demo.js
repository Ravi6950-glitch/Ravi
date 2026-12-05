'use strict';
// The "enter your number and it calls you" demo.
//
// This endpoint places a real phone call to a number a stranger types in, which
// makes it the most abusable surface on the site. Treated accordingly:
//   - the number must be a valid Indian mobile,
//   - the visitor must assert it is their own number,
//   - per-number, per-IP and global caps all apply,
//   - suppression (erasure requests, opt-outs) is honoured,
//   - a daily ceiling bounds the worst-case spend.

const { normaliseIndianMobile, maskPhone } = require('../../../packages/core/src/phone');
const { checkAll, DEMO_LIMITS } = require('../../../packages/core/src/ratelimit');

const LANGUAGES = Object.freeze({
  'te-IN': 'Telugu',
  'hi-IN': 'Hindi',
  'en-IN': 'English',
});

async function demoHistory(pool, { phone, ip }) {
  const [byPhone, byIp, global] = await Promise.all([
    pool.query(`SELECT created_at FROM demo_call
                 WHERE phone_e164=$1 AND created_at > now() - interval '24 hours'`, [phone]),
    ip ? pool.query(`SELECT created_at FROM demo_call
                 WHERE ip=$1 AND created_at > now() - interval '24 hours'`, [ip]) : { rows: [] },
    pool.query(`SELECT created_at FROM demo_call
                 WHERE created_at > now() - interval '24 hours'`),
  ]);
  const ms = (rows) => rows.map((r) => new Date(r.created_at).getTime());
  return { phone: ms(byPhone.rows), ip: ms(byIp.rows), global: ms(global.rows) };
}

async function isSuppressed(pool, phone) {
  const { rows } = await pool.query(
    'SELECT 1 FROM suppression WHERE phone_e164 = $1 LIMIT 1', [phone]
  );
  return rows.length > 0;
}

/**
 * Validate and gate a demo request. Returns { ok, phone, language, businessName }
 * or a refusal with an HTTP status. Placing the call is the caller's job.
 */
async function authorise(pool, { phoneInput, businessName, language, isOwnNumber, ip, now = Date.now() }) {
  const phone = normaliseIndianMobile(phoneInput);
  if (!phone) return { ok: false, status: 400, error: 'Enter a valid Indian mobile number.' };

  // Not a legal consent record on its own, but it makes the visitor state that
  // they are asking to be called, and it stops the casual prank use.
  if (!isOwnNumber) {
    return { ok: false, status: 400, error: 'Please confirm this is your own number.' };
  }

  const lang = LANGUAGES[language] ? language : 'te-IN';
  const name = String(businessName || '').trim().slice(0, 60) || 'your business';

  if (await isSuppressed(pool, phone)) {
    // Deliberately vague: do not confirm to a stranger that a number is on a list.
    return { ok: false, status: 403, error: 'We cannot call that number.' };
  }

  const h = await demoHistory(pool, { phone, ip });
  const gate = checkAll([
    { name: 'perPhonePerDay', timestamps: h.phone, ...DEMO_LIMITS.perPhonePerDay },
    { name: 'perIpPerHour', timestamps: h.ip, ...DEMO_LIMITS.perIpPerHour },
    { name: 'perIpPerDay', timestamps: h.ip, ...DEMO_LIMITS.perIpPerDay },
    { name: 'globalPerHour', timestamps: h.global, ...DEMO_LIMITS.globalPerHour },
    { name: 'globalPerDay', timestamps: h.global, ...DEMO_LIMITS.globalPerDay },
  ], now);

  if (!gate.allowed) {
    const isGlobal = gate.rule.startsWith('global');
    return {
      ok: false, status: 429, rule: gate.rule,
      retryAfterSec: Math.ceil(gate.retryAfterMs / 1000),
      error: isGlobal
        ? 'Demo calls are busy right now. Please try again later, or book a demo.'
        : 'You have had your demo calls for today. Book a demo and we will call you properly.',
    };
  }

  return { ok: true, phone, language: lang, businessName: name };
}

module.exports = { authorise, LANGUAGES, demoHistory, isSuppressed, maskPhone };
