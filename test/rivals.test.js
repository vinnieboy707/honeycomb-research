// PURPOSE: Test file that checks rivals.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config as baseConfig } from '../src/config.js';
import { openDb, closeDb } from '../src/db.js';
import { makeContext } from '../src/cycle.js';
import { RIVAL_CHAINS, LIQUIDATION_TOPIC, decodeLiquidation, runRivals, lowestFloor } from '../src/rivals.js';
import { mockFetch, makeLog, word, addrWord, sqrtPriceX96, abiString, accountDataWords, SEL } from './helpers/mockChain.js';

const CHAIN = RIVAL_CHAINS.ethereum;
const POOL = CHAIN.pools[0].address;
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const PRICE_POOL = '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640';
const BOT = '0x1111111111111111111111111111111111111111';
const SMALL = '0x2222222222222222222222222222222222222222';
const USER_A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const USER_B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const FROM = 1000000;
const TO = 1007199; // one day at 12 seconds a block
const GAS = 300000; // gas used by every mocked liquidation
const BASE_FEE_GWEI = 10;
const TIP_WEI = 2_000_000_000n;
const ETH_USD = 3000;

function setup({ logs, noCode = [], callHandler = null, failLogs = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-rivals-'));
  const config = {
    ...baseConfig,
    dataDir: dir,
    dbPath: path.join(dir, 'db.sqlite'),
    reportPath: path.join(dir, 'report', 'index.html'),
    reportJsonPath: path.join(dir, 'report', 'state.json'),
    findingsDir: path.join(dir, 'findings'),
    inboxDir: path.join(dir, 'inbox'),
    rpcGapMs: 0,
    rivals: { ...baseConfig.rivals, gapMs: 0, stateGapMs: 0 },
    alertsEnabled: false,
    chains: {
      ...baseConfig.chains,
      ethereum: { ...baseConfig.chains.ethereum, rpc: 'http://mock-eth' },
    },
  };
  fs.mkdirSync(config.inboxDir, { recursive: true });
  const db = openDb(config.dbPath);
  const mock = mockFetch({
    head: TO,
    baseFeeGwei: BASE_FEE_GWEI,
    logs,
    noCode,
    callHandler,
    receipts: {
      '0xtx1': { gasUsed: GAS, effectiveGasPrice: 12_000_000_000n, transactionIndex: 3, block: 1000100 },
      '0xtx2': { gasUsed: GAS, effectiveGasPrice: 12_000_000_000n, transactionIndex: 7, block: 1000200 },
      '0xtx3': { gasUsed: GAS, effectiveGasPrice: 12_000_000_000n, transactionIndex: 1, block: 1000300 },
    },
  });
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (failLogs && body.method === 'eth_getLogs') {
      return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'query returned more than 10000 results' } }) };
    }
    return mock.fetchImpl(url, opts);
  };
  const ctx = makeContext({ config, db, fetchImpl, log: () => {} });
  ctx.budget = { max: Infinity, used: 0 };
  return { dir, config, db, ctx, mock };
}

// A price handler: Uniswap V3 WETH/USDC 0.05% with token0 = USDC, token1 = WETH.
function priceHandler(hfFor) {
  return ({ to, data, block }) => {
    const sel = String(data).slice(0, 10);
    if (sel === SEL.getPool && to === CHAIN.univ3.factory) return `0x${addrWord(PRICE_POOL)}`;
    if (to === PRICE_POOL) {
      if (sel === SEL.token0) return `0x${addrWord(USDC)}`;
      if (sel === SEL.token1) return `0x${addrWord(WETH)}`;
      if (sel === SEL.slot0) return `0x${sqrtPriceX96(1e12 / ETH_USD).toString(16).padStart(64, '0')}${'0'.repeat(192)}`;
    }
    if (sel === SEL.decimals) {
      if (to === USDC) return `0x${(6).toString(16)}`;
      if (to === WETH) return `0x${(18).toString(16)}`;
    }
    if (sel === SEL.symbol) {
      if (to === USDC) return abiString('USDC');
      if (to === WETH) return abiString('WETH');
    }
    if (sel === SEL.userAccountData) {
      const user = `0x${String(data).slice(10 + 24, 10 + 64)}`;
      const n = Number(block);
      return accountDataWords(hfFor(user.toLowerCase(), Number.isFinite(n) ? n : null));
    }
    return undefined;
  };
}

function liquidation({ block, liquidator, debtUsd, collateralEth, index = 0, txHash }) {
  return makeLog({
    address: POOL,
    topic0: LIQUIDATION_TOPIC,
    topics: [addrWord(WETH), addrWord(USDC), addrWord(liquidator === BOT ? USER_A : USER_B)],
    data: `0x${word(debtUsd, 6)}${word(collateralEth, 18)}${addrWord(liquidator)}${word(0)}`,
    block,
    index,
    txHash,
  });
}

