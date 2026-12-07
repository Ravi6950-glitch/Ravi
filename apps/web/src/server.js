'use strict';
// Storefront and dashboard. Deliberately plain Node: no build step, so this
// deploys to any host with `node src/server.js`.

const http = require('node:http');
const fs = require('node:fs');
const nodePath = require('node:path');
const { Pool } = require('pg');

const brand = require('../../../brand.config');
const pages = require('./pages');
const endpoints = require('../../../packages/core/src/voice/endpoints');
const { verifySignature, parsePaymentEvent } = require('./razorpay');
const auth = require('./auth');
const demoGate = require('./demo');
const { PlivoClient } = require('../../voice/src/providers/plivo');
const sessionLib = require('../../../packages/core/src/auth/session');
const { maskPhone } = require('../../../packages/core/src/phone');

// Managed hosts (Render, Railway, Fly) assign a port and pass it as PORT; the
// service-specific name wins so that running both locally does not put them on
// the same socket.
const PORT = Number(process.env.WEB_PORT || process.env.PORT || 3000);
const PUBLIC_DIR = nodePath.join(__dirname, '..', 'public');
const DEMO = !process.env.DATABASE_URL;   // run the storefront with no database

const pool = DEMO ? null : new Pool({ connectionString: process.env.DATABASE_URL });

// Shown on /dashboard when there is no database yet, so the page is never a
// blank shell. Clearly labelled as sample data.
const SAMPLE = {
  balancePaise: 48650,
  stats: { total: 6, booked: 2, handoff: 1 },
  calls: [
    { created_at: new Date(Date.now() - 12 * 6e4), from_e164: '+919812345210', detected_lang: 'te-IN', outcome: 'booked',    status: 'completed', answered_seconds: 134, billed_paise: 875 },
    { created_at: new Date(Date.now() - 48 * 6e4), from_e164: '+919700011122', detected_lang: 'hi-IN', outcome: 'qualified', status: 'completed', answered_seconds: 71,  billed_paise: 500 },
    { created_at: new Date(Date.now() - 95 * 6e4), from_e164: '+918899776655', detected_lang: 'en-IN', outcome: 'handoff',   status: 'completed', answered_seconds: 42,  billed_paise: 250 },
    { created_at: new Date(Date.now() - 180 * 6e4), from_e164: '+919440012345', detected_lang: null,   outcome: null,        status: 'no_answer', answered_seconds: 0,   billed_paise: 0 },
  ],
};

const OTP_SECRET = process.env.OTP_SECRET || '';
const SECURE_COOKIES = process.env.NODE_ENV === 'production';
// Plivo fetches the answer XML from here, so it must be an absolute https URL
// reachable from Plivo's network. Normalised because a host pasted without a
// scheme reaches Plivo as a relative path it silently cannot fetch, which looks
// exactly like a call that never rings.
const VOICE_PUBLIC_URL = endpoints.httpsBase(process.env.VOICE_PUBLIC_URL);
const DEMO_FROM_NUMBER = process.env.DEMO_FROM_NUMBER || '';

const plivo = (process.env.PLIVO_AUTH_ID && process.env.PLIVO_AUTH_TOKEN)
  ? new PlivoClient({ authId: process.env.PLIVO_AUTH_ID, authToken: process.env.PLIVO_AUTH_TOKEN })
  : null;

/**
 * Client IP. Behind a proxy the socket address is the proxy, so the left-most
 * X-Forwarded-For entry is used. Only trust it when TRUST_PROXY is set: taking
 * a client-supplied header at face value would let anyone reset their own
 * rate-limit bucket by changing one header.
 */
function clientIp(req) {
  if (process.env.TRUST_PROXY === '1') {
    const fwd = req.headers['x-forwarded-for'];
    if (fwd) {
      const first = String(fwd).split(',')[0].trim();
      if (first) return first;
    }
  }
  const addr = req.socket.remoteAddress || '';
  return addr.replace(/^::ffff:/, '') || null;   // unwrap IPv4-mapped IPv6
}

/**
 * Reject cross-site form posts. SameSite=Lax already covers the session cookie,
 * and this closes the gap for requests that carry no cookie at all.
 */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;                      // non-browser client, e.g. curl
  try {
    return new URL(origin).host === req.headers.host;
  } catch { return false; }
}

const json = (res, status, obj, extraHeaders = {}) => {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(obj));
};

function send(res, status, body, type = 'text/html; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  res.end(body);
}

