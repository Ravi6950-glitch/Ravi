'use strict';
// Rate limiting, as a pure decision over a list of past event times.
//
// Two endpoints here spend real money on every request: sending an SMS and
// placing a demo call. Without limits the demo page is a free robocall gun
// pointed at whoever an attacker chooses, and the SMS endpoint drains the
// account. Limits are therefore a correctness requirement, not a nicety.

/**
 * @param {number[]} timestamps epoch ms of previous events, any order
 * @returns {{allowed:boolean, remaining:number, retryAfterMs:number, used:number}}
 */
function checkWindow({ timestamps = [], limit, windowMs, now = Date.now() }) {
  if (!Number.isFinite(limit) || limit < 0) throw new Error('limit must be a non-negative number');
  if (!Number.isFinite(windowMs) || windowMs <= 0) throw new Error('windowMs must be positive');

  const cutoff = now - windowMs;
  const inWindow = timestamps.filter((t) => t > cutoff).sort((a, b) => a - b);
  const used = inWindow.length;

  if (used < limit) {
    return { allowed: true, remaining: limit - used - 1, retryAfterMs: 0, used };
  }
  // Blocked until the oldest event in the window falls out of it.
  const oldest = inWindow[0];
  return {
    allowed: false,
    remaining: 0,
    retryAfterMs: Math.max(0, oldest + windowMs - now),
    used,
  };
}

/** Every limit must pass. Returns the first failure, so the caller reports the real reason. */
function checkAll(rules, now = Date.now()) {
  for (const rule of rules) {
    const res = checkWindow({ ...rule, now });
    if (!res.allowed) return { ...res, rule: rule.name || 'unnamed' };
  }
  return { allowed: true, remaining: 0, retryAfterMs: 0, used: 0, rule: null };
}

// Tuned so a genuine visitor is never blocked while an abuser is stopped early.
const DEMO_LIMITS = Object.freeze({
  perPhonePerDay: { limit: 2, windowMs: 24 * 60 * 60 * 1000 },
  perIpPerHour: { limit: 3, windowMs: 60 * 60 * 1000 },
  perIpPerDay: { limit: 5, windowMs: 24 * 60 * 60 * 1000 },
  globalPerHour: { limit: 60, windowMs: 60 * 60 * 1000 },
  globalPerDay: { limit: 300, windowMs: 24 * 60 * 60 * 1000 },
});

const OTP_LIMITS = Object.freeze({
  perPhonePerHour: { limit: 5, windowMs: 60 * 60 * 1000 },
  perPhonePerDay: { limit: 10, windowMs: 24 * 60 * 60 * 1000 },
  perIpPerHour: { limit: 10, windowMs: 60 * 60 * 1000 },
});

module.exports = { checkWindow, checkAll, DEMO_LIMITS, OTP_LIMITS };
