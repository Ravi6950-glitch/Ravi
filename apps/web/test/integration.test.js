'use strict';
// End-to-end over real HTTP against a real Postgres.
// Skipped automatically when TEST_DATABASE_URL is not set.

const test = require('node:test');
const assert = require('node:assert');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) {
  test('integration tests (set TEST_DATABASE_URL to run)', { skip: true }, () => {});
  return;
}

process.env.DATABASE_URL = DB;
process.env.OTP_SECRET = 'integration_test_secret';
process.env.NODE_ENV = 'test';

const { Pool } = require('pg');
const { server } = require('../src/server');

const pool = new Pool({ connectionString: DB });
let base;
let logged = [];

// The server logs the OTP when no SMS provider is configured. That log is the
// only place the plain code exists, which is the point.
const origInfo = console.info;
const origWarn = console.warn;
console.info = (...a) => { logged.push(a.join(' ')); };
// Refusals go to warn. Captured too, so the tests below can assert on what a
// refused attempt leaves behind — and on what it must not leak.
console.warn = (...a) => { logged.push(a.join(' ')); };

test.before(async () => {
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  console.info = origInfo;
  console.warn = origWarn;
  await new Promise((r) => server.close(r));
  await pool.end();
});

test.beforeEach(async () => {
  logged = [];
  // Every table, so the suite is hermetic: a test that assumes a fresh account
  // must not pass or fail depending on what ran before it, or on whether the
  // suite has been run against this database already.
  await pool.query(
    'TRUNCATE otp_challenge, demo_call, session, suppression, app_user, workspace RESTART IDENTITY CASCADE');
});

const PHONE = '98765 43210';
const E164 = '+919876543210';

async function post(path, body, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, headers: res.headers };
}

function codeFromLog() {
  const line = logged.find((l) => l.includes('[otp]'));
  const m = line && line.match(/code=(\d{6})/);
  return m ? m[1] : null;
}

function refusals() {
  return logged.filter((l) => l.includes('[otp-refused]'));
}

// ------------------------------------------------------------------ otp

test('sending a code returns a masked number and never the code itself', async () => {
  const r = await post('/api/auth/otp/send', { phone: PHONE });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.ok, true);
  assert.strictEqual(r.json.phone, '+91 98xxx xx10');

  const code = codeFromLog();
  assert.match(code, /^\d{6}$/, 'code should have been logged');
  assert.ok(!JSON.stringify(r.json).includes(code), 'code must never reach the response body');
});

test('the code is stored only as a hash', async () => {
  await post('/api/auth/otp/send', { phone: PHONE });
  const code = codeFromLog();
  const { rows } = await pool.query('SELECT code_hash FROM otp_challenge WHERE phone_e164=$1', [E164]);
  assert.strictEqual(rows.length, 1);
  assert.ok(!rows[0].code_hash.includes(code));
  assert.match(rows[0].code_hash, /^[0-9a-f]{64}$/);
});

test('an invalid number is refused before anything is stored', async () => {
  const r = await post('/api/auth/otp/send', { phone: '12345' });
  assert.strictEqual(r.status, 400);
  const { rows } = await pool.query('SELECT 1 FROM otp_challenge');
  assert.strictEqual(rows.length, 0);
});

