'use strict';
// Storefront and dashboard. Deliberately plain Node: no build step, so this
// deploys to any host with `node src/server.js`.

const http = require('node:http');
const { Pool } = require('pg');

const brand = require('../../../brand.config');
const pages = require('./pages');
const { verifySignature, parsePaymentEvent } = require('./razorpay');

const PORT = Number(process.env.WEB_PORT || 3000);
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
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function loadDashboard(workspaceId) {
  if (DEMO) return SAMPLE;
  const [{ rows: w }, { rows: calls }, { rows: s }] = await Promise.all([
    pool.query('SELECT balance_paise FROM wallet WHERE workspace_id = $1', [workspaceId]),
    pool.query(
      `SELECT created_at, from_e164, detected_lang, outcome, status, answered_seconds, billed_paise
         FROM call WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 50`, [workspaceId]),
    pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE outcome = 'booked')::int  AS booked,
              count(*) FILTER (WHERE outcome = 'handoff')::int AS handoff
         FROM call WHERE workspace_id = $1 AND created_at >= current_date`, [workspaceId]),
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

      const raw = await readRawBody(req);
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

    if (path === '/health') {
      return send(res, 200, JSON.stringify({ ok: true, demo: DEMO }), 'application/json');
    }

    // ---------------------------------------------------- pages
    if (path === '/') return send(res, 200, pages.landing());
    if (path === '/pricing') return send(res, 200, pages.pricing());

    if (path === '/dashboard') {
      const workspaceId = url.searchParams.get('workspace');
      const data = await loadDashboard(workspaceId);
      return send(res, 200, pages.dashboard(data));
    }

    const policyPage = pages.policy(path.slice(1));
    if (policyPage) return send(res, 200, policyPage);

    if (path === '/signup' || path === '/demo' || path === '/recharge') {
      return send(res, 200, pages.layout({
        title: `${path === '/demo' ? 'Hear it call you' : 'Start free'} — ${brand.name}`,
        body: `<section><div class="wrap"><div class="prose">
          <h1>${path === '/demo' ? 'Hear it call you' : path === '/recharge' ? 'Add coins' : 'Start free'}</h1>
          <p>Not wired up yet. This route is where the ${
            path === '/demo' ? 'enter-your-number demo call' :
            path === '/recharge' ? 'Razorpay checkout' : 'phone-OTP signup'
          } goes.</p>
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

module.exports = { server };
