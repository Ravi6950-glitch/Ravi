'use strict';
// Drives CallBridge with fake carrier and fake providers, so the call flow is
// exercised without touching Plivo, Sarvam or an LLM.

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');

const { CallBridge } = require('../src/bridge');
const { pcm16ToMulaw } = require('../../../packages/core/src/audio');
const { stripWavHeader } = require('../src/providers/sarvam-tts');

// ------------------------------------------------------------------ fakes

class FakeWs extends EventEmitter {
  constructor() { super(); this.readyState = 1; this.sent = []; this.closed = false; }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; this.readyState = 3; this.emit('close'); }
  events(name) { return this.sent.filter((m) => m.event === name); }
}

class FakeStt extends EventEmitter {
  constructor() { super(); this.written = 0; this.flushes = 0; this.closedCount = 0; }
  connect() { this.connected = true; return this; }
  write(buf) { this.written += buf.length; }
  flush() { this.flushes++; }
  close() { this.closedCount++; }
}

class FakeTts {
  constructor() { this.calls = []; }
  async synthesize({ text, language, tier }) {
    this.calls.push({ text, language, tier });
    const samples = new Int16Array(160);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.round(4000 * Math.sin(i / 4));
    return {
      pcm: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength),
      sampleRate: 16000, chars: text.length, ms: 42,
    };
  }
}

class FakeLlm {
  constructor(scripted = []) { this.scripted = scripted; this.calls = []; }
  async reply({ messages }) {
    this.calls.push(messages[messages.length - 1]);
    const next = this.scripted.shift() || { text: 'Okay.', toolCalls: [] };
    const out = { ms: 30, toolCalls: [], ...next };
    // A provider that does not stream reports its whole reply as unsaid.
    return { tail: out.text, ...out };
  }
}

function agentFixture(over = {}) {
  return {
    id: 'agent-1', workspace_id: 'ws-1', name: 'Priya',
    voice_tier: 'boost', voice_id: 'voice-x',
    primary_lang: 'te-IN', fallback_langs: ['hi-IN', 'en-IN'],
    system_prompt: 'Sunrise Clinic. Open 9am to 8pm.',
    greeting: 'Hello, how can I help you?',
    disclosure: 'This call is handled by an AI assistant and may be recorded.',
    handoff_number: '+919000000000', direction: 'inbound', is_active: true,
    ...over,
  };
}

function build(scripted = []) {
  const ws = new FakeWs(), stt = new FakeStt(), tts = new FakeTts(), llm = new FakeLlm(scripted);
  const bridge = new CallBridge({
    ws, agent: agentFixture(), businessName: 'Sunrise Clinic', stt, tts, llm,
    logger: { info() {}, error() {}, warn() {} },
  });
  bridge.start();
  return { ws, stt, tts, llm, bridge };
}

const speechFrame = () => pcm16ToMulaw(
  Int16Array.from({ length: 160 }, (_, i) => Math.round(9000 * Math.sin(i / 3)))
);
const silenceFrame = () => pcm16ToMulaw(new Int16Array(160));

function sendMedia(ws, frame, count) {
  for (let i = 0; i < count; i++) {
    ws.emit('message', Buffer.from(JSON.stringify({
      event: 'media', media: { payload: frame.toString('base64') },
    })));
  }
}
const startCall = (ws) => ws.emit('message', Buffer.from(JSON.stringify({
  event: 'start', start: { streamId: 'st-1', callId: 'call-abc' },
})));
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ tests

test('the disclosure is spoken before anything else', async () => {
  const { ws, tts } = build();
  startCall(ws);
  await tick();
  // The opening line is spoken a sentence at a time, so the disclosure and the
  // greeting are separate requests. What matters is the order: the disclosure
  // is synthesised and sent first, and the greeting cannot overtake it.
  assert.ok(tts.calls.length >= 1, 'nothing was spoken');
  assert.ok(tts.calls[0].text.startsWith('This call is handled by an AI assistant'),
    `got: ${tts.calls[0].text}`);
  assert.ok(tts.calls.map((c) => c.text).join(' ').includes('how can I help you'),
    'greeting must follow the disclosure');
});

