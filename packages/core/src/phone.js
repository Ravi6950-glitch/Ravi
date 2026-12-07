'use strict';
// Indian phone numbers, normalised to E.164 once at the edge.
//
// People type numbers every way imaginable: 98765 43210, 098765-43210,
// +91 98765 43210, 919876543210. Storing them unnormalised means the same
// person gets two wallet identities, two consent records and, worst of all,
// slips past the suppression list because the digits were spaced differently.

const E164_IN = /^\+91[6-9]\d{9}$/;

/**
 * Normalise to +91XXXXXXXXXX, or return null if it is not a valid Indian mobile.
 * Indian mobile numbers are 10 digits starting 6, 7, 8 or 9.
 */
function normaliseIndianMobile(input) {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  let digits = String(input).replace(/[^\d+]/g, '');

  if (digits.startsWith('+')) digits = digits.slice(1);
  // Strip international and trunk prefixes, longest first.
  if (digits.startsWith('0091')) digits = digits.slice(4);
  else if (digits.startsWith('91') && digits.length === 12) digits = digits.slice(2);
  else if (digits.startsWith('0') && digits.length === 11) digits = digits.slice(1);

  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return `+91${digits}`;
}

function isValidIndianMobile(e164) {
  return typeof e164 === 'string' && E164_IN.test(e164);
}

/** Mask for display and logs: +91 98xxx xx10 — last two digits only. Never log a full number. */
function maskPhone(e164) {
  if (!isValidIndianMobile(e164)) return 'invalid';
  const d = e164.slice(3);
  return `+91 ${d.slice(0, 2)}xxx xx${d.slice(8)}`;
}

module.exports = { normaliseIndianMobile, isValidIndianMobile, maskPhone, E164_IN };
