'use strict';
/**
 * Places a call against the real voice service, with local stand-ins for the
 * three vendors, and prints what happened.
 *
 *   node apps/voice/tools/demo-call.js
 *
 * Everything the product owns runs for real: the HTTP server, the WebSocket,
 * the Plivo event protocol, the G.711 codec, resampling, turn detection,
 * barge-in, prompt assembly and the provider clients. Only Plivo, Sarvam and
 * the model are local, because reaching the real ones needs a carrier account
 * and keys. The caller's audio is genuine mu-law that the VAD has to judge on
 * its energy, not a flag saying "this is speech".
 */

const http = require('node:http');
const { WebSocketServer, WebSocket } = require('ws');
const { spawn } = require('node:child_process');
const audio = require('../../../packages/core/src/audio');

const FRAME_MS = 20;

// What the real vendors cost, so the pipeline's own shape is measured against
// something lifelike rather than against stand-ins that answer instantly.
// Override to explore: STT_MS=200 LLM_MS=600 node apps/voice/tools/demo-call.js
//
// The speech numbers are measured against Sarvam bulbul:v3, three runs each at
// 10 to 49 characters of Telugu, after a warm-up: roughly a 600ms fixed cost
// plus 15ms per character, and about 80ms of audio per character. They were
// guesses before (180ms + 6ms/char) and the guess was out by 5x, which made
// synthesis look like a rounding error when it is in fact the longest step in
// a turn. The transcriber and model figures are still estimates.
const VENDOR = {
  sttFinalMs: Number(process.env.STT_MS || 120),   // flush -> final transcript (estimated)
  llmMs:      Number(process.env.LLM_MS || 450),   // request -> full completion (estimated)
  ttsMsPerChar: Number(process.env.TTS_MS_PER_CHAR || 15),  // measured
  ttsFloorMs: Number(process.env.TTS_FLOOR_MS || 600),      // measured, additive
  // A model does not produce its reply all at once: it spends a while before
  // the first token (prefill), then emits the rest at a fairly steady rate.
  // Where that boundary falls decides how much a streamed reply can win.
  llmTtftFraction: Number(process.env.LLM_TTFT_FRACTION || 0.3),
};
const FRAME_SAMPLES = (8000 * FRAME_MS) / 1000;   // 160

// What the caller says, in order. The fake transcriber hands these back as the
// VAD closes each turn, so the words are scripted but the turn boundaries are
// decided by the real detector from real audio energy.
const CALLER_TURNS = [
  { text: 'నమస్కారం, cleaning appointment కావాలి',    lang: 'te-IN' },
  { text: 'Tuesday morning పర్వాలేదా?',                lang: 'te-IN' },
  { text: 'నా పేరు లక్ష్మి. అదే బుక్ చెయ్యండి',        lang: 'te-IN' },
  { text: 'సరే, thank you. బై',                        lang: 'te-IN' },
];

// What the model replies, in order, including the tool calls.
const AGENT_TURNS = [
  { content: 'తప్పకుండా! ఏ రోజు మీకు వీలవుతుంది?' },
  { content: 'Tuesday ఉదయం 11 గంటలకు ఖాళీ ఉంది. బుక్ చేయమంటారా?' },
  { content: 'లక్ష్మి గారు, మంగళవారం ఉదయం 11కి బుక్ చేశాను.',
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'book_appointment',
      arguments: JSON.stringify({ person_name: 'Lakshmi', starts_at_iso: '2026-12-08T11:00:00+05:30',
        notes: 'Cleaning' }) } }] },
  { content: 'ధన్యవాదాలు! మంచి రోజు కావాలి.',
    tool_calls: [{ id: 'c2', type: 'function', function: { name: 'end_call',
      arguments: JSON.stringify({ outcome: 'booked' }) } }] },
];

const log = (tag, msg) => console.log(`  ${String(tag).padEnd(9)} ${msg}`);
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

// ---------------------------------------------------------------- the vendors