test('the disclosure cannot be dropped by a prompt edit', () => {
  // It is a separate column read by the bridge, not a line in system_prompt.
  const { bridge } = build();
  assert.ok(bridge.agent.disclosure.length > 0);
  assert.ok(!bridge.agent.system_prompt.includes('AI assistant'));
});

test('caller audio is forwarded to speech-to-text, upsampled to 16 kHz', async () => {
  const { ws, stt } = build();
  startCall(ws);
  sendMedia(ws, speechFrame(), 5);
  // 160 mu-law bytes -> 320 samples at 16 kHz -> 640 bytes per frame.
  assert.strictEqual(stt.written, 5 * 640);
});

test('speech then silence produces one model call and one reply', async () => {
  const { ws, stt, tts, llm, bridge } = build([{ text: 'Sure, tomorrow at 5 PM works.' }]);
  startCall(ws);
  await tick(60);
  bridge.agentSpeaking = false;              // greeting finished playing
  bridge.detector.setAgentSpeaking(false);

  stt.emit('final', { text: 'I need an appointment', lang: 'te-IN' });
  sendMedia(ws, speechFrame(), 25);          // 500ms of speech
  sendMedia(ws, silenceFrame(), 40);         // 800ms of silence -> end of turn
  await tick(60);

  assert.strictEqual(llm.calls.length, 1, 'model called exactly once');
  assert.strictEqual(llm.calls[0].content, 'I need an appointment');
  assert.ok(stt.flushes >= 1, 'stt must be flushed at end of turn');
  const spoken = tts.calls.map((c) => c.text);
  assert.ok(spoken.includes('Sure, tomorrow at 5 PM works.'), `spoken: ${JSON.stringify(spoken)}`);
});

test('audio sent to the carrier is mu-law base64 at 8 kHz', async () => {
  const { ws } = build();
  startCall(ws);
  await tick();
  const play = ws.events('playAudio');
  assert.ok(play.length >= 1, 'nothing reached the carrier');
  assert.strictEqual(play[0].media.contentType, 'audio/x-mulaw');
  assert.strictEqual(play[0].media.sampleRate, 8000);
  const bytes = Buffer.from(play[0].media.payload, 'base64');
  assert.strictEqual(bytes.length, 80, '160 samples at 16 kHz -> 80 at 8 kHz');
});

test('a caller interrupting triggers clearAudio', async () => {
  const { ws, bridge } = build();
  startCall(ws);
  await tick(5);
  assert.strictEqual(bridge.agentSpeaking, true, 'agent should hold the floor after greeting');
  sendMedia(ws, speechFrame(), 15);          // 300ms over the agent
  assert.strictEqual(ws.events('clearAudio').length, 1, 'must flush carrier buffer on barge-in');
  assert.strictEqual(bridge.agentSpeaking, false);
});

test('silence during the greeting is not an interruption', async () => {
  const { ws } = build();
  startCall(ws);
  await tick(5);
  sendMedia(ws, silenceFrame(), 50);
  assert.strictEqual(ws.events('clearAudio').length, 0);
});

test('a booking tool call raises an appointment event', async () => {
  const { ws, stt, bridge } = build([{
    text: 'Booked for 5 PM.',
    toolCalls: [{
      id: 't1',
      function: {
        name: 'book_appointment',
        arguments: JSON.stringify({ person_name: 'Rahul', starts_at_iso: '2026-12-06T17:00:00+05:30' }),
      },
    }],
  }]);
  const booked = [];
  bridge.on('book_appointment', (a) => booked.push(a));

  startCall(ws);
  await tick(60);
  bridge.agentSpeaking = false; bridge.detector.setAgentSpeaking(false);
  stt.emit('final', { text: 'Tomorrow 5 PM please', lang: 'te-IN' });
  sendMedia(ws, speechFrame(), 25);
  sendMedia(ws, silenceFrame(), 40);
  await tick(80);

  assert.strictEqual(booked.length, 1);
  assert.strictEqual(booked[0].person_name, 'Rahul');
  assert.strictEqual(bridge.outcome, 'booked');
});

