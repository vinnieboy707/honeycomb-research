// PURPOSE: Test file that checks cycle.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config as baseConfig } from '../src/config.js';
import { openDb, closeDb, addSample } from '../src/db.js';
import { makeContext, runCycle } from '../src/cycle.js';
import { mockFetch, makeLog, word, addrWord } from './helpers/mockChain.js';
import { AAVE_POOL_BASE, topics, WETH_BASE } from '../src/venues.js';
import { USDC_BASE } from '../src/prices.js';

function setup({ logs = [], head = 100000, baseFeeGwei = 0.005, ethPriceUsd = 3000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-cycle-'));
  const config = {
    ...baseConfig,
    dataDir: dir,
    dbPath: path.join(dir, 'db.sqlite'),
    inboxDir: path.join(dir, 'inbox'),
    reportPath: path.join(dir, 'report', 'index.html'),
    reportJsonPath: path.join(dir, 'report', 'state.json'),
    findingsDir: path.join(dir, 'findings'),
    intervalMs: 15 * 60 * 1000,
    backfillDays: 1,
    rpcMaxCallsPerCycle: 600,
    rpcGapMs: 0,
    recentBlockWindow: 2,
    alertsEnabled: false,
    chains: {
      ...baseConfig.chains,
      base: { ...baseConfig.chains.base, rpc: 'http://mock-base' },
      arbitrum: { ...baseConfig.chains.arbitrum, rpc: 'http://mock-arb' },
      optimism: { ...baseConfig.chains.optimism, rpc: 'http://mock-op' },
    },
  };
  fs.mkdirSync(config.inboxDir, { recursive: true });
  const db = openDb(config.dbPath);
  const rpcMock = mockFetch({ head, baseFeeGwei, logs, ethPriceUsd });
  const alerts = [];
  const fetchImpl = async (url, opts) => {
    if (String(url).includes('ntfy')) {
      alerts.push({ url, opts, body: opts.body });
      return { ok: true, status: 200, text: async () => 'ok' };
    }
    return rpcMock.fetchImpl(url, opts);
  };
  const ctx = makeContext({ config, db, fetchImpl, log: () => {} });
  return { dir, config, db, ctx, stats: rpcMock.stats, alerts };
}

function aaveLiquidation(block = 99000, debtUsd = 1000) {
  return makeLog({
    address: AAVE_POOL_BASE,
    topic0: topics.aaveLiquidation,
    topics: [addrWord(WETH_BASE), addrWord(USDC_BASE), addrWord('0x1111111111111111111111111111111111111111')],
    data: `0x${word(debtUsd, 6)}${word(0.35, 18)}${addrWord('0x2222222222222222222222222222222222222222')}${word(0)}`,
    block,
    txHash: '0xaaaa000000000000000000000000000000000000000000000000000000000001',
  });
}

test('one cycle builds the registry, composes plans, simulates, and writes the page', async () => {
  const { config, db, ctx, stats } = setup({ logs: [aaveLiquidation()] });
  const res = await runCycle(ctx);

  assert.equal(res.eventsNew, 1, 'one Aave liquidation stored');
  assert.ok(res.facts.facts >= 20, `registry grew, got ${res.facts.facts}`);
  assert.ok(res.plans.total >= 8, `plans composed, got ${res.plans.total}`);
  assert.ok(res.plans.samples >= 1, 'at least one plan was simulated this cycle');

  for (const [from, to] of stats.logRanges) assert.ok(to - from + 1 <= 2000, 'never ask for more than 2000 blocks');

  const sample = db.prepare('SELECT * FROM plan_samples LIMIT 1').get();
  assert.ok(sample, 'a plan sample is stored');
  assert.ok(Number.isFinite(sample.net_usd), 'net is a dollar figure');
  assert.ok(Number.isFinite(sample.gas_usd) && sample.gas_usd > 0, 'gas is charged in the sample');
  assert.ok(Number.isFinite(sample.flash_fee_usd), 'flash loan fee is charged');
  assert.ok(sample.net_bps < sample.gross_bps, 'net is below gross');

  assert.ok(fs.existsSync(config.reportPath), 'report written');
  const html = fs.readFileSync(config.reportPath, 'utf8');
  assert.match(html, /Ranked plans/);
  assert.ok(html.indexOf('class="topline"') < html.indexOf('Ranked plans'), 'the sentence comes first');

  const facts = db.prepare('SELECT * FROM facts LIMIT 3').all();
  assert.ok(facts.every((f) => f.source_doc && f.source_quote), 'every fact names its document and quote');
  closeDb(db);
});

test('the DEX thread is measured net and closed when the fees kill it', async () => {
  const { config, db, ctx } = setup();
  for (let i = 0; i < 6; i += 1) {
    addSample(db, { hypothesisId: 'dex_gap', metric: 'gross_spread_bps', value: 9.23, unit: 'bps', chain: 'base', block: 99000 + i });
  }
  const res = await runCycle(ctx, { skipIngest: true });

  assert.ok(res.dex, 'the net dex reading exists');
  assert.ok(res.dex.feeBps >= 40, `both pool fees plus a flash loan fee, got ${res.dex.feeBps}`);
  assert.ok(res.dex.netMedian < 0, `9.23 bps gross minus fees must be negative, got ${res.dex.netMedian}`);
  assert.match(res.dex.sentence, /DEX gap is closed/);
  assert.match(res.dex.sentence, /negative after/);
  const hyp = db.prepare("SELECT * FROM hypotheses WHERE id = 'h-gap-net'").get();
  assert.equal(hyp.status, 'dead', 'the thread is closed in state');
  const run = db.prepare("SELECT * FROM runs WHERE hypothesis_id = 'h-gap-net' ORDER BY id DESC LIMIT 1").get();
  assert.equal(run.status, 'dead');
  assert.match(run.detail_json, /gross is negative after/);

  const html = fs.readFileSync(config.reportPath, 'utf8');
  assert.match(html, /DEX gap is closed/);
  assert.ok(!/median 9\.23 bps/.test(html), 'the gross number is never shown as the edge');
  closeDb(db);
});

test('stored gross samples are relabelled on open, never read as net', async () => {
  const { db, config } = setup();
  addSample(db, { hypothesisId: 'dex_gap', metric: 'spread_bps', value: 9.23, unit: 'bps', chain: 'base', block: 99001 });
  db.prepare("DELETE FROM kv WHERE key = 'dex_relabelled'").run();
  closeDb(db);
  const again = openDb(config.dbPath);
  const row = again.prepare("SELECT metric FROM samples WHERE hypothesis_id = 'dex_gap'").get();
  assert.equal(row.metric, 'gross_spread_bps');
  closeDb(again);
});
