import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateNiche } from '../src/niche.js';

const caps = { minSamples: 30, positionUsd: 250 };

test('29 samples is not a niche, however good the number', () => {
  const n = evaluateNiche({ key: 'k', name: 'x', netPerOpUsd: 1, samples: 29, opsPerMonth: 100, positionUsd: 250, caps });
  assert.equal(n.ok, false);
  assert.match(n.problems.join(' '), /samples 29 < 30/);
  assert.equal(n.usdPerMonth, 0);
});

test('a positive net after gas at 30 samples clears the floor', () => {
  const n = evaluateNiche({ key: 'k', name: 'x', netPerOpUsd: 0.37, samples: 30, opsPerMonth: 2880, positionUsd: 250, caps });
  assert.equal(n.ok, true);
  assert.equal(n.usdPerMonth, 1065.6);
});

test('zero or negative net never clears the floor', () => {
  for (const net of [0, -0.01]) {
    const n = evaluateNiche({ key: 'k', name: 'x', netPerOpUsd: net, samples: 100, opsPerMonth: 999, positionUsd: 250, caps });
    assert.equal(n.ok, false);
  }
});

test('a size above the caps is not reachable, so it is not a niche', () => {
  const n = evaluateNiche({ key: 'k', name: 'x', netPerOpUsd: 5, samples: 50, opsPerMonth: 50, positionUsd: 5000, caps });
  assert.equal(n.ok, false);
  assert.match(n.problems.join(' '), /above cap/);
});

test('a measured rate of zero is not a niche', () => {
  const n = evaluateNiche({ key: 'k', name: 'x', netPerOpUsd: 5, samples: 50, opsPerMonth: 0, positionUsd: 250, caps });
  assert.equal(n.ok, false);
});

// src/niche.js must not claim the live pipeline uses it unless some other file
// in src/ actually imports evaluateNiche (R-CORE-2).
test('niche.js says the loop uses it only if a src file imports evaluateNiche', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { root } = await import('../src/config.js');
  const srcDir = path.join(root, 'src');
  const text = fs.readFileSync(path.join(srcDir, 'niche.js'), 'utf8');
  const callers = fs.readdirSync(srcDir, { recursive: true })
    .filter((f) => f.endsWith('.js') && path.basename(f) !== 'niche.js')
    .filter((f) => /import[^;]*\bevaluateNiche\b/.test(fs.readFileSync(path.join(srcDir, f), 'utf8')));
  const claimsLive = /live pipeline uses this rule/i.test(text);
  assert.ok(!claimsLive || callers.length > 0, 'niche.js claims the live pipeline uses it, but no src file imports evaluateNiche');
  const saysUnused = /not (called|used) by the (live )?(loop|pipeline)/i.test(text);
  if (callers.length === 0) assert.ok(saysUnused, 'niche.js must say the loop does not call it');
  else assert.ok(!saysUnused, `niche.js says the loop does not call it, but ${callers.join(', ')} imports evaluateNiche`);
});
