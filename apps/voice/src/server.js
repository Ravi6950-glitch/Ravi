'use strict';
// Voice service. Holds the long-lived carrier WebSockets, so this must run on a
// persistent process: a serverless function cannot keep an audio socket open.

const http = require('node:http');
const { WebSocketServer } = require('ws');
const { Pool } = require('pg');

const { CallBridge } = require('./bridge');
const { SarvamSttStream } = require('./providers/sarvam-stt');
const { SarvamTts } = require('./providers/sarvam-tts');
const { ConversationModel } = require('./providers/llm');
const billing = require('../../../packages/core/src/billing/ledger');

const PORT = Number(process.env.VOICE_PORT || 8080);
const PUBLIC_WSS = process.env.VOICE_PUBLIC_WSS || `wss://localhost:${PORT}/stream`;

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const tts = new SarvamTts({ apiKey: process.env.SARVAM_API_KEY });
const llm = new ConversationModel({
  apiKey: process.env.LLM_API_KEY,
  model: process.env.LLM_MODEL || 'gpt-4o-mini',
});

// ------------------------------------------------------------------ data access

async function loadAgentForNumber(e164) {
  const { rows } = await pool.query(
    `SELECT a.*, w.name AS business_name, w.id AS workspace_id
       FROM phone_number pn
       JOIN agent a     ON a.id = pn.agent_id
       JOIN workspace w ON w.id = pn.workspace_id
      WHERE pn.e164 = $1 AND a.is_active`,
    [e164]
  );
  return rows[0] || null;
}

async function walletBalance(workspaceId) {
  const { rows } = await pool.query(
    'SELECT balance_paise FROM wallet WHERE workspace_id = $1', [workspaceId]
  );
  return rows[0] ? Number(rows[0].balance_paise) : 0;
}

async function persistCall(agent, summary) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cost = billing.callCostPaise({
      answeredSeconds: summary.answeredSeconds,
      answered: summary.answered,
      tierId: agent.voice_tier,
    });

    const { rows } = await client.query(
      `INSERT INTO call (workspace_id, agent_id, carrier_call_id, direction,
                         from_e164, to_e164, status, answered_at, ended_at,
                         answered_seconds, voice_tier, billed_paise,
                         detected_lang, outcome)
       VALUES ($1,$2,$3,'inbound',$4,$5,$6,now(),now(),$7,$8,$9,$10,$11)
       ON CONFLICT (carrier_call_id) DO UPDATE
         SET answered_seconds = EXCLUDED.answered_seconds,
             billed_paise     = EXCLUDED.billed_paise,
             outcome          = EXCLUDED.outcome,
             status           = EXCLUDED.status
       RETURNING id`,
      [agent.workspace_id, agent.id, summary.carrierCallId,
       summary.fromE164 || 'unknown', summary.toE164 || 'unknown',
       summary.answered ? 'completed' : 'no_answer',
       summary.answeredSeconds, agent.voice_tier, cost,
       summary.detectedLang, summary.outcome]
    );
    const callId = rows[0].id;

    for (const t of summary.transcript) {
      await client.query(
        `INSERT INTO call_turn (call_id, seq, speaker, text, lang, llm_ms, tts_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (call_id, seq) DO NOTHING`,
        [callId, t.seq, t.speaker, t.text, t.lang, t.llmMs || null, t.ttsMs || null]
      );
    }

    // Debit in the same transaction as the call row. Keyed on the carrier call
    // id so a reconnect or a replayed stop event cannot bill the call twice.
    await client.query(
      'SELECT post_wallet_entry($1,$2,$3,$4,$5)',
      [agent.workspace_id, `call:${summary.carrierCallId || callId}`,
       'call_debit', -cost,
       JSON.stringify({ callId, answeredSeconds: summary.answeredSeconds })]
    );

    await client.query('COMMIT');
    return { callId, cost };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ------------------------------------------------------------------ http

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }

  // Plivo fetches this when a call lands. The XML tells it to open the audio
  // socket back to us. keepCallAlive stops the call dropping when a stream ends.
  if (url.pathname === '/plivo/answer') {
    const to = url.searchParams.get('To') || '';
    const agent = await loadAgentForNumber(to).catch(() => null);

    if (!agent) {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(
        `<?xml version="1.0" encoding="UTF-8"?><Response><Speak>This number is not configured.</Speak><Hangup/></Response>`
      );
    }

    const balance = await walletBalance(agent.workspace_id);
    const gate = billing.canStartCall({ balancePaise: balance, tierId: agent.voice_tier });
    if (!gate.allowed) {
      // Refuse rather than run a call we cannot charge for.
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(
        `<?xml version="1.0" encoding="UTF-8"?><Response><Speak>This service is temporarily unavailable. Please call again later.</Speak><Hangup/></Response>`
      );
    }

    res.writeHead(200, { 'Content-Type': 'application/xml' });
    return res.end(
      `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000" streamTimeout="600">${PUBLIC_WSS}?to=${encodeURIComponent(to)}</Stream>
</Response>`
    );
  }

  res.writeHead(404).end();
});

// ------------------------------------------------------------------ websocket

const wss = new WebSocketServer({ server, path: '/stream' });

wss.on('connection', async (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const to = url.searchParams.get('to');

  const agent = await loadAgentForNumber(to).catch(() => null);
  if (!agent) { ws.close(); return; }

  const stt = new SarvamSttStream({
    apiKey: process.env.SARVAM_API_KEY,
    language: agent.primary_lang,
    model: process.env.SARVAM_STT_MODEL || 'saaras:v4',
  });

  const bridge = new CallBridge({
    ws, agent, businessName: agent.business_name, stt, tts, llm,
  });

  bridge.on('book_appointment', async (args) => {
    await pool.query(
      `INSERT INTO appointment (workspace_id, person_name, person_phone, starts_at, notes)
       VALUES ($1,$2,$3,$4,$5)`,
      [agent.workspace_id, args.person_name, to, args.starts_at_iso, args.notes || null]
    ).catch((e) => console.error('[appointment]', e.message));
  });

  bridge.on('finished', async (summary) => {
    try {
      const { cost } = await persistCall(agent, summary);
      console.info(`[call] ${summary.carrierCallId} ${summary.answeredSeconds}s billed ${cost} paise (${summary.reason})`);
    } catch (e) {
      console.error('[persist]', e.message);
    }
  });

  bridge.start();
});

if (require.main === module) {
  server.listen(PORT, () => console.info(`voice service on :${PORT}`));
}

module.exports = { server, loadAgentForNumber, persistCall };
