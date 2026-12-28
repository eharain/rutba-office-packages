// Compares a built ONNX Runtime with the one in a published speech engine
// (.github/workflows/engine-trial.yml).
//
//   node speech/tools/engine-trial.mjs --built <folder> --engine <folder> --model <folder> --voice <folder> [--trace]
//
// --built   the two built files, onnxruntime.dll and onnxruntime_binding.node
// --engine  a speech-engine folder with the files to compare with; only read
// --model   a Kokoro model pack's folder; --voice, a Kokoro voice pack's
// --trace   also records Windows events while each speaks (needs an administrator)
//
// Everything found is printed as JSON. Exit 1 when a check fails.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { importsOf, isRuntimeFile, libraryNeeds } from './native.mjs';
import { BIN, loadAlone } from './no-runtime.mjs';

const FILES = ['onnxruntime.dll', 'onnxruntime_binding.node'];
/** ONNX Runtime's two event providers. */
const PROVIDERS = ['3a26b1ff-7484-7484-7484-15261f42614d', '929dd115-1ecb-4cb5-b060-ebd4983c421d'];
/** The provider group {4f50731a-89cf-4782-b3e0-dce8c90476ba}, as a file holds it. */
const GROUP = Buffer.from('1a73504fcf898247b3e0dce8c90476ba', 'hex');
const PHONEMES = 'wˈɛlkəm tə ðə nˈu stˈɑɹTəɹz. ðə mˈiTɪŋ bɪɡˈɪnz æt tˈɛn, ænd wi hˈoʊp ju ɛnʤˈY ɪt.';
const THREADS = 2;

/** What two sounds differ by: the largest and the root mean square difference of a sample. */
export function difference(a, b) {
  if (a.length !== b.length) return { samples: [a.length, b.length], same: false, largest: null, rms: null };
  let largest = 0;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = Math.abs(a[i] - b[i]);
    if (d > largest || Number.isNaN(d)) largest = d; // One sample that is no number, and the whole is.
    sum += d * d;
  }
  return { samples: [a.length, b.length], same: largest === 0, largest, rms: Math.sqrt(sum / (a.length || 1)) };
}

/** What a library's file says of itself. */
export function readLibrary(dir) {
  return Object.fromEntries(FILES.map((name) => {
    const file = path.join(dir, name);
    const bytes = fs.readFileSync(file);
    return [name, {
      size: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      imports: importsOf(file),
      registersEvents: bytes.includes('EventRegister\0', 0, 'latin1'),
      groupMark: bytes.includes(GROUP),
    }];
  }));
}

/** Speaks one sentence with the engine folder given and leaves its samples in `out`; run in a process of its own. */
async function speak({ engine, model, voice, out }) {
  const { createRunner, readVoice } = await import(pathToFileURL(path.join(engine, 'runner.mjs')));
  const ort = createRequire(path.join(engine, 'package.json'))('onnxruntime-node');
  const { vocab } = JSON.parse(fs.readFileSync(path.join(engine, 'vocab.json'), 'utf8'));
  const session = await ort.InferenceSession.create(fs.readFileSync(path.join(model, 'model.onnx')), { executionProviders: ['cpu'], intraOpNumThreads: THREADS, interOpNumThreads: 1, graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false });
  const runner = createRunner(ort, session, vocab);
  const style = readVoice(fs.readFileSync(path.join(voice, 'voice.bin')));
  await runner.say(PHONEMES, style); // The first run also warms up.
  const from = performance.now();
  const { samples } = await runner.say(PHONEMES, style);
  const ms = performance.now() - from;
  fs.writeFileSync(out, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  console.log(JSON.stringify({ ms: Math.round(ms), realtime: Number((samples.length / 24000 / (ms / 1000)).toFixed(2)) }));
}

const self = fileURLToPath(import.meta.url);
const run = (file, args) => execFileSync(file, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });

