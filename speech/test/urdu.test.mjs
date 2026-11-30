// The letter-reading voices (S35): the inverse STFT, the Urdu text step, the
// Matcha runner and speaker, and the engine with an Urdu voice and no Kokoro
// model, all with stand-in runtimes and no model files.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { istft, hann } from '../engine/istft.mjs';
import { urduText, urduNumber, sayNumber } from '../engine/text/ur.mjs';
import { createMatchaRunner, createGraphemeSpeaker, intersperse, MATCHA_RATE } from '../engine/matcha.mjs';
import { createHandler } from '../engine/worker.mjs';
import { createSpeechService } from '../engine/main.mjs';

const made = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rutba-urdu-')); made.push(d); return d; };
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const sha = (b) => crypto.createHash('sha512').update(b).digest('base64');

/** A short Urdu symbol table: the blank, the space, a few letters and marks. */
const VOCAB = { _: 0, ' ': 17, a: 50, 'ا': 184, 'ب': 185, 'پ': 186, 'ک': 211, 'ل': 213, 'م': 214, 'ن': 215, 'ی': 221, 'ے': 222, 'ہ': 218, 'ر': 197, '۔': 295, '،': 296, '؟': 297 };

test('the inverse STFT gives back a signal from its windowed spectrum', () => {
  for (const [nFft, hop, frames] of [[64, 16, 12], [1024, 256, 6]]) {
    const pad = (nFft - hop) / 2;
    const signal = Float64Array.from({ length: frames * hop }, (_, i) => Math.sin(i * 0.3) * 0.5 + Math.cos(i * 0.07) * 0.2);
    const padded = new Float64Array(signal.length + 2 * pad);
    padded.set(signal, pad);
    const w = hann(nFft);
    const bins = nFft / 2 + 1;
    const mag = new Float64Array(bins * frames);
    const x = new Float64Array(bins * frames);
    const y = new Float64Array(bins * frames);
    for (let f = 0; f < frames; f += 1) {
      for (let k = 0; k < bins; k += 1) {
        let re = 0; let im = 0;
        for (let n = 0; n < nFft; n += 1) { const v = padded[f * hop + n] * w[n]; re += v * Math.cos((2 * Math.PI * k * n) / nFft); im -= v * Math.sin((2 * Math.PI * k * n) / nFft); }
        const m = Math.hypot(re, im);
        mag[k * frames + f] = m; x[k * frames + f] = m ? re / m : 1; y[k * frames + f] = m ? im / m : 0;
      }
    }
    const out = istft({ mag, x, y }, { bins, frames, nFft, hop });
    assert.equal(out.length, frames * hop);
    let worst = 0;
    for (let i = 0; i < out.length; i += 1) worst = Math.max(worst, Math.abs(out[i] - signal[i]));
    assert.ok(worst < 1e-5, `nFft ${nFft}: off by ${worst}`);
  }
  assert.throws(() => istft({ mag: [], x: [], y: [] }, { bins: 100, frames: 0 }), /not one of an FFT/);
  assert.equal(istft({ mag: [], x: [], y: [] }, { bins: 513, frames: 0 }).length, 0);
});

test('Urdu numbers are said in lakh and crore, telephone numbers digit by digit', () => {
  assert.equal(urduNumber(0), 'صفر');
  assert.equal(urduNumber(99), 'ننانوے');
  assert.equal(urduNumber(101), 'ایک سو ایک');
  assert.equal(urduNumber(1250), 'ایک ہزار دو سو پچاس');
  assert.equal(urduNumber(1234567), 'بارہ لاکھ چونتیس ہزار پانچ سو سڑسٹھ');
  assert.equal(urduNumber(30000000), 'تین کروڑ');
  assert.equal(sayNumber('3.5'), 'تین اعشاریہ پانچ');
  assert.equal(sayNumber('0300'), 'صفر تین صفر صفر');
  assert.equal(sayNumber('1,250'), 'ایک ہزار دو سو پچاس');
  assert.throws(() => urduNumber(-1), /whole number/);
});

test('the Urdu text step: Urdu letters for Arabic look-alikes, Urdu marks, numbers as words, Latin words left out and counted', () => {
  // Arabic yeh and kaf become Urdu yeh and keheh; the full stop becomes the Urdu one.
  assert.deepEqual(urduText('كي.', VOCAB), { text: 'کی۔', dropped: [] });
  // Urdu digits are read; a Latin word is not, and is named; the blank symbol is never passed on.
  const r = urduText('۱۲ Office _ اب?', VOCAB);
  assert.deepEqual(r.dropped, ['Office']);
  assert.ok(r.text.startsWith('بارہ'), r.text);
  assert.ok(r.text.endsWith('اب؟'), r.text);
  assert.ok(!r.text.includes('_') && !/[A-Za-z]/.test(r.text));
  // Marks with no sound go; what the voice does not know becomes a space, and spaces close up.
  assert.equal(urduText('بـا\u200Cن ☃  م', VOCAB).text, 'بان م');
});

