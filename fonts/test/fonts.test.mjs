// The font packs: the font reader, the source check, and a pack built from a
// cache, all with no network. A small font is made here for the purpose; the
// real one is checked too when it is in the cache (after --fetch).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, nameOf, tables } from '../tools/sfnt.mjs';
import { buildPack, checkFont, sources, cachedPath, ALLOWED, CACHE } from '../tools/build-packs.mjs';
import { checkSource } from '../tools/check-fonts.mjs';
import { checkManifest, checkFiles, checkLicence } from '../../tools/pack-core.mjs';

const FONTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A font file with a name table, a format 4 cmap for `letters`, and empty outlines. */
function makeFont({ family = 'Test Face', version = 'Version 1.000', letters = 'Ab', cff = false } = {}) {
  const names = [[1, family], [5, version]];
  const nameRecs = Buffer.alloc(6 + names.length * 12);
  nameRecs.writeUInt16BE(0, 0);
  nameRecs.writeUInt16BE(names.length, 2);
  nameRecs.writeUInt16BE(nameRecs.length, 4);
  const strings = [];
  let at = 0;
  names.forEach(([id, text], i) => {
    const b = Buffer.from(text, 'utf16le').swap16();
    const r = 6 + i * 12;
    nameRecs.writeUInt16BE(3, r); nameRecs.writeUInt16BE(1, r + 2); nameRecs.writeUInt16BE(0x409, r + 4);
    nameRecs.writeUInt16BE(id, r + 6); nameRecs.writeUInt16BE(b.length, r + 8); nameRecs.writeUInt16BE(at, r + 10);
    strings.push(b); at += b.length;
  });
  const name = Buffer.concat([nameRecs, ...strings]);

  const cps = [...new Set([...letters].map((c) => c.codePointAt(0)))].sort((a, b) => a - b);
  const segs = cps.length + 1;
  const sub = Buffer.alloc(16 + segs * 8);
  sub.writeUInt16BE(4, 0); sub.writeUInt16BE(sub.length, 2); sub.writeUInt16BE(segs * 2, 6);
  const ends = 14, starts = ends + segs * 2 + 2, deltas = starts + segs * 2;
  cps.forEach((cp, i) => {
    sub.writeUInt16BE(cp, ends + i * 2); sub.writeUInt16BE(cp, starts + i * 2);
    sub.writeUInt16BE((i + 1 - cp + 0x10000) & 0xffff, deltas + i * 2);
  });
  sub.writeUInt16BE(0xffff, ends + cps.length * 2); sub.writeUInt16BE(0xffff, starts + cps.length * 2); sub.writeUInt16BE(1, deltas + cps.length * 2);
  const cmapHead = Buffer.alloc(12);
  cmapHead.writeUInt16BE(1, 2); cmapHead.writeUInt16BE(3, 4); cmapHead.writeUInt16BE(1, 6); cmapHead.writeUInt32BE(12, 8);
  const cmap = Buffer.concat([cmapHead, sub]);

  const list = cff ? [['CFF ', Buffer.alloc(4)], ['cmap', cmap], ['name', name]] : [['cmap', cmap], ['glyf', Buffer.alloc(4)], ['loca', Buffer.alloc(4)], ['name', name]];
  const head = Buffer.alloc(12 + list.length * 16);
  head.writeUInt32BE(cff ? 0x4f54544f : 0x00010000, 0);
  head.writeUInt16BE(list.length, 4);
  let offset = head.length;
  const bodies = [];
  list.forEach(([tag, body], i) => {
    const r = 12 + i * 16;
    head.write(tag, r, 'latin1'); head.writeUInt32BE(offset, r + 8); head.writeUInt32BE(body.length, r + 12);
    const padded = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4)]);
    bodies.push(padded); offset += padded.length;
  });
  return Buffer.concat([head, ...bodies]);
}

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'font-packs-'));

const URDU = 'ےڈبی';