test('a transfer ends the call and reports the handoff number', async () => {
  const { ws, stt, bridge } = build([{
    text: '',
    toolCalls: [{ id: 't2', function: { name: 'transfer_to_human', arguments: '{"reason":"medical"}' } }],
  }]);
  const transfers = []; const finished = [];
  bridge.on('transfer', (t) => transfers.push(t));
  bridge.on('finished', (s) => finished.push(s));

  startCall(ws);
  await tick(60);
  bridge.agentSpeaking = false; bridge.detector.setAgentSpeaking(false);
  stt.emit('final', { text: 'I have chest pain', lang: 'en-IN' });
  sendMedia(ws, speechFrame(), 25);
  sendMedia(ws, silenceFrame(), 40);
  await tick(100);

  assert.strictEqual(transfers.length, 1);
  assert.strictEqual(transfers[0].to, '+919000000000');

  // The call is handed over only once "let me put you through" has played, so
  // the teardown trails the transfer event rather than racing it.
  for (let i = 0; i < 60 && finished.length === 0; i++) await tick(25);
  assert.strictEqual(finished.length, 1);
  assert.strictEqual(bridge.outcome, 'handoff');
});

test('a model failure never leaves the caller in silence', async () => {
  const { ws, stt, tts, bridge } = build();
  bridge.llm = { async reply() { throw new Error('upstream 500'); } };
  startCall(ws);
  await tick(60);
  bridge.agentSpeaking = false; bridge.detector.setAgentSpeaking(false);
  stt.emit('final', { text: 'hello', lang: 'en-IN' });
  sendMedia(ws, speechFrame(), 25);
  sendMedia(ws, silenceFrame(), 40);
  await tick(80);
  const spoken = tts.calls.map((c) => c.text).join(' ');
  assert.ok(/say it once more/.test(spoken), `expected a recovery line, got: ${spoken}`);
});

test('the VAD firing on noise does not call the model', async () => {
  const { ws, llm, bridge } = build();
  startCall(ws);
  await tick(60);
  bridge.agentSpeaking = false; bridge.detector.setAgentSpeaking(false);
  // No transcript arrived, so there is nothing to answer.
  sendMedia(ws, speechFrame(), 25);
  sendMedia(ws, silenceFrame(), 40);
  await tick(60);
  assert.strictEqual(llm.calls.length, 0);
});

test('answeredSeconds is zero for a call that never connected', () => {
  const { bridge } = build();
  assert.strictEqual(bridge.answeredSeconds(), 0);
  let summary;
  bridge.on('finished', (s) => { summary = s; });
  bridge.finish('no_answer');
  assert.strictEqual(summary.answered, false);
  assert.strictEqual(summary.answeredSeconds, 0);
});

test('stop from the carrier finishes the call once and closes stt', async () => {
  const { ws, stt, bridge } = build();
  const finished = [];
  bridge.on('finished', (s) => finished.push(s));
  startCall(ws);
  await tick(20);
  ws.emit('message', Buffer.from(JSON.stringify({ event: 'stop' })));
  ws.emit('message', Buffer.from(JSON.stringify({ event: 'stop' })));  // duplicate
  assert.strictEqual(finished.length, 1, 'finish must be idempotent');
  assert.strictEqual(stt.closedCount, 1);
  assert.strictEqual(finished[0].answered, true);
});

test('transcript records both speakers in order with timings', async () => {
  const { ws, stt, bridge } = build([{ text: 'Yes, 5 PM is free.' }]);
  startCall(ws);
  await tick(60);
  bridge.agentSpeaking = false; bridge.detector.setAgentSpeaking(false);
  stt.emit('final', { text: 'Is 5 PM free?', lang: 'te-IN' });
  sendMedia(ws, speechFrame(), 25);
  sendMedia(ws, silenceFrame(), 40);
  await tick(80);

  const t = bridge.transcript;
  assert.ok(t.length >= 3, `expected disclosure + caller + agent, got ${t.length}`);
  assert.strictEqual(t[0].speaker, 'system');
  const caller = t.find((x) => x.speaker === 'caller');
  const agent = t.find((x) => x.speaker === 'agent');
  assert.strictEqual(caller.text, 'Is 5 PM free?');
  assert.strictEqual(agent.text, 'Yes, 5 PM is free.');
  assert.strictEqual(typeof agent.ttsMs, 'number');
  assert.deepStrictEqual(t.map((x) => x.seq), t.map((_, i) => i), 'seq must be dense and ordered');
});

