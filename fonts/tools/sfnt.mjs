// Reads what the font packs' checks need from a TrueType or OpenType file,
// and nothing more: its kind (TrueType outlines or CFF), its family name, and
// whether it draws a letter. Plain reading of the file's tables; nothing in
// the font is run.

const TRUETYPE = 0x00010000;
const OTTO = 0x4f54544f; // 'OTTO', CFF outlines
const TRUE = 0x74727565; // 'true', old Apple TrueType

/** The tables of a font file: { tag: { offset, length } }. Throws on a file that is not one. */
export function tables(buf) {
  if (buf.length < 12) throw new Error('too short to be a font');
  const version = buf.readUInt32BE(0);
  if (![TRUETYPE, OTTO, TRUE].includes(version)) throw new Error('not a TrueType or OpenType font');
  const count = buf.readUInt16BE(4);
  if (12 + count * 16 > buf.length) throw new Error('its table list runs past the file');
  const out = {};
  for (let i = 0; i < count; i += 1) {
    const at = 12 + i * 16;
    const tag = buf.toString('latin1', at, at + 4);
    const offset = buf.readUInt32BE(at + 8);
    const length = buf.readUInt32BE(at + 12);
    if (offset + length > buf.length) throw new Error(`its ${tag} table runs past the file`);
    out[tag] = { offset, length };
  }
  return out;
}

/** 'truetype' for TrueType outlines (glyf), 'cff' for CFF outlines. */
export function outlines(buf) {
  const t = tables(buf);
  if (buf.readUInt32BE(0) === OTTO || t.CFF || t.CFF2) return 'cff';
  if (!t.glyf || !t.loca) throw new Error('a TrueType font with no glyf or loca table');
  return 'truetype';
}

const utf16be = (b) => {
  let s = '';
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(b.readUInt16BE(i));
  return s;
};

/**
 * One name from the name table, Windows English (United States) first, then
 * any Windows Unicode entry, then Mac Roman English.
 */
export function nameOf(buf, id) {
  const t = tables(buf).name;
  if (!t) return null;
  const base = t.offset;
  const count = buf.readUInt16BE(base + 2);
  const strings = base + buf.readUInt16BE(base + 4);
  const found = [];
  for (let i = 0; i < count; i += 1) {
    const r = base + 6 + i * 12;
    if (buf.readUInt16BE(r + 6) !== id) continue;
    const platform = buf.readUInt16BE(r);
    const encoding = buf.readUInt16BE(r + 2);
    const language = buf.readUInt16BE(r + 4);
    const bytes = buf.subarray(strings + buf.readUInt16BE(r + 10), strings + buf.readUInt16BE(r + 10) + buf.readUInt16BE(r + 8));
    if (platform === 3 && (encoding === 1 || encoding === 10)) found.push({ rank: language === 0x409 ? 0 : 1, text: utf16be(bytes) });
    else if (platform === 0) found.push({ rank: 1, text: utf16be(bytes) });
    else if (platform === 1 && encoding === 0 && language === 0) found.push({ rank: 2, text: bytes.toString('latin1') });
  }
  found.sort((a, b) => a.rank - b.rank);
  return found[0]?.text ?? null;
}

/** The family, as a font list shows it: the typographic family (16), else the family (1). */
export const familyOf = (buf) => nameOf(buf, 16) || nameOf(buf, 1);

/** A function (code point) => true when the font maps it to a glyph, from its Unicode cmap. */
export function charMap(buf) {
  const t = tables(buf).cmap;
  if (!t) throw new Error('no cmap table');
  const base = t.offset;
  const count = buf.readUInt16BE(base + 2);
  const subtables = [];
  for (let i = 0; i < count; i += 1) {
    const r = base + 4 + i * 8;
    const platform = buf.readUInt16BE(r);
    const encoding = buf.readUInt16BE(r + 2);
    const at = base + buf.readUInt32BE(r + 4);
    const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    if (unicode) subtables.push({ at, format: buf.readUInt16BE(at) });
  }
  const full = subtables.find((s) => s.format === 12);
  if (full) {
    const groups = buf.readUInt32BE(full.at + 12);
    return (cp) => {
      for (let i = 0; i < groups; i += 1) {
        const g = full.at + 16 + i * 12;
        const start = buf.readUInt32BE(g);
        const end = buf.readUInt32BE(g + 4);
        if (cp >= start && cp <= end) return buf.readUInt32BE(g + 8) + (cp - start) !== 0;
      }
      return false;
    };
  }
  const bmp = subtables.find((s) => s.format === 4);
  if (!bmp) throw new Error('no Unicode cmap of format 4 or 12');
  const at = bmp.at;
  const segs = buf.readUInt16BE(at + 6) / 2;
  const ends = at + 14;
  const starts = ends + segs * 2 + 2;
  const deltas = starts + segs * 2;
  const ranges = deltas + segs * 2;
  return (cp) => {
    if (cp > 0xffff) return false;
    for (let i = 0; i < segs; i += 1) {
      if (cp > buf.readUInt16BE(ends + i * 2)) continue;
      const start = buf.readUInt16BE(starts + i * 2);
      if (cp < start) return false;
      const delta = buf.readUInt16BE(deltas + i * 2);
      const range = buf.readUInt16BE(ranges + i * 2);
      if (!range) return ((cp + delta) & 0xffff) !== 0;
      const g = ranges + i * 2 + range + (cp - start) * 2;
      const glyph = buf.readUInt16BE(g);
      return glyph !== 0 && ((glyph + delta) & 0xffff) !== 0;
    }
    return false;
  };
}

/** What the checks ask of a font file: { outlines, family, has(text) }. */
export function describe(buf) {
  const map = charMap(buf);
  return {
    outlines: outlines(buf),
    family: familyOf(buf),
    has: (text) => [...text].every((c) => map(c.codePointAt(0))),
  };
}
