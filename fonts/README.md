# Font packs

Faces for the languages a computer has no font for, added on demand from
Voices and languages in Rutba Office. Rutba Office ships no fonts of its own:
a window draws its words in the computer's fonts, and a font pack is offered
only when this computer has no face for a language, or none in the style the
language is written in.

**No font pack is published yet.**

## The packs

| Pack | Face | For | Maker | Licence |
| :-- | :-- | :-- | :-- | :-- |
| `font-aran` | Noto Nastaliq Urdu, version 3.009 | Urdu, in Nastaliq: Windows has the letters only in Naskh | The Noto Project Authors (Google), from [notofonts/nastaliq](https://github.com/notofonts/nastaliq) through [google/fonts](https://github.com/google/fonts/tree/main/ofl/notonastaliqurdu) | SIL Open Font License 1.1 |

A pack is named `font-<script>`, by the ISO 15924 code of the script it is
for, in lower case, as Rutba Office names the pack it looks for (`Aran` is
Arabic written in Nastaliq).

## Layout

| Folder | What it holds |
| :-- | :-- |
| `packs/font-<script>/source.json` | Where each file comes from: the maker's own address at a fixed commit, its SHA-256 and size; the family and version the font must report; letters it must draw; its licence and credit. The font itself is not committed. |
| `tools/build-packs.mjs` | `--fetch` downloads the pinned files into `.cache/`; with no flag it builds each pack into `dist/v<version>/`, for `tools/sign.mjs` and `tools/feed.mjs` at the top. |
| `tools/check-fonts.mjs` | Checks the sources with no network. |
| `tools/sfnt.mjs` | Reads a font's family, version, outlines and letters, for the checks. |

```
npm run check
npm run fetch
npm run build
npm test
```

A built pack holds the font exactly as its maker released it, its licence
beside it, a `NOTICE.txt` with the credit, and `manifest.json`. A file keeps
its maker's name except for characters a release cannot carry in a file name:
Noto Nastaliq Urdu's `NotoNastaliqUrdu[wght].ttf` is
`NotoNastaliqUrdu-wght.ttf` here, the same bytes.

## Licences

The fonts are their makers' work and keep their own licences, carried in each
pack beside the font. A font pack takes only a font whose licence lets it be
handed out free with other software (SIL OFL 1.1 or Apache-2.0), whose maker
is named, and whose file comes from the maker's own source.