test('prompt history is trimmed so latency does not grow all call', async () => {
  const { ws, stt, bridge } = build(Array.from({ length: 30 }, () => ({ text: 'Okay.' })));
  startCall(ws);
  await tick(40);
  for (let i = 0; i < 30; i++) {
    bridge.agentSpeaking = false; bridge.detector.setAgentSpeaking(false);
    stt.emit('final', { text: `turn ${i}`, lang: 'en-IN' });
    sendMedia(ws, speechFrame(), 25);
    sendMedia(ws, silenceFrame(), 40);
    await tick(15);
  }
  assert.ok(bridge.messages.length <= 21, `history grew to ${bridge.messages.length}`);
  assert.strictEqual(bridge.messages[0].role, 'system', 'system prompt must survive trimming');
});

test('the detected language follows the caller', async () => {
  const { ws, stt, tts, bridge } = build([{ text: 'जी बिल्कुल।' }]);
  startCall(ws);
  await tick(60);
  bridge.agentSpeaking = false; bridge.detector.setAgentSpeaking(false);
  stt.emit('final', { text: 'मुझे अपॉइंटमेंट चाहिए', lang: 'hi-IN' });
  sendMedia(ws, speechFrame(), 25);
  sendMedia(ws, silenceFrame(), 40);
  await tick(80);
  assert.strictEqual(bridge.detectedLang, 'hi-IN');
  assert.strictEqual(tts.calls[tts.calls.length - 1].language, 'hi-IN',
    'reply must be synthesised in the caller language');
});

test('WAV header is stripped so playback has no click', () => {
  const data = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const wav = Buffer.concat([
    Buffer.from('RIFF'), u32(36 + data.length), Buffer.from('WAVE'),
    Buffer.from('fmt '), u32(16), Buffer.alloc(16),
    Buffer.from('data'), u32(data.length), data,
  ]);
  assert.deepStrictEqual(stripWavHeader(wav), data);
  function u32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }
});

// ------------------------------------------------------- demo agent language

test('the demo disclosure is spoken in the language of the call', () => {
  const { buildDemoAgent } = require('../src/server.js');

  const te = buildDemoAgent({ language: 'te-IN', businessName: 'Clinic' });
  const hi = buildDemoAgent({ language: 'hi-IN', businessName: 'Clinic' });
  const en = buildDemoAgent({ language: 'en-IN', businessName: 'Clinic' });

  // The line a caller is least likely to follow must not be the one in a
  // language they did not choose.
  assert.ok(!/This call is handled/.test(te.disclosure), 'Telugu call got the English disclosure');
  assert.ok(!/This call is handled/.test(hi.disclosure), 'Hindi call got the English disclosure');
  assert.match(en.disclosure, /AI assistant/);

  for (const a of [te, hi, en]) {
    assert.ok(a.disclosure.length > 20, 'disclosure must actually say something');
    assert.ok(/AI/i.test(a.disclosure), 'disclosure must name the AI');
  }
});

test('an unsupported language falls back without losing the disclosure', () => {
  const { buildDemoAgent } = require('../src/server.js');
  const a = buildDemoAgent({ language: 'ta-IN', businessName: 'Clinic' });
  assert.strictEqual(a.primary_lang, 'te-IN');
  assert.ok(a.disclosure && /AI/i.test(a.disclosure));
  assert.strictEqual(a.disclosure, buildDemoAgent({ language: 'te-IN', businessName: 'C' }).disclosure,
    'the fallback language must bring its own disclosure, not English');
});

// ------------------------------------------------- how long the agent holds