const LOGS = [
  liquidation({ block: 1000100, liquidator: BOT, debtUsd: 1000, collateralEth: 0.35, txHash: '0xtx1' }),
  liquidation({ block: 1000200, liquidator: BOT, debtUsd: 5000, collateralEth: 1.75, txHash: '0xtx2' }),
  liquidation({ block: 1000300, liquidator: SMALL, debtUsd: 250, collateralEth: 0.0875, txHash: '0xtx3' }),
];

// The bot's positions were already under the line before the block; the small
// actor fired in the crossing block. One position is still under the line at the
// end of the window.
function healthHandler(user, block) {
  if (user === USER_A) return block === TO ? 1.02 : 0.95;
  if (block === 1000299) return 1.05;
  if (block === TO) return 0.95;
  return 0.9;
}

test('a liquidation log decodes to the pool, the assets, the amounts and the liquidator', () => {
  const d = decodeLiquidation(LOGS[0]);
  assert.equal(d.pool, POOL);
  assert.equal(d.block, 1000100);
  assert.equal(d.collateralAsset, WETH);
  assert.equal(d.debtAsset, USDC);
  assert.equal(d.liquidator, BOT);
  assert.equal(d.debtRaw, 1000n * 10n ** 6n);
  assert.equal(d.collateralRaw, 350000000000000000n);
  assert.equal(d.receiveAToken, false);
  assert.equal(decodeLiquidation({ topics: ['0xdead'], data: '0x' }), null);
});