/** A stand-in runtime: the acoustic model gives 3 frames per symbol (one too many, cut by mel_lengths), the vocoder silence. */
function fakeOrt({ nan = false } = {}) {
  const calls = [];
  class Tensor { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } }
  const acoustic = {
    inputNames: ['x', 'x_lengths', 'scales'], outputNames: ['mel', 'mel_lengths'],
    run: async (f) => { calls.push({ acoustic: f }); const frames = f.x.dims[1] * 3; return { mel: new Tensor('float32', new Float32Array(80 * (frames + 1)), [1, 80, frames + 1]), mel_lengths: new Tensor('int64', BigInt64Array.from([BigInt(frames)]), [1]) }; },
  };
  const vocoder = {
    inputNames: ['mels'], outputNames: ['mag', 'x', 'y'],
    run: async (f) => { calls.push({ vocoder: f }); const n = f.mels.dims[2]; const mag = new Float32Array(513 * n); if (nan) mag[0] = NaN; return { mag: new Tensor('float32', mag, [1, 513, n]), x: new Tensor('float32', new Float32Array(513 * n).fill(1), [1, 513, n]), y: new Tensor('float32', new Float32Array(513 * n), [1, 513, n]) }; },
  };
  const sessions = [vocoder, acoustic];
  return { ort: { Tensor, InferenceSession: { create: async () => sessions.shift() } }, acoustic, vocoder, calls };
}

test('the Matcha runner: blanks between the symbols, the speed as the length scale, the mel cut to its length, the spectrum turned into samples', async () => {
  assert.deepEqual(intersperse([5, 6, 7]), [0, 5, 0, 6, 0, 7, 0]);
  const { ort, acoustic, vocoder, calls } = fakeOrt();
  const runner = createMatchaRunner(ort, vocoder);
  const out = await runner.say('اب', { session: acoustic, vocab: VOCAB }, { speed: 2 });
  const a = calls[0].acoustic;
  assert.deepEqual([...a.x.data].map(Number), [0, 184, 0, 185, 0]);
  assert.deepEqual([...a.x_lengths.data].map(Number), [5]);
  assert.deepEqual([...a.scales.data], [Math.fround(0.667), 0.5]);
  assert.deepEqual(calls[1].vocoder.mels.dims, [1, 80, 15], 'the mel is cut to mel_lengths');
  assert.equal(out.samples.length, 15 * 256);
  assert.equal((await runner.say('xyz', { session: acoustic, vocab: VOCAB })).samples.length, 0, 'nothing the voice knows, nothing said');
  assert.throws(() => runner.say('ا', { session: acoustic, vocab: VOCAB }, { speed: 3 }), /speed/);
  const bad = fakeOrt({ nan: true });
  await assert.rejects(createMatchaRunner(bad.ort, bad.vocoder).say('ا', { session: bad.acoustic, vocab: VOCAB }), /no usable sound/);
});

test('the grapheme speaker reads Urdu with an added voice at 22,050 a second, cuts long text, and refuses what it cannot read', async () => {
  const { ort, acoustic, vocoder, calls } = fakeOrt();
  const sp = createGraphemeSpeaker({ ort, vocoder });
  sp.addVoice('voice-matcha-ur-test', { language: 'ur', session: acoustic, vocab: VOCAB });
  assert.ok(sp.has('voice-matcha-ur-test'));
  const out = await sp.say({ text: 'اب Rutba.', voice: 'voice-matcha-ur-test' });
  assert.equal(out.rate, MATCHA_RATE);
  assert.deepEqual(out.dropped, ['Rutba']);
  assert.ok(out.samples.length > 0);
  const long = Array.from({ length: 120 }, () => 'ابن').join(' ');
  calls.length = 0;
  await sp.say({ text: long, voice: 'voice-matcha-ur-test' });
  const pieces = calls.filter((c) => c.acoustic);
  assert.ok(pieces.length >= 2, 'more than one model call');
  for (const c of pieces) assert.ok(c.acoustic.x.dims[1] <= 801);
  await assert.rejects(sp.say({ text: 'x', voice: 'voice-matcha-ur-none' }), /not added/);
  assert.throws(() => sp.addVoice('v', { language: 'pa', session: acoustic, vocab: VOCAB }), /no text step/);
});