test('the floor is held for the audio length, not a guess from the text', async () => {
  const ws = new FakeWs(), stt = new FakeStt(), llm = new FakeLlm();

  // 10ms of audio for a long line. The character estimate would be ~10s, so if
  // the bridge guesses from text the two numbers cannot be confused.
  const tts = {
    calls: [],
    async synthesize({ text }) {
      this.calls.push({ text });
      const samples = new Int16Array(160);            // 160 / 16000 = 10ms
      return { pcm: Buffer.from(samples.buffer), sampleRate: 16000, chars: text.length, ms: 1 };
    },
  };

  const longLine = 'x'.repeat(140);                   // text.length / 14 => 10000ms
  const bridge = new CallBridge({
    ws, agent: agentFixture({ greeting: longLine, disclosure: 'Short.' }),
    businessName: 'Clinic', stt, tts, llm,
    logger: { info() {}, error() {}, warn() {} },
  });
  bridge.start();
  ws.emit('message', JSON.stringify({ event: 'start', start: { streamId: 's', callId: 'c' } }));
  await new Promise((r) => setTimeout(r, 30));

  assert.strictEqual(bridge.agentSpeaking, true, 'should be speaking right after the greeting');

  // Past the real audio length (plus the 400ms floor), well short of the
  // character estimate.
  await new Promise((r) => setTimeout(r, 550));
  assert.strictEqual(bridge.agentSpeaking, false,
    'still holding the floor long after the audio ended: a caller replying now is '
    + 'misread as interrupting and their turn is discarded');
});

test('a caller who waits for the agent to finish is answered, not treated as an interruption', async () => {
  const ws = new FakeWs(), stt = new FakeStt(), llm = new FakeLlm();
  const tts = {
    async synthesize({ text }) {
      const samples = new Int16Array(160);            // 10ms
      return { pcm: Buffer.from(samples.buffer), sampleRate: 16000, chars: text.length, ms: 1 };
    },
  };
  const bridge = new CallBridge({
    ws, agent: agentFixture({ greeting: 'x'.repeat(140) }), businessName: 'Clinic',
    stt, tts, llm, logger: { info() {}, error() {}, warn() {} },
  });
  bridge.start();
  ws.emit('message', JSON.stringify({ event: 'start', start: { streamId: 's', callId: 'c' } }));

  // Wait out the agent, the way a polite caller does.
  await new Promise((r) => setTimeout(r, 550));

  const clearsBefore = ws.events('clearAudio').length;
  // The transcript lands while the caller is still talking, as it does live;
  // end-of-turn then has something to send.
  stt.emit('final', { text: 'cleaning appointment kavali', lang: 'te-IN' });
  sendMedia(ws, speechFrame(), 30);                   // 600ms of speech
  sendMedia(ws, silenceFrame(), 45);                  // 900ms of silence
  await new Promise((r) => setTimeout(r, 60));

  assert.strictEqual(ws.events('clearAudio').length, clearsBefore,
    'waiting for the agent to stop should not count as barging in');
  assert.strictEqual(llm.calls.length, 1, 'the caller\'s turn should have reached the model');
});

test('a transcriber that only answers on flush still gets its first turn answered', async () => {
  // endpointing=manual tells the transcriber we decide turn boundaries, so one
  // that honours it emits its final in reply to the flush, not before it.
  const ws = new FakeWs(), tts = new FakeTts(), llm = new FakeLlm();
  const stt = new FakeStt();
  stt.flush = function () {
    this.flushes = (this.flushes || 0) + 1;
    setTimeout(() => this.emit('final', { text: 'cleaning appointment kavali', lang: 'te-IN' }), 40);
  };

  const bridge = new CallBridge({
    ws, agent: agentFixture(), businessName: 'Clinic', stt, tts, llm,
    logger: { info() {}, error() {}, warn() {} },
  });
  bridge.start();
  startCall(ws);
  await tick(60);
  bridge.agentSpeaking = false;
  bridge.detector.setAgentSpeaking(false);

  sendMedia(ws, speechFrame(), 25);
  sendMedia(ws, silenceFrame(), 40);          // end of turn -> flush
  await tick(250);

  assert.strictEqual(llm.calls.length, 1,
    'the first turn must be answered, not swallowed while the final was in flight');
  assert.strictEqual(llm.calls[0].content, 'cleaning appointment kavali');
});

