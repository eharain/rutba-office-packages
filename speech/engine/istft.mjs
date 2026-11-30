// The inverse short-time Fourier transform a Vocos vocoder ends with, here in
// plain JavaScript so the vocoder's ONNX graph can stop at the spectrum.
//
// The vocoder (BSC-LT/vocos-mel-22khz) answers three tensors of [1, bins,
// frames]: `mag`, and `x` and `y`, the cosine and sine of each bin's phase.
// The spectrum is mag * (x + iy). Each frame is turned back into 1024 samples
// (a real inverse FFT), shaped by a Hann window, laid 256 samples after the
// last and added, then divided by the sum of the squared windows, with 384
// samples cut from each end ("same" padding): what Vocos's ISTFT does. A
// spectrum of n frames gives n * 256 samples.
//
// Pure: no runtime, no files.

/** Hann window of n points, periodic, as torch.hann_window(n) gives. */
export function hann(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i += 1) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** An inverse FFT of size n (a power of two), in place on re and im, scaled by 1/n. */
function makeInverseFft(n) {
  if (n < 2 || (n & (n - 1)) !== 0) throw new Error('the FFT size must be a power of two');
  const bits = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i += 1) {
    let r = 0;
    for (let b = 0; b < bits; b += 1) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  // The inverse transform turns the other way: e^{+2πik/n}.
  for (let k = 0; k < n / 2; k += 1) { cos[k] = Math.cos((2 * Math.PI * k) / n); sin[k] = Math.sin((2 * Math.PI * k) / n); }
  return function inverse(re, im) {
    for (let i = 0; i < n; i += 1) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k += 1) {
          const wr = cos[k * step];
          const wi = sin[k * step];
          const a = start + k;
          const b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
    for (let i = 0; i < n; i += 1) { re[i] /= n; im[i] /= n; }
  };
}

/**
 * Samples from a Vocos spectrum.
 * @param {{ mag: ArrayLike<number>, x: ArrayLike<number>, y: ArrayLike<number> }} spec  each [bins, frames], frames last
 * @param {{ bins: number, frames: number, nFft?: number, hop?: number }} shape
 * @returns {Float32Array}
 */
export function istft({ mag, x, y }, { bins, frames, nFft = 1024, hop = 256 }) {
  if (bins !== nFft / 2 + 1) throw new Error(`a spectrum of ${bins} bins is not one of an FFT of ${nFft}`);
  for (const t of [mag, x, y]) if (t.length !== bins * frames) throw new Error('the spectrum is not bins by frames');
  if (frames === 0) return new Float32Array(0);
  const inverse = makeInverseFft(nFft);
  const win = hann(nFft);
  const full = (frames - 1) * hop + nFft;
  const sum = new Float64Array(full);
  const env = new Float64Array(full);
  const re = new Float64Array(nFft);
  const im = new Float64Array(nFft);
  for (let f = 0; f < frames; f += 1) {
    for (let k = 0; k < bins; k += 1) {
      const m = mag[k * frames + f];
      re[k] = m * x[k * frames + f];
      im[k] = m * y[k * frames + f];
    }
    // A real signal's spectrum: the upper half mirrors the lower, conjugated;
    // the first and last bins are real (irfft ignores their imaginary part).
    im[0] = 0;
    im[nFft / 2] = 0;
    for (let k = 1; k < nFft / 2; k += 1) { re[nFft - k] = re[k]; im[nFft - k] = -im[k]; }
    inverse(re, im);
    const at = f * hop;
    for (let i = 0; i < nFft; i += 1) { sum[at + i] += re[i] * win[i]; env[at + i] += win[i] * win[i]; }
  }
  const pad = (nFft - hop) / 2;
  const out = new Float32Array(full - 2 * pad);
  for (let i = 0; i < out.length; i += 1) {
    const e = env[i + pad];
    out[i] = e > 1e-11 ? sum[i + pad] / e : 0;
  }
  return out;
}
