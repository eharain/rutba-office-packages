// ONNX Runtime 1.29.0 and later send usage reports to Microsoft over the web
// themselves, unless they are told not to: the processor, the memory, Windows,
// the model's file name and how long it ran, with a number kept on the PC
// (docs/Privacy.md in ONNX Runtime's source, from v1.29.0 on). Rutba Office
// tells people it does not track what they do, so such a version does not go
// in, not even with the reporting switched off (Office PM, 28 December 2026).
//
// If this fails, the pin in tools/build-engine.mjs has moved too far: go back
// to a version below 1.29.0. Do not raise the limit here without the owner's
// decision.
//
// This does not say that an older version tells Microsoft nothing. The official
// Windows builds, 1.21.0 among them, also hand usage events to Windows, marked
// for its diagnostic data, and Windows may send those on, as the PC's privacy
// settings allow. This check does not look at that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ORT } from '../tools/build-engine.mjs';

/** The first version that does, as [major, minor]. */
const REPORTS_FROM = [1, 29];

/** What is wrong with a list of pinned ONNX Runtime files: one that sends reports over the web, or none to be read. */
function reportingFaults(files) {
  const faults = [];
  for (const id of ['onnxruntime-node', 'onnxruntime-common']) {
    if (!files.some((f) => f.url.includes(`/${id}/`))) faults.push(`${id} is not in the list`);
  }
  for (const { name, url } of files) {
    const versions = [...`${name} ${url}`.matchAll(/(\d+)\.(\d+)\.\d+[\w.-]*/g)];
    if (!versions.length) faults.push(`${name}: no version in its address`);
    for (const [text, major, minor] of versions) {
      if (+major > REPORTS_FROM[0] || (+major === REPORTS_FROM[0] && +minor >= REPORTS_FROM[1])) faults.push(`${name}: ${text} sends reports to Microsoft over the web`);
    }
  }
  return faults;
}

test('the speech engine carries no ONNX Runtime that sends reports over the web itself', () => {
  assert.deepEqual(reportingFaults(ORT.files), []);
});

test('the check refuses every version from 1.29.0 on, and a list it cannot read', () => {
  const at = (v) => ['onnxruntime-node', 'onnxruntime-common'].map((id) => ({ name: `${id}-${v}.tgz`, url: `https://registry.npmjs.org/${id}/-/${id}-${v}.tgz` }));
  for (const v of ['1.21.0', '1.27.0', '1.28.9']) assert.deepEqual(reportingFaults(at(v)), [], v);
  for (const v of ['1.29.0', '1.29.0-dev.20260801', '1.30.0', '1.31.1', '1.100.0', '2.0.0']) assert.notEqual(reportingFaults(at(v)).length, 0, v);
  const [node, common] = at('1.21.0');
  assert.notEqual(reportingFaults([{ ...node, url: at('1.31.1')[0].url }, common]).length, 0, 'only the address moved');
  assert.notEqual(reportingFaults([common]).length, 0, 'onnxruntime-node is gone');
  assert.notEqual(reportingFaults([{ name: 'onnxruntime-node.tgz', url: 'https://registry.npmjs.org/onnxruntime-node/-/latest.tgz' }, common]).length, 0, 'no version');
});
