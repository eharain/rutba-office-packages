// Proves, on a PC that has Microsoft's Visual C++ runtime, how a built engine
// does on one that has not (Office's B270). The runtime on this PC is neither
// removed nor changed, and the pack given is only read.
//
//   node tools/no-runtime.mjs <the built speech-engine folder>
//
// 1. The engine's native files are loaded in a process of their own, and that
//    process is asked where each runtime file came from. All from the pack:
//    the engine needs none of Windows. Any from elsewhere: it does.
// 2. The same, in a throw-away copy whose ONNX Runtime files ask for runtime
//    names no Windows has: what Windows says on a PC without the runtime.
//
// Exit 0 when the pack brings its own runtime and loads it, 1 when not.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isRuntimeFile, libraryNeeds } from './native.mjs';

export const BIN = path.join('node_modules', 'onnxruntime-node', 'bin', 'napi-v3', 'win32', 'x64');
const BINDING = 'onnxruntime_binding.node';

const PROBE = `process.report.excludeNetwork = true;
const out = {};
try { process.dlopen({ exports: {} }, process.argv[1]); out.loaded = true; } catch (err) { out.loaded = false; out.error = err.message; }
out.libraries = process.report.getReport().sharedObjects;
console.log(JSON.stringify(out));`;

/** Loads the engine's binding in a process of its own: { loaded, error, runtime: [path] }. */
export function loadAlone(bin) {
  const out = JSON.parse(execFileSync(process.execPath, ['-e', PROBE, path.join(bin, BINDING)], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 24 }));
  return { loaded: out.loaded, error: out.error || null, runtime: out.libraries.filter((p) => isRuntimeFile(path.win32.basename(p))) };
}

/** In a throw-away copy, the runtime's names in ONNX Runtime's own files made names no Windows has. */
export function loseRuntime(bin) {
  for (const f of [BINDING, 'onnxruntime.dll']) {
    const file = path.join(bin, f);
    const b = fs.readFileSync(file);
    for (const [name, none] of [['MSVCP140', 'MSVCPNO0'], ['VCRUNTIME140', 'VCRUNTIMENO0']]) {
      for (let i = b.indexOf(name, 0, 'latin1'); i >= 0; i = b.indexOf(name, i, 'latin1')) b.write(none, i, 'latin1');
    }
    fs.writeFileSync(file, b);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.resolve(process.argv[2] || '');
  const bin = path.join(dir, BIN);
  if (!process.argv[2] || !fs.existsSync(path.join(bin, BINDING))) throw new Error('give the folder of a built speech-engine');
  const { runtime: missing, faults } = libraryNeeds(dir);
  const here = loadAlone(bin);
  const inside = (p) => path.resolve(p).toLowerCase().startsWith(bin.toLowerCase() + path.sep);
  const outside = here.runtime.filter((p) => !inside(p));
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'rutba-no-runtime-'));
  let without;
  try {
    for (const f of fs.readdirSync(bin)) fs.copyFileSync(path.join(bin, f), path.join(copy, f));
    loseRuntime(copy);
    without = loadAlone(copy);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
  const carries = !missing.length && !faults.length && here.loaded && here.runtime.length > 0 && !outside.length;
  console.log(JSON.stringify({ engine: dir, missing, faults, loadedHere: here.loaded, runtimeFrom: here.runtime, withoutRuntime: without, carries }, null, 2));
  console.log(carries ? 'The engine brings its own runtime and loads it: it needs none of Windows.' : 'The engine does NOT bring its own runtime: it works only on a PC that has it.');
  process.exitCode = carries ? 0 : 1;
}
