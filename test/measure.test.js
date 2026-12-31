// PURPOSE: Test file that checks measure.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import { measured, show } from '../src/measure.js';

test('a number with n, window, source and bound is printed', () => {
  const m = measured({ name: 'net per trade', value: 1.23, n: 30, window: 'blocks 1-30', source: 'Base eth_call', bound: 'p10 0.1 .. p90 2.4' });
  assert.equal(m.ok, true);
  assert.match(show(m, (v) => `$${v}`), /^\$1\.23 \(n=30, blocks 1-30, Base eth_call, p10/);
});

test('a number without a bound is refused, not printed', () => {
  const m = measured({ name: 'net per trade', value: 1.23, n: 30, window: 'blocks 1-30', source: 'Base' });
  assert.equal(m.ok, false);
  assert.match(m.refused, /no bound/);
  assert.equal(show(m), m.refused);
});

test('a number without a window is refused', () => {
  const m = measured({ name: 'gap', value: 9.23, n: 6, source: 'slot0', bound: 'p10..p90' });
  assert.equal(m.ok, false);
  assert.match(m.refused, /no window/);
});

test('every missing part is named', () => {
  const m = measured({ name: 'x', value: 1 });
  assert.deepEqual(m.missing, ['n', 'window', 'source', 'bound']);
});