test('the right code signs in and sets a hardened cookie', async () => {
  await post('/api/auth/otp/send', { phone: PHONE });
  const r = await post('/api/auth/otp/verify', { phone: PHONE, code: codeFromLog(), business: 'Sunrise Clinic' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.ok, true);
  assert.strictEqual(r.json.isNewAccount, true);

  const cookie = r.headers.get('set-cookie');
  assert.ok(cookie.includes('HttpOnly'), 'HttpOnly missing');
  assert.ok(cookie.includes('SameSite=Lax'), 'SameSite missing');
  assert.ok(cookie.startsWith('sid='));
});

test('signing in grants the welcome coins exactly once', async () => {
  await post('/api/auth/otp/send', { phone: PHONE });
  await post('/api/auth/otp/verify', { phone: PHONE, code: codeFromLog() });

  logged = [];
  await post('/api/auth/otp/send', { phone: PHONE });
  const second = await post('/api/auth/otp/verify', { phone: PHONE, code: codeFromLog() });
  assert.strictEqual(second.json.isNewAccount, false, 'second sign-in is not a new account');

  const { rows } = await pool.query(
    `SELECT count(*)::int AS n, COALESCE(sum(amount_paise),0)::int AS total
       FROM wallet_entry WHERE kind='welcome_bonus'`);
  assert.strictEqual(rows[0].n, 1, 'bonus granted more than once');
  assert.strictEqual(rows[0].total, 2000);
});

test('a wrong code is refused and the attempt is recorded', async () => {
  await post('/api/auth/otp/send', { phone: PHONE });
  const real = codeFromLog();
  const wrong = real === '000000' ? '111111' : '000000';
  const r = await post('/api/auth/otp/verify', { phone: PHONE, code: wrong });
  assert.strictEqual(r.status, 400);
  assert.ok(!r.headers.get('set-cookie'), 'no session on a failed sign-in');

  const { rows } = await pool.query('SELECT attempts FROM otp_challenge WHERE phone_e164=$1', [E164]);
  assert.strictEqual(rows[0].attempts, 1, 'attempt must be persisted or the cap is fiction');
});

test('a code cannot be replayed after a successful sign-in', async () => {
  await post('/api/auth/otp/send', { phone: PHONE });
  const code = codeFromLog();
  assert.strictEqual((await post('/api/auth/otp/verify', { phone: PHONE, code })).status, 200);
  const replay = await post('/api/auth/otp/verify', { phone: PHONE, code });
  assert.strictEqual(replay.status, 400);
});

test('brute force is stopped after five wrong codes', async () => {
  await post('/api/auth/otp/send', { phone: PHONE });
  const real = codeFromLog();
  const wrong = real === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await post('/api/auth/otp/verify', { phone: PHONE, code: wrong });

  // Even the correct code no longer works.
  const r = await post('/api/auth/otp/verify', { phone: PHONE, code: real });
  assert.strictEqual(r.status, 400);
  assert.ok(!r.headers.get('set-cookie'));
});

test('sms pumping is rate limited with Retry-After', async () => {
  let last;
  for (let i = 0; i < 6; i++) last = await post('/api/auth/otp/send', { phone: PHONE });
  assert.strictEqual(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) > 0, 'Retry-After should be set');
});

// ------------------------------------------------- refusals leave a trace

test('a rate-limited send is logged with the rule that stopped it', async () => {
  for (let i = 0; i < 6; i++) await post('/api/auth/otp/send', { phone: PHONE });

  const lines = refusals();
  assert.strictEqual(lines.length, 1, 'exactly the refused attempt should be logged');
  const line = lines[0];
  assert.match(line, /\bsend\b/);
  assert.match(line, /status=429/);
  assert.match(line, /rule=perPhonePerHour/);
  assert.match(line, /retryAfterSec=[1-9]/);
  // Masked, so the log identifies the number without printing it.
  assert.match(line, /phone=\+91 98xxx xx10/);
  assert.ok(!line.includes('9876543210'), 'the full number must never be logged');
});

test('a wrong code is logged with the attempt count, and never the code', async () => {
  await post('/api/auth/otp/send', { phone: PHONE });
  const real = codeFromLog();
  const wrong = real === '000000' ? '111111' : '000000';
  await post('/api/auth/otp/verify', { phone: PHONE, code: wrong });

  const lines = refusals();
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /\bverify\b/);
  assert.match(lines[0], /reason=WRONG_CODE/);
  assert.match(lines[0], /attempts=1/);
  assert.ok(!lines[0].includes(real), 'the real code must never reach the log');
  assert.ok(!lines[0].includes(wrong), 'the attempted code must never reach the log');
});

test('five wrong codes leave five lines, so a brute force attempt is visible', async () => {
  await post('/api/auth/otp/send', { phone: PHONE });
  const wrong = codeFromLog() === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await post('/api/auth/otp/verify', { phone: PHONE, code: wrong });

  const lines = refusals();
  assert.strictEqual(lines.length, 5);
  assert.match(lines[4], /attempts=5/);
});

test('an unparseable number is logged without any number at all', async () => {
  await post('/api/auth/otp/send', { phone: '12345' });

  const lines = refusals();
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /reason=INVALID_NUMBER/);
  // The input is arbitrary text the user typed; it is not echoed back.
  assert.match(lines[0], /phone=unparseable/);
  assert.ok(!lines[0].includes('12345'));
});

// ------------------------------------------------------------------ sessions

