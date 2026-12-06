'use strict';
// The call bridge. One instance per live call.
//
// Flow per frame:
//   Plivo mu-law 8k -> PCM 16k -> Sarvam STT -> our VAD decides end-of-turn
//   -> LLM -> Sarvam TTS -> PCM -> mu-law 8k -> Plivo
//
// VERIFY BEFORE PRODUCTION: Plivo's bidirectional event names and the playAudio
// payload shape. They are all in PLIVO_EVENTS / sendAudio below.
// Docs: https://www.plivo.com/docs/voice/xml/audio-streaming

const { EventEmitter } = require('node:events');
const audio = require('../../../packages/core/src/audio');
const { TurnDetector } = require('../../../packages/core/src/voice/turn');
const { buildSystemPrompt } = require('./providers/llm');

const PLIVO_EVENTS = Object.freeze({
  start: 'start',
  media: 'media',
  dtmf: 'dtmf',
  stop: 'stop',
  playAudio: 'playAudio',
  clearAudio: 'clearAudio',
});

const FRAME_MS = 20;                    // Plivo sends 20ms frames
// How long to wait for the transcriber's final after a flush before answering
// anyway. Long enough for a round trip, short enough that a dead transcriber
// does not leave the caller in silence.
const FINAL_WAIT_MS = 700;
const MAX_HISTORY_TURNS = 20;     // keep the prompt small; latency scales with it

class CallBridge extends EventEmitter {
  /**
   * @param {object} deps { ws, agent, businessName, stt, tts, llm, logger }
   */
  constructor({ ws, agent, businessName, stt, tts, llm, logger = console }) {
    super();
    this.ws = ws;
    this.agent = agent;
    this.businessName = businessName;
    this.stt = stt;
    this.tts = tts;
    this.llm = llm;
    this.log = logger;

    this.detector = new TurnDetector();
    this.messages = [];
    this.transcript = [];
    this.pendingCallerText = '';
    this.agentSpeaking = false;
    this.thinking = false;
    this.closingTurn = false;
    this.abort = null;

    this.streamId = null;
    this.carrierCallId = null;
    this.answeredAt = null;
    this.endedAt = null;
    this.seq = 0;
    this.detectedLang = agent.primary_lang;
    this.outcome = null;
    this.ended = false;
  }

  // ---------------------------------------------------------------- lifecycle

  start() {
    this.messages.push({
      role: 'system',
      content: buildSystemPrompt({
        agent: this.agent,
        businessName: this.businessName,
        nowIso: new Date().toISOString(),
      }),
    });

    this.stt.on('final', ({ text, lang }) => this.onCallerText(text, lang, true));
    this.stt.on('partial', ({ text, lang }) => this.onCallerText(text, lang, false));
    this.stt.on('error', (err) => this.log.error('[stt]', err.message));
    this.stt.connect();

    this.ws.on('message', (raw) => this.onCarrierMessage(raw));
    this.ws.on('close', () => this.finish('carrier_closed'));
    this.ws.on('error', (err) => { this.log.error('[carrier]', err.message); this.finish('carrier_error'); });
    return this;
  }

  onCarrierMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    switch (msg.event) {
      case PLIVO_EVENTS.start: {
        const s = msg.start || msg;
        this.streamId = s.streamId || s.stream_id || null;
        this.carrierCallId = s.callId || s.call_id || null;
        this.answeredAt = new Date();
        this.emit('answered', { carrierCallId: this.carrierCallId });
        // Disclosure then greeting, as one utterance so there is no gap for the
        // caller to talk into before they know it is an AI.
        this.speak(`${this.agent.disclosure} ${this.agent.greeting}`, 'system');
        break;
      }
      case PLIVO_EVENTS.media: {
        const payload = msg.media && msg.media.payload;
        if (payload) this.onCarrierAudio(Buffer.from(payload, 'base64'));
        break;
      }
      case PLIVO_EVENTS.dtmf:
        this.emit('dtmf', msg.dtmf);
        break;
      case PLIVO_EVENTS.stop:
        this.finish('carrier_stop');
        break;
      default:
        break;
    }
  }

  // ---------------------------------------------------------------- audio in

  onCarrierAudio(mulawFrame) {
    // Straight to the model, so partial transcripts are already arriving by the
    // time our VAD calls end-of-turn.
    this.stt.write(audio.carrierFrameToModelPcm(mulawFrame));

    const energy = audio.frameEnergy(mulawFrame);
    this.detector.setAgentSpeaking(this.agentSpeaking);
    const event = this.detector.push({ energy, durationMs: FRAME_MS });

    if (event === 'barge_in') {
      this.log.info('[turn] caller interrupted');
      this.stopSpeaking();
    } else if (event === 'end_of_turn') {
      this.endTurn();
    }
  }

  /**
   * Close the caller's turn.
   *
   * flush() only asks the transcriber to finalise; the text comes back over the
   * socket a moment later. Answering straight after the flush reads
   * pendingCallerText before that reply lands, so the tail of every turn is
   * dropped into the next one — and where the transcriber emits only on flush,
   * which is what endpointing=manual asks for, the first turn has no text at
   * all and every answer is a turn behind.
   *
   * Waiting costs latency, and this sits in the caller's wait time, so we only
   * wait when there is nothing to answer with.
   */
  async endTurn() {
    if (this.thinking || this.ended || this.closingTurn) return;
    this.closingTurn = true;
    try {
      this.stt.flush();
      if (!this.pendingCallerText.trim()) await this.waitForFinal(FINAL_WAIT_MS);
      await this.respond();
    } finally {
      this.closingTurn = false;
    }
  }

  /** Resolve on the next final transcript, or give up so a turn is never stuck. */
  waitForFinal(ms) {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.stt.removeListener('final', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.stt.on('final', done);
    });
  }

  onCallerText(text, lang, isFinal) {
    if (lang) this.detectedLang = lang;
    if (isFinal) this.pendingCallerText = `${this.pendingCallerText} ${text}`.trim();
  }

  // ---------------------------------------------------------------- turn

  async respond() {
    if (this.thinking || this.ended) return;
    const said = this.pendingCallerText.trim();
    if (!said) return;              // VAD fired on noise
    this.pendingCallerText = '';
    this.thinking = true;

    this.record('caller', said, this.detectedLang);
    this.pushMessage({ role: 'user', content: said });

    this.abort = new AbortController();
    try {
      const out = await this.llm.reply({ messages: this.messages, signal: this.abort.signal });
      if (this.ended) return;

      if (out.toolCalls.length > 0) {
        await this.runTools(out.toolCalls);
      }
      if (out.text) {
        this.pushMessage({ role: 'assistant', content: out.text });
        await this.speak(out.text, 'agent', out.ms);
      }
    } catch (err) {
      if (err.name === 'AbortError') return;
      this.log.error('[llm]', err.message);
      // Never leave the caller in silence on a model failure.
      await this.speak('Sorry, I did not catch that. Could you say it once more?', 'agent');
    } finally {
      this.thinking = false;
    }
  }

  async runTools(toolCalls) {
    for (const call of toolCalls) {
      const name = call.function && call.function.name;
      let args = {};
      try { args = JSON.parse((call.function && call.function.arguments) || '{}'); } catch { /* keep {} */ }

      if (name === 'book_appointment') {
        this.outcome = 'booked';
        this.emit('book_appointment', args);
      } else if (name === 'transfer_to_human') {
        this.outcome = 'handoff';
        await this.speak('Let me put you through to one of our team. One moment.', 'agent');
        this.emit('transfer', { reason: args.reason, to: this.agent.handoff_number });
        this.finish('transferred');
        return;
      } else if (name === 'end_call') {
        this.outcome = args.outcome || 'completed';
        this.emit('hangup_requested', args);
        // Let the closing line finish playing before tearing the call down.
        setTimeout(() => this.finish('agent_ended'), 2500);
      }
      this.pushMessage({
        role: 'tool', tool_call_id: call.id, content: JSON.stringify({ ok: true }),
      });
    }
  }

  // ---------------------------------------------------------------- audio out

  async speak(text, speaker = 'agent', llmMs = null) {
    if (this.ended || !text) return;
    this.agentSpeaking = true;
    this.detector.setAgentSpeaking(true);

    // Only reached when speech synthesis fails and there is no audio to
    // measure. Characters per second is a poor stand-in for duration: it is
    // calibrated on Latin script, and an abugida packs a whole syllable into
    // one character, so it over-counts Telugu, Hindi and Tamil badly.
    let holdMs = Math.max(400, Math.round((text.length / 14) * 1000));

    try {
      const { pcm, sampleRate, ms } = await this.tts.synthesize({
        text,
        language: this.detectedLang,
        speaker: this.agent.voice_id,
        tier: this.agent.voice_tier,
      });
      if (this.ended) return;
      // Hold the floor for exactly as long as the audio just handed to the
      // carrier. Guessing long is not the safe direction: a caller who waits
      // politely for the agent to stop is then still inside its speaking
      // window, so their reply is read as an interruption and their turn is
      // thrown away. They answer a question and the agent never responds.
      holdMs = Math.max(400, Math.round(((pcm.length / 2) / sampleRate) * 1000));
      this.sendAudio(audio.modelPcmToCarrierFrame(pcm, sampleRate));
      this.record(speaker, text, this.detectedLang, { llmMs, ttsMs: ms });
    } catch (err) {
      this.log.error('[tts]', err.message);
    } finally {
      setTimeout(() => {
        this.agentSpeaking = false;
        this.detector.setAgentSpeaking(false);
      }, holdMs);
    }
  }

  sendAudio(mulawBuf) {
    if (this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify({
      event: PLIVO_EVENTS.playAudio,
      media: {
        contentType: 'audio/x-mulaw',
        sampleRate: audio.CARRIER_RATE,
        payload: mulawBuf.toString('base64'),
      },
    }));
  }

  stopSpeaking() {
    if (this.abort) this.abort.abort();
    this.agentSpeaking = false;
    this.detector.setAgentSpeaking(false);
    if (this.ws.readyState === 1) {
      // Drop whatever the carrier has buffered, or the agent keeps talking over
      // the caller for seconds after the interruption.
      this.ws.send(JSON.stringify({ event: PLIVO_EVENTS.clearAudio }));
    }
  }

  // ---------------------------------------------------------------- bookkeeping

  record(speaker, text, lang, timings = {}) {
    this.transcript.push({ seq: this.seq++, speaker, text, lang, ...timings });
  }

  /**
   * Append a message and keep the window bounded. Every push goes through here,
   * because trimming only on the caller's turn lets assistant and tool messages
   * push the prompt past the cap, and prompt size drives per-turn latency.
   */
  pushMessage(message) {
    this.messages.push(message);
    const system = this.messages[0];
    const rest = this.messages.slice(1);
    if (rest.length > MAX_HISTORY_TURNS) {
      this.messages = [system, ...rest.slice(rest.length - MAX_HISTORY_TURNS)];
    }
  }

  /** Answered seconds, which is the only thing that is ever billed. */
  answeredSeconds() {
    if (!this.answeredAt) return 0;
    const end = this.endedAt || new Date();
    return Math.max(0, Math.round((end - this.answeredAt) / 1000));
  }

  finish(reason) {
    if (this.ended) return;
    this.ended = true;
    this.endedAt = new Date();
    if (this.abort) this.abort.abort();
    this.stt.close();
    const summary = {
      reason,
      carrierCallId: this.carrierCallId,
      answered: Boolean(this.answeredAt),
      answeredSeconds: this.answeredSeconds(),
      detectedLang: this.detectedLang,
      outcome: this.outcome,
      transcript: this.transcript,
    };
    this.emit('finished', summary);
    if (this.ws.readyState === 1) this.ws.close();
  }
}

module.exports = { CallBridge, PLIVO_EVENTS, FRAME_MS };
