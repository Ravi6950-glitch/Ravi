'use strict';
const g711 = require('./g711');
const rs = require('./resample');

const CARRIER_RATE = 8000;   // Plivo audio/x-mulaw;rate=8000
const MODEL_RATE = 16000;    // Sarvam realtime STT raw PCM

/** Carrier mu-law frame -> 16 kHz PCM Buffer (little-endian) for the STT socket. */
function carrierFrameToModelPcm(mulawBuf) {
  const pcm8k = g711.mulawToPcm16(mulawBuf);
  const pcm16k = rs.resample(pcm8k, CARRIER_RATE, MODEL_RATE);
  return Buffer.from(pcm16k.buffer, pcm16k.byteOffset, pcm16k.byteLength);
}

/** TTS PCM at `rate` -> mu-law Buffer the carrier will accept. */
function modelPcmToCarrierFrame(pcmBuffer, rate) {
  const samples = new Int16Array(
    pcmBuffer.buffer, pcmBuffer.byteOffset, Math.floor(pcmBuffer.byteLength / 2)
  );
  const pcm8k = rs.resample(samples, rate, CARRIER_RATE);
  return g711.pcm16ToMulaw(pcm8k);
}

/** Root-mean-square level of a mu-law frame, normalised 0..1. Drives the VAD. */
function frameEnergy(mulawBuf) {
  const pcm = g711.mulawToPcm16(mulawBuf);
  if (pcm.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
  return Math.sqrt(sum / pcm.length) / 32768;
}

module.exports = {
  CARRIER_RATE, MODEL_RATE,
  carrierFrameToModelPcm, modelPcmToCarrierFrame, frameEnergy,
  ...g711, ...rs,
};
