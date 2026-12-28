# Speech packs

Voices for Rutba Office's Read Aloud and narration, added on demand from
Settings. Speech is made on the computer, and no text leaves it.

**No speech pack is published yet.** This folder holds the layout the packs
will follow.

## Layout

Everything is added separately, by the person's choice.

| Folder | What it will hold | Needs |
| :-- | :-- | :-- |
| `packs/speech-engine/` | The speech engine, built for one Office version and signed with Office's release key. Added with the first voice. | |
| `packs/speech-kokoro-82m-<fp16\|fp32\|q8>/` | One build of the Kokoro-82M model: where it comes from, its SHA-256, its licence and the credits it asks for. The model file itself is not committed; the build fetches it and checks its hash. | the engine |
| `packs/speech-<tag>-kokoro/` | One language's pronunciation data, word list and number spelling, named by its BCP 47 tag (for example `speech-en-gb-kokoro`). | a model |
| `packs/voice-kokoro-<voice>/` | One voice and its details (for example `voice-kokoro-bf-emma`). | its language's pack |
| `packs/voice-kokoro-<voice>/` with `blend` | A voice made from two of Kokoro's own, by mixing them number by number (for example `voice-kokoro-bf-rose`, half Emma and half Isabella). The voices it is made from are pinned as any file; the made voice is pinned by its SHA-256. | its language's pack |
| `packs/speech-vocos-22khz/` | The Vocos vocoder (BSC-LT/vocos-mel-22khz) that voices reading letters as written speak through. | the engine |
| `packs/voice-matcha-<lang>-<voice>/` | A voice that reads a language's letters as written, with no pronunciation pack: its own Matcha acoustic model (`voice.onnx`) and symbol table (`vocab.json`). The engine's text step for the language (`engine/text/ur.mjs` for Urdu) makes the text the kind it learned. | the vocoder |
| `tools/` | Builds and checks the speech packs. | |

Adding a first voice offers the other packs it needs in one step, with the
total size shown first.

## Licences

The speech engine's own code is Tech Style's, under this repository's
[LICENSE](../LICENSE), which the engine pack carries as `LICENSE.txt`. ONNX
Runtime, which it runs on, keeps its MIT licence and notices beside it. The
models, voices and word lists are their authors' work and keep their own
licences: Kokoro-82M and its voices under Apache-2.0
(`LICENSE-apache-2.0.txt`), the CMU Pronouncing Dictionary under
BSD-2-Clause, each with the credit it asks for in `NOTICE.txt`.

Every pack carries the version number of the Office release it belongs to,
so the packs and the suite stay in step. Each pack is a folder of plain files
beside a signed `<id>.pack.json`, the same format as the
[language packs](../languages/). Office checks the signature and every file's
hash before it uses a pack. Only the engine holds program code. Its source
lives here, in `engine/`, not in Office's own code. It is built against a
pinned Office release, as the language packs are, released with that Office
release and signed by Office's release tooling with the same key as Office
itself. The feed lists it so Office can
find it, but the feed's signature is not what Office trusts for it: Office
checks the engine's own release-key signature before it runs anything. Model,
pronunciation and voice packs are data only and are signed with the packages
keys, which Office never trusts for code.

## Microsoft's Visual C++ runtime

ONNX Runtime's native files need `MSVCP140.dll`, `MSVCP140_1.dll`,
`VCRUNTIME140.dll` and `VCRUNTIME140_1.dll`. A freshly installed Windows has
none of them, and a PC that builds packs has them all, so an ordinary run
proves nothing about a new PC. Two tools do:

- `node tools/build-engine.mjs` reads what every native file asks for, says
  which runtime files the PC must have, and stops at any other library that is
  neither in the pack nor part of Windows. `--runtime <folder>` puts the
  runtime files in: only from a licensed Visual Studio's `VC\Redist` folder,
  unchanged and signed by Microsoft, and only once the terms they are passed
  on under are in `licences/Microsoft-Visual-C-Runtime.txt`.
- `node tools/no-runtime.mjs <built speech-engine folder>` loads the engine
  and says where each runtime file came from, and shows, in a throw-away copy,
  what happens where there is none. It ends with 0 only when the pack brings
  its own. It changes nothing on the PC.
- `node tools/engine-trial.mjs` compares an ONNX Runtime built from source
  with the one in a published engine: what its files ask for, the sound, the
  speed and the events Windows records. The workflow `engine-trial.yml` makes
  that build, with the changes `tools/engine-source.mjs` lists.
