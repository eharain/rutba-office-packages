// What the engine's native files need of Windows (Office's B270).
//
// ONNX Runtime's two files ask for Microsoft's Visual C++ runtime. A freshly
// installed Windows has none, and the voices then fail with "The specified
// module could not be found". A PC that builds packs has the runtime in
// System32, so a run there says nothing: what the files ask for is read from
// the files themselves, and System32 is never looked in.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** Microsoft's Visual C++ runtime, by name. */
export const isRuntimeFile = (name) => /^(?:msvcp|vcruntime|concrt|vccorlib)\d+(?:_\w+)?\.dll$/i.test(name);
/** Part of every Windows 10 and 11. A name is added here only once Microsoft's pages say so. */
const isWindows = (name) => /^(?:kernel32|advapi32)\.dll$/i.test(name) || /^(?:api|ext)-ms-/i.test(name);

/** The libraries a Windows program file asks for as it is loaded; those it asks for later, if ever (DirectML), are in another table. */
export function importsOf(file) {
  const b = fs.readFileSync(file);
  if (b.length < 64 || b.toString('latin1', 0, 2) !== 'MZ') throw new Error(`${path.basename(file)} is not a Windows program file`);
  const pe = b.readUInt32LE(0x3c);
  const optional = pe + 24;
  const first = optional + b.readUInt16LE(pe + 20);
  const sections = Array.from({ length: b.readUInt16LE(pe + 6) }, (_, i) => ({ from: b.readUInt32LE(first + i * 40 + 12), size: b.readUInt32LE(first + i * 40 + 16), raw: b.readUInt32LE(first + i * 40 + 20) }));
  const offsetOf = (address) => {
    const s = sections.find((x) => address >= x.from && address < x.from + x.size);
    if (!s) throw new Error(`${path.basename(file)} is not a whole program file`);
    return address - s.from + s.raw;
  };
  const table = b.readUInt32LE(optional + (b.readUInt16LE(optional) === 0x20b ? 112 : 96) + 8);
  const names = [];
  if (table) {
    for (let row = offsetOf(table); b.readUInt32LE(row + 12); row += 20) {
      const at = offsetOf(b.readUInt32LE(row + 12));
      names.push(b.toString('latin1', at, b.indexOf(0, at)));
    }
  }
  return names;
}

/**
 * Every library the pack's native files ask for that is neither beside the
 * file that asks nor part of Windows: `runtime`, the Visual C++ runtime files
 * the PC must have; `faults`, anything else, which no PC can be counted on to
 * have and which stops the build.
 * @param {string} dir  the built engine's folder
 */
export function libraryNeeds(dir) {
  const runtime = new Set();
  const faults = [];
  const walk = (d) => {
    const beside = new Set(fs.readdirSync(d).map((n) => n.toLowerCase()));
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const file = path.join(d, e.name);
      if (e.isDirectory()) { walk(file); continue; }
      if (!/\.(node|dll)$/i.test(e.name)) continue;
      for (const name of importsOf(file)) {
        if (beside.has(name.toLowerCase()) || isWindows(name)) continue;
        if (isRuntimeFile(name)) runtime.add(name);
        else faults.push(`${path.relative(dir, file).replace(/\\/g, '/')} needs ${name}, which is neither in the engine nor part of Windows`);
      }
    }
  };
  walk(dir);
  return { runtime: [...runtime].sort(), faults };
}

/**
 * Why a folder is not one Microsoft's files may be taken from, or null. Their
 * terms let a licensed user of Visual Studio pass on, unchanged, what is under
 * its VC\Redist folder, the debug_nonredist part excepted; not the copies in
 * System32, nor those another program brought.
 */
export function redistFolderFault(folder) {
  const parts = path.win32.resolve(folder).split('\\');
  const at = parts.findIndex((p, i) => /^vc$/i.test(p) && /^redist$/i.test(parts[i + 1] || ''));
  const [msvc, version, arch, set, ...more] = at < 0 ? [] : parts.slice(at + 2);
  const right = at >= 0 && /^msvc$/i.test(msvc) && /^\d+(\.\d+)+$/.test(version || '') && /^x64$/i.test(arch || '') && /^Microsoft\.VC\d+\.CRT$/i.test(set || '') && !more.length;
  return right ? null : `${folder} is not the x64 runtime folder of a Visual Studio (VC\\Redist\\MSVC\\<version>\\x64\\Microsoft.VC<n>.CRT)`;
}

/** Whether Windows finds a file's signature whole and Microsoft's. */
function signedByMicrosoft(file) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$s = Get-AuthenticodeSignature -LiteralPath $env:RUTBA_FILE; "$($s.Status)|$($s.SignerCertificate.Subject)"'], { env: { ...process.env, RUTBA_FILE: file }, encoding: 'utf8', windowsHide: true });
  return /^Valid\|.*\bO=Microsoft Corporation\b/.test(out.trim());
}

/**
 * Puts the runtime files the engine asks for beside its binding, unchanged,
 * where Windows looks first. Runs again until what the new files ask for is
 * there too.
 * @param {string} dir     the built engine's folder
 * @param {string} beside  the folder of the native files in it
 * @param {string} folder  Visual Studio's own runtime folder
 */
export function addRuntime(dir, beside, folder, { signed = signedByMicrosoft } = {}) {
  const fault = redistFolderFault(folder);
  if (fault) throw new Error(fault);
  const added = [];
  for (let needs = libraryNeeds(dir).runtime; needs.length; needs = libraryNeeds(dir).runtime) {
    for (const name of needs) {
      const from = path.join(folder, name);
      if (!fs.existsSync(from)) throw new Error(`${folder} has no ${name}`);
      if (!signed(from)) throw new Error(`${from} does not carry a whole signature of Microsoft's`);
      fs.copyFileSync(from, path.join(beside, name));
      added.push(name);
    }
  }
  return added.sort();
}