test('the miner writes one row per event, the per-rival table, the floors and the hypotheses', async () => {
  const { db, ctx, dir } = setup({ logs: LOGS, callHandler: priceHandler(healthHandler) });
  const res = await runRivals(ctx, {
    chain: 'ethereum',
    fromBlock: FROM,
    toBlock: TO,
    chunk: 2000,
    gap: 0,
    mdFile: path.join(dir, 'RIVALS.md'),
    outDir: path.join(dir, 'rivals'),
  });

  assert.equal(res.events, 3);
  assert.equal(res.distinct_liquidators, 2);
  assert.equal(res.failures.length, 0);
  assert.equal(res.window.from_block, FROM);
  assert.equal(res.window.to_block, TO);
  assert.equal(res.window.days, 1);

  // One row per event, with the gas, the tip and the position in the block.
  const rows = fs.readFileSync(res.eventsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(row.chain, 'ethereum');
    assert.equal(row.pool, POOL);
    assert.equal(row.gas_used, GAS);
    assert.equal(row.tip_wei, Number(TIP_WEI));
    assert.equal(row.base_fee_wei, String(10_000_000_000));
    assert.ok(Number.isFinite(row.tx_index));
    assert.ok(Number.isFinite(row.block_ts), 'block timestamp read');
    assert.ok(Number.isFinite(row.debt_usd), 'debt valued in USD');
    assert.ok(Number.isFinite(row.gas_cost_usd), 'gas cost in USD');
  }
  const first = rows.find((r) => r.tx === '0xtx1');
  assert.equal(first.debt_symbol, 'USDC');
  assert.equal(first.collateral_symbol, 'WETH');
  assert.equal(first.debt_usd, 1000);
  assert.ok(Math.abs(first.collateral_usd - 1050) < 1, `collateral valued at the pool price, got ${first.collateral_usd}`);
  assert.ok(Math.abs(first.bonus_usd - 50) < 1, `bonus is collateral minus debt, got ${first.bonus_usd}`);
  assert.ok(Math.abs(first.gas_cost_usd - 10.8) < 0.01, `gas = gasUsed x effective price x ETH price, got ${first.gas_cost_usd}`);
  assert.ok(Math.abs(first.net_usd - 39.2) < 0.05, `net = bonus - gas, got ${first.net_usd}`);
  assert.equal(first.hf_before, 0.95);
  assert.equal(first.crossed_in_own_block, false, 'the bot took a position already under the line');

  // Per rival: the smallest it accepts, the gas it pays, the tip, its habits.
  const bot = res.rivals.find((r) => r.address === BOT);
  assert.equal(bot.events, 2);
  assert.equal(bot.smallestDebtUsd, 1000);
  assert.equal(bot.largestDebtUsd, 5000);
  assert.equal(bot.medianGas, GAS);
  assert.equal(bot.medianTipGwei, 2);
  assert.ok(Math.abs(bot.bonusRate - 0.05) < 0.001, `realised bonus, got ${bot.bonusRate}`);
  assert.ok(Math.abs(bot.medianGasCostUsd - 10.8) < 0.01);
  assert.ok(Math.abs(bot.breakEvenDebtUsd - 216) < 1, `break-even debt = gas / bonus rate, got ${bot.breakEvenDebtUsd}`);
  assert.equal(bot.impliedFloorUsd, 1000);
  assert.equal(bot.secondEventInBlock, 0);
  assert.match(bot.kind, /manual|unclear/);

  const small = res.rivals.find((r) => r.address === SMALL);
  assert.equal(small.smallestDebtUsd, 250);
  assert.equal(small.crossingInOwnBlock, 1, 'the small actor fired in the crossing block');
  assert.equal(small.kind, 'occasional manual actor');
  assert.equal(lowestFloor(res.rivals), 250);

  // What they skip: one position still under the line when its block closed and
  // at the end of the window, and the read nobody can make.
  assert.equal(res.skipped.positionsSeen, 2);
  assert.equal(res.skipped.positionsRead, 2);
  assert.equal(res.skipped.leftLiquidatableInBlock, 2);
  assert.equal(res.skipped.leftLiquidatableAtWindowEnd, 1);
  assert.match(res.skipped.notMeasured.why, /no borrower list/);

  // The hypothesis: the bot's floor hands us every event under $1,000.
  assert.ok(res.hypotheses.length >= 1, 'at least one hypothesis has money behind it');
  const floor = res.hypotheses.find((h) => h.kind === 'floor');
  assert.ok(floor, 'a floor hypothesis exists');
  assert.equal(floor.n, 1);
  assert.equal(floor.smallSample, true, 'one event is flagged as too small');
  assert.ok(Math.abs(floor.medianNetUsd - 1.7) < 0.1, `median net of the events it skips, got ${floor.medianNetUsd}`);
  assert.ok(Math.abs(floor.usdPerMonth - 51) < 3, `1 event a day at 30 days, got ${floor.usdPerMonth}`);
  assert.match(floor.test, /--days 1/);

  const md = fs.readFileSync(res.mdFile, 'utf8');
  assert.match(md, /# Rivals: what the other liquidators do/);
  assert.match(md, /\*\*Sample too small\.\*\* 3 events/);
  assert.match(md, /## 1\. Who takes what/);
  assert.match(md, /## 3\. The floor they price at/);
  assert.match(md, /## 4\. Habits worth exploiting/);
  assert.match(md, /NOT MEASURED/);
  assert.match(md, /\$250\.00/);
  assert.match(md, /1 was still under 1\.00 with no later event/);
  assert.match(md, /never borrowed-into an event/, 'the read nobody can make is named');
  closeDb(db);
});

test('a refused log read is FAILED with the reason, never zero events', async () => {
  const { db, ctx, dir } = setup({ logs: LOGS, failLogs: true, callHandler: priceHandler(healthHandler) });
  const res = await runRivals(ctx, {
    chain: 'ethereum',
    fromBlock: FROM,
    toBlock: TO,
    chunk: 100,
    retries: 0,
    gap: 0,
    mdFile: path.join(dir, 'RIVALS.md'),
    outDir: path.join(dir, 'rivals'),
  });
  assert.equal(res.events, 0);
  assert.ok(res.failures.length > 0, 'every failed range is recorded');
  assert.match(res.failures[0].reason, /more than 10000 results/);
  assert.ok(res.failures.every((f) => f.from >= FROM && f.to <= TO), 'each failure names the range it lost');
  const md = fs.readFileSync(res.mdFile, 'utf8');
  assert.match(md, /\*\*FAILED reads\.\*\*/);
  closeDb(db);
});

test('a pool address with no code is a FAILED read, not a quiet zero', async () => {
  const { db, ctx, dir } = setup({ logs: LOGS, noCode: [POOL], callHandler: priceHandler(healthHandler) });
  const res = await runRivals(ctx, {
    chain: 'ethereum',
    fromBlock: FROM,
    toBlock: TO,
    chunk: 2000,
    gap: 0,
    mdFile: path.join(dir, 'RIVALS.md'),
    outDir: path.join(dir, 'rivals'),
  });
  assert.equal(res.events, 0);
  assert.equal(res.failures.length, 1);
  assert.match(res.failures[0].reason, /no code/);
  closeDb(db);
});

test('an unreadable health factor is reported as unread, never guessed', async () => {
  const { db, ctx, dir } = setup({
    logs: LOGS,
    callHandler: ({ to, data }) => {
      const sel = String(data).slice(0, 10);
      if (sel === SEL.userAccountData) return undefined; // falls through to a revert
      return priceHandler(healthHandler)({ to, data, block: '0x0' });
    },
  });
  const res = await runRivals(ctx, {
    chain: 'ethereum',
    fromBlock: FROM,
    toBlock: TO,
    chunk: 2000,
    gap: 0,
    mdFile: path.join(dir, 'RIVALS.md'),
    outDir: path.join(dir, 'rivals'),
  });
  assert.equal(res.events, 3, 'the events are still read');
  const bot = res.rivals.find((r) => r.address === BOT);
  assert.equal(bot.healthUnread, 2);
  assert.equal(bot.crossingInOwnBlock, 0);
  assert.equal(bot.alreadyLiquidatable, 0, 'an unread health factor never becomes "already liquidatable"');
  assert.equal(res.skipped.positionsRead, 0);
  assert.match(fs.readFileSync(res.mdFile, 'utf8'), /health factor unread: 2/);
  closeDb(db);
});