/** Sarvam realtime speech-to-text: a WebSocket that answers a flush with a transcript. */
function startStt() {
  const srv = http.createServer();
  const wss = new WebSocketServer({ server: srv });
  const state = { turn: 0, pcmBytes: 0, sawKey: false, flushes: 0, speechPending: false };
  wss.on('connection', (ws, req) => {
    state.sawKey = Boolean(req.headers['api-subscription-key']);
    state.query = req.url;
    ws.on('message', (raw, isBinary) => {
      if (isBinary) {
        state.pcmBytes += raw.length;
        // A transcriber finalises words, not bytes. Silence carries no words,
        // so a flush behind nothing but silence has nothing to answer with.
        const pcm = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2));
        let sum = 0;
        for (let i = 0; i < pcm.length; i++) sum += (pcm[i] / 32768) ** 2;
        if (pcm.length && Math.sqrt(sum / pcm.length) >= 0.02) state.speechPending = true;
        return;
      }
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.event === 'flush') {
        // A real transcriber finalises the audio it has buffered. Audio already
        // committed by an earlier flush is gone, so a flush with nothing new
        // behind it has nothing to answer with.
        state.flushes++;
        if (!state.speechPending) return;
        state.speechPending = false;
        const t = CALLER_TURNS[state.turn++];
        if (!t) return;
        setTimeout(() => {
          if (ws.readyState !== 1) return;
          ws.send(JSON.stringify({ data: { transcript: t.text, language_code: t.lang, is_final: true } }));
        }, VENDOR.sttFinalMs);
      }
    });
  });
  return listen(srv).then((port) => ({ port, state }));
}

/** Sarvam text-to-speech: real WAV bytes, long enough to be worth interrupting. */
function startTts() {
  const state = { calls: [] };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const { text, target_language_code: lang } = JSON.parse(body || '{}');
      state.calls.push({ text, lang, at: Date.now(), key: req.headers['api-subscription-key'] });
      // Telugu runs about 80ms of audio per character, measured.
      const samples = Math.round(16000 * Math.max(0.4, text.length * 0.08));
      const pcm = Buffer.alloc(samples * 2);
      for (let i = 0; i < samples; i++) {
        pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / 16000) * 8000), i * 2);
      }
      // A fixed cost per request plus a per-character one, which is the shape
      // the measurements show — not a floor the short chunks hide under.
      const cost = VENDOR.ttsFloorMs + Math.round(text.length * VENDOR.ttsMsPerChar);
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ audios: [wav(pcm, 16000).toString('base64')] }));
      }, cost);
    });
  });
  return listen(srv).then((port) => ({ port, state }));
}

/** The conversation model, OpenAI chat-completions shaped. */
function startLlm() {
  const state = { turn: 0, requests: [], streamed: 0 };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const parsed = JSON.parse(body || '{}');
      state.requests.push(parsed);
      const reply = AGENT_TURNS[state.turn++] || { content: 'సరే.' };

      if (!parsed.stream) {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...reply } }] }));
        }, VENDOR.llmMs);
        return;
      }

      // Stream it the way an OpenAI-shaped endpoint does: time to first token,
      // then word-sized deltas paced over the rest of the budget.
      state.streamed++;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const send = (delta) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);

      const text = reply.content || '';
      const words = text.match(/\S+\s*/g) || [];
      const ttft = VENDOR.llmMs * VENDOR.llmTtftFraction;
      const perChar = text.length ? (VENDOR.llmMs - ttft) / text.length : 0;

      await sleep(ttft);
      for (const w of words) {
        if (res.writableEnded) return;
        send({ content: w });
        await sleep(perChar * w.length);
      }
      // A tool call is only usable once whole, so it arrives at the end.
      for (const [index, tc] of (reply.tool_calls || []).entries()) {
        send({ tool_calls: [{ index, id: tc.id, type: 'function', function: tc.function }] });
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  return listen(srv).then((port) => ({ port, state }));
}


function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// ---------------------------------------------------------------- the carrier