test('the dashboard redirects to signup without a session', async () => {
  const res = await fetch(`${base}/dashboard`, { redirect: 'manual' });
  assert.strictEqual(res.status, 302);
  assert.strictEqual(res.headers.get('location'), '/signup');
});

test('the dashboard opens with a valid session cookie', async () => {
  await post('/api/auth/otp/send', { phone: PHONE });
  const signin = await post('/api/auth/otp/verify', { phone: PHONE, code: codeFromLog() });
  const sid = signin.headers.get('set-cookie').split(';')[0];

  const res = await fetch(`${base}/dashboard`, { headers: { cookie: sid }, redirect: 'manual' });
  assert.strictEqual(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('Coin balance'));
});

test('a forged cookie does not open the dashboard', async () => {
  const res = await fetch(`${base}/dashboard`, {
    headers: { cookie: 'sid=' + 'A'.repeat(43) }, redirect: 'manual',
  });
  assert.strictEqual(res.status, 302);
});

test('logging out revokes the session immediately', async () => {
  await post('/api/auth/otp/send', { phone: PHONE });
  const signin = await post('/api/auth/otp/verify', { phone: PHONE, code: codeFromLog() });
  const sid = signin.headers.get('set-cookie').split(';')[0];

  await fetch(`${base}/logout`, { headers: { cookie: sid }, redirect: 'manual' });
  const after = await fetch(`${base}/dashboard`, { headers: { cookie: sid }, redirect: 'manual' });
  assert.strictEqual(after.status, 302, 'revoked session must stop working at once');
});

// ------------------------------------------------------------------ csrf

test('a cross-site post is refused', async () => {
  const r = await post('/api/auth/otp/send', { phone: PHONE }, { Origin: 'https://evil.example' });
  assert.strictEqual(r.status, 403);
});

test('a same-origin post is allowed', async () => {
  const host = base.replace('http://', '');
  const r = await post('/api/auth/otp/send', { phone: PHONE }, { Origin: `http://${host}` });
  assert.strictEqual(r.status, 200);
});

// ------------------------------------------------------------------ demo

test('the demo refuses a number the visitor has not claimed', async () => {
  const r = await post('/api/demo/call', { phone: PHONE, own: false, language: 'te-IN' });
  assert.strictEqual(r.status, 400);
  assert.match(r.json.error, /your own number/i);
  const { rows } = await pool.query('SELECT 1 FROM demo_call');
  assert.strictEqual(rows.length, 0, 'nothing should be recorded for a refused request');
});

test('the demo refuses an invalid number', async () => {
  const r = await post('/api/demo/call', { phone: '12345', own: true });
  assert.strictEqual(r.status, 400);
});

test('the demo refuses a suppressed number without confirming it is listed', async () => {
  const { rows } = await pool.query('SELECT id FROM workspace LIMIT 1');
  if (!rows.length) {
    await post('/api/auth/otp/send', { phone: PHONE });
    await post('/api/auth/otp/verify', { phone: PHONE, code: codeFromLog() });
  }
  const ws = (await pool.query('SELECT id FROM workspace LIMIT 1')).rows[0].id;
  await pool.query(
    `INSERT INTO suppression (workspace_id, phone_e164, reason) VALUES ($1,$2,'erasure_request')
     ON CONFLICT DO NOTHING`, [ws, E164]);

  const r = await post('/api/demo/call', { phone: PHONE, own: true });
  assert.strictEqual(r.status, 403);
  assert.ok(!/suppress|erasure|list/i.test(r.json.error), 'must not reveal why');
});

test('a valid demo request passes the gate and stops at the unconfigured provider', async () => {
  // Plivo is not configured in tests, so this proves the gate let it through.
  const r = await post('/api/demo/call', { phone: PHONE, own: true, language: 'hi-IN', business: 'Sunrise Clinic' });
  assert.strictEqual(r.status, 503);
  assert.match(r.json.error, /not switched on/i);
});

test('demo calls are capped per number per day', async () => {
  // Simulate the two allowed calls already having happened today.
  for (let i = 0; i < 2; i++) {
    await pool.query(
      `INSERT INTO demo_call (phone_e164, language, ip) VALUES ($1,'te-IN','127.0.0.1')`, [E164]);
  }
  const r = await post('/api/demo/call', { phone: PHONE, own: true });
  assert.strictEqual(r.status, 429);
  assert.ok(Number(r.headers.get('retry-after')) > 0);
});

