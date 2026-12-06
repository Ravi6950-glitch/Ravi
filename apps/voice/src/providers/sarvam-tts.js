'use strict';
// Text-to-speech. This call sits directly in the caller's wait time, so it is
// the latency to watch: keep sentences short and start playback on the first
// chunk rather than waiting for the whole utterance.
//
// VERIFY BEFORE PRODUCTION: request field names and the audio encoding of the
// response. Both are isolated here. Docs: https://docs.sarvam.ai

const DEFAULT_ENDPOINT = process.env.SARVAM_TTS_ENDPOINT
  || 'https://api.sarvam.ai/text-to-speech';

// Voice tiers map to models. Spark is the cheap high-volume voice, Elite the
// most expressive. Keep this table as the single source of truth for cost.
const TIER_MODELS = Object.freeze({
  spark: { model: 'bulbul:v3', paisePer1kChars: 300 },
  boost: { model: 'bulbul:v3', paisePer1kChars: 300 },
  elite: { model: 'bulbul:v3', paisePer1kChars: 300 },
});

class SarvamTts {
  constructor({ apiKey, endpoint = DEFAULT_ENDPOINT, fetchImpl = globalThis.fetch }) {
    if (!apiKey) throw new Error('SARVAM_API_KEY is required for text-to-speech');
    this.apiKey = apiKey;
    this.endpoint = endpoint;
    this.fetch = fetchImpl;
  }

  /**
   * @returns {Promise<{pcm: Buffer, sampleRate: number, chars: number, ms: number}>}
   */
  async synthesize({ text, language = 'te-IN', speaker, tier = 'boost', signal }) {
    const started = Date.now();
    const cfg = TIER_MODELS[tier] || TIER_MODELS.boost;

    const res = await this.fetch(this.endpoint, {
      method: 'POST',
      headers: {
        'API-SUBSCRIPTION-KEY': this.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text,
        target_language_code: language,
        speaker,
        model: cfg.model,
        // Ask for the carrier-adjacent rate so the resampler has less to do.
        speech_sample_rate: 16000,
      }),
      signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Sarvam TTS ${res.status}: ${body.slice(0, 300)}`);
    }

    const json = await res.json();
    // Response carries base64 WAV chunks. Strip the 44-byte RIFF header so the
    // resampler receives raw PCM; a header left in place plays as a click.
    const b64 = Array.isArray(json.audios) ? json.audios[0] : json.audio || json.audios;
    if (!b64) throw new Error('Sarvam TTS returned no audio payload');
    let buf = Buffer.from(b64, 'base64');
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF') buf = stripWavHeader(buf);

    return { pcm: buf, sampleRate: 16000, chars: text.length, ms: Date.now() - started };
  }

  /** Cost of an utterance in paise, for per-call margin reporting. */
  costPaise({ text, tier = 'boost' }) {
    const cfg = TIER_MODELS[tier] || TIER_MODELS.boost;
    return Math.round((text.length / 1000) * cfg.paisePer1kChars);
  }
}

/** Find the 'data' chunk of a RIFF/WAVE buffer and return only its bytes. */
function stripWavHeader(buf) {
  let offset = 12; // past 'RIFF' size 'WAVE'
  while (offset + 8 <= buf.length) {
    const id = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'data') return buf.subarray(offset + 8, Math.min(offset + 8 + size, buf.length));
    offset += 8 + size + (size % 2);
  }
  return buf.subarray(44); // malformed; fall back to the common fixed header
}

module.exports = { SarvamTts, TIER_MODELS, stripWavHeader, DEFAULT_ENDPOINT };