test('a transcriber that goes quiet does not hang the turn forever', async () => {
  const ws = new FakeWs(), tts = new FakeTts(), llm = new FakeLlm();
  const stt = new FakeStt();
  stt.flush = function () { this.flushes = (this.flushes || 0) + 1; };   // never answers

  const bridge = new CallBridge({
    ws, agent: agentFixture(), businessName: 'Clinic', stt, tts, llm,
    logger: { info() {}, error() {}, warn() {} },
  });
  bridge.start();
  startCall(ws);
  await tick(60);
  bridge.agentSpeaking = false;
  bridge.detector.setAgentSpeaking(false);

  sendMedia(ws, speechFrame(), 25);
  sendMedia(ws, silenceFrame(), 40);
  await tick(900);                             // past FINAL_WAIT_MS

  // Nothing was said, so there is nothing to answer; the point is that the
  // bridge came back and can take the next turn.
  assert.strictEqual(llm.calls.length, 0);
  assert.strictEqual(bridge.closingTurn, false, 'the turn must not be left half-closed');
});

// A synthesiser that takes a realistic amount of time per request and returns a
// fixed length of audio, so "was this sent before the whole reply was ready?"
// is a question the test can actually ask.
function slowTts({ synthMs = 120, audioMs = 10 } = {}) {
  return {
    calls: [],
    async synthesize({ text }) {
      this.calls.push({ text });
      await new Promise((r) => setTimeout(r, synthMs));
      const samples = new Int16Array((16000 * audioMs) / 1000);
      return { pcm: Buffer.from(samples.buffer), sampleRate: 16000, chars: text.length, ms: synthMs };
    },
  };
}

function bareBridge(tts, over = {}) {
  const ws = new FakeWs();
  const bridge = new CallBridge({
    ws, agent: agentFixture(over), businessName: 'Clinic',
    stt: new FakeStt(), tts, llm: new FakeLlm(),
    logger: { info() {}, error() {}, warn() {} },
  });
  return { ws, bridge };
}

test('the first sentence reaches the caller before the rest of the reply is synthesised', async () => {
  const tts = slowTts({ synthMs: 120 });
  const { ws, bridge } = bareBridge(tts);

  bridge.speak('Tuesday at eleven is free. I can book that now. Shall I?');
  await tick(200);                                    // one synthesis done, not three

  assert.strictEqual(ws.events('playAudio').length, 1,
    'the caller is hearing nothing while the tail of the reply is still being synthesised');
  assert.ok(tts.calls.length < 3,
    'the whole reply was synthesised before anything was sent, so the first '
    + 'sentence waited on sentences the caller had not reached yet');
  await tick(400);
  assert.strictEqual(ws.events('playAudio').length, 3, 'every sentence should arrive');
});

test('a barge-in drops the sentences that have not been sent yet', async () => {
  const tts = slowTts({ synthMs: 120 });
  const { ws, bridge } = bareBridge(tts);

  bridge.speak('Tuesday at eleven is free. I can book that now. Shall I?');
  await tick(200);                                    // first sentence is out
  assert.strictEqual(ws.events('playAudio').length, 1);

  bridge.stopSpeaking();                              // the caller cuts in
  await tick(500);

  assert.strictEqual(ws.events('playAudio').length, 1,
    'the agent kept talking over the caller, one queued sentence at a time');
  assert.strictEqual(bridge.agentSpeaking, false,
    'the floor was taken back by a cancelled utterance');
});

test('the floor is released on the audio length from when playback started', async () => {
  // 500ms of audio per sentence, 400ms to synthesise each. Playback of the
  // first starts at ~400ms and all 1500ms of audio is done by ~1900ms. Timing
  // the hold from the last synthesis instead would hold until ~2700ms.
  const tts = slowTts({ synthMs: 400, audioMs: 500 });
  const { bridge } = bareBridge(tts);

  bridge.speak('Tuesday at eleven is free. I can book that now. Shall I?');
  await tick(1500);
  assert.strictEqual(bridge.agentSpeaking, true, 'audio is still playing at 1.5s');

  await tick(600);                                    // ~2.1s: past the audio, short of the bug
  assert.strictEqual(bridge.agentSpeaking, false,
    'holding the floor after the audio ended: a caller replying now is misread '
    + 'as interrupting and their turn is discarded');
});