test('an unknown language falls back rather than erroring', async () => {
  const r = await post('/api/demo/call', { phone: PHONE, own: true, language: 'zz-ZZ' });
  assert.strictEqual(r.status, 503, 'should reach the provider step, not fail validation');
});

// ------------------------------------------------------------------ bodies

test('a malformed body gets a 400, not a crash', async () => {
  const res = await fetch(`${base}/api/auth/otp/send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'not json',
  });
  assert.strictEqual(res.status, 400);
});

test('an oversized body gets a 413 answer rather than a dropped connection', async () => {
  const res = await fetch(`${base}/api/auth/otp/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: PHONE, pad: 'a'.repeat(200_000) }),
  });
  assert.strictEqual(res.status, 413);
  const body = await res.json();
  assert.match(body.error, /too large/i);
});

test('an oversized webhook body is answered, not left to reject unhandled', async () => {
  const res = await fetch(`${base}/api/razorpay/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'x'.repeat(1_200_000),
  });
  assert.strictEqual(res.status, 413);
});

test('an empty body is treated as empty, not as a parse error', async () => {
  const res = await fetch(`${base}/api/auth/otp/send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
  });
  // No phone in an empty object, so this is a validation refusal, not a 400 parse failure.
  assert.strictEqual(res.status, 400);
  const body = await res.json();
  assert.ok(!/bad request/i.test(body.error), `expected a validation message, got ${body.error}`);
});

// ------------------------------------------------------------------ "today"

test('"today" is cut on the customer clock, not the server\'s', async () => {
  // Sign in to get a workspace.
  await post('/api/auth/otp/send', { phone: PHONE });
  const signin = await post('/api/auth/otp/verify', { phone: PHONE, code: codeFromLog() });
  const sid = signin.headers.get('set-cookie').split(';')[0];
  const { rows: [{ workspace_id: ws }] } = await pool.query(
    'SELECT workspace_id FROM app_user WHERE phone_e164=$1', [E164]);

  // One call just after midnight in India, one just before. On a UTC server
  // these straddle nothing interesting; in Asia/Kolkata they straddle the day.
  await pool.query(
    `INSERT INTO call (workspace_id, from_e164, to_e164, direction, status, voice_tier,
                       outcome, created_at)
     VALUES
      ($1,'+919000000001','+918000000000','inbound','completed','boost','booked',
        (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')
          + interval '30 min'),
      ($1,'+919000000002','+918000000000','inbound','completed','boost','booked',
        (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')
          - interval '30 min')`,
    [ws]);

  const res = await fetch(`${base}/dashboard`, { headers: { cookie: sid } });
  const html = await res.text();
  // Keyed on data-stat, not on markup adjacency: the earlier pattern needed the
  // <b> and the <span> to stay touching, so a restyle of the tile broke a test
  // about timezones.
  const today = html.match(/data-stat="total"[^>]*>\s*<b[^>]*>(\d+)</);
  assert.ok(today, 'the dashboard should show a calls-today figure');
  assert.strictEqual(today[1], '1',
    'only the call after Indian midnight counts as today');

  // And prove the boundary is actually the Indian one, not the server's.
  const { rows } = await pool.query(
    `SELECT (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')
              <> current_date::timestamptz AS boundaries_differ`);
  assert.strictEqual(rows[0].boundaries_differ, true,
    'this test is only meaningful while the server clock is not Indian midnight');
});

// -------------------------------------------------------------- health

test('health passes while the database answers', async () => {
  const res = await fetch(`${base}/health`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { ok: true, demo: false });
});

test('health fails when the database does not answer', async () => {
  // A health check that only proves the process is listening keeps an instance
  // with a dead pool in rotation, serving 500s to customers. So take the
  // database away and insist the check notices.
  const { pool: appPool } = require('../src/server');
  const origQuery = appPool.query.bind(appPool);
  appPool.query = async () => { throw new Error('connection terminated unexpectedly'); };
  const origError = console.error;
  console.error = () => {};
  try {
    const res = await fetch(`${base}/health`);
    assert.strictEqual(res.status, 503, 'an unreachable database must fail the check');
    assert.deepStrictEqual(await res.json(), { ok: false, error: 'database' });
  } finally {
    appPool.query = origQuery;
    console.error = origError;
  }
});
