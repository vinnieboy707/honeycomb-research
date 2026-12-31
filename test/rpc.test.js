// PURPOSE: Test file that checks rpc.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Rpc, BudgetExceeded, ForbiddenMethod } from '../src/rpc.js';
import { openDb, closeDb } from '../src/db.js';
import { mockFetch } from './helpers/mockChain.js';

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-rpc-'));
  return openDb(path.join(dir, 'db.sqlite'));
}

test('log requests are cut to the 2,000 block window', async () => {
  const db = tmpDb();
  const { fetchImpl, stats } = mockFetch({ head: 20000 });
  const rpc = new Rpc({ chain: 'base', url: 'http://mock', db, fetchImpl, budget: { max: 100, used: 0 } });
  const logs = await rpc.getLogs({ address: '0xabc', fromBlock: 10000, toBlock: 14999 });
  assert.deepEqual(logs, []);
  assert.equal(stats.calls, 3);
  for (const [from, to] of stats.logRanges) assert.ok(to - from + 1 <= 2000, `${from}-${to} too wide`);
  closeDb(db);
});

test('a repeated question costs nothing (cache hit, no extra fetch)', async () => {
  const db = tmpDb();
  const { fetchImpl, stats } = mockFetch({ head: 20000 });
  const rpc = new Rpc({ chain: 'base', url: 'http://mock', db, fetchImpl, budget: { max: 100, used: 0 } });
  await rpc.getLogs({ address: '0xabc', fromBlock: 10000, toBlock: 11999 });
  const afterFirst = stats.calls;
  await rpc.getLogs({ address: '0xabc', fromBlock: 10000, toBlock: 11999 });
  assert.equal(stats.calls, afterFirst);
  closeDb(db);
});

test('a request wider than the window is split, never rejected', async () => {
  const db = tmpDb();
  const { fetchImpl, stats } = mockFetch({ head: 20000 });
  const rpc = new Rpc({ chain: 'base', url: 'http://mock', db, fetchImpl, budget: { max: 100, used: 0 } });
  await rpc.getLogs({ address: '0xabc', fromBlock: 1, toBlock: 6000 }, { chunk: 5000 });
  assert.equal(stats.logRanges.length, 3);
  assert.deepEqual(stats.logRanges[0], [1, 2000]);
  closeDb(db);
});

test('the head block number is never served from cache', async () => {
  const db = tmpDb();
  let head = 100;
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.method !== 'eth_blockNumber') throw new Error(`unexpected ${body.method}`);
    head += 10;
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: body.id, result: `0x${head.toString(16)}` }) };
  };
  const rpc = new Rpc({ chain: 'base', url: 'http://mock', db, fetchImpl, budget: { max: 10, used: 0 } });
  assert.equal(await rpc.blockNumber(), 110);
  assert.equal(await rpc.blockNumber(), 120, 'a restart must see the new head');
  closeDb(db);
});

test('write and signing methods are refused before any request', async () => {
  const db = tmpDb();
  const { fetchImpl, stats } = mockFetch();
  const rpc = new Rpc({ chain: 'base', url: 'http://mock', db, fetchImpl, budget: { max: 10, used: 0 } });
  await assert.rejects(() => rpc.call('eth_sendRawTransaction', ['0xdead']), ForbiddenMethod);
  await assert.rejects(() => rpc.call('eth_sign', ['0x0', '0x0']), ForbiddenMethod);
  await assert.rejects(() => rpc.call('personal_unlockAccount', []), ForbiddenMethod);
  await assert.rejects(() => rpc.call('eth_unknownMethod', []), ForbiddenMethod);
  assert.equal(stats.calls, 0);
  closeDb(db);
});

test('the per-cycle rpc budget stops work instead of hammering the endpoint', async () => {
  const db = tmpDb();
  const { fetchImpl, stats } = mockFetch({ head: 9000 });
  const rpc = new Rpc({ chain: 'base', url: 'http://mock', db, fetchImpl, budget: { max: 2, used: 0 }, gapMs: 0 });
  await rpc.blockNumber();
  await rpc.getLogs({ address: '0xabc', fromBlock: 1000, toBlock: 2000 });
  await assert.rejects(() => rpc.getLogs({ address: '0xabc', fromBlock: 4000, toBlock: 6000 }), BudgetExceeded);
  assert.ok(stats.calls <= 2);
  closeDb(db);
});