test('the utility process loads the vocoder and a Matcha voice, checking each file against the signed hash, and answers in Urdu', async () => {
  const dir = tmp();
  const vocBytes = Buffer.from('vocoder bytes');
  const voiceBytes = Buffer.from('acoustic bytes');
  const vocab = Buffer.from(JSON.stringify(VOCAB));
  fs.writeFileSync(path.join(dir, 'model.onnx'), vocBytes);
  fs.writeFileSync(path.join(dir, 'voice.onnx'), voiceBytes);
  fs.writeFileSync(path.join(dir, 'vocab.json'), vocab);
  const { ort } = fakeOrt();
  const handle = createHandler({ loadOrt: () => ort });
  const voice = (files) => handle({ id: 3, op: 'voice', voice: 'u', dir, family: 'matcha', language: 'ur', files });
  assert.match((await voice({ 'voice.onnx': sha(voiceBytes), 'vocab.json': sha(vocab) })).error, /vocoder is not loaded/);
  assert.match((await handle({ id: 1, op: 'vocoder', ortDir: dir, model: { path: path.join(dir, 'model.onnx'), sha512: sha(Buffer.from('x')) } })).error, /not the file its pack lists/);
  assert.equal((await handle({ id: 2, op: 'vocoder', ortDir: dir, model: { path: path.join(dir, 'model.onnx'), sha512: sha(vocBytes) } })).ok, true);
  assert.match((await voice({ 'voice.onnx': sha(voiceBytes), 'vocab.json': sha(Buffer.from('{}')) })).error, /vocab.json is not the file/);
  assert.equal((await voice({ 'voice.onnx': sha(voiceBytes), 'vocab.json': sha(vocab) })).ok, true);
  const said = await handle({ id: 4, op: 'say', text: 'اب۔', voice: 'u' });
  assert.equal(said.ok, true);
  assert.equal(said.result.rate, 22050);
  // An English voice still needs the Kokoro model, which was never loaded.
  assert.match((await handle({ id: 5, op: 'say', text: 'Hello.', voice: 'e' })).error, /not loaded/);
  assert.equal((await handle({ id: 6, op: 'unvoice', voice: 'u' })).ok, true);
  assert.equal((await handle({ id: 7, op: 'say', text: 'ا', voice: 'u' })).ok, false);
});

test('the main module speaks an Urdu voice with no Kokoro model added, loading the vocoder and the voice once', async () => {
  const dir = tmp();
  const vocBytes = Buffer.from('vocoder bytes');
  const voiceBytes = Buffer.from('acoustic bytes');
  const vocab = Buffer.from(JSON.stringify(VOCAB));
  fs.writeFileSync(path.join(dir, 'model.onnx'), vocBytes);
  fs.writeFileSync(path.join(dir, 'voice.onnx'), voiceBytes);
  fs.writeFileSync(path.join(dir, 'vocab.json'), vocab);
  const add = (id, kind, manifest) => ({ id, kind, dir, manifest: { id, kind, requires: [], ...manifest } });
  const list = [
    add('speech-engine', 'engine', { provides: ['speech-engine'] }),
    add('speech-vocos-22khz', 'model', { provides: ['speech-vocos-22khz'], requires: ['speech-engine'], files: { 'model.onnx': { sha512: sha(vocBytes) } } }),
    add('voice-matcha-ur-test', 'voice', { name: 'Test (Urdu)', requires: ['speech-vocos-22khz'], voice: { language: 'ur', gender: 'female', family: 'matcha' }, files: { 'voice.onnx': { sha512: sha(voiceBytes) }, 'vocab.json': { sha512: sha(vocab) } } }),
    add('voice-matcha-ur-novoc', 'voice', { name: 'No vocoder (Urdu)', requires: ['speech-vocos-44khz'], voice: { language: 'ur', family: 'matcha' }, files: {} }),
    add('voice-kokoro-bf-emma', 'voice', { name: 'Emma', requires: ['speech-en-kokoro'], voice: { language: 'en-GB' }, files: {} }),
    // An Urdu voice that does not say it reads letters is not offered: no Kokoro text step reads Urdu.
    add('voice-kokoro-uf-none', 'voice', { name: 'None', requires: [], voice: { language: 'ur' }, files: {} }),
  ];
  const addons = { list: () => list, find: (n) => list.find((a) => a.id === n || (a.manifest.provides || []).includes(n)) || null };
  const { ort } = fakeOrt();
  const handle = createHandler({ loadOrt: () => ort });
  const seen = [];
  const fork = () => {
    const child = new EventEmitter();
    child.pid = 1;
    child.postMessage = async (m) => { seen.push(m.op); child.emit('message', await handle(m)); };
    child.kill = () => child.emit('exit');
    return child;
  };
  const svc = createSpeechService({ addons }, { fork, setPriority: () => {}, idleMs: 1000 });
  assert.deepEqual((await svc.voices()).map((v) => v.id), ['voice-matcha-ur-test'], 'the Urdu voice with its vocoder; not Emma, whose pronunciation pack is missing');
  const one = await svc.say({ text: 'اب۔', voice: 'voice-matcha-ur-test' });
  assert.equal(one.rate, 22050);
  await svc.say({ text: 'من۔', voice: 'voice-matcha-ur-test' });
  assert.deepEqual(seen, ['vocoder', 'voice', 'say', 'say'], 'no Kokoro model asked for; vocoder and voice loaded once');
  assert.equal((await svc.status()).model, null);
  await assert.rejects(svc.say({ text: 'ا', voice: 'voice-matcha-ur-novoc' }), /needs speech-vocos-44khz, which is not added/);
  await assert.rejects(svc.say({ text: 'Hello.', voice: 'voice-kokoro-bf-emma' }), /no speech model is added/);
  svc.stop();
});