/** The events of the two providers that Windows records while `work` runs. */
function eventsDuring(work, dir) {
  const name = `rutba-engine-trial-${process.pid}`;
  const list = path.join(dir, 'providers.txt');
  const log = path.join(dir, 'events.etl');
  const xml = path.join(dir, 'events.xml');
  for (const f of [log, xml]) fs.rmSync(f, { force: true });
  fs.writeFileSync(list, PROVIDERS.map((p) => `{${p}} 0xffffffffffffffff 0xff\r\n`).join(''));
  run('logman.exe', ['start', name, '-pf', list, '-o', log, '-ets']);
  try { work(); } finally { run('logman.exe', ['stop', name, '-ets']); }
  run('tracerpt.exe', [log, '-o', xml, '-of', 'XML', '-y']);
  const bytes = fs.readFileSync(xml);
  const text = bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8').toLowerCase();
  return Object.fromEntries(PROVIDERS.map((p) => [p, text.split(`guid="{${p}}"`).length - 1]));
}

function trial({ built, engine, model, voice, trace }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rutba-engine-trial-'));
  try {
    const ours = path.join(dir, 'engine');
    fs.cpSync(engine, ours, { recursive: true });
    for (const f of FILES) fs.copyFileSync(path.join(built, f), path.join(ours, BIN, f));
    const engines = { published: engine, built: ours };
    const found = { files: {}, loaded: {}, speech: {}, events: {} };
    const speakOnce = (which) => {
      const out = path.join(dir, `${which}.f32`);
      const said = JSON.parse(run(process.execPath, [self, '--speak', JSON.stringify({ engine: engines[which], model, voice, out })]));
      const b = fs.readFileSync(out);
      return { ...said, samples: new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) };
    };
    const last = {};
    for (const which of Object.keys(engines)) {
      found.files[which] = readLibrary(path.join(engines[which], BIN));
      found.loaded[which] = loadAlone(path.join(engines[which], BIN));
      found.speech[which] = [];
    }
    // In turn, so that a slow spell of the machine meets both.
    for (let i = 0; i < 3; i += 1) {
      for (const which of Object.keys(engines)) {
        const { samples, ...times } = speakOnce(which);
        last[which] = samples;
        found.speech[which].push(times);
      }
    }
    found.sound = difference(last.published, last.built);
    if (trace) for (const which of Object.keys(engines)) found.events[which] = eventsDuring(() => speakOnce(which), dir);

    const needs = libraryNeeds(ours);
    const files = Object.values(found.files.built);
    const count = (e) => Object.values(e).reduce((a, n) => a + n, 0);
    found.checks = {
      'the built files ask for no Visual C++ runtime': !files.some((f) => f.imports.some(isRuntimeFile)),
      'they ask for nothing that is not part of Windows': !needs.faults.length,
      'they load, and bring no runtime in from elsewhere': found.loaded.built.loaded && !found.loaded.built.runtime.length,
      'they do not register events': !files.some((f) => f.registersEvents),
      'they carry no provider group mark': !files.some((f) => f.groupMark),
      'the built engine speaks as many samples as the published one, none far off': found.sound.largest !== null && found.sound.largest < 0.01,
      ...(trace ? {
        // The published library shows that the recording works.
        'events of the published library were recorded': count(found.events.published) > 0,
        'no event of the built library was recorded': count(found.events.built) === 0,
      } : {}),
    };
    found.faults = needs.faults;
    return found;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === self) {
  const at = (name) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? null : process.argv[i + 1]; };
  if (at('speak')) await speak(JSON.parse(at('speak')));
  else {
    const o = Object.fromEntries(['built', 'engine', 'model', 'voice'].map((n) => {
      if (!at(n)) throw new Error(`give --${n} <folder>`);
      return [n, path.resolve(at(n))];
    }));
    const found = trial({ ...o, trace: process.argv.includes('--trace') });
    console.log(JSON.stringify(found, null, 2));
    for (const [check, ok] of Object.entries(found.checks)) console.log(`${ok ? 'pass' : 'FAIL'}  ${check}`);
    process.exitCode = Object.values(found.checks).every(Boolean) ? 0 : 1;
  }
}
