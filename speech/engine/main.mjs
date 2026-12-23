// The speech engine pack's main module: what Rutba Office's main process loads
// for the `speech-engine` pack, as it loads any pack's main (register()).
//
// It serves the `speech` namespace (core change C6) and runs the model in an
// Electron utility process (worker.mjs), started on the first request and
// stopped after ten minutes idle. A say with no text and `warm: true` is a
// request too: the model and the voice are loaded and nothing is said, so the
// first sentence does not wait for the loading (Office 2.30).
//
// The process runs at normal priority. This file asked for below normal until
// Office 2.30 and never got it: the process has no pid until it has spawned.
// Below normal is wrong while a person listens: on a busy PC (all eight logical
// processors in use, 23 Dec 2026) it had 2.4 seconds of processor time in 12
// minutes and made no sound, where normal priority was done in 26 seconds.
// The core never sees a phoneme: the reader (C7) hands over sentences and
// plays the samples it is answered.
//
// What it needs from the core (C2), in the context register() is handed:
//   context.addons.list()   the verified add-ons: [{ id, kind, dir, manifest }]
//   context.addons.find(name)  the verified add-on with that id or provides name
// Each manifest is the signed one; its files' SHA-512 are passed on so the
// utility process checks every file as it reads it.

import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IDLE_MS = 10 * 60 * 1000;
/**
 * Half the logical processors, from two to four. Measured on an i5-8350U (eight
 * logical processors, busy, 23 Dec 2026), fp32, seconds of work for a second of
 * sound: two threads 2.8 to 3.9, four 2.2 to 3.4, in the same memory.
 */
const threadsFor = (processors) => Math.max(2, Math.min(4, Math.floor(processors / 2)));
const THREADS = threadsFor(os.cpus().length);
/** When more than one model is added, the one used (the person's choice comes first, C5). */
// fp32 first: the 16-bit build answers NaN for some sentence and voice pairs
// (paritas-lab smoke, 13 Nov 2026), so it comes last and is held from the feed.
const MODEL_ORDER = ['speech-kokoro-82m-fp32', 'speech-kokoro-82m-q8', 'speech-kokoro-82m-fp16'];
/** The languages this engine has a text step for, as voice packs name them. */
const SPOKEN = new Set(['en-US', 'en-GB']);
/** The same for grapheme voices (voice.family 'matcha': matcha.mjs), which need no Kokoro model. */
const GRAPHEME = new Set(['ur']);
const speakable = (voice) => (voice?.family === 'matcha' ? GRAPHEME.has(voice.language) : !voice?.family && SPOKEN.has(voice?.language));

/**
 * @param {object} context  from the core
 * @param {{ fork?: Function, idleMs?: number }} [deps]  stand-ins for tests
 */