test('the reader gives the outlines, the family, the version and the letters a font draws', () => {
  const buf = makeFont({ family: 'Noto Nastaliq Urdu', version: 'Version 3.009', letters: `Ab${URDU}` });
  const d = describe(buf);
  assert.equal(d.outlines, 'truetype');
  assert.equal(d.family, 'Noto Nastaliq Urdu');
  assert.equal(nameOf(buf, 5), 'Version 3.009');
  assert.equal(d.has(URDU), true);
  assert.equal(d.has('ےZ'), false);
  assert.equal(describe(makeFont({ cff: true })).outlines, 'cff');
  assert.throws(() => tables(Buffer.from('not a font at all')), /not a TrueType or OpenType font/);
  const cut = makeFont().subarray(0, 40);
  assert.throws(() => tables(cut), /runs past the file/);
});

test('a font is checked against its source: TrueType, the family, the version, the letters', () => {
  const src = { font: { family: 'Noto Nastaliq Urdu', version: 'Version 3.009', test: URDU } };
  assert.deepEqual(checkFont(makeFont({ family: 'Noto Nastaliq Urdu', version: 'Version 3.009', letters: URDU }), src), []);
  assert.match(checkFont(makeFont({ family: 'Noto Naskh Arabic', version: 'Version 3.009', letters: URDU }), src).join(), /family is Noto Naskh Arabic/);
  assert.match(checkFont(makeFont({ family: 'Noto Nastaliq Urdu', version: 'Version 3.008', letters: URDU }), src).join(), /version is Version 3.008/);
  assert.match(checkFont(makeFont({ family: 'Noto Nastaliq Urdu', version: 'Version 3.009', letters: 'بی' }), src).join(), /does not draw/);
  assert.match(checkFont(makeFont({ family: 'Noto Nastaliq Urdu', version: 'Version 3.009', letters: URDU, cff: true }), src).join(), /not TrueType/);
  assert.match(checkFont(Buffer.from('<html>'), src).join(), /not a font Office reads/);
});

