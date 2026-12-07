#!/usr/bin/env node
'use strict';
// Checks the things that are wrong only once, on a real call, in front of a
// real customer.
//
// Every check here exists because the failure it catches is invisible until it
// is expensive: a TTS speaker the model does not accept kills the agent on its
// first sentence; a scheme-less public URL makes the carrier never connect, so
// the phone simply does not ring; placeholder legal details are a Razorpay
// rejection and a consumer-law problem on a live site. None of them show up in
// a unit test, and all of them show up on a deploy.
//
//   node tools/preflight.js            check everything it can
//   node tools/preflight.js --web      only what the storefront needs
//   node tools/preflight.js --voice    only what the voice bridge needs

const { httpsBase, streamUrl } = require('../packages/core/src/voice/endpoints');

// Rejected by the API with a 400 on the first line of the call, which in
// practice means the caller hears nothing and hangs up.
const BULBUL_V3_SPEAKERS = new Set([
  'aditya', 'ritu', 'ashutosh', 'priya', 'neha', 'rahul', 'pooja', 'rohan',
  'simran', 'kavya', 'amit', 'dev', 'ishita', 'shreya', 'ratan', 'varun',
  'manan', 'sumit', 'roopa', 'kabir', 'aayan', 'shubh', 'advait', 'anand',
  'tanya', 'tarun',
]);

const PLACEHOLDERS = [/^YOUR /i, /yourdomain\.com/i, /^$/];

/**
 * Pure: takes an environment, returns findings. No I/O, so it is testable and
 * so that --web on a machine with no database still checks what it can.
 */
function inspect(env, { web = true, voice = true } = {}) {
  const errors = [];
  const warnings = [];
  const need = (key, why) => {
    if (!env[key]) errors.push(`${key} is not set — ${why}`);
  };

  if (web) {
    need('DATABASE_URL', 'the storefront cannot sign anyone in without it');
    need('OTP_SECRET', 'sign-in codes would be stored unkeyed');
    if (env.OTP_SECRET && env.OTP_SECRET.length < 24) {
      errors.push('OTP_SECRET is short — use at least 24 characters (openssl rand -base64 48)');
    }
  }
  if (voice) {
    need('DATABASE_URL', 'the voice bridge cannot bill or record a call without it');
    need('SARVAM_API_KEY', 'there is no speech without it');
    need('LLM_API_KEY', 'the agent has nothing to say without it');
  }

  // The public addresses the carrier dials back into.
  if (voice) {
    if (!env.VOICE_PUBLIC_WSS) {
      errors.push('VOICE_PUBLIC_WSS is not set — the carrier would be sent to localhost');
    } else {
      const wss = streamUrl(env.VOICE_PUBLIC_WSS);
      if (wss.startsWith('ws://')) {
        errors.push(`VOICE_PUBLIC_WSS resolves to ${wss} — Plivo requires wss://`);
      }
      if (/localhost|127\.0\.0\.1/.test(wss)) {
        errors.push(`VOICE_PUBLIC_WSS resolves to ${wss}, which no carrier can reach`);
      }
    }
  }
  if (web) {
    if (!env.VOICE_PUBLIC_URL) {
      warnings.push('VOICE_PUBLIC_URL is not set — the "call me now" demo will decline politely');
    } else {
      const base = httpsBase(env.VOICE_PUBLIC_URL);
      if (base.startsWith('http://')) {
        errors.push(`VOICE_PUBLIC_URL resolves to ${base} — Plivo requires https://`);
      }
      if (/localhost|127\.0\.0\.1/.test(base)) {
        errors.push(`VOICE_PUBLIC_URL resolves to ${base}, which Plivo cannot fetch`);
      }
    }
  }

  // The speaker. This is the one that cost a whole demo call to find.
  if (voice) {
    const model = env.SARVAM_TTS_MODEL || 'bulbul:v3';
    const speaker = (env.DEMO_VOICE_ID || 'priya').toLowerCase();
    if (model.startsWith('bulbul:v3') && !BULBUL_V3_SPEAKERS.has(speaker)) {
      errors.push(
        `DEMO_VOICE_ID "${speaker}" is not a ${model} speaker — every call would fail on ` +
        `its first line. Valid: ${[...BULBUL_V3_SPEAKERS].join(', ')}`
      );
    }
  }

  // Telephony and payments: missing keys are a degraded product, not a broken
  // one, so they are warnings. The site still runs; it just cannot ring or charge.
  if (web || voice) {
    if (!env.PLIVO_AUTH_ID || !env.PLIVO_AUTH_TOKEN) {
      warnings.push('Plivo keys are not set — no call can be placed and sign-in codes go to the log');
    }
    if (!env.DEMO_FROM_NUMBER) {
      warnings.push('DEMO_FROM_NUMBER is not set — outbound calls and sign-in SMS are off');
    }
  }
  if (web) {
    if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
      warnings.push('Razorpay keys are not set — customers cannot add coins');
    }
    // Shown in the footer of every page, including the policy pages Razorpay
    // reads during activation.
    for (const key of ['BRAND_LEGAL_ENTITY', 'BRAND_ADDRESS']) {
      const value = env[key] || '';
      if (PLACEHOLDERS.some((p) => p.test(value))) {
        errors.push(`${key} is still a placeholder — it is printed on every page's footer`);
      }
    }
  }

  if (env.TRUST_PROXY === '1' && !env.RENDER && !env.RAILWAY_ENVIRONMENT) {
    warnings.push(
      'TRUST_PROXY=1 outside a known managed host — only set this behind a proxy ' +
      'that always rewrites X-Forwarded-For, or visitors can spoof their IP'
    );
  }

  return { errors, warnings };
}

module.exports = { inspect, BULBUL_V3_SPEAKERS };

if (require.main === module) {
  const web = !process.argv.includes('--voice');
  const voice = !process.argv.includes('--web');
  const { errors, warnings } = inspect(process.env, { web, voice });

  for (const w of warnings) console.warn(`  warn   ${w}`);
  for (const e of errors) console.error(`  ERROR  ${e}`);

  if (errors.length === 0 && warnings.length === 0) console.info('  all clear');
  if (errors.length > 0) {
    console.error(`\n${errors.length} problem(s) that would break a live call. Not starting.`);
    process.exit(1);
  }
}
