// The changes made to ONNX Runtime 1.21.0's source before it is built
// (.github/workflows/engine-trial.yml).
//
//   node speech/tools/engine-source.mjs <a checkout of ONNX Runtime v1.21.0>
//
// Each text to be replaced must be in its file exactly once: a source that
// reads otherwise stops the build, and nothing is written.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EDITS = [
  {
    why: 'the first event provider is not registered with Windows; the count of registrations stays 0, so every event returns before it is written',
    file: 'onnxruntime/core/platform/windows/telemetry.cc',
    from: `  if (global_register_count_ == 0) {
    // TraceLoggingRegister is fancy in that you can only register once GLOBALLY for the whole process
    HRESULT hr = TraceLoggingRegisterEx(telemetry_provider_handle, ORT_TL_EtwEnableCallback, nullptr);
    if (SUCCEEDED(hr)) {
      global_register_count_ += 1;
    }
  }
`,
    to: '  // Rutba Office: the event provider is not registered with Windows.\n',
  },
  {
    why: 'the second event provider is not registered with Windows; its events go nowhere',
    file: 'onnxruntime/core/platform/windows/logging/etw_sink.cc',
    from: 'etw_status_ = ::TraceLoggingRegisterEx(etw_provider_handle, ORT_TL_EtwEnableCallback, nullptr);',
    to: 'etw_status_ = S_OK;  // Rutba Office: the event provider is not registered with Windows.',
  },
  {
    why: 'Eigen at the same commit, from the address ONNX Runtime 1.22.1 takes it from: the first archive no longer has the hash listed for it',
    file: 'cmake/deps.txt',
    from: 'eigen;https://gitlab.com/libeigen/eigen/-/archive/1d8b82b0740839c0de7f1242a3585e3390ff5f33/eigen-1d8b82b0740839c0de7f1242a3585e3390ff5f33.zip;5ea4d05e62d7f954a46b3213f9b2535bdd866803',
    to: 'eigen;https://github.com/eigen-mirror/eigen/archive/1d8b82b0740839c0de7f1242a3585e3390ff5f33/eigen-1d8b82b0740839c0de7f1242a3585e3390ff5f33.zip;05b19b49e6fbb91246be711d801160528c135e34',
  },
];

/** Makes every change in the checkout, or none: throws when a text is not there exactly once. */
export function editSource(root, edits = EDITS) {
  const files = edits.map((e) => {
    const file = path.join(root, e.file);
    const text = fs.readFileSync(file, 'utf8');
    const crlf = text.includes('\r\n');
    const parts = text.replace(/\r\n/g, '\n').split(e.from);
    if (parts.length !== 2) throw new Error(`${e.file}: the text to change is there ${parts.length - 1} times, not once`);
    const made = parts.join(e.to);
    return { file, text: crlf ? made.replace(/\n/g, '\r\n') : made };
  });
  for (const f of files) fs.writeFileSync(f.file, f.text);
  return edits.map((e) => `${e.file}: ${e.why}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('give the folder of the ONNX Runtime checkout');
  for (const line of editSource(path.resolve(process.argv[2]))) console.log(line);
}