function readRawBody(req, limit = 1e6) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        // Stop reading, but leave the socket alive. Destroying it here would
        // tear the connection down before the handler can write its status,
        // so the client would see a dropped connection instead of a 413 it
        // can actually act on.
        req.pause();
        const err = new Error('body too large');
        err.tooLarge = true;
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Read a body, answering the client itself if it cannot. Returns null once a
 * response has been sent, so a caller only has to bail out. Every JSON route
 * goes through this, so an oversized or malformed body is one behaviour in one
 * place rather than a per-route `.catch()` that is easy to forget.
 */
async function takeBody(req, res, { raw = false } = {}) {
  try {
    const bytes = await readRawBody(req, raw ? 1e6 : 64 * 1024);
    if (raw) return bytes;
    if (!bytes.length) return {};
    return JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    if (e.tooLarge) {
      json(res, 413, { error: 'Request too large.' }, { Connection: 'close' });
    } else {
      json(res, 400, { error: 'Bad request.' });
    }
    return null;
  }
}

/**
 * Record a refused sign-in attempt.
 *
 * Without this, a refusal is invisible: "nobody asked for a code" and "we
 * turned someone away" look identical in the logs, and a run of wrong codes
 * against one number leaves no trace at all. What goes in the line is the
 * decision and why — never the code itself, never the full number (masked
 * only), and never the IP, which is already in otp_challenge for the
 * rate limiter's own use.
 */
function logRefusal(stage, out) {
  const parts = ['[otp-refused]', stage, `status=${out.status}`];
  if (out.reason) parts.push(`reason=${out.reason}`);
  if (out.rule) parts.push(`rule=${out.rule}`);
  if (out.retryAfterSec) parts.push(`retryAfterSec=${out.retryAfterSec}`);
  if (typeof out.attempts === 'number') parts.push(`attempts=${out.attempts}`);
  parts.push(`phone=${out.phone ? maskPhone(out.phone) : 'unparseable'}`);
  console.warn(parts.join(' '));
}

