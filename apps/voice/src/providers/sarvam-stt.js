'use strict';
// Streaming speech-to-text over Sarvam's realtime WebSocket.
//
// VERIFY BEFORE PRODUCTION: endpoint, auth header and query-parameter names are
// taken from Sarvam's realtime streaming docs; the shape of the *response*
// messages is the part most likely to have changed. Every field this module
// reads is listed in RESPONSE_FIELDS so there is one place to correct.
// Docs: https://docs.sarvam.ai/api-reference/speech-to-text/transcribe/realtime/ws

const { EventEmitter } = require('node:events');
const WebSocket = require('ws');

const DEFAULT_ENDPOINT = process.env.SARVAM_STT_ENDPOINT
  || 'wss://api.sarvam.ai/speech-to-text-realtime/ws';
const RESPONSE_FIELDS = Object.freeze({
  transcriptPaths: [['data', 'transcript'], ['transcript'], ['text']],
  languagePaths: [['data', 'language_code'], ['language_code'], ['language']],
  finalPaths: [['data', 'is_final'], ['is_final'], ['final']],
});

function pick(obj, paths) {
  for (const path of paths) {
    let cur = obj;
    let ok = true;
    for (const k of path) {
      if (cur && typeof cur === 'object' && k in cur) cur = cur[k];
      else { ok = false; break; }
    }
    if (ok && cur !== undefined && cur !== null) return cur;
  }
  return undefined;
}

/**
 * Emits: 'partial' {text,lang}, 'final' {text,lang}, 'open', 'close', 'error'
 * Accepts raw 16 kHz little-endian PCM via write().
 */
class SarvamSttStream extends EventEmitter {
  constructor({ apiKey, language = 'te-IN', model = 'saaras:v4', endpoint = DEFAULT_ENDPOINT }) {
    super();
    if (!apiKey) throw new Error('SARVAM_API_KEY is required for speech-to-text');
    this.apiKey = apiKey;
    this.language = language;
    this.model = model;
    this.endpoint = endpoint;
    this.ws = null;
    this.ready = false;
    this.queue = [];
    this.closed = false;
  }

  connect() {
    const url = new URL(this.endpoint);
    url.searchParams.set('model', this.model);
    url.searchParams.set('language-code', this.language);
    // 'manual' hands turn control to us; our own VAD already decides when a
    // caller has finished, and two endpointers disagreeing causes cut-off replies.
    url.searchParams.set('endpointing', 'manual');

    this.ws = new WebSocket(url.toString(), {
      headers: { 'API-SUBSCRIPTION-KEY': this.apiKey },
    });

    this.ws.on('open', () => {
      this.ready = true;
      for (const chunk of this.queue) this.ws.send(chunk);
      this.queue.length = 0;
      this.emit('open');
    });

    this.ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const text = pick(msg, RESPONSE_FIELDS.transcriptPaths);
      if (typeof text !== 'string' || text.trim() === '') return;
      const lang = pick(msg, RESPONSE_FIELDS.languagePaths) || this.language;
      const isFinal = Boolean(pick(msg, RESPONSE_FIELDS.finalPaths));
      this.emit(isFinal ? 'final' : 'partial', { text, lang });
    });

    this.ws.on('error', (err) => this.emit('error', err));
    this.ws.on('close', () => { this.ready = false; this.emit('close'); });
    return this;
  }

  /** @param {Buffer} pcm16le 16 kHz mono PCM */
  write(pcm16le) {
    if (this.closed) return;
    if (!this.ready) {
      // Cap the pre-connect buffer; unbounded growth on a dead socket is worse
      // than losing the first moment of audio.
      if (this.queue.length < 100) this.queue.push(pcm16le);
      return;
    }
    this.ws.send(pcm16le);
  }

  /** Tell the model the caller stopped, so it emits a final transcript. */
  flush() {
    if (this.ready) {
      try { this.ws.send(JSON.stringify({ event: 'flush' })); } catch { /* socket closing */ }
    }
  }

  close() {
    this.closed = true;
    this.queue.length = 0;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.close();
  }
}

module.exports = { SarvamSttStream, DEFAULT_ENDPOINT, RESPONSE_FIELDS };
