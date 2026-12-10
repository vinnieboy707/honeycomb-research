import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config as baseConfig } from '../src/config.js';
import { openDb, closeDb, addSample } from '../src/db.js';
import { makeContext, runCycle } from '../src/cycle.js';
import { seedBacklog, seedBaseline } from '../src/backlog.js';
import { mockFetch, makeLog, word, addrWord } from './helpers/mockChain.js';
import { AAVE_POOL_BASE, topics, WETH_BASE } from '../src/venues.js';
import { USDC_BASE } from '../src/prices.js';

function setup({ logs = [], head = 100000, baseFeeGwei = 0.005, ethPriceUsd = 3000, alertsEnabled = false } = {}) {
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
    alertsEnabled,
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
    topics: [
      addrWord(WETH_BASE),
      addrWord(USDC_BASE),
      addrWord('0x1111111111111111111111111111111111111111'),
    ],
    data: `0x${word(debtUsd, 6)}${word(0.35, 18)}${addrWord('0x2222222222222222222222222222222222222222')}${word(0)}`,
    block,
    txHash: '0xaaaa000000000000000000000000000000000000000000000000000000000001',
  });
}

test('a cycle reads Base, ingests one liquidation, and tests the floor hypothesis', async () => {
  const { config, db, ctx, stats } = setup({ logs: [aaveLiquidation()] });
  const res = await runCycle(ctx);

  assert.equal(res.eventsNew, 1, 'one Aave liquidation stored');
  assert.equal(res.hypothesis, 'h-floor-volume');
  assert.equal(res.status, 'confirmed');
  assert.ok(res.result.value >= 49.9 && res.result.value <= 50.1, `p25 bonus ~$50, got ${res.result.value}`);
  assert.match(res.result.notes, /1\/1 priced Aave liquidations paid a bonus/);

  for (const [from, to] of stats.logRanges) assert.ok(to - from + 1 <= 2000, 'never ask for more than 2000 blocks');

  const row = db.prepare("SELECT * FROM venue_events WHERE venue = 'aave-v3'").get();
  assert.equal(Math.round(row.debt_usd), 1000);
  assert.equal(Math.round(row.bonus_usd), 50);

  assert.ok(fs.existsSync(config.reportPath), 'report written');
  assert.ok(fs.existsSync(config.reportJsonPath), 'report state written');
  closeDb(db);
});

test('the next cycle answers the winnable-venue question with a net number', async () => {
  const { db, ctx, stats } = setup({ logs: [aaveLiquidation()] });
  await runCycle(ctx);
  const logCallsAfterIngest = stats.byMethod.eth_getLogs ?? 0;
  const second = await runCycle(ctx);
  assert.equal(second.hypothesis, 'h-winnable-base');
  assert.equal(second.status, 'confirmed');
  // $50 median bonus minus about $0.006 gas, measured, not assumed
  assert.ok(second.result.value > 49 && second.result.value < 50, `net per liquidation ${second.result.value}`);
  assert.equal(stats.byMethod.eth_getLogs, logCallsAfterIngest, 'no repeated log fetch for the same window');
  closeDb(db);
});

test('the stopping rule fires only with 30 samples and a positive net', async () => {
  const { config, db, ctx, alerts } = setup({ alertsEnabled: true });
  seedBacklog(db);
  seedBaseline(db);
  db.prepare("UPDATE hypotheses SET status = 'dead' WHERE id <> 'h-gap-net'").run();
  db.prepare("UPDATE hypotheses SET status = 'open' WHERE id = 'h-gap-net'").run();
  for (let i = 0; i < 30; i += 1) {
    addSample(db, {
      hypothesisId: 'dex_gap',
      metric: 'spread_bps',
      value: 50,
      unit: 'bps',
      chain: 'base',
      block: 99000 + i,
      meta: { weth_usd_500: 3000, weth_usd_3000: 2985, fee_a: 500, fee_b: 3000 },
    });
  }

  const res = await runCycle(ctx);
  assert.equal(res.hypothesis, 'h-gap-net');
  assert.equal(res.status, 'confirmed');
  assert.ok(res.niche, 'niche recorded');
  assert.ok(res.niche.usdPerMonth > 0);
  assert.equal(alerts.length, 1, 'one alert sent');
  assert.match(alerts[0].body, /niche|Net after gas/i);
  assert.match(alerts[0].body, /per month/);

  const finding = db.prepare('SELECT * FROM findings').get();
  assert.ok(finding, 'finding stored');
  assert.ok(fs.existsSync(finding.path), 'finding page on disk');
  assert.match(fs.readFileSync(finding.path, 'utf8'), /Worth about \$/);

  const niche = db.prepare('SELECT * FROM niches').get();
  assert.ok(niche.usd_per_month > 0);
  assert.ok(niche.samples >= 30);

  // Second run must not duplicate the alert or the finding.
  await runCycle(ctx);
  assert.equal(alerts.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM findings').get().n, 1);
  closeDb(db);
});

test('a found niche is monitored every cycle, then lost when the net goes to zero', async () => {
  const { db, ctx, alerts } = setup({ alertsEnabled: true });
  seedBacklog(db);
  seedBaseline(db);
  db.prepare("UPDATE hypotheses SET status = 'dead' WHERE id <> 'h-gap-net'").run();
  db.prepare("UPDATE hypotheses SET status = 'open' WHERE id = 'h-gap-net'").run();
  for (let i = 0; i < 30; i += 1) {
    addSample(db, {
      hypothesisId: 'dex_gap', metric: 'spread_bps', value: 50, unit: 'bps', chain: 'base', block: 99000 + i,
      meta: { weth_usd_500: 3000, weth_usd_3000: 2985, fee_a: 500, fee_b: 3000 },
    });
  }

  const found = await runCycle(ctx);
  assert.ok(found.niche, 'niche found');
  assert.ok(['found', 'monitoring'].includes(db.prepare('SELECT status FROM niches').get().status));
  assert.equal(alerts.length, 1);

  const second = await runCycle(ctx);
  assert.equal(second.monitoring.length, 1, 'niche monitored on the next cycle');
  assert.equal(db.prepare('SELECT status FROM niches').get().status, 'monitoring');
  assert.equal(alerts.length, 1, 'no repeated alert while the edge holds');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM findings').get().n, 1);

  // The gap collapses: 40 zero-spread samples.
  for (let i = 0; i < 40; i += 1) {
    addSample(db, { hypothesisId: 'dex_gap', metric: 'spread_bps', value: 0, unit: 'bps', chain: 'base', block: 99500 + i });
  }
  await runCycle(ctx);
  assert.equal(db.prepare('SELECT status FROM niches').get().status, 'lost');
  assert.equal(db.prepare("SELECT status FROM hypotheses WHERE id = 'h-gap-net'").get().status, 'open', 'thread reopens');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM findings').get().n, 1, 'no second finding page');
  assert.equal(alerts.length, 2, 'one alert for found, one for lost');
  assert.match(alerts[1].body, /no longer clears the floor/);
  closeDb(db);
});

test('a claim from a document is tested and recorded with its source', async () => {
  const { config, db, ctx } = setup();
  fs.writeFileSync(path.join(config.inboxDir, 'idea.md'), 'A lower profit floor would open real volume on liquidations.\n');
  const res = await runCycle(ctx);
  assert.ok(res.docsIngested === 1);
  const claim = db.prepare("SELECT * FROM hypotheses WHERE kind = 'claim'").get();
  assert.equal(claim.source, 'idea.md');
  assert.equal(claim.test_key, 'floor');
  assert.ok(['open', 'collecting', 'confirmed', 'dead'].includes(claim.status));
  closeDb(db);
});