export function createSpeechService(context, deps = {}) {
  const addons = context.addons;
  if (!addons?.list || !addons?.find) throw new Error('this Rutba Office has no add-ons folder; speech needs a newer Office');
  const fork = deps.fork || ((...a) => context.electron.utilityProcess.fork(...a));
  const idleMs = deps.idleMs ?? IDLE_MS;

  let child = null;
  let loaded = null;   // { model, vocoder, pronunciation: Set, voices: Set }
  let ortDir = HERE;
  let starting = null;
  let next = 1;
  const waiting = new Map();
  let idle = null;

  const touch = () => { clearTimeout(idle); idle = setTimeout(stop, idleMs); idle.unref?.(); };

  function ask(op, body = {}) {
    const id = next++;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      child.postMessage({ id, op, ...body });
    });
  }

  function stop() {
    clearTimeout(idle);
    if (child) { try { child.kill(); } catch { /* already gone */ } }
    child = null;
    loaded = null;
    starting = null;
    for (const w of waiting.values()) w.reject(new Error('speech stopped'));
    waiting.clear();
  }

  const shaOf = (manifest, file) => manifest.files?.[file]?.sha512;

  function pickModel() {
    const models = addons.list().filter((a) => a.kind === 'model' && (a.manifest.provides || []).includes('speech-kokoro-82m'));
    models.sort((a, b) => MODEL_ORDER.indexOf(a.id) - MODEL_ORDER.indexOf(b.id));
    return models[0] || null;
  }

  // The utility process, and the Kokoro model when one is added: a grapheme
  // voice speaks without it, and a Kokoro voice is refused at once without it.
  async function start() {
    const model = pickModel();
    const engine = addons.find('speech-engine');
    ortDir = engine?.dir || HERE;
    child = fork(path.join(HERE, 'worker.mjs'), [], { serviceName: 'Rutba Office speech', stdio: 'ignore' });
    child.on('message', (msg) => {
      const w = waiting.get(msg?.id);
      if (!w) return;
      waiting.delete(msg.id);
      if (msg.ok) w.resolve(msg.result); else w.reject(new Error(msg.error));
    });
    child.on('exit', () => { if (child) stop(); });
    if (model) await loadModel(model);
    loaded = { model: model?.id || null, vocoder: null, pronunciation: new Set(), voices: new Set() };
  }

  function loadModel(model) {
    return ask('load', {
      ortDir,
      model: { path: path.join(model.dir, 'model.onnx'), sha512: shaOf(model.manifest, 'model.onnx') },
      threads: THREADS,
    });
  }

  async function ready() {
    if (!loaded) { starting ||= start().finally(() => { starting = null; }); await starting; }
    touch();
  }

  async function ensureVoice(voiceId) {
    const v = addons.find(voiceId);
    if (!v || v.kind !== 'voice') throw new Error(`the voice ${voiceId} is not added`);
    if (v.manifest.voice?.family === 'matcha') return ensureGraphemeVoice(v);
    if (!loaded.model) {
      // Started for a grapheme voice: the Kokoro model is loaded at its first voice.
      const model = pickModel();
      if (!model) throw new Error('no speech model is added: add a voice in Voices and languages');
      await loadModel(model);
      loaded.model = model.id;
    }
    const pronId = v.manifest.requires.find((r) => r.startsWith('speech-'));
    const pron = addons.find(pronId);
    if (!pron) throw new Error(`${v.manifest.name} needs ${pronId}, which is not added`);
    if (!loaded.pronunciation.has(pron.id)) {
      const files = Object.fromEntries(Object.entries(pron.manifest.files || {}).filter(([n]) => /\.(dict|txt)$/.test(n) && !/^LICENSE|^NOTICE/.test(n)).map(([n, f]) => [n, f.sha512]));
      await ask('pronunciation', { pack: pron.id, dir: pron.dir, files });
      loaded.pronunciation.add(pron.id);
    }
    if (!loaded.voices.has(v.id)) {
      await ask('voice', { voice: v.id, dir: v.dir, sha512: shaOf(v.manifest, 'voice.bin'), language: v.manifest.voice.language, pronunciation: pron.id });
      loaded.voices.add(v.id);
    }
  }

  // A grapheme voice: the vocoder it names among what it requires, then its own acoustic model and symbols.
  async function ensureGraphemeVoice(v) {
    const vocId = v.manifest.requires.find((r) => r.startsWith('speech-vocos-'));
    const voc = vocId && addons.find(vocId);
    if (!voc || voc.kind !== 'model') throw new Error(`${v.manifest.name} needs ${vocId || 'a vocoder'}, which is not added`);
    if (loaded.vocoder !== voc.id) {
      await ask('vocoder', { ortDir, model: { path: path.join(voc.dir, 'model.onnx'), sha512: shaOf(voc.manifest, 'model.onnx') }, threads: THREADS });
      loaded.vocoder = voc.id;
    }
    if (!loaded.voices.has(v.id)) {
      const files = { 'voice.onnx': shaOf(v.manifest, 'voice.onnx'), 'vocab.json': shaOf(v.manifest, 'vocab.json') };
      await ask('voice', { voice: v.id, dir: v.dir, family: 'matcha', language: v.manifest.voice.language, files });
      loaded.voices.add(v.id);
    }
  }

  return {
    /** The voices added and speakable, for the reader's voice list. */
    async voices() {
      return addons.list()
        .filter((a) => a.kind === 'voice' && speakable(a.manifest.voice))
        .filter((a) => a.manifest.requires.every((r) => addons.find(r)))
        .map((a) => ({ id: a.id, name: a.manifest.name, language: a.manifest.voice.language, also: a.manifest.voice.alsoReads || [], gender: a.manifest.voice.gender, grade: a.manifest.voice.grade, note: a.manifest.voice.note }));
    },
    /**
     * One sentence as samples ({ samples: Float32Array, rate }). With no text and `warm`, the model and the
     * voice are loaded and nothing is said: `warmed: true` in the answer.
     */
    async say({ text, voice, speed = 1, warm = false } = {}) {
      if (typeof text !== 'string' || !text.trim()) {
        const nothing = { samples: new Float32Array(0), rate: 24000 };
        if (!warm) return nothing;
        await ready();
        await ensureVoice(voice);
        touch();
        return { ...nothing, warmed: true };
      }
      await ready();
      await ensureVoice(voice);
      const out = await ask('say', { text, voice, speed });
      touch();
      return out;
    },
    async cancel() { if (child && loaded) await ask('cancel'); return {}; },
    async status() { return { running: !!child, loaded: !!loaded, preparing: !!starting, model: loaded?.model || pickModel()?.id || null }; },
    /** For the core when it quits, or when free memory runs short. */
    stop,
  };
}

export { threadsFor };

/** What the core calls (docs/APP-PACKS.md 5.1.2): the namespaces this pack serves. */
export function register(context) {
  return { speech: createSpeechService(context) };
}
