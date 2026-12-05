'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  pcm16ToMulaw, mulawToPcm16, resample, upsampleInt, downsampleInt,
  carrierFrameToModelPcm, modelPcmToCarrierFrame, frameEnergy, lowPassKernel,
} = require('../src/audio');

test('mu-law round-trip keeps samples within quantisation error', () => {
  // Sweep the 16-bit range; mu-law is lossy but error must stay bounded.
  const input = new Int16Array(512);
  for (let i = 0; i < input.length; i++) {
    input[i] = Math.round(-32768 + (i * 65535) / (input.length - 1));
  }
  const decoded = mulawToPcm16(pcm16ToMulaw(input));
  assert.strictEqual(decoded.length, input.length);
  for (let i = 0; i < input.length; i++) {
    const err = Math.abs(decoded[i] - input[i]);
    const tolerance = Math.max(256, Math.abs(input[i]) * 0.09); // ~8% log-companding
    assert.ok(err <= tolerance, `sample ${i}: ${input[i]} -> ${decoded[i]} err ${err}`);
  }
});

test('mu-law preserves sign and silence', () => {
  assert.ok(mulawToPcm16(pcm16ToMulaw(new Int16Array([0])))[0] === 0 ||
            Math.abs(mulawToPcm16(pcm16ToMulaw(new Int16Array([0])))[0]) <= 8);
  assert.ok(mulawToPcm16(pcm16ToMulaw(new Int16Array([12000])))[0] > 0);
  assert.ok(mulawToPcm16(pcm16ToMulaw(new Int16Array([-12000])))[0] < 0);
});

test('mu-law clips rather than wrapping', () => {
  const hi = mulawToPcm16(pcm16ToMulaw(new Int16Array([32767])))[0];
  const lo = mulawToPcm16(pcm16ToMulaw(new Int16Array([-32768])))[0];
  assert.ok(hi > 30000 && hi <= 32767, `hi=${hi}`);
  assert.ok(lo < -30000 && lo >= -32768, `lo=${lo}`);
});

test('low-pass kernel has unity DC gain', () => {
  const k = lowPassKernel(0.25);
  const sum = k.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, `sum=${sum}`);
});

test('upsample by 2 doubles length and keeps endpoints', () => {
  const out = upsampleInt(new Int16Array([0, 1000, 2000]), 2);
  assert.strictEqual(out.length, 6);
  assert.strictEqual(out[0], 0);
  assert.strictEqual(out[2], 1000);
  assert.strictEqual(out[1], 500); // linear midpoint
});

test('downsample by 3 shortens by 3 and stays in range', () => {
  const input = new Int16Array(300);
  for (let i = 0; i < 300; i++) input[i] = Math.round(8000 * Math.sin((2 * Math.PI * i) / 60));
  const out = downsampleInt(input, 3);
  assert.strictEqual(out.length, 100);
  for (const s of out) assert.ok(s >= -32768 && s <= 32767);
});

test('downsampling attenuates a tone above the new Nyquist limit', () => {
  // 3 kHz tone sampled at 24 kHz. Decimating to 8 kHz puts Nyquist at 4 kHz,
  // so 3 kHz survives; a 10 kHz tone must not alias back in loudly.
  const rms = (a) => Math.sqrt(Array.from(a).reduce((s, v) => s + v * v, 0) / a.length);
  const tone = (hz, rate, n) => {
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) out[i] = Math.round(10000 * Math.sin((2 * Math.PI * hz * i) / rate));
    return out;
  };
  const keptIn = tone(3000, 24000, 2400);
  const aliasIn = tone(10000, 24000, 2400);
  const kept = rms(downsampleInt(keptIn, 3));
  const alias = rms(downsampleInt(aliasIn, 3));
  assert.ok(alias < kept * 0.5, `alias ${alias.toFixed(0)} should be well under kept ${kept.toFixed(0)}`);
});

test('resample is identity at equal rates', () => {
  const input = new Int16Array([1, -2, 3, -4]);
  assert.deepStrictEqual(Array.from(resample(input, 8000, 8000)), [1, -2, 3, -4]);
});

test('resample handles a non-integer ratio without blowing up', () => {
  const input = new Int16Array(441);
  for (let i = 0; i < input.length; i++) input[i] = Math.round(5000 * Math.sin(i / 7));
  const out = resample(input, 22050, 8000);
  assert.strictEqual(out.length, Math.floor((441 * 8000) / 22050));
  for (const s of out) assert.ok(Number.isInteger(s) && s >= -32768 && s <= 32767);
});

test('carrier frame survives the full inbound path at 16 kHz', () => {
  // Plivo sends 20ms frames: 160 mu-law bytes at 8 kHz.
  const frame = Buffer.alloc(160, 0x7f);
  const pcm = carrierFrameToModelPcm(frame);
  assert.strictEqual(pcm.byteLength, 160 * 2 * 2, '160 samples -> 320 at 16 kHz -> 640 bytes');
});

test('outbound path returns mu-law bytes at the carrier rate', () => {
  // 24 kHz TTS PCM, 240 samples = 10ms, decimates to 80 samples at 8 kHz.
  const samples = new Int16Array(240);
  for (let i = 0; i < 240; i++) samples[i] = Math.round(6000 * Math.sin(i / 5));
  const pcmBuf = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const out = modelPcmToCarrierFrame(pcmBuf, 24000);
  assert.ok(Buffer.isBuffer(out));
  assert.strictEqual(out.length, 80);
});

test('frameEnergy separates silence from speech', () => {
  const silence = pcm16ToMulaw(new Int16Array(160)); // all zeros
  const loud = pcm16ToMulaw(Int16Array.from({ length: 160 }, (_, i) => Math.round(9000 * Math.sin(i / 3))));
  const eSil = frameEnergy(silence);
  const eLoud = frameEnergy(loud);
  assert.ok(eSil < 0.01, `silence energy ${eSil}`);
  assert.ok(eLoud > 0.1, `speech energy ${eLoud}`);
  assert.ok(eLoud > eSil * 10);
});
