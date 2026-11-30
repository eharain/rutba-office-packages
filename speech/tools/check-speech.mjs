// Checks the speech packs' sources, with no network and nothing fetched:
//   - every pack folder has a source.json with the fields its kind needs;
//   - every remote file is pinned by an https URL, a SHA-256 and, for files
//     we did not write, a size;
//   - `requires` names a pack id or a `provides` name some pack gives;
//   - the Office word list parses, and every word in it turns into symbols the
//     voices know, in US and British English;
//   - the engine's vocabulary has Kokoro's 115 symbols;
//   - no eSpeak, phonemizer or misaki dictionary is named anywhere in speech/.
//
//   node tools/check-speech.mjs        exits 1 on any fault

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { arpabetToKokoro } from '../engine/text/en.mjs';
import { plan } from './build-packs.mjs';

const SPEECH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKS = path.join(SPEECH, 'packs');
const KINDS = { engine: [], model: ['provides', 'requires'], pronunciation: ['tags', 'requires'], voice: ['requires', 'voice'] };
const ID = /^(speech-engine|speech-kokoro-82m-(fp16|fp32|q8)|speech-vocos-22khz|speech-[a-z]{2,3}(-[a-z0-9]+)*-kokoro|voice-kokoro-[a-z]{2}-[a-z0-9]+|voice-matcha-[a-z]{2,3}-[a-z0-9]+)$/;

let faults = 0;
const fault = (where, msg) => { faults++; console.error(`${where}: ${msg}`); };

const vocab = JSON.parse(fs.readFileSync(path.join(SPEECH, 'engine', 'vocab.json'), 'utf8')).vocab;
if (Object.keys(vocab).length !== 115) fault('engine/vocab.json', `expected 115 symbols, found ${Object.keys(vocab).length}`);

const packs = [];
for (const id of fs.readdirSync(PACKS)) {
  const dir = path.join(PACKS, id);
  if (!fs.statSync(dir).isDirectory()) continue;
  if (!ID.test(id)) fault(id, 'not a speech pack id');
  const file = path.join(dir, 'source.json');
  if (!fs.existsSync(file)) { if (id !== 'speech-engine') fault(id, 'no source.json'); continue; }
  const src = JSON.parse(fs.readFileSync(file, 'utf8'));
  packs.push(src);
  if (src.id !== id) fault(id, `source.json says id ${src.id}`);
  if (!KINDS[src.kind]) { fault(id, `unknown kind ${src.kind}`); continue; }
  for (const f of KINDS[src.kind]) if (src[f] === undefined) fault(id, `no ${f}`);
  if (!src.licence?.spdx) fault(id, 'no licence.spdx');
  for (const f of src.files || []) {
    if (!/^https:\/\//.test(f.url || '')) fault(id, `${f.name}: not an https URL`);
    if (!/^[0-9a-f]{64}$/.test(f.sha256 || '')) fault(id, `${f.name}: no SHA-256`);
    if (!(f.size > 0)) fault(id, `${f.name}: no size`);
  }
  for (const f of src.local || []) if (!fs.existsSync(path.join(dir, f))) fault(id, `${f} is listed but missing`);
  // A voice made from others: each named among its files, weights that add up to 1, the result pinned.
  if (src.blend) {
    const of = src.blend.of || [];
    if (src.kind !== 'voice') fault(id, 'only a voice is made as a blend');
    if (of.length < 2) fault(id, 'a blend is of two voices or more');
    for (const b of of) if (!(src.files || []).some((f) => f.name === b.name)) fault(id, `the blend names ${b.name}, which is not one of its files`);
    if (of.some((b) => !(b.weight > 0)) || Math.abs(of.reduce((a, b) => a + (b.weight || 0), 0) - 1) > 1e-9) fault(id, 'blend weights are positive and add up to 1');
    if (!/^[0-9a-f]{64}$/.test(src.blend.sha256 || '')) fault(id, 'the blend has no pinned SHA-256');
    if (!/blend|made .* from|from two/i.test(src.licence?.credit || '')) fault(id, 'the credit does not say the voice is made from others');
  }
  // A voice that reads letters as written (matcha.mjs): its own acoustic model and symbols, and the vocoder it speaks through.
  if (src.voice?.family === 'matcha') {
    const names = (src.files || []).map((f) => f.name).sort().join(' ');
    if (names !== 'vocab.json voice.onnx') fault(id, `a Matcha voice holds voice.onnx and vocab.json, not ${names}`);
    if (!(src.requires || []).some((r) => r.startsWith('speech-vocos-'))) fault(id, 'a Matcha voice requires a vocoder');
    if (!/^voice-matcha-/.test(id)) fault(id, 'a Matcha voice is named voice-matcha-*');
  }
}

// A voice whose language has no pronunciation pack yet waits; anything else must have what it needs.
const { waiting } = plan(packs);
const waits = new Set(waiting.map((p) => p.id));
const names = new Set(packs.flatMap((p) => [p.id, ...(p.provides || [])]).concat('speech-engine'));
for (const p of packs) for (const r of p.requires || []) if (!names.has(r) && !waits.has(p.id)) fault(p.id, `requires ${r}, which no pack is or provides`);

// The Office word list.
const words = path.join(PACKS, 'speech-en-kokoro', 'office-words.txt');
if (fs.existsSync(words)) {
  const seen = new Set();
  for (const [n, line] of fs.readFileSync(words, 'utf8').split('\n').entries()) {
    if (!line.trim() || line.startsWith(';;;')) continue;
    const m = /^([a-z][a-z'-]*) ((?:[A-Z]{1,2}[012]? ?)+)$/.exec(line.trimEnd());
    if (!m) { fault(`office-words.txt:${n + 1}`, `not "word ARPABET": ${line}`); continue; }
    if (seen.has(m[1])) fault(`office-words.txt:${n + 1}`, `${m[1]} twice`);
    seen.add(m[1]);
    for (const accent of ['us', 'gb']) {
      const ph = arpabetToKokoro(m[2], { accent, word: m[1] });
      for (const ch of ph) if (vocab[ch] === undefined) fault(`office-words.txt:${n + 1}`, `${m[1]} (${accent}) gives ${JSON.stringify(ch)}, which the voices do not know`);
    }
  }
}

// Nothing GPL, and no dictionary of unstated origin, named as a source.
const BANNED = /espeak|phonemizer|us_gold|us_silver|gb_gold|gb_silver/i;
for (const p of packs) for (const f of p.files || []) if (BANNED.test(f.url) || BANNED.test(f.name)) fault(p.id, `${f.name} comes from a source speech packs may not use`);

if (faults) { console.error(`${faults} fault(s)`); process.exit(1); }
console.log(`speech packs: ${packs.length} sources checked, no faults; ${waits.size} voices wait for their language's pronunciation pack`);
