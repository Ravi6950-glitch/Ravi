'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { inspect } = require('../preflight');

const GOOD = {
  DATABASE_URL: 'postgres://u:p@db.internal:5432/vaanisetu',
  OTP_SECRET: 'a'.repeat(40),
  SARVAM_API_KEY: 'sk_test',
  LLM_API_KEY: 'sk_test',
  PLIVO_AUTH_ID: 'MAX', PLIVO_AUTH_TOKEN: 'tok', DEMO_FROM_NUMBER: '+918031178559',
  RAZORPAY_KEY_ID: 'rzp', RAZORPAY_KEY_SECRET: 'sec',
  VOICE_PUBLIC_URL: 'https://voice.vaanisetu.in',
  VOICE_PUBLIC_WSS: 'wss://voice.vaanisetu.in/stream',
  DEMO_VOICE_ID: 'priya',
  BRAND_LEGAL_ENTITY: 'Vaani Setu Technologies Private Limited',
  BRAND_ADDRESS: '1 Road, Hyderabad, Telangana, India',
};
const errorsFor = (overrides) => inspect({ ...GOOD, ...overrides }).errors;

test('a fully configured environment is clean', () => {
  const { errors, warnings } = inspect(GOOD);
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(warnings, []);
});

test('a speaker the TTS model rejects is caught before launch, not on a call', () => {
  // This exact value 400s on every call's first sentence; the caller hears
  // silence and hangs up, and nothing in the product says why.
  const errors = errorsFor({ DEMO_VOICE_ID: 'anushka' });
  assert.strictEqual(errors.length, 1);
  assert.match(errors[0], /anushka.*not a bulbul:v3 speaker/);
  assert.match(errors[0], /priya/, 'it should say what IS allowed');
});

test('every advertised speaker actually passes', () => {
  const { BULBUL_V3_SPEAKERS } = require('../preflight');
  for (const s of BULBUL_V3_SPEAKERS) {
    assert.deepStrictEqual(errorsFor({ DEMO_VOICE_ID: s }), [], `${s} should be accepted`);
  }
});

test('a public address the carrier cannot reach is an error', () => {
  assert.match(errorsFor({ VOICE_PUBLIC_WSS: 'ws://voice.vaanisetu.in' })[0], /requires wss/);
  assert.match(errorsFor({ VOICE_PUBLIC_WSS: 'wss://localhost:8080/stream' })[0], /no carrier can reach/);
  assert.match(errorsFor({ VOICE_PUBLIC_URL: 'http://voice.vaanisetu.in' })[0], /requires https/);
});

test('a bare hostname is fine, because that is what hosts hand out', () => {
  assert.deepStrictEqual(errorsFor({
    VOICE_PUBLIC_WSS: 'vaanisetu-voice.onrender.com',
    VOICE_PUBLIC_URL: 'vaanisetu-voice.onrender.com',
  }), []);
});

test('placeholder legal details are an error, not a warning', () => {
  // They are printed in the footer of every page, including the policy pages
  // Razorpay reads when it decides whether to activate the account.
  assert.match(errorsFor({ BRAND_LEGAL_ENTITY: 'YOUR REGISTERED ENTITY NAME' })[0], /placeholder/);
  assert.match(errorsFor({ BRAND_ADDRESS: '' })[0], /placeholder/);
});

test('a short OTP secret is refused', () => {
  assert.match(errorsFor({ OTP_SECRET: 'short' })[0], /at least 24 characters/);
});

test('missing telephony is a warning: the site still runs', () => {
  const { errors, warnings } = inspect({ ...GOOD, PLIVO_AUTH_ID: '', PLIVO_AUTH_TOKEN: '' });
  assert.deepStrictEqual(errors, []);
  assert.match(warnings.join('\n'), /Plivo keys are not set/);
});

test('--voice does not demand the storefront settings', () => {
  const voiceOnly = { ...GOOD };
  delete voiceOnly.OTP_SECRET;
  delete voiceOnly.BRAND_LEGAL_ENTITY;
  assert.deepStrictEqual(inspect(voiceOnly, { web: false, voice: true }).errors, []);
});

test('--web does not demand the voice settings', () => {
  const webOnly = { ...GOOD };
  delete webOnly.VOICE_PUBLIC_WSS;
  delete webOnly.SARVAM_API_KEY;
  assert.deepStrictEqual(inspect(webOnly, { web: true, voice: false }).errors, []);
});

test('trusting a proxy header off a managed host is flagged', () => {
  // Trusting X-Forwarded-For without a proxy that always rewrites it lets a
  // visitor spoof their IP and walk through the demo rate limits.
  const { warnings } = inspect({ ...GOOD, TRUST_PROXY: '1' });
  assert.match(warnings.join('\n'), /spoof their IP/);
  assert.deepStrictEqual(inspect({ ...GOOD, TRUST_PROXY: '1', RENDER: 'true' }).warnings, []);
});
