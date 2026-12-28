import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EDITS, editSource } from '../tools/engine-source.mjs';

const checkout = (t, change = (s) => s) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rutba-engine-source-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const e of EDITS) {
    fs.mkdirSync(path.dirname(path.join(root, e.file)), { recursive: true });
    fs.writeFileSync(path.join(root, e.file), change(`before\n${e.from}\nafter\n`, e));
  }
  return root;
};
const read = (root, e) => fs.readFileSync(path.join(root, e.file), 'utf8');

test('each change is made once and nothing around it moves', (t) => {
  const root = checkout(t);
  assert.equal(editSource(root).length, EDITS.length);
  for (const e of EDITS) assert.equal(read(root, e), `before\n${e.to}\nafter\n`);
});

test('a checkout with Windows line ends keeps them', (t) => {
  const root = checkout(t, (s) => s.replace(/\n/g, '\r\n'));
  editSource(root);
  for (const e of EDITS) assert.equal(read(root, e), `before\n${e.to}\nafter\n`.replace(/\n/g, '\r\n'));
});

test('a source that reads otherwise is refused, and no file of it is changed', (t) => {
  const last = EDITS.at(-1);
  for (const change of [(s, e) => (e === last ? 'something else\n' : s), (s, e) => (e === last ? s + s : s)]) {
    const root = checkout(t, change);
    const before = EDITS.map((e) => read(root, e));
    assert.throws(() => editSource(root), /not once/);
    assert.deepEqual(EDITS.map((e) => read(root, e)), before);
  }
});
