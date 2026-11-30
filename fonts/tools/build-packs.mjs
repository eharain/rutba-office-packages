// Builds the font packs for the Office release in office.json, into
// fonts/dist/v<version>/, ready for tools/sign.mjs and tools/feed.mjs at the
// repository root, as the speech packs are built.
//
//   node tools/build-packs.mjs --fetch [id ...]   the pinned files into the cache
//   node tools/build-packs.mjs [id ...]           all packs when none named
//   FONTS_CACHE=<dir>                              default: fonts/.cache, ignored by git
//
// A font pack holds a face the person's computer lacks for a language, made
// by others and kept as its maker released it: the font file, its licence
// beside it, a NOTICE.txt with the credit, and manifest.json. Each file is
// fetched by the URL and SHA-256 pinned in source.json, from the maker's own
// source, and checked again here before it goes in. A font is checked to be
// what source.json says: TrueType outlines, the family named, the version
// named, and the letters of its language drawn.
//
// Nothing fetched is committed: the fonts are other people's files, pinned here.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { checkManifest, checkFiles, checkRequires, checkLicence, officePin } from '../../tools/pack-core.mjs';
import { describe, nameOf } from './sfnt.mjs';

const FONTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PACKS = path.join(FONTS, 'packs');
export const CACHE = process.env.FONTS_CACHE || path.join(FONTS, '.cache');

/**
 * The names a file in a font pack may have: plain letters, digits, dots,
 * hyphens and underscores, so the release asset made from it keeps its name
 * (a release renames brackets and spaces) and Office serves it as it is.
 */
export const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The files a font pack may hold, besides its licence files. */
export const ALLOWED = (f) => (FILE_NAME.test(f) && /\.(ttf|otf)$/i.test(f)) || f === 'manifest.json';

export function sources(ids = [], dir = PACKS) {
  return fs.readdirSync(dir)
    .filter((id) => !ids.length || ids.includes(id))
    .filter((id) => fs.existsSync(path.join(dir, id, 'source.json')))
    .map((id) => JSON.parse(fs.readFileSync(path.join(dir, id, 'source.json'), 'utf8')));
}

export const cachedPath = (pack, file, cache = CACHE) => path.join(cache, pack.id, file.name);

export function sha256Of(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Fetches one pinned file into the cache; a file already there with the right hash is kept. */
export async function fetchFile(pack, file, { cache = CACHE } = {}) {
  const dest = cachedPath(pack, file, cache);
  if (fs.existsSync(dest) && sha256Of(dest) === file.sha256) return { dest, fetched: false };
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  const res = await fetch(file.url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${pack.id}/${file.name}: HTTP ${res.status} from ${file.url}`);
  const h = crypto.createHash('sha256');
  let size = 0;
  const body = Readable.fromWeb(res.body);
  body.on('data', (c) => { h.update(c); size += c.length; });
  await pipeline(body, fs.createWriteStream(part));
  const got = h.digest('hex');
  if (got !== file.sha256 || size !== file.size) {
    fs.rmSync(part, { force: true });
    throw new Error(`${pack.id}/${file.name}: expected sha256 ${file.sha256} (${file.size} bytes), got ${got} (${size} bytes)`);
  }
  fs.renameSync(part, dest);
  return { dest, fetched: true };
}

/** Faults in a font file against its source: outlines, family, version and letters. */
export function checkFont(buf, src) {
  let d;
  try { d = describe(buf); } catch (e) { return [`not a font Office reads: ${e.message}`]; }
  const faults = [];
  if (d.outlines !== 'truetype') faults.push(`its outlines are ${d.outlines}, not TrueType`);
  if (d.family !== src.font.family) faults.push(`its family is ${d.family}, not ${src.font.family}`);
  if (src.font.version && nameOf(buf, 5) !== src.font.version) faults.push(`its version is ${nameOf(buf, 5)}, not ${src.font.version}`);
  if (src.font.test && !d.has(src.font.test)) faults.push(`it does not draw ${src.font.test}`);
  return faults;
}

function manifestFor(src, version, licenceFiles) {
  return {
    id: src.id,
    kind: 'font',
    format: 1,
    version,
    revision: src.revision || 1,
    name: src.name,
    status: src.status || 'source',
    tags: src.tags || [],
    requires: src.requires || [],
    script: src.script,
    font: { family: src.font.family },
    licence: { spdx: src.licence.spdx, files: licenceFiles },
  };
}

/**
 * Builds one font pack folder from the cache. Returns its manifest.
 * @param {object} src  source.json
 * @param {string} out  dist/v<version>
 * @param {string} version
 */
export function buildPack(src, out, version, { cache = CACHE } = {}) {
  const dir = path.join(out, src.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const licenceFiles = [];
  const fonts = [];
  for (const f of src.files || []) {
    const from = cachedPath(src, f, cache);
    if (!fs.existsSync(from)) throw new Error(`${src.id}/${f.name}: not in the cache; run tools/build-packs.mjs --fetch first`);
    if (sha256Of(from) !== f.sha256) throw new Error(`${src.id}/${f.name}: the cached file is not the pinned one`);
    fs.copyFileSync(from, path.join(dir, f.name));
    if (f.licence) licenceFiles.push(f.name);
    else fonts.push(f.name);
  }
  if (!fonts.length) throw new Error(`${src.id}: no font file`);
  for (const name of fonts) {
    const faults = checkFont(fs.readFileSync(path.join(dir, name)), src);
    if (faults.length) throw new Error(`${src.id}/${name}: ${faults.join('; ')}`);
  }
  if (src.licence.credit) {
    fs.writeFileSync(path.join(dir, 'NOTICE.txt'), `${src.name}\n\n${src.licence.credit}\n`);
    licenceFiles.push('NOTICE.txt');
  }
  const manifest = manifestFor(src, version, licenceFiles.sort());
  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const faults = [...checkManifest(manifest, { office: version }), ...checkFiles(dir, manifest, ALLOWED), ...checkLicence(dir, manifest)];
  if (faults.length) throw new Error(`${src.id}: ${faults.join('; ')}`);
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const ids = args.filter((a) => !a.startsWith('--'));
  let failed = 0;
  if (args.includes('--fetch')) {
    for (const pack of sources(ids)) {
      for (const file of pack.files || []) {
        try {
          const { dest, fetched } = await fetchFile(pack, file);
          console.log(`${fetched ? 'fetched' : 'cached '} ${pack.id}/${file.name} -> ${dest}`);
        } catch (e) { failed++; console.error(String(e.message || e)); }
      }
    }
    process.exit(failed ? 1 : 0);
  }
  const { version } = officePin();
  const out = path.join(FONTS, 'dist', `v${version}`);
  const built = [];
  for (const src of sources(ids)) {
    try { built.push(buildPack(src, out, version)); } catch (e) { failed++; console.error(String(e.message || e)); }
  }
  for (const [id, f] of checkRequires(built)) { failed++; console.error(`${id}: ${f.join('; ')}`); }
  console.log(`font packs for Office ${version}: ${built.length} built into ${out}`);
  process.exit(failed ? 1 : 0);
}
