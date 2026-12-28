import test from 'node:test';
import assert from 'node:assert/strict';
import { difference } from '../tools/engine-trial.mjs';

test('two sounds are compared sample by sample', () => {
  assert.deepEqual(difference(new Float32Array([0, 0.5]), new Float32Array([0, 0.5])), { samples: [2, 2], same: true, largest: 0, rms: 0 });
  const d = difference(new Float32Array([0, 0.5]), new Float32Array([0, 0.25]));
  assert.equal(d.same, false);
  assert.equal(d.largest, 0.25);
});

test('sounds of different length, or with a sample that is no number, are not the same', () => {
  assert.equal(difference(new Float32Array(2), new Float32Array(3)).largest, null);
  const d = difference(new Float32Array([0, 0]), new Float32Array([NaN, 0]));
  assert.equal(d.same, false);
  assert.equal(d.largest < 0.01, false);
});
