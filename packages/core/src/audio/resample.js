'use strict';
// Sample-rate conversion between the carrier (8 kHz mu-law) and the speech models.
// Sarvam's realtime STT expects raw PCM at 16 kHz, so every inbound frame is
// upsampled; TTS comes back at a higher rate and must be decimated to 8 kHz.
// Downsampling without a low-pass first causes aliasing, which shows up as a
// metallic rasp on the caller's side, so decimation here is always filtered.

/** Windowed-sinc low-pass FIR. cutoff is normalised (0..0.5 of sample rate). */
function lowPassKernel(cutoff, taps = 31) {
  const k = new Float64Array(taps);
  const mid = (taps - 1) / 2;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const n = i - mid;
    const sinc = n === 0 ? 2 * Math.PI * cutoff : Math.sin(2 * Math.PI * cutoff * n) / n;
    // Hamming window
    const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1));
    k[i] = sinc * w;
    sum += k[i];
  }
  for (let i = 0; i < taps; i++) k[i] /= sum; // unity DC gain
  return k;
}

function convolveSame(input, kernel) {
  const n = input.length, m = kernel.length, half = (m - 1) >> 1;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let j = 0; j < m; j++) {
      const idx = i + j - half;
      if (idx >= 0 && idx < n) acc += input[idx] * kernel[j];
    }
    out[i] = acc;
  }
  return out;
}

function clampToInt16(v) {
  if (v > 32767) return 32767;
  if (v < -32768) return -32768;
  return Math.round(v);
}

/**
 * Upsample by an integer factor using linear interpolation.
 * 8 kHz -> 16 kHz is factor 2, which is the carrier-to-model direction.
 */
function upsampleInt(samples, factor) {
  if (factor === 1) return Int16Array.from(samples);
  const n = samples.length;
  const out = new Int16Array(n * factor);
  for (let i = 0; i < n; i++) {
    const cur = samples[i];
    const next = i + 1 < n ? samples[i + 1] : cur;
    for (let f = 0; f < factor; f++) {
      out[i * factor + f] = clampToInt16(cur + ((next - cur) * f) / factor);
    }
  }
  return out;
}

/**
 * Downsample by an integer factor, low-passing first to prevent aliasing.
 * 24 kHz -> 8 kHz is factor 3, the model-to-carrier direction.
 */
function downsampleInt(samples, factor) {
  if (factor === 1) return Int16Array.from(samples);
  const kernel = lowPassKernel(0.5 / factor);
  const filtered = convolveSame(Float64Array.from(samples), kernel);
  const outLen = Math.floor(filtered.length / factor);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) out[i] = clampToInt16(filtered[i * factor]);
  return out;
}

/** Arbitrary rate conversion. Uses the integer paths when the ratio is exact. */
function resample(samples, fromRate, toRate) {
  if (fromRate === toRate) return Int16Array.from(samples);
  if (toRate % fromRate === 0) return upsampleInt(samples, toRate / fromRate);
  if (fromRate % toRate === 0) return downsampleInt(samples, fromRate / toRate);

  // Non-integer ratio: low-pass when decimating, then linear-interpolate.
  let src = Float64Array.from(samples);
  if (toRate < fromRate) src = convolveSame(src, lowPassKernel(0.5 * (toRate / fromRate)));
  const outLen = Math.max(1, Math.floor((src.length * toRate) / fromRate));
  const out = new Int16Array(outLen);
  const step = src.length / outLen;
  for (let i = 0; i < outLen; i++) {
    const pos = i * step;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, src.length - 1);
    out[i] = clampToInt16(src[i0] + (src[i1] - src[i0]) * (pos - i0));
  }
  return out;
}

module.exports = { resample, upsampleInt, downsampleInt, lowPassKernel };
