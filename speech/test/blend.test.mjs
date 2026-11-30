// Voices made from others (S36): the blend, the source check and the build,
// with small made-up voices and no network. The two committed blends are
// checked against the pinned voices when those are in the cache.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { blendVoices, VOICE_BYTES, buildPack, ALLOWED } from '../tools/build-packs.mjs';
import { sources, cachedPath } from '../tools/fetch-sources.mjs';
import { checkFiles } from '../../tools/pack-core.mjs';

const SPEECH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const voiceOf = (f) => { const b = Buffer.alloc(VOICE_BYTES); for (let at = 0; at < VOICE_BYTES; at += 4) b.writeFloatLE(f(at / 4), at); return b; };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('a blend is the weighted sum of each number, the same bytes every time', () => {
  const a = voiceOf((i) => (i % 7) - 3);
  const b = voiceOf((i) => (i % 5) * 0.25);
  const half = blendVoices([a, b], [0.5, 0.5]);
  assert.equal(half.length, VOICE_BYTES);
  for (const i of [0, 1, 6, 255, 256, 130559]) assert.equal(half.readFloatLE(i * 4), Math.fround(0.5 * a.readFloatLE(i * 4) + 0.5 * b.readFloatLE(i * 4)));
  assert.ok(half.equals(blendVoices([a, b], [0.5, 0.5])));
  const tilted = blendVoices([a, b], [0.75, 0.25]);
  assert.equal(tilted.readFloatLE(0), Math.fround(0.75 * -3 + 0.25 * 0));
  // One voice and itself is that voice.
  assert.ok(blendVoices([a, a], [0.5, 0.5]).equals(a));
});

test('a blend refuses what is not two voices with weights adding up to 1', () => {
  const a = voiceOf(() => 1);
  assert.throws(() => blendVoices([a], [1]), /two voices or more/);
  assert.throws(() => blendVoices([a, a], [0.5]), /two voices or more/);
  assert.throws(() => blendVoices([a, a], [0.6, 0.6]), /add up to 1/);
  assert.throws(() => blendVoices([a, a], [1.5, -0.5]), /positive/);
  assert.throws(() => blendVoices([a, a.subarray(4)], [0.5, 0.5]), /522240 bytes/);
  const bad = Buffer.from(a);
  bad.writeFloatLE(NaN, 8);
  assert.throws(() => blendVoices([a, bad], [0.5, 0.5]), /not finite/);
});

test('a blended voice pack holds the blend alone, not the voices it is made from', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'blend-out-'));
  const a = voiceOf((i) => i % 3);
  const b = voiceOf((i) => -(i % 4));
  const blend = blendVoices([a, b], [0.5, 0.5]);
  const src = {
    id: 'voice-kokoro-bf-test', kind: 'voice', tags: ['en-GB'], requires: ['speech-en-kokoro'], name: 'Test (British English, female)',
    voice: { id: 'bf_test', name: 'Test', gender: 'female', language: 'en-GB' },
    licence: { spdx: 'Apache-2.0', credit: 'Made from two Kokoro-82M voices by hexgrad, half of each.' },
    files: [{ name: 'a.bin', url: 'https://example.com/a.bin', sha256: sha256(a), size: a.length }, { name: 'b.bin', url: 'https://example.com/b.bin', sha256: sha256(b), size: b.length }],
    blend: { of: [{ name: 'a.bin', weight: 0.5 }, { name: 'b.bin', weight: 0.5 }], sha256: sha256(blend) },
  };
  // The voices go in the cache under this test pack's own id, and are taken out after.
  const at = (f) => cachedPath(src, f);
  const made = [];
  try {
    for (const [f, bytes] of [[src.files[0], a], [src.files[1], b]]) { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), bytes); made.push(at(f)); }
    const m = buildPack(src, out, '2.29.0');
    const dir = path.join(out, src.id);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['LICENSE-apache-2.0.txt', 'NOTICE.txt', 'manifest.json', 'voice.bin']);
    assert.ok(fs.readFileSync(path.join(dir, 'voice.bin')).equals(blend));
    assert.deepEqual(checkFiles(dir, m, ALLOWED.voice), []);
    assert.equal(m.voice.id, 'bf_test');
    assert.throws(() => buildPack({ ...src, blend: { ...src.blend, sha256: '0'.repeat(64) } }, out, '2.29.0'), /not the pinned/);
    assert.throws(() => buildPack({ ...src, blend: { ...src.blend, of: [{ name: 'a.bin', weight: 0.5 }, { name: 'c.bin', weight: 0.5 }] } }, out, '2.29.0'), /not one of its files/);
  } finally {
    if (made.length) fs.rmSync(path.dirname(made[0]), { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

const blends = sources().filter((s) => s.blend);
test('the committed blends: two new British voices, a woman and a man, made from Kokoro\'s own', () => {
  assert.deepEqual(blends.map((s) => [s.id, s.voice.language, s.voice.gender]).sort(), [['voice-kokoro-bf-rose', 'en-GB', 'female'], ['voice-kokoro-bm-arthur', 'en-GB', 'male']]);
  for (const s of blends) {
    assert.equal(s.licence.spdx, 'Apache-2.0');
    for (const f of s.files) assert.match(f.url, /^https:\/\/huggingface\.co\/onnx-community\/Kokoro-82M-v1\.0-ONNX\/resolve\/[0-9a-f]{40}\/voices\/b[fm]_[a-z]+\.bin$/);
    // Each is made from voices of its own accent and gender.
    for (const b of s.blend.of) assert.ok(b.name.startsWith(s.voice.id.slice(0, 3)), `${s.id}: ${b.name}`);
    // The voices it is made from are pinned exactly as their own packs pin them.
    for (const f of s.files) {
      const own = JSON.parse(fs.readFileSync(path.join(SPEECH, 'packs', `voice-kokoro-${f.name.replace('.bin', '').replace('_', '-')}`, 'source.json'), 'utf8')).files[0];
      assert.equal(f.sha256, own.sha256);
      assert.equal(f.url, own.url);
    }
  }
});

for (const s of blends) {
  const cached = s.files.every((f) => fs.existsSync(cachedPath(s, f)));
  test(`${s.id}: the pinned blend is what its voices make`, { skip: !cached && 'its voices are not fetched' }, () => {
    const v = blendVoices(s.blend.of.map((b) => fs.readFileSync(cachedPath(s, s.files.find((f) => f.name === b.name)))), s.blend.of.map((b) => b.weight));
    assert.equal(sha256(v), s.blend.sha256);
  });
}
