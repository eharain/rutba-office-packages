// The Matcha runner: a voice that reads letters as written (graphemes), with
// a Vocos vocoder, 22,050 samples a second. The first is the Urdu voice
// (AhsanTalal/urdu-matcha-tts): its acoustic model is the voice pack's
// voice.onnx, the vocoder is the speech-vocos-22khz model pack's model.onnx.
//
// No ONNX Runtime import: the caller hands in the runtime, as for runner.mjs.
//
// The acoustic model takes
//   x          int64 [1, 2n+1]  the symbol ids with the blank (0) before, between and after them
//   x_lengths  int64 [1]
//   scales     float32 [2]      [temperature 0.667, length scale: 1 / speed]
// and gives `mel` [1, 80, frames] and `mel_lengths`. Its sampler draws noise,
// so the same sentence is never twice the same samples. The vocoder takes
// `mels` [1, 80, frames] and gives `mag`, `x`, `y` [1, 513, frames], turned
// into samples here (istft.mjs).

import { istft } from './istft.mjs';
import { urduText } from './text/ur.mjs';
import { fitPhonemes } from './text/segment.mjs';

export const MATCHA_RATE = 22050;
/** The most symbols one call takes; Office hands at most 220 characters, and text/segment.mjs cuts longer. */
export const MATCHA_MOST = 400;
const TEMPERATURE = 0.667;

/** Symbol ids with the blank laid before, between and after them. */
export function intersperse(ids, blank = 0) {
  const out = new Array(ids.length * 2 + 1).fill(blank);
  ids.forEach((id, i) => { out[i * 2 + 1] = id; });
  return out;
}

/**
 * @param {object} ort       the ONNX Runtime module (Tensor)
 * @param {object} vocoder   an InferenceSession over the Vocos model
 */
export function createMatchaRunner(ort, vocoder) {
  let busy = Promise.resolve();
  /**
   * One piece of text, already through its text step, as samples.
   * @param {string} text
   * @param {{ session: object, vocab: Record<string, number> }} voice  the voice's acoustic model and symbols
   * @param {{ speed?: number }} [opts]
   * @returns {Promise<{ samples: Float32Array }>}
   */
  function say(text, voice, { speed = 1 } = {}) {
    if (!(speed >= 0.5 && speed <= 2)) throw new Error('speed must be between 0.5 and 2');
    const ids = [...text].map((c) => voice.vocab[c]).filter((id) => id !== undefined);
    if (!ids.length) return Promise.resolve({ samples: new Float32Array(0) });
    if (ids.length > MATCHA_MOST) throw new Error(`too many letters for one call: ${ids.length} > ${MATCHA_MOST}`);
    const x = BigInt64Array.from(intersperse(ids).map(BigInt));
    const feeds = {
      x: new ort.Tensor('int64', x, [1, x.length]),
      x_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(x.length)]), [1]),
      scales: new ort.Tensor('float32', new Float32Array([TEMPERATURE, 1 / speed]), [2]),
    };
    // One call at a time, in the order asked: the sessions are shared.
    const run = busy.then(async () => {
      const out = await voice.session.run(feeds);
      const [, bands, all] = out.mel.dims;
      const frames = Math.min(all, Number(out.mel_lengths?.data?.[0] ?? all));
      let mel = out.mel.data;
      if (frames !== all) {
        const cut = new Float32Array(bands * frames);
        for (let b = 0; b < bands; b += 1) cut.set(mel.subarray(b * all, b * all + frames), b * frames);
        mel = cut;
      }
      const spec = await vocoder.run({ mels: new ort.Tensor('float32', mel, [1, bands, frames]) });
      const [, bins, n] = spec.mag.dims;
      return istft({ mag: spec.mag.data, x: spec.x.data, y: spec.y.data }, { bins, frames: n });
    });
    busy = run.catch(() => {});
    return run.then((samples) => {
      for (let i = 0; i < samples.length; i += 1) if (!Number.isFinite(samples[i])) throw new Error('the speech model gave no usable sound for this sentence');
      return { samples };
    });
  }
  return { say };
}

/** The text steps of grapheme voices, by the language their packs name. */
const STEPS = { ur: urduText };
export const graphemeLanguages = () => Object.keys(STEPS);

/**
 * The grapheme voices' speaker: text, a voice and a speed in; samples out.
 * Pure, as speaker.mjs is: the utility process (worker.mjs) hands in the
 * runtime and the sessions.
 * @param {{ ort: object, vocoder: object }} o
 */
export function createGraphemeSpeaker({ ort, vocoder }) {
  const runner = createMatchaRunner(ort, vocoder);
  const voices = new Map(); // voice id -> { language, session, vocab }
  let generation = 0;
  return {
    addVoice(id, { language, session, vocab }) {
      if (!STEPS[language]) throw new Error(`no text step for ${language} yet`);
      voices.set(id, { language, session, vocab });
    },
    removeVoice(id) { voices.delete(id); },
    has: (id) => voices.has(id),
    cancel() { generation++; },
    /**
     * @param {{ text: string, voice: string, speed?: number }} req
     * @returns {Promise<{ samples: Float32Array, rate: number, spelt: string[], dropped: string[], cancelled?: boolean }>}
     */
    async say({ text, voice, speed = 1 }) {
      const v = voices.get(voice);
      if (!v) throw new Error(`the voice ${voice} is not added`);
      const mine = generation;
      const { text: said, dropped } = STEPS[v.language](String(text), v.vocab);
      const parts = [];
      for (const piece of fitPhonemes(said, MATCHA_MOST)) {
        if (mine !== generation) return { samples: new Float32Array(0), rate: MATCHA_RATE, spelt: [], dropped, cancelled: true };
        parts.push((await runner.say(piece, v, { speed })).samples);
      }
      if (mine !== generation) return { samples: new Float32Array(0), rate: MATCHA_RATE, spelt: [], dropped, cancelled: true };
      const gap = Math.round(MATCHA_RATE * 0.12);
      const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0) + gap * Math.max(parts.length - 1, 0));
      let at = 0;
      for (const [i, p] of parts.entries()) { if (i) at += gap; out.set(p, at); at += p.length; }
      return { samples: out, rate: MATCHA_RATE, spelt: [], dropped };
    },
  };
}