test('the caller hears the first sentence before the model has finished writing', async () => {
  const ws = new FakeWs(), stt = new FakeStt();
  const tts = slowTts({ synthMs: 20 });
  let modelDoneAt = null;

  // A model that writes two sentences and keeps going for a while after the
  // first, the way a real one does.
  const llm = {
    calls: [],
    async reply({ onSentence }) {
      this.calls.push(1);
      await tick(80);
      onSentence('Tuesday at eleven is free.');
      await tick(300);
      onSentence('Shall I book it?');
      modelDoneAt = Date.now();
      return { text: 'Tuesday at eleven is free. Shall I book it?', toolCalls: [], ms: 380, tail: '' };
    },
  };

  const bridge = new CallBridge({
    ws, agent: agentFixture({ greeting: 'Hi.', disclosure: 'AI.' }),
    businessName: 'Clinic', stt, tts, llm,
    logger: { info() {}, error() {}, warn() {} },
  });
  bridge.start();
  startCall(ws);
  await tick(600);                                    // let the opening line clear

  const playsBefore = ws.events('playAudio').length;
  const firstReplyAudioAt = new Promise((resolve) => {
    const started = Date.now();
    const poll = setInterval(() => {
      if (ws.events('playAudio').length > playsBefore) { clearInterval(poll); resolve(Date.now()); }
      if (Date.now() - started > 2000) { clearInterval(poll); resolve(null); }
    }, 5);
  });

  stt.emit('final', { text: 'appointment kavali', lang: 'te-IN' });
  sendMedia(ws, speechFrame(), 30);
  sendMedia(ws, silenceFrame(), 45);

  const audioAt = await firstReplyAudioAt;
  assert.ok(audioAt, 'no reply audio at all');

  // Wait for the model to finish, so there is something to compare against.
  for (let i = 0; i < 100 && modelDoneAt === null; i++) await tick(10);
  assert.ok(modelDoneAt, 'the model never finished');
  assert.ok(audioAt < modelDoneAt,
    `the caller waited for the whole reply to be written (audio ${modelDoneAt - audioAt}ms `
    + 'after the model finished, should be before)');
});

test('a model provider that reports no unsaid tail is still spoken, not answered with silence', async () => {
  const ws = new FakeWs(), stt = new FakeStt(), tts = new FakeTts();
  // An older provider: returns the reply and knows nothing about onSentence.
  const llm = { async reply() { return { text: 'We are open till eight.', toolCalls: [], ms: 20 }; } };

  const bridge = new CallBridge({
    ws, agent: agentFixture({ greeting: 'Hi.', disclosure: 'AI.' }),
    businessName: 'Clinic', stt, tts, llm,
    logger: { info() {}, error() {}, warn() {} },
  });
  bridge.start();
  startCall(ws);
  await tick(500);

  const before = tts.calls.length;
  stt.emit('final', { text: 'eppudu open', lang: 'te-IN' });
  sendMedia(ws, speechFrame(), 30);
  sendMedia(ws, silenceFrame(), 45);
  await tick(120);

  assert.ok(tts.calls.slice(before).some((c) => c.text.includes('open till eight')),
    'the reply was never spoken: a provider that does not stream was read as having nothing to say');
});

test('a caller talking while the model is still writing does not cancel their reply', async () => {
  const ws = new FakeWs(), stt = new FakeStt(), tts = new FakeTts();
  // A slow model, so the caller has a long pause to talk into.
  const llm = {
    calls: [],
    async reply() {
      this.calls.push(1);
      await tick(500);
      return { text: 'We are open till eight.', toolCalls: [], ms: 500, tail: 'We are open till eight.' };
    },
  };
  const bridge = new CallBridge({
    ws, agent: agentFixture({ greeting: 'Hi.', disclosure: 'AI.' }),
    businessName: 'Clinic', stt, tts, llm,
    logger: { info() {}, error() {}, warn() {} },
  });
  bridge.start();
  startCall(ws);
  await tick(500);

  const before = tts.calls.length;
  stt.emit('final', { text: 'eppudu open', lang: 'te-IN' });
  sendMedia(ws, speechFrame(), 30);
  sendMedia(ws, silenceFrame(), 45);                   // closes the turn, model starts

  await tick(100);
  sendMedia(ws, speechFrame(), 20);                    // caller talks into the pause
  await tick(700);

  assert.ok(tts.calls.slice(before).some((c) => c.text.includes('open till eight')),
    'the reply was abandoned because the pause before it was treated as the agent speaking');
});

