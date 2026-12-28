// What the engine's native files need of Windows (Office's B270), read from
// the files: this PC's own System32 is never looked in. The program files
// here are made by the test, just enough of one to hold the names it asks for.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addRuntime, importsOf, isRuntimeFile, libraryNeeds, redistFolderFault } from '../tools/native.mjs';
import { BIN, loseRuntime } from '../tools/no-runtime.mjs';
import { buildEngine, RUNTIME_TERMS } from '../tools/build-engine.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rutba-native-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const REDIST = 'C:\\Program Files\\Microsoft Visual Studio\\18\\Community\\VC\\Redist\\MSVC\\14.50.1\\x64\\Microsoft.VC145.CRT';
const FOUR = ['MSVCP140.dll', 'MSVCP140_1.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll'];

/** A 64-bit program file that asks for the libraries named: one section, mapped at 0x1000 from 0x400. */
function programFile(names) {
  const b = Buffer.alloc(0x1400);
  b.write('MZ', 0, 'latin1');
  b.writeUInt32LE(0x80, 0x3c);
  b.write('PE\0\0', 0x80, 'latin1');
  b.writeUInt16LE(1, 0x86);
  b.writeUInt16LE(240, 0x94);
  b.writeUInt16LE(0x20b, 0x98);
  b.writeUInt32LE(0x1000, 0x98 + 120);
  b.writeUInt32LE(0x1000, 0x188 + 12);
  b.writeUInt32LE(0x1000, 0x188 + 16);
  b.writeUInt32LE(0x400, 0x188 + 20);
  let text = 0x800;
  names.forEach((name, i) => {
    b.writeUInt32LE(0x1000 + text - 0x400, 0x400 + i * 20 + 12);
    text += b.write(`${name}\0`, text, 'latin1');
  });
  return b;
}
let n = 0;
/** An engine with ONNX Runtime's two files, as 1.21.0 asks for them, and any more given. */
function engine(more = []) {
  const dir = path.join(tmp, `e${(n += 1)}`);
  const bin = path.join(dir, BIN);
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'onnxruntime_binding.node'), programFile(['onnxruntime.dll', 'KERNEL32.dll', 'MSVCP140.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll', 'api-ms-win-crt-heap-l1-1-0.dll', ...more]));
  fs.writeFileSync(path.join(bin, 'onnxruntime.dll'), programFile(['KERNEL32.dll', 'ADVAPI32.dll', ...FOUR]));
  return { dir, bin };
}

test('an engine without the runtime is found out, whatever this PC has', () => {
  assert.deepEqual(libraryNeeds(engine().dir), { runtime: FOUR, faults: [] });
  assert.deepEqual(['msvcp_win.dll', 'KERNEL32.dll', 'onnxruntime.dll'].map(isRuntimeFile), [false, false, false]);
});

test('a library that is neither in the engine nor part of Windows stops the build', () => {
  const { faults } = libraryNeeds(engine(['cudart64_110.dll']).dir);
  assert.equal(faults.length, 1);
  assert.match(faults[0], /onnxruntime_binding\.node needs cudart64_110\.dll/);
});

test('the runtime may come only from the x64 folder of a Visual Studio', () => {
  assert.equal(redistFolderFault(REDIST), null);
  for (const wrong of [
    'C:\\Windows\\System32',
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer',
    REDIST.replace('x64', 'arm64'),
    REDIST.replace('14.50.1\\', '14.50.1\\debug_nonredist\\'),
    REDIST.replace('.CRT', '.OpenMP'),
    `${REDIST}\\more`,
  ]) assert.match(redistFolderFault(wrong) || '', /is not the x64 runtime folder/, wrong);
});

test('the runtime goes beside the binding, unchanged, with what it asks for itself, and only when Microsoft signed it', () => {
  const folder = path.join(tmp, 'VC', 'Redist', 'MSVC', '14.50.1', 'x64', 'Microsoft.VC145.CRT');
  fs.mkdirSync(folder, { recursive: true });
  for (const f of FOUR) fs.writeFileSync(path.join(folder, f), programFile(f === 'MSVCP140_1.dll' ? ['MSVCP140.dll', 'MSVCP140_2.dll'] : ['KERNEL32.dll']));
  const { dir, bin } = engine();
  assert.throws(() => addRuntime(dir, bin, folder, { signed: () => false }), /does not carry a whole signature/);
  assert.deepEqual(libraryNeeds(dir).runtime, FOUR, 'none was put there');
  assert.throws(() => addRuntime(dir, bin, folder, { signed: () => true }), /has no MSVCP140_2\.dll/);
  fs.writeFileSync(path.join(folder, 'MSVCP140_2.dll'), programFile(['KERNEL32.dll']));
  const again = engine();
  assert.deepEqual(addRuntime(again.dir, again.bin, folder, { signed: () => true }), ['MSVCP140.dll', 'MSVCP140_1.dll', 'MSVCP140_2.dll', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll']);
  assert.deepEqual(libraryNeeds(again.dir), { runtime: [], faults: [] });
  for (const f of FOUR) assert.ok(fs.readFileSync(path.join(again.bin, f)).equals(fs.readFileSync(path.join(folder, f))));
});

test('no runtime file goes in before the terms it is passed on under are written', { skip: fs.existsSync(new URL(`../licences/${RUNTIME_TERMS}`, import.meta.url)) && 'they are written' }, async () => {
  await assert.rejects(buildEngine(path.join(tmp, 'never'), '9.9.9', { runtime: REDIST }), /only with their terms/);
  assert.ok(!fs.existsSync(path.join(tmp, 'never')));
});

test('the throw-away copy asks for names no Windows has, and is the same length', () => {
  const { bin } = engine();
  const was = fs.statSync(path.join(bin, 'onnxruntime.dll')).size;
  loseRuntime(bin);
  assert.deepEqual(importsOf(path.join(bin, 'onnxruntime.dll')), ['KERNEL32.dll', 'ADVAPI32.dll', 'MSVCPNO0.dll', 'MSVCPNO0_1.dll', 'VCRUNTIMENO0.dll', 'VCRUNTIMENO0_1.dll']);
  assert.equal(fs.statSync(path.join(bin, 'onnxruntime.dll')).size, was);
});
