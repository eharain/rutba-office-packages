// Checks the font packs' sources, with no network and nothing fetched:
//   - every pack folder is named font-<script>, four letters in lower case,
//     as Rutba Office names the pack it looks for, and has a source.json
//     with the fields a font pack needs;
//   - every file is pinned by an https URL, a SHA-256 and a size, and has a
//     name a release keeps;
//   - the licence is one that allows the font to be handed out free with
//     Office, and its text is one of the files.
//
//   node tools/check-fonts.mjs        exits 1 on any fault

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKS, FILE_NAME } from './build-packs.mjs';

/** Licences a font pack may carry: each lets the font be handed out with other software. */
export const LICENCES = ['OFL-1.1', 'Apache-2.0'];
const ID = /^font-[a-z]{4}$/;
const SCRIPT = /^[A-Z][a-z]{3}$/;

/** The faults of one source.json, as words. */
export function checkSource(src, id = src.id) {
  const faults = [];
  if (!ID.test(id)) faults.push('not a font pack id (font-<script>)');
  if (src.id !== id) faults.push(`source.json says id ${src.id}`);
  if (src.kind !== 'font') faults.push(`kind ${src.kind} is not font`);
  for (const f of ['name', 'tags', 'requires', 'script', 'font', 'licence', 'files']) if (src[f] === undefined) faults.push(`no ${f}`);
  if (src.script !== undefined && !SCRIPT.test(src.script)) faults.push(`script ${src.script} is not an ISO 15924 code`);
  if (src.script && id.slice(5) !== src.script.toLowerCase()) faults.push(`the id names ${id.slice(5)}, the source ${src.script}`);
  if (!src.font?.family) faults.push('no font.family');
  if (!LICENCES.includes(src.licence?.spdx)) faults.push(`licence ${src.licence?.spdx} is not one a font pack may carry (${LICENCES.join(', ')})`);
  const files = src.files || [];
  if (!files.some((f) => f.licence)) faults.push('no licence file among the files');
  if (!files.some((f) => !f.licence && /\.(ttf|otf)$/i.test(f.name || ''))) faults.push('no font file among the files');
  for (const f of files) {
    if (!FILE_NAME.test(f.name || '')) faults.push(`${f.name}: not a name a release keeps (letters, digits, dot, hyphen, underscore)`);
    if (!/^https:\/\//.test(f.url || '')) faults.push(`${f.name}: not an https URL`);
    if (!/^[0-9a-f]{64}$/.test(f.sha256 || '')) faults.push(`${f.name}: no SHA-256`);
    if (!(f.size > 0)) faults.push(`${f.name}: no size`);
  }
  return faults;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let faults = 0;
  let checked = 0;
  for (const id of fs.readdirSync(PACKS)) {
    const dir = path.join(PACKS, id);
    if (!fs.statSync(dir).isDirectory()) continue;
    const file = path.join(dir, 'source.json');
    if (!fs.existsSync(file)) { faults++; console.error(`${id}: no source.json`); continue; }
    checked++;
    for (const f of checkSource(JSON.parse(fs.readFileSync(file, 'utf8')), id)) { faults++; console.error(`${id}: ${f}`); }
  }
  if (faults) { console.error(`${faults} fault(s)`); process.exit(1); }
  console.log(`font packs: ${checked} sources checked, no faults`);
}