/** One 20ms mu-law frame. Speech is shaped noise; silence is silence. */
function frame(kind) {
  const pcm = new Int16Array(FRAME_SAMPLES);
  if (kind === 'speech') {
    for (let i = 0; i < FRAME_SAMPLES; i++) pcm[i] = Math.round((Math.random() * 2 - 1) * 5200);
  }
  return Buffer.from(audio.pcm16ToMulaw(pcm));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// How fast the caller's audio is fed in. The bridge measures time by frame
// count, so a fast feed exercises the same logic in less wall-clock time — but
// it also compresses the silence the agent is meant to be working during, which
// hides any overlap the pipeline achieves. REALTIME=1 feeds at the rate a
// carrier does, which is the only way to measure what a caller would feel.
const REALTIME = process.env.REALTIME === '1';
const FEED_MS = REALTIME ? FRAME_MS : 2;

async function send(ws, kind, ms) {
  for (let t = 0; t < ms; t += FRAME_MS) {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ event: 'media', media: { payload: frame(kind).toString('base64') } }));
    await sleep(FEED_MS);
  }
}

// ---------------------------------------------------------------- the call

(async () => {
  console.log('\nstarting the stand-in vendors');
  const [stt, tts, llm] = await Promise.all([startStt(), startTts(), startLlm()]);
  log('stt', `ws://127.0.0.1:${stt.port}`);
  log('tts', `http://127.0.0.1:${tts.port}`);
  log('model', `http://127.0.0.1:${llm.port}`);

  const PORT = 8099;
  const srv = spawn(process.execPath, [__dirname + '/../src/server.js'], {
    cwd: __dirname + '/..',
    env: { ...process.env,
      VOICE_PORT: String(PORT),
      SARVAM_API_KEY: 'local-demo-key',
      LLM_API_KEY: 'local-demo-key',
      SARVAM_STT_ENDPOINT: `ws://127.0.0.1:${stt.port}`,
      SARVAM_TTS_ENDPOINT: `http://127.0.0.1:${tts.port}`,
      LLM_ENDPOINT: `http://127.0.0.1:${llm.port}`,
      DATABASE_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const serverLines = [];
  srv.stdout.on('data', (d) => serverLines.push(...String(d).trim().split('\n')));
  srv.stderr.on('data', (d) => serverLines.push(...String(d).trim().split('\n')));
  await sleep(1200);

  console.log('\nthe carrier dials in');
  const url = `ws://127.0.0.1:${PORT}/stream?demo=42&lang=te-IN&business=${encodeURIComponent('Ravi Dental Care')}`;
  const ws = new WebSocket(url);
  const out = { playAudio: 0, clearAudio: 0, bytes: 0, firstAt: null, utterances: [] };
  const t0 = Date.now();
  const latencies = [];
  // When the carrier would finish playing everything handed to it so far. The
  // agent sends a reply a sentence at a time, so an utterance is a run of
  // frames, not one: each is queued behind whatever is still playing.
  let playbackEnd = 0;
  // Arrival time of every frame, in order. A turn's reply is the first frame
  // after the caller stopped talking, which needs the index, not a queue: a
  // queue cannot tell a new reply from a later sentence of the previous one.
  const frameAt = [];

  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.event === 'playAudio') {
      const bytes = Buffer.from(m.media.payload, 'base64').length;
      out.playAudio++;
      out.bytes += bytes;
      // mu-law at 8 kHz is one byte per sample, so bytes are milliseconds / 8.
      const ms = Math.round(bytes / 8);
      out.utterances.push({ at: Date.now() - t0, ms });
      if (!out.firstAt) out.firstAt = Date.now();
      frameAt.push(Date.now());
      playbackEnd = Math.max(playbackEnd, Date.now()) + ms;
    } else if (m.event === 'clearAudio') {
      out.clearAudio++;
      playbackEnd = Date.now();     // the carrier drops what it had buffered
    }
  });

  /** Poll a condition rather than race a single event. */
  async function until(fn, timeoutMs = 5000, stepMs = 25) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > deadline) return null;
      await sleep(stepMs);
    }
  }

  /**
   * Wait for the frame at `index` and report when it arrived. Indexing by
   * arrival order is what makes a reply distinguishable from a trailing
   * sentence of the utterance before it.
   */
  const frameArrival = async (index, timeoutMs = 5000) =>
    (await until(() => (frameAt.length > index ? frameAt[index] : null), timeoutMs));

  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  log('ws', 'connected to /stream');

  ws.send(JSON.stringify({ event: 'start', start: { streamId: 'demo-stream-1', callId: 'demo-call-1' } }));
  log('->', 'start');

  await frameArrival(0);
  log('<-', `greeting starts ${out.firstAt - t0}ms after start`);

  // A caller who talks before the queued audio has played out is interrupting,
  // whether they meant to or not. Re-read playbackEnd as it moves: later
  // sentences of the same reply arrive while the earlier ones are playing.
  const waitForSilence = async () => {
    for (;;) {
      const left = playbackEnd - Date.now();
      if (left <= 0) return;
      await sleep(left);
    }
  };

  for (let i = 0; i < CALLER_TURNS.length; i++) {
    console.log(`\nturn ${i + 1}`);

    if (i === 1) {
      // Deliberately talk over the agent, while its audio is still playing.
      const left = playbackEnd - Date.now();
      log('->', `caller cuts in with ${Math.max(0, left)}ms of the agent's reply still to play`);
      const clears = out.clearAudio;
      await send(ws, 'speech', 400);
      const cleared = await until(() => out.clearAudio > clears, 2000);
      log('<-', cleared
        ? 'clearAudio — the carrier is told to drop what it buffered'
        : 'NO clearAudio (barge-in missed)');
    } else {
      await waitForSilence();
      log('->', 'caller waits for the agent to finish, then speaks');
    }

    await send(ws, 'speech', 600);
    // The clock the caller actually feels starts the moment they stop talking.
    // Everything the agent has sent by now belongs to an earlier utterance.
    const stoppedTalkingAt = Date.now();
    const seen = frameAt.length;
    await send(ws, 'silence', 900);

    const arrivedAt = await frameArrival(seen);
    if (arrivedAt) {
      const waited = arrivedAt - stoppedTalkingAt;
      latencies.push(waited);
      log('<-', `agent starts replying after ${waited}ms of silence from the caller's point of view`);
    } else {
      log('<-', 'no reply before timeout');
    }
  }

  // Hear the agent out before hanging up. A fixed pause cut the closing line
  // off mid-sentence, because a reply is sent a sentence at a time now: the
  // first one arriving is not the reply being over.
  await waitForSilence();
  await sleep(200);
  ws.send(JSON.stringify({ event: 'stop' }));
  log('->', 'stop');
  await sleep(400);
  ws.close();
  await sleep(200);
  srv.kill();

  console.log('\n─── what actually happened ───');
  log('stt', `${stt.state.pcmBytes} bytes of 16 kHz PCM received, auth header ${stt.state.sawKey ? 'present' : 'MISSING'}`);
  log('stt', `query: ${stt.state.query}`);
  log('tts', `${tts.state.calls.length} syntheses`);
  for (const c of tts.state.calls) log('', `  "${c.text.slice(0, 58)}${c.text.length > 58 ? '…' : ''}" [${c.lang}]`);
  log('model', `${llm.state.requests.length} calls`);
  const last = llm.state.requests[llm.state.requests.length - 1];
  if (last) {
    log('model', `final prompt: ${last.messages.length} messages, tools: ${last.tools.map((t) => t.function.name).join(', ')}`);
    log('model', `system prompt mentions disclosure: ${/Never deny being an AI/.test(last.messages[0].content)}`);
  }
  log('carrier', `${out.playAudio} playAudio frames, ${out.clearAudio} clearAudio`);
  log('timing', `first audio to caller ${out.firstAt - t0}ms after start`);
  if (latencies.length) {
    const sorted = [...latencies].sort((a, b) => a - b);
    const mean = Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length);
    log('latency', `caller waits: ${latencies.map((n) => n + 'ms').join(', ')}`);
    log('latency', `mean ${mean}ms, worst ${sorted[sorted.length - 1]}ms`);
    if (REALTIME) {
      log('budget', 'audio fed at carrier rate, so this is what a caller feels, '
        + 'hangover included');
    } else {
      // Frames are fed 10x faster than real time, so the hangover elapses in a
      // tenth of its real length and the work meant to overlap it cannot. This
      // number is the pipeline, not the wait. REALTIME=1 measures the wait.
      log('budget', `pipeline only, with the hangover compressed 10x. `
        + `Run with REALTIME=1 for what a caller feels.`);
    }
    log('budget', `vendors account for ${VENDOR.sttFinalMs}ms stt + ${VENDOR.llmMs}ms model + tts`);
  }
  console.log('\n  server said:');
  for (const l of serverLines) console.log(`    ${l}`);
  process.exit(0);
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