test('the call is not torn down until the closing line has played', async () => {
  const ws = new FakeWs(), stt = new FakeStt();
  // Four sentences, 1.1s of audio each: 4.4s of speech, comfortably past the
  // fixed grace period this replaced, so the test can tell them apart.
  const tts = {
    async synthesize({ text }) {
      const samples = new Int16Array(16000 * 1.1);
      return { pcm: Buffer.from(samples.buffer), sampleRate: 16000, chars: text.length, ms: 10 };
    },
  };
  const closing = 'Thank you for calling. Your slot is confirmed for Tuesday. '
    + 'You will get an SMS shortly. Have a good day.';
  const llm = {
    async reply() {
      return {
        text: closing, tail: closing, ms: 10,
        toolCalls: [{ id: 'c1', type: 'function',
          function: { name: 'end_call', arguments: '{"outcome":"booked"}' } }],
      };
    },
  };

  const bridge = new CallBridge({
    ws, agent: agentFixture({ greeting: 'Hi.', disclosure: 'AI.' }),
    businessName: 'Clinic', stt, tts, llm,
    logger: { info() {}, error() {}, warn() {} },
  });
  let finishedAt = null;
  bridge.on('finished', () => { finishedAt = Date.now(); });
  bridge.start();
  startCall(ws);
  await tick(900);                                    // opening line clear

  const framesBefore = ws.events('playAudio').length;
  bridge.pendingCallerText = 'thanks, bye';
  const startedAt = Date.now();
  await bridge.respond();

  const closingMs = ws.events('playAudio').slice(framesBefore)
    .reduce((a, m) => a + Buffer.from(m.media.payload, 'base64').length / 8, 0);
  assert.ok(closingMs > 4000, `closing line should be long enough to test: ${closingMs}ms`);

  for (let i = 0; i < 200 && finishedAt === null; i++) await tick(25);
  assert.ok(finishedAt, 'the call never ended');
  assert.ok(finishedAt - startedAt >= closingMs,
    `hung up ${Math.round(closingMs - (finishedAt - startedAt))}ms before the closing `
    + 'line finished: the caller is cut off mid-sentence');
});

test('a transfer waits for its line before handing the call over', async () => {
  const ws = new FakeWs(), stt = new FakeStt();
  const tts = {
    async synthesize({ text }) {
      const samples = new Int16Array(16000 * 0.8);     // 800ms per sentence
      return { pcm: Buffer.from(samples.buffer), sampleRate: 16000, chars: text.length, ms: 10 };
    },
  };
  const llm = {
    async reply() {
      return { text: '', tail: '', ms: 10,
        toolCalls: [{ id: 'c1', type: 'function',
          function: { name: 'transfer_to_human', arguments: '{"reason":"medical"}' } }] };
    },
  };
  const bridge = new CallBridge({
    ws, agent: agentFixture({ greeting: 'Hi.', disclosure: 'AI.' }),
    businessName: 'Clinic', stt, tts, llm,
    logger: { info() {}, error() {}, warn() {} },
  });
  let finishedAt = null;
  bridge.on('finished', () => { finishedAt = Date.now(); });
  bridge.start();
  startCall(ws);
  await tick(900);

  const framesBefore = ws.events('playAudio').length;
  bridge.pendingCallerText = 'I have chest pain';
  const startedAt = Date.now();
  await bridge.respond();
  for (let i = 0; i < 200 && finishedAt === null; i++) await tick(25);

  const lineMs = ws.events('playAudio').slice(framesBefore)
    .reduce((a, m) => a + Buffer.from(m.media.payload, 'base64').length / 8, 0);
  assert.ok(lineMs > 700, `transfer line should have real audio: ${lineMs}ms`);
  assert.ok(finishedAt && finishedAt - startedAt >= lineMs,
    'the line was cut off: the caller is moved before being told they are being moved');
});
