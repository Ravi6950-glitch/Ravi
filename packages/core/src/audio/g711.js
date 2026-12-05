'use strict';
// G.711 mu-law codec (ITU-T G.711). Plivo streams audio/x-mulaw;rate=8000 by default,
// so every frame from the carrier passes through here.

const BIAS = 0x84;        // 132
const CLIP = 8159;        // max magnitude representable in 14-bit mu-law
const SEG_END = [0x3F, 0x7F, 0xFF, 0x1FF, 0x3FF, 0x7FF, 0xFFF, 0x1FFF];

function segmentFor(value) {
  for (let i = 0; i < SEG_END.length; i++) {
    if (value <= SEG_END[i]) return i;
  }
  return SEG_END.length;
}

/** Encode one 16-bit signed PCM sample to a mu-law byte. */
function pcmSampleToMulaw(sample) {
  if (sample > 32767) sample = 32767;
  if (sample < -32768) sample = -32768;

  let pcm = sample >> 2;          // 16-bit -> 14-bit
  let mask;
  if (pcm < 0) { pcm = -pcm; mask = 0x7f; } else { mask = 0xff; }
  if (pcm > CLIP) pcm = CLIP;
  pcm += BIAS >> 2;

  const seg = segmentFor(pcm);
  if (seg >= 8) return 0x7f ^ mask;
  const uval = (seg << 4) | ((pcm >> (seg + 1)) & 0x0f);
  return (uval ^ mask) & 0xff;
}

/** Decode one mu-law byte to a 16-bit signed PCM sample. */
function mulawSampleToPcm(byte) {
  const u = (~byte) & 0xff;
  let t = ((u & 0x0f) << 3) + BIAS;
  t <<= (u & 0x70) >> 4;
  return (u & 0x80) ? (BIAS - t) : (t - BIAS);
}

/** Buffer of mu-law bytes -> Int16Array of PCM samples. */
function mulawToPcm16(buf) {
  const out = new Int16Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = mulawSampleToPcm(buf[i]);
  return out;
}

/** Int16Array (or array) of PCM samples -> Buffer of mu-law bytes. */
function pcm16ToMulaw(samples) {
  const out = Buffer.allocUnsafe(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = pcmSampleToMulaw(samples[i]);
  return out;
}

module.exports = { pcmSampleToMulaw, mulawSampleToPcm, mulawToPcm16, pcm16ToMulaw };
