// PURPOSE: Test file that checks rpc key hygiene.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, drpcKeyedRpc as configDrpcKeyedRpc, PAID_NETWORKS as CONFIG_NETWORKS } from '../src/config.js';
import {
  PAID_NETWORKS, FREE_BOUNDS, FREE_ERROR_CODES, PAID_PLANS, PAID_BOUND_SOURCE,
  drpcKeyedRpc, planGapMs, methodRefusal, hostOf,
} from '../src/drpc.js';

const doc = fs.readFileSync(path.join(root, 'docs', 'reference', 'drpc-paid.md'), 'utf8');

test('the keyed host is built only for a PAID_NETWORKS chain', () => {
  assert.deepEqual(PAID_NETWORKS, ['base', 'base-sepolia', 'arbitrum', 'optimism']);
  assert.deepEqual(CONFIG_NETWORKS, PAID_NETWORKS);
  for (const network of PAID_NETWORKS) {
    const out = configDrpcKeyedRpc(network, 'shape-test-key');
    assert.equal(out.ok, true);
    assert.equal(out.url, `https://lb.drpc.live/${network}/shape-test-key`);
  }
  assert.deepEqual(drpcKeyedRpc('', 'k'), { ok: false, reason: 'network_unset' });
  assert.deepEqual(drpcKeyedRpc('solana', 'k'), { ok: false, reason: 'network_unset' });
  assert.deepEqual(drpcKeyedRpc('base', ''), { ok: false, reason: 'drpc_key_unset' });
  assert.deepEqual(configDrpcKeyedRpc('base', ''), { ok: false, reason: 'drpc_key_unset' });
});

test('the bounds are the measured free numbers and paid calls keep them', () => {
  assert.deepEqual({ ...FREE_BOUNDS }, { batch: 3, logRangeBlocks: 100, logEntries: 10000, timeoutMs: 2000, requestsPerSecond: 25 });
  assert.deepEqual({ ...FREE_ERROR_CODES }, { batch: 31, logRange: 35, internal: 19 });
  assert.equal(PAID_BOUND_SOURCE, 'free_tier_only');
  const paid = drpcKeyedRpc('base', 'k', { plan: 'pro' });
  assert.equal(paid.ok, true);
  assert.equal(paid.boundSource, 'free_tier_only');
  assert.deepEqual({ ...paid.bounds }, { ...FREE_BOUNDS });
});

test('a plan gives its call gap or a stated refusal, never a guessed number', () => {
  assert.deepEqual(planGapMs('payg'), { ok: true, requestsPerSecond: 100, gapMs: 10 });
  assert.deepEqual(planGapMs('pro'), { ok: true, requestsPerSecond: 300, gapMs: 3.33 });
  assert.deepEqual(planGapMs('scale'), { ok: true, requestsPerSecond: 600, gapMs: 1.67 });
  assert.deepEqual(planGapMs('enterprise'), { ok: false, reason: 'rate_unstated' });
  assert.deepEqual(planGapMs('gold'), { ok: false, reason: 'plan_unread' });
  assert.equal(PAID_PLANS.enterprise, null);
  assert.deepEqual(methodRefusal('eth_sendRawTransaction'), { ok: false, reason: 'paid_tier_method', method: 'eth_sendRawTransaction' });
  assert.equal(methodRefusal('eth_chainId').ok, true);
});

test('hostOf and the paid reference never print a key', () => {
  const secret = 'shape-test-key';
  const out = drpcKeyedRpc('base', secret);
  assert.equal(out.host, 'lb.drpc.live/base');
  assert.ok(!out.host.includes(secret));
  assert.equal(hostOf(`https://lb.drpc.live/base/${secret}`), 'lb.drpc.live/base');
  assert.ok(!hostOf(`https://lb.drpc.live/base/${secret}`).includes(secret));
  const cli = fs.readFileSync(path.join(root, 'src', 'cli.js'), 'utf8');
  assert.match(cli, /export \{ hostOf \} from '\.\/drpc\.js'/);
  for (const needle of [
    'batch 3', 'log range 100', '10 000 log entries', '2 s timeout', '25 requests a second',
    'error codes 31 (batch), 35 (log range), 19 (internal)', 'payg', 'pro', 'scale', 'enterprise',
    'PAID_BOUND_SOURCE', 'free_tier_only', 'plan_unread', 'rate_unstated', 'network_unset', 'drpc_key_unset',
    'paid_tier_method', '2026-12-18', 'not proved live',
  ]) {
    assert.ok(doc.includes(needle), `drpc-paid.md must state ${needle}`);
  }
});