test('the committed sources pass their check; a bad source is refused with its reasons', () => {
  const all = sources();
  assert.ok(all.some((s) => s.id === 'font-aran'), 'font-aran is here');
  for (const s of all) assert.deepEqual(checkSource(s), [], s.id);
  const aran = all.find((s) => s.id === 'font-aran');
  assert.equal(aran.font.family, 'Noto Nastaliq Urdu', 'the family Office looks for Urdu in');
  assert.equal(aran.licence.spdx, 'OFL-1.1');
  for (const f of aran.files) assert.match(f.url, /^https:\/\/raw\.githubusercontent\.com\/google\/fonts\/[0-9a-f]{40}\/ofl\/notonastaliqurdu\//, 'from the maker\'s own source, at a commit');

  const bad = structuredClone(aran);
  bad.files[0].name = 'NotoNastaliqUrdu[wght].ttf';
  bad.files[1].url = 'http://example.com/OFL.txt';
  bad.licence.spdx = 'LicenseRef-Unknown';
  bad.script = 'Arab';
  const faults = checkSource(bad, 'font-aran').join('\n');
  assert.match(faults, /not a name a release keeps/);
  assert.match(faults, /not an https URL/);
  assert.match(faults, /not one a font pack may carry/);
  assert.match(faults, /the id names aran, the source Arab/);
  assert.match(checkSource({ ...aran, id: 'font-urdu-nastaliq' }, 'font-urdu-nastaliq').join(), /not a font pack id/);
  assert.match(checkSource({ ...aran, files: aran.files.filter((f) => !f.licence) }).join(), /no licence file/);
});

test('a pack is built from the cache: the font, its licence beside it, the credit, and a manifest the core accepts', () => {
  const cache = tmp();
  const out = tmp();
  const font = makeFont({ family: 'Noto Nastaliq Urdu', version: 'Version 3.009', letters: URDU });
  const ofl = Buffer.from('SIL OPEN FONT LICENSE Version 1.1\n');
  const src = {
    id: 'font-aran', kind: 'font', name: 'Noto Nastaliq Urdu', status: 'source', tags: ['ur'], requires: [], script: 'Aran',
    font: { family: 'Noto Nastaliq Urdu', version: 'Version 3.009', test: URDU },
    licence: { spdx: 'OFL-1.1', credit: 'By the Noto Project Authors, SIL OFL 1.1.' },
    files: [
      { name: 'NotoNastaliqUrdu-wght.ttf', url: 'https://example.com/a.ttf', sha256: sha256(font), size: font.length },
      { name: 'OFL.txt', licence: true, url: 'https://example.com/OFL.txt', sha256: sha256(ofl), size: ofl.length },
    ],
  };
  assert.deepEqual(checkSource(src), []);
  assert.throws(() => buildPack(src, out, '2.29.0', { cache }), /not in the cache/);
  fs.mkdirSync(path.join(cache, 'font-aran'));
  fs.writeFileSync(cachedPath(src, src.files[0], cache), font);
  fs.writeFileSync(cachedPath(src, src.files[1], cache), ofl);

  const m = buildPack(src, out, '2.29.0', { cache });
  const dir = path.join(out, 'font-aran');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['NOTICE.txt', 'NotoNastaliqUrdu-wght.ttf', 'OFL.txt', 'manifest.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')), m);
  assert.equal(m.kind, 'font');
  assert.equal(m.format, 1);
  assert.equal(m.version, '2.29.0');
  assert.equal(m.revision, 1);
  assert.equal(m.script, 'Aran');
  assert.deepEqual(m.font, { family: 'Noto Nastaliq Urdu' });
  assert.deepEqual(m.licence, { spdx: 'OFL-1.1', files: ['NOTICE.txt', 'OFL.txt'] });
  assert.deepEqual([...checkManifest(m, { office: '2.29.0' }), ...checkFiles(dir, m, ALLOWED), ...checkLicence(dir, m)], []);
  assert.match(fs.readFileSync(path.join(dir, 'NOTICE.txt'), 'utf8'), /SIL OFL 1\.1/);
  assert.ok(fs.readFileSync(path.join(dir, 'NotoNastaliqUrdu-wght.ttf')).equals(font), 'the font goes in unchanged');

  // A pack folder holds nothing else.
  fs.writeFileSync(path.join(dir, 'run.js'), '');
  assert.match(checkFiles(dir, m, ALLOWED).join(), /run\.js is not a file a font pack may hold/);

  // A cached file that is not the pinned one, or a font that is not the one named, is refused.
  fs.writeFileSync(cachedPath(src, src.files[1], cache), 'changed');
  assert.throws(() => buildPack(src, out, '2.29.0', { cache }), /not the pinned one/);
  fs.writeFileSync(cachedPath(src, src.files[1], cache), ofl);
  const other = makeFont({ family: 'Noto Naskh Arabic', version: 'Version 3.009', letters: URDU });
  fs.writeFileSync(cachedPath(src, src.files[0], cache), other);
  assert.throws(() => buildPack({ ...src, files: [{ ...src.files[0], sha256: sha256(other), size: other.length }, src.files[1]] }, out, '2.29.0', { cache }), /family is Noto Naskh Arabic/);
});

const aran = sources(['font-aran'])[0];
const cachedFont = aran && cachedPath(aran, aran.files[0]);
test('the real Noto Nastaliq Urdu, when fetched, is the font its source names', { skip: !(cachedFont && fs.existsSync(cachedFont)) && `not fetched into ${CACHE}` }, () => {
  const buf = fs.readFileSync(cachedFont);
  assert.equal(buf.length, aran.files[0].size);
  assert.equal(sha256(buf), aran.files[0].sha256);
  assert.deepEqual(checkFont(buf, aran), []);
  assert.equal(describe(buf).family, 'Noto Nastaliq Urdu');
});

test('the fonts folder keeps fetched and built files out of git', () => {
  const ignore = fs.readFileSync(path.join(FONTS, '.gitignore'), 'utf8');
  assert.match(ignore, /^\.cache\/$/m);
  assert.match(ignore, /^dist\/$/m);
});