async function loadDashboard(workspaceId) {
  if (DEMO) return SAMPLE;
  const [{ rows: w }, { rows: calls }, { rows: s }] = await Promise.all([
    pool.query('SELECT balance_paise FROM wallet WHERE workspace_id = $1', [workspaceId]),
    pool.query(
      `SELECT created_at, from_e164, detected_lang, outcome, status, answered_seconds, billed_paise
         FROM call WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 50`, [workspaceId]),
    // "Today" has to be cut on the customer's clock. `current_date` is the
    // server's, so on a UTC host the day rolls at 05:30 IST and an Indian
    // business loses its early-morning calls out of the count.
    pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE outcome = 'booked')::int  AS booked,
              count(*) FILTER (WHERE outcome = 'handoff')::int AS handoff
         FROM call
        WHERE workspace_id = $1
          AND created_at >= (date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)`,
      [workspaceId, brand.timezone]),
  ]);
  return {
    balancePaise: w[0] ? Number(w[0].balance_paise) : 0,
    calls,
    stats: s[0] || {},
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  try {
    // ---------------------------------------------------- Razorpay webhook
    if (path === '/api/razorpay/webhook') {
      if (req.method !== 'POST') return send(res, 405, 'Method not allowed', 'text/plain');

      const raw = await takeBody(req, res, { raw: true });
      if (!raw) return;
      const ok = verifySignature({
        rawBody: raw,                                       // raw bytes, never re-serialised
        signature: req.headers['x-razorpay-signature'],
        secret: process.env.RAZORPAY_WEBHOOK_SECRET,
      });
      if (!ok) return send(res, 400, JSON.stringify({ error: 'bad signature' }), 'application/json');

      let body;
      try { body = JSON.parse(raw.toString('utf8')); }
      catch { return send(res, 400, JSON.stringify({ error: 'bad json' }), 'application/json'); }

      const payment = parsePaymentEvent(body);
      // Acknowledge events we do not act on, or Razorpay keeps redelivering them.
      if (!payment) return send(res, 200, JSON.stringify({ ignored: true }), 'application/json');
      if (!payment.workspaceId) {
        return send(res, 200, JSON.stringify({ ignored: 'no workspace note' }), 'application/json');
      }
      if (DEMO) return send(res, 200, JSON.stringify({ ok: true, demo: true }), 'application/json');

      // post_wallet_entry is idempotent on the key, so a redelivery is a no-op
      // rather than a second credit.
      await pool.query('SELECT post_wallet_entry($1,$2,$3,$4,$5)', [
        payment.workspaceId, `payment:${payment.paymentId}`, 'recharge',
        payment.amountPaise, JSON.stringify({ method: payment.method }),
      ]);
      return send(res, 200, JSON.stringify({ ok: true }), 'application/json');
    }

    // ---------------------------------------------------- auth
    if (path.startsWith('/api/') && req.method === 'POST' && path !== '/api/razorpay/webhook') {
      if (!sameOrigin(req)) return json(res, 403, { error: 'Cross-site request refused.' });
      if (DEMO) return json(res, 503, { error: 'Not configured yet: set DATABASE_URL.' });
    }

    if (path === '/api/auth/otp/send' && req.method === 'POST') {
      if (!OTP_SECRET) return json(res, 503, { error: 'Sign-in is not configured yet.' });
      const body = await takeBody(req, res);
      if (!body) return;

      const out = await auth.sendOtp(pool, {
        phoneInput: body.phone, ip: clientIp(req), secret: OTP_SECRET,
      });
      if (!out.ok) {
        logRefusal('send', out);
        return json(res, out.status, { error: out.error },
          out.retryAfterSec ? { 'Retry-After': String(out.retryAfterSec) } : {});
      }

      const text = `${out.code} is your ${brand.name} sign-in code. It expires in 5 minutes.`;
      if (plivo && DEMO_FROM_NUMBER) {
        try {
          await plivo.sendSms({ from: DEMO_FROM_NUMBER, to: out.phone, text });
        } catch (e) {
          console.error('[otp-sms]', maskPhone(out.phone), e.message);
          return json(res, 502, { error: 'Could not send the code. Please try again.' });
        }
      } else {
        // No SMS provider wired up yet: log it so local testing still works.
        // The code is never returned in the response.
        console.info(`[otp] ${maskPhone(out.phone)} code=${out.code} (no SMS provider configured)`);
      }
      return json(res, 200, { ok: true, phone: maskPhone(out.phone), expiresInSec: out.expiresInSec });
    }

    if (path === '/api/auth/otp/verify' && req.method === 'POST') {
      if (!OTP_SECRET) return json(res, 503, { error: 'Sign-in is not configured yet.' });
      const body = await takeBody(req, res);
      if (!body) return;

      const out = await auth.verifyOtp(pool, {
        phoneInput: body.phone, code: body.code,
        businessName: body.business, secret: OTP_SECRET,
      });
      if (!out.ok) {
        logRefusal('verify', out);
        return json(res, out.status, { error: out.error });
      }

      return json(res, 200, { ok: true, isNewAccount: out.isNewAccount }, {
        'Set-Cookie': sessionLib.buildCookie(out.token, { secure: SECURE_COOKIES }),
      });
    }

    if (path === '/logout') {
      if (!DEMO) await auth.revokeSession(pool, req.headers.cookie).catch(() => {});
      res.writeHead(302, {
        Location: '/',
        'Set-Cookie': sessionLib.clearCookie({ secure: SECURE_COOKIES }),
      });
      return res.end();
    }

    // ---------------------------------------------------- demo call
    if (path === '/api/demo/call' && req.method === 'POST') {
      const body = await takeBody(req, res);
      if (!body) return;

      const ip = clientIp(req);
      const gate = await demoGate.authorise(pool, {
        phoneInput: body.phone, businessName: body.business,
        language: body.language, isOwnNumber: body.own === true, ip,
      });
      if (!gate.ok) {
        return json(res, gate.status, { error: gate.error },
          gate.retryAfterSec ? { 'Retry-After': String(gate.retryAfterSec) } : {});
      }

      if (!plivo || !DEMO_FROM_NUMBER || !VOICE_PUBLIC_URL) {
        return json(res, 503, { error: 'Demo calling is not switched on yet.' });
      }

      // Record the request BEFORE dialling, so a provider error cannot be
      // retried in a loop to bypass the rate limit.
      const { rows } = await pool.query(
        `INSERT INTO demo_call (phone_e164, business_name, language, ip)
         VALUES ($1,$2,$3,$4) RETURNING id`,
        [gate.phone, gate.businessName, gate.language, ip]
      );
      const demoId = rows[0].id;

      const answerUrl = `${VOICE_PUBLIC_URL}/plivo/demo-answer`
        + `?lang=${encodeURIComponent(gate.language)}`
        + `&business=${encodeURIComponent(gate.businessName)}`
        + `&demo=${encodeURIComponent(demoId)}`;

      try {
        const call = await plivo.placeCall({
          from: DEMO_FROM_NUMBER, to: gate.phone, answerUrl, ringTimeout: 30,
        });
        await pool.query(
          `UPDATE demo_call SET status='placed', carrier_call_id=$2 WHERE id=$1`,
          [demoId, call.callUuid]
        );
        console.info(`[demo] placed to ${maskPhone(gate.phone)} lang=${gate.language}`);
        return json(res, 200, { ok: true });
      } catch (e) {
        await pool.query(`UPDATE demo_call SET status='failed' WHERE id=$1`, [demoId]);
        console.error('[demo]', maskPhone(gate.phone), e.message);
        return json(res, 502, { error: 'Could not place the call. Please try again shortly.' });
      }
    }

    // The host restarts an instance that fails this and keeps one that passes
    // in rotation, so it has to touch the database. A health check that only
    // proves the process is listening keeps a service with a dead connection
    // pool serving errors to customers.
    if (path === '/health') {
      if (DEMO) {
        return send(res, 200, JSON.stringify({ ok: true, demo: true }), 'application/json');
      }
      try {
        await pool.query('SELECT 1');
        return send(res, 200, JSON.stringify({ ok: true, demo: false }), 'application/json');
      } catch (e) {
        console.error('[health]', e.message);
        return send(res, 503, JSON.stringify({ ok: false, error: 'database' }), 'application/json');
      }
    }

    // ---------------------------------------------------- static
    // Only the demo audio, and only ever files that are already inside
    // PUBLIC_DIR. The name is matched against a strict pattern rather than
    // sanitised, so there is nothing for "..", a URL-encoded slash, a null
    // byte or a symlink name to slip through: anything not of the exact
    // shape "te-IN-07.mp3" or "manifest.json" is simply not a route.
    if (path.startsWith('/demo-audio/')) {
      const name = path.slice('/demo-audio/'.length);
      if (!/^(?:[a-z]{2}-[A-Z]{2}-\d{2}\.mp3|manifest\.json)$/.test(name)) {
        return send(res, 404, 'not found', 'text/plain');
      }
      const file = nodePath.join(PUBLIC_DIR, 'demo-audio', name);
      let data;
      try {
        data = fs.readFileSync(file);
      } catch {
        return send(res, 404, 'not found', 'text/plain');
      }
      const type = name.endsWith('.json') ? 'application/json' : 'audio/mpeg';
      // The clips are regenerated only by hand and are named per language and
      // turn, so a long cache is safe and keeps a replay off the network.
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': data.length,
        'Cache-Control': 'public, max-age=604800, immutable',
      });
      return res.end(req.method === 'HEAD' ? undefined : data);
    }

    // ---------------------------------------------------- pages
    if (path === '/') return send(res, 200, pages.landing());
    if (path === '/pricing') return send(res, 200, pages.pricing());

    if (path === '/demo') return send(res, 200, pages.demo());
    if (path === '/signup') return send(res, 200, pages.signup());

    if (path === '/dashboard') {
      if (DEMO) return send(res, 200, pages.dashboard(SAMPLE));
      const session = await auth.currentSession(pool, req.headers.cookie);
      if (!session) { res.writeHead(302, { Location: '/signup' }); return res.end(); }
      const data = await loadDashboard(session.workspaceId);
      return send(res, 200, pages.dashboard(data));
    }

    const policyPage = pages.policy(path.slice(1));
    if (policyPage) return send(res, 200, policyPage);

    if (path === '/recharge') {
      return send(res, 200, pages.layout({
        title: `Add coins — ${brand.name}`,
        body: `<section><div class="wrap"><div class="prose">
          <h1>Add coins</h1>
          <p>Not wired up yet. This route is where the Razorpay checkout goes.</p>
          <p><a class="btn" href="/">Back to home</a></p>
        </div></div></section>`,
      }));
    }

    return send(res, 404, pages.layout({
      title: `Not found — ${brand.name}`,
      body: `<section><div class="wrap"><div class="prose"><h1>Not found</h1>
        <p>That page does not exist. <a href="/">Back to home</a>.</p></div></div></section>`,
    }));
  } catch (err) {
    console.error('[web]', err.message);
    return send(res, 500, 'Something went wrong.', 'text/plain');
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.info(`${brand.name} storefront on :${PORT}${DEMO ? ' (no DATABASE_URL: sample dashboard data)' : ''}`);
  });
}

module.exports = { server, pool };
