// PURPOSE: The rival miner.
// The rival miner.
//
// Chenzo's point: reading old blocks does not win a block, but it wins the
// market. This module reads a window of Aave V3 LiquidationCall events, one row
// per event, then measures what each liquidator always does and never does, what
// it leaves behind, and the floor it prices at.
//
// Read-only: eth_getLogs, eth_getTransactionReceipt, eth_getBlockByNumber,
// eth_call and eth_getCode. No send, no sign, no key.
//
// Every number this module prints carries n, the block window, its source and a
// bound. A read that fails is FAILED with the reason, never a zero.

import fs from 'node:fs';
import path from 'node:path';
import { eventTopic, selector } from './keccak.js';
import { Rpc, fromHex, hexToBigInt, toHex } from './rpc.js';
import { median, percentile, round } from './stats.js';
import { kvJson, kvNum, nowIso, setJson } from './db.js';

export const LIQUIDATION_SIG = 'LiquidationCall(address,address,address,uint256,uint256,address,bool)';
export const LIQUIDATION_TOPIC = eventTopic(LIQUIDATION_SIG);

const SEL = {
  decimals: selector('decimals()'),
  symbol: selector('symbol()'),
  getPool: selector('getPool(address,address,uint24)'),
  token0: selector('token0()'),
  token1: selector('token1()'),
  fee: selector('fee()'),
  slot0: selector('slot0()'),
  liquidity: selector('liquidity()'),
  userAccountData: selector('getUserAccountData(address)'),
};

const FEE_TIERS = [500, 3000, 100];

// A call that a free endpoint may answer with 429 or a short timeout. It is
// retried with a growing pause, and the pause is kept for the next call.
function makeRetrier({ gapMs = 0, retries = 4 } = {}) {
  const state = { gap: Math.max(0, gapMs), last: 0 };
  const attempt = async (fn) => {
    for (let i = 0; i <= retries; i += 1) {
      const wait = state.gap - (Date.now() - state.last);
      if (wait > 0) await sleep(wait);
      state.last = Date.now();
      try {
        return await fn();
      } catch (err) {
        const retryable = /429|rate|limit|throttl|too many|timeout|econn|fetch failed|502|503|504/i.test(String(err?.message ?? ''));
        if (!retryable || i === retries) throw err;
        state.gap = Math.min(5000, Math.max(400, state.gap * 2));
        await sleep(state.gap);
      }
    }
    return null;
  };
  attempt.state = state;
  return attempt;
}

const ETH_WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const ETH_USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
const BASE_WETH = '0x4200000000000000000000000000000000000006';
const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';

// Pool addresses and the price source for each chain. The address is the pool
// that emits the event; it is checked with eth_getCode before any read, and the
// price pool is checked with token0/token1, so a wrong address fails closed
// (null price) instead of becoming a made-up number.
export const RIVAL_CHAINS = {
  ethereum: {
    key: 'ethereum',
    label: 'Ethereum mainnet',
    blockSeconds: 12,
    pools: [
      { key: 'aave-v3-core', label: 'Aave V3 Core', address: '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2' },
      { key: 'aave-v3-lido', label: 'Aave V3 Lido', address: '0x4e033931ad43597d96d6bcc25c280717730b58b1' },
    ],
    univ3: { factory: '0x1f98431c8ad98523631ae4a59f267346ea31f984', weth: ETH_WETH, usdc: ETH_USDC, fee: 500 },
    stables: {
      [ETH_USDC]: 'USDC',
      '0xdac17f958d2ee523a2206206994597c13d831ec7': 'USDT',
      '0x6b175474e89094c44da98b954eedeac495271d0f': 'DAI',
    },
    priceSource: 'Uniswap V3 WETH/USDC 0.05% on Ethereum mainnet',
    // The log endpoint answers 2,000 blocks per eth_getLogs request at any
    // depth; the state endpoint (ETH_RPC_URL) answers receipts and archive
    // eth_call, which the log endpoint refuses.
    logChunk: 2000,
  },
  base: {
    key: 'base',
    label: 'Base',
    blockSeconds: 2,
    pools: [{ key: 'aave-v3-base', label: 'Aave V3 Base', address: '0xa238dd80c259a72e81d7e4664a9801593f98d1c5' }],
    univ3: { factory: '0x33128a8fc17869897dce68ed026d694621f6fdfd', weth: BASE_WETH, usdc: BASE_USDC, fee: 500 },
    stables: {
      [BASE_USDC]: 'USDC',
      '0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca': 'USDbC',
      '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2': 'USDT',
      '0x50c5725949a6f0c72e6c4a641f24049a917db0cb': 'DAI',
    },
    priceSource: 'Uniswap V3 WETH/USDC 0.05% on Base',
    // base-rpc.publicnode.com answers 50,000 blocks in one request.
    logChunk: 50000,
  },
};

export const CHAIN_KEYS = Object.keys(RIVAL_CHAINS);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function words(data) {
  const hex = String(data || '0x').replace(/^0x/, '');
  const out = [];
  for (let i = 0; i + 64 <= hex.length; i += 64) out.push(hexToBigInt(`0x${hex.slice(i, i + 64)}`) ?? 0n);
  return out;
}

function topicAddress(topic) {
  if (!topic) return null;
  return `0x${String(topic).slice(-40)}`.toLowerCase();
}

function toNumber(big, decimals) {
  if (big === null || big === undefined) return null;
  const scale = 10n ** BigInt(decimals);
  return Number(big / scale) + Number(big % scale) / Number(scale);
}

function shortAddress(a) {
  if (!a) return 'none';
  return `${String(a).slice(0, 6)}…${String(a).slice(-4)}`;
}

function clean(s) {
  return String(s ?? '').replace(/[|\r\n\t]/g, ' ');
}

// Aave V3 LiquidationCall, decoded from the log alone. No read, no guess:
//   topics: [topic0, collateralAsset, debtAsset, user]
//   data:   debtToCover, liquidatedCollateralAmount, liquidator, receiveAToken
export function decodeLiquidation(log) {
  if (!log || log.topics?.[0] !== LIQUIDATION_TOPIC) return null;
  const w = words(log.data);
  return {
    pool: String(log.address ?? '').toLowerCase(),
    block: fromHex(log.blockNumber),
    logIndex: fromHex(log.logIndex),
    txHash: log.transactionHash ?? null,
    collateralAsset: topicAddress(log.topics?.[1]),
    debtAsset: topicAddress(log.topics?.[2]),
    user: topicAddress(log.topics?.[3]),
    debtRaw: w[0] ?? 0n,
    collateralRaw: w[1] ?? 0n,
    liquidator: topicAddress(log.data ? `0x${String(log.data).replace(/^0x/, '').slice(128, 192)}` : null),
    receiveAToken: w[3] === 1n,
  };
}

// token symbol, for display only. It never prices anything.
function decodeString(hex) {
  const cleanHex = String(hex || '').replace(/^0x/, '');
  if (cleanHex.length < 64) return null;
  try {
    if (cleanHex.length === 64) {
      const raw = cleanHex.replace(/(00)+$/, '');
      const buf = Buffer.from(raw.padEnd(Math.ceil(raw.length / 2) * 2, '0'), 'hex');
      const s = buf.toString('utf8').replace(/\0+$/, '');
      return /^[\x20-\x7e]{1,32}$/.test(s) ? s : null;
    }
    const len = Number(hexToBigInt(`0x${cleanHex.slice(64, 128)}`));
    if (!Number.isFinite(len) || len <= 0 || len > 64) return null;
    const body = cleanHex.slice(128, 128 + len * 2);
    const s = Buffer.from(body.padEnd(Math.ceil(body.length / 2) * 2, '0'), 'hex').toString('utf8');
    return /^[\x20-\x7e]{1,32}$/.test(s) ? s : null;
  } catch {
    return null;
  }
}

// Prices from free on-chain reads only. Stablecoins are fixed at 1.00 and
// labelled; WETH comes from a real Uniswap V3 pool whose token0/token1 are
// checked; anything else stays null and the event is counted but not priced.
export function makeChainPrices(ctx, chain, opts = {}) {
  const cache = new Map();
  const errors = [];
  const rpc = () => ctx.rpcFor(chain.key);
  // Every price read goes through the same paced, retried call as the state
  // reads, so a 429 becomes a wait, never a wrong number.
  const read = opts.callContract ?? ((to, data) => rpc().callContract(to, data));

  async function decimals(token) {
    const key = `decimals:${chain.key}:${token}`;
    if (cache.has(key)) return cache.get(key);
    const known = kvNum(ctx.db, key);
    if (known !== null) {
      cache.set(key, known);
      return known;
    }
    try {
      const res = await read(token, SEL.decimals);
      const d = Number(BigInt(res === '0x' || !res ? '0x0' : res));
      if (Number.isFinite(d) && d > 0 && d <= 36) {
        ctx.db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
          .run(key, String(d), nowIso());
        cache.set(key, d);
        return d;
      }
      errors.push(`decimals ${token}: empty answer`);
    } catch (err) {
      errors.push(`decimals ${token}: ${err.message}`);
    }
    return null; // FAILED, not 18: a guessed scale becomes a guessed dollar figure
  }

  async function symbol(token) {
    const key = `symbol:${chain.key}:${token}`;
    if (cache.has(key)) return cache.get(key);
    const known = kvJson(ctx.db, key);
    if (known?.symbol) {
      cache.set(key, known.symbol);
      return known.symbol;
    }
    try {
      const res = await read(token, SEL.symbol);
      const s = decodeString(res);
      if (s) {
        setJson(ctx.db, key, { symbol: s, at: nowIso() });
        cache.set(key, s);
        return s;
      }
      errors.push(`symbol ${token}: unreadable`);
    } catch (err) {
      errors.push(`symbol ${token}: ${err.message}`);
    }
    return shortAddress(token);
  }

  function pad(a) {
    return String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
  }

  // A Uniswap V3 pool for a pair, straight from the factory. No address is
  // remembered from memory; the factory answers it.
  async function poolAt(a, b, fee) {
    const data = `${SEL.getPool}${pad(a)}${pad(b)}${Number(fee).toString(16).padStart(64, '0')}`;
    const res = await read(chain.univ3.factory, data);
    const hex = String(res || '').replace(/^0x/, '');
    if (hex.length < 64) return null;
    const addr = `0x${hex.slice(24, 64)}`.toLowerCase();
    return /^0x0+$/.test(addr) ? null : addr;
  }

  // Price of one token in another, read from a real pool: sqrtPriceX96 squared,
  // adjusted for the decimals and for which side of the pair the token is on.
  // The pair is checked with token0/token1 and the pool must hold liquidity, so
  // an empty or wrong pool refuses instead of inventing a price.
  async function priceInQuote(token, quote) {
    for (const fee of FEE_TIERS) {
      let pool;
      try {
        pool = await poolAt(token, quote, fee);
      } catch (err) {
        errors.push(`pool ${token}/${quote} ${fee}: ${err.message}`);
        continue;
      }
      if (!pool) continue;
      try {
        const [t0, t1, slot0, liq] = await Promise.all([
          read(pool, SEL.token0),
          read(pool, SEL.token1),
          read(pool, SEL.slot0),
          read(pool, SEL.liquidity),
        ]);
        const token0 = `0x${String(t0).slice(-40)}`.toLowerCase();
        const token1 = `0x${String(t1).slice(-40)}`.toLowerCase();
        if (![token0, token1].includes(token) || ![token0, token1].includes(quote)) {
          errors.push(`pool ${pool}: token0/token1 are not the pair asked for, price refused`);
          continue;
        }
        const liqRaw = hexToBigInt(liq);
        if (liqRaw === null || liqRaw === 0n) {
          errors.push(`pool ${pool}: no liquidity, price refused`);
          continue;
        }
        const sqrtP = hexToBigInt(`0x${String(slot0).replace(/^0x/, '').slice(0, 64)}`);
        if (sqrtP === null || sqrtP === 0n) continue;
        const d0 = await decimals(token0);
        const d1 = await decimals(token1);
        if (d0 === null || d1 === null) continue;
        const Q96 = 2n ** 96n;
        const ratio = Number(sqrtP) / Number(Q96);
        const price0in1 = ratio * ratio * 10 ** (d0 - d1);
        const price = token0 === token ? price0in1 : 1 / price0in1;
        if (Number.isFinite(price) && price > 0) return { price, pool, fee };
      } catch (err) {
        errors.push(`pool ${pool}: ${err.message}`);
      }
    }
    return null;
  }

  let poolAddress;
  async function pricePool() {
    if (poolAddress !== undefined) return poolAddress;
    try {
      const pool = await poolAt(chain.univ3.weth, chain.univ3.usdc, chain.univ3.fee);
      if (!pool) {
        errors.push(`price pool: factory returned no pool for WETH/USDC ${chain.univ3.fee}`);
        poolAddress = null;
        return null;
      }
      const [t0, t1] = await Promise.all([read(pool, SEL.token0), read(pool, SEL.token1)]);
      const token0 = `0x${String(t0).slice(-40)}`.toLowerCase();
      const token1 = `0x${String(t1).slice(-40)}`.toLowerCase();
      const pair = new Set([token0, token1]);
      if (!pair.has(chain.univ3.weth) || !pair.has(chain.univ3.usdc)) {
        errors.push(`price pool ${pool}: token0/token1 are not WETH and USDC, price refused`);
        poolAddress = null;
        return null;
      }
      poolAddress = { address: pool, token0, token1 };
      return poolAddress;
    } catch (err) {
      errors.push(`price pool: ${err.message}`);
      poolAddress = null;
      return null;
    }
  }

  let ethCache = null;
  async function ethUsd() {
    if (ethCache && Date.now() - ethCache.at < 10 * 60_000) return ethCache.usd;
    const stored = kvJson(ctx.db, `price:${chain.key}:WETH`);
    if (stored && Date.now() - Date.parse(stored.at) < 10 * 60_000) {
      ethCache = { usd: stored.usd, at: Date.parse(stored.at) };
      return stored.usd;
    }
    const pool = await pricePool();
    if (!pool) return stored?.usd ?? null;
    try {
      const slot0 = await read(pool.address, SEL.slot0);
      const sqrtP = hexToBigInt(`0x${String(slot0).replace(/^0x/, '').slice(0, 64)}`);
      const d0 = await decimals(pool.token0);
      const d1 = await decimals(pool.token1);
      if (sqrtP === null || sqrtP === 0n || d0 === null || d1 === null) return stored?.usd ?? null;
      const Q96 = 2n ** 96n;
      const ratio = Number(sqrtP) / Number(Q96);
      const price0in1 = ratio * ratio * 10 ** (d0 - d1);
      const wethIs0 = pool.token0 === chain.univ3.weth;
      const usd = wethIs0 ? price0in1 : 1 / price0in1;
      if (!Number.isFinite(usd) || usd <= 0) return stored?.usd ?? null;
      ethCache = { usd, at: Date.now() };
      setJson(ctx.db, `price:${chain.key}:WETH`, { usd, at: nowIso(), source: `univ3:${pool.address}:fee${chain.univ3.fee}` });
      return usd;
    } catch (err) {
      errors.push(`slot0 ${pool.address}: ${err.message}`);
      return stored?.usd ?? null;
    }
  }

  // USD per token. Stablecoins are fixed at 1.00 and labelled; WETH comes from
  // the WETH/USDC pool; any other asset is priced from a real Uniswap V3 pool
  // against USDC, or against WETH and then through the ETH price. No price, no
  // number: the event is counted, never valued.
  async function priceOf(token) {
    if (!token) return null;
    const key = String(token).toLowerCase();
    if (chain.stables[key]) return 1;
    if (key === chain.univ3.weth) return ethUsd();
    const cacheKey = `usd:${chain.key}:${key}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    const stored = kvJson(ctx.db, cacheKey);
    if (stored && Date.now() - Date.parse(stored.at) < 10 * 60_000) {
      cache.set(cacheKey, stored.usd);
      return stored.usd;
    }
    const direct = await priceInQuote(key, chain.univ3.usdc);
    if (direct) {
      setJson(ctx.db, cacheKey, { usd: direct.price, at: nowIso(), source: `univ3:${direct.pool}:fee${direct.fee}` });
      cache.set(cacheKey, direct.price);
      return direct.price;
    }
    const eth = await ethUsd();
    const viaWeth = await priceInQuote(key, chain.univ3.weth);
    if (viaWeth && Number.isFinite(eth)) {
      const usd = viaWeth.price * eth;
      setJson(ctx.db, cacheKey, { usd, at: nowIso(), source: `univ3:${viaWeth.pool}:fee${viaWeth.fee} x WETH` });
      cache.set(cacheKey, usd);
      return usd;
    }
    return null;
  }

  return { priceOf, decimals, symbol, ethUsd, errors, pricePool, priceInQuote };
}

// Read every log in [from,to] for one pool. The chunk starts at `chunk` and
// halves when the endpoint refuses the width, so the same code works on a
// 2,000-block endpoint and on a 100-block one. A chunk that still fails after
// `retries` is recorded in failures[] and never counted as zero events.
export async function readPoolLogs({ rpc, pool, from, to, chunk = 2000, gap = 0, retries = 4, onProgress = null, pacer = null }) {
  const out = [];
  const failures = [];
  let size = Math.max(1, Math.floor(chunk));
  let requests = 0;
  let start = from;
  let lastCall = 0;
  // A free endpoint that refuses too fast is paced down, not hammered. The pace
  // is shared by both pools so the second one inherits what the first learned.
  const pace = pacer ?? { gap: Math.max(0, gap) };

  const once = async (a, b) => {
    const wait = pace.gap - (Date.now() - lastCall);
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    requests += 1;
    const logs = await rpc.call('eth_getLogs', [{ address: pool, fromBlock: toHex(a), toBlock: toHex(b), topics: [LIQUIDATION_TOPIC] }]);
    // Some free endpoints answer null instead of an error when they throttle.
    // A null is FAILED; it is never an empty range.
    if (logs === null || logs === undefined) throw new Error('endpoint answered null for the block range');
    if (!Array.isArray(logs)) throw new Error(`endpoint answered ${typeof logs} for the block range`);
    return logs;
  };

  while (start <= to) {
    const end = Math.min(start + size - 1, to);
    let done = false;
    let lastErr = null;
    for (let attempt = 0; attempt <= retries && !done; attempt += 1) {
      try {
        const logs = await once(start, end);
        for (const log of logs) {
          if (log.removed === true) continue;
          out.push(log);
        }
        done = true;
        if (pace.gap > Math.max(0, gap)) pace.gap = Math.max(Math.max(0, gap), Math.floor(pace.gap * 0.8));
      } catch (err) {
        lastErr = err;
        if (/block range|too many blocks|100 blocks|greater than|exceed/i.test(err.message) && size > 1) {
          size = Math.max(1, Math.floor(size / 2));
          break; // retry the same start with a smaller window
        }
        if (/rate|limit|throttl|too many requests/i.test(err.message)) {
          pace.gap = Math.min(5000, Math.max(400, pace.gap * 2));
        }
        if (attempt < retries) await sleep(Math.min(8000, Math.max(pace.gap, 400 * 2 ** attempt)));
      }
    }
    if (done) {
      start = end + 1;
      if (onProgress) onProgress({ start, end, size });
    } else {
      failures.push({ from: start, to: end, blocks: end - start + 1, error: String(lastErr?.message ?? 'unknown error').slice(0, 300) });
      start = end + 1;
    }
  }
  return { logs: out, failures, chunk: size, requests, gapMs: pace.gap };
}

function gasFromReceipt(receipt, block) {
  if (!receipt) return { gasUsed: null, effectiveGasPriceWei: null, baseFeeWei: null, tipWei: null, txIndex: null, failure: 'no receipt' };
  const gasUsed = receipt.gasUsed ? fromHex(receipt.gasUsed) : null;
  const eff = receipt.effectiveGasPrice ? hexToBigInt(receipt.effectiveGasPrice) : null;
  const base = block?.baseFeePerGas ? hexToBigInt(block.baseFeePerGas) : null;
  const tip = eff !== null && base !== null ? (eff > base ? eff - base : 0n) : null;
  return {
    gasUsed,
    effectiveGasPriceWei: eff,
    baseFeeWei: base,
    tipWei: tip,
    txIndex: receipt.transactionIndex ? fromHex(receipt.transactionIndex) : null,
    failure: gasUsed === null ? 'receipt has no gasUsed' : null,
  };
}

// Health factor at one block: 1.000 means the position is exactly at the line.
export async function healthFactor(rpc, pool, user, block, attempt = null) {
  if (!Number.isFinite(block) || block < 0) return null;
  try {
    const data = `${SEL.userAccountData}${String(user).replace(/^0x/, '').padStart(64, '0')}`;
    const res = attempt ? await attempt(() => rpc.callContractAt(pool, data, block)) : await rpc.callContractAt(pool, data, block);
    const hex = String(res || '').replace(/^0x/, '');
    if (hex.length < 384) return null;
    const raw = hexToBigInt(`0x${hex.slice(320, 384)}`);
    if (raw === null) return null;
    const hf = Number(raw) / 1e18;
    return Number.isFinite(hf) ? hf : null;
  } catch {
    return null;
  }
}

function statsText(values) {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length === 0) return null;
  return { n: v.length, min: Math.min(...v), median: median(v), max: Math.max(...v), p10: percentile(v, 10), p90: percentile(v, 90) };
}

// Per rival: how many events, which assets, the smallest and largest it takes,
// the gas and tip it pays, whether it is ever in the crossing block, and whether
// it ever takes a second event in one block.
export function summariseRivals(events) {
  const byRival = new Map();
  for (const e of events) {
    if (!e.liquidator) continue;
    if (!byRival.has(e.liquidator)) byRival.set(e.liquidator, []);
    byRival.get(e.liquidator).push(e);
  }
  const out = [];
  for (const [address, rows] of byRival) {
    const priced = rows.filter((r) => Number.isFinite(r.debt_usd));
    const debts = priced.map((r) => r.debt_usd);
    const gases = rows.map((r) => r.gas_used);
    const tips = rows.map((r) => (Number.isFinite(r.tip_wei) ? r.tip_wei / 1e9 : null));
    const gasUsd = rows.map((r) => r.gas_cost_usd);
    const rates = priced.filter((r) => r.debt_usd > 0 && Number.isFinite(r.bonus_usd)).map((r) => r.bonus_usd / r.debt_usd);
    const pots = { collateral: {}, debt: {} };
    for (const r of rows) {
      pots.collateral[r.collateral_symbol] = (pots.collateral[r.collateral_symbol] ?? 0) + 1;
      pots.debt[r.debt_symbol] = (pots.debt[r.debt_symbol] ?? 0) + 1;
    }
    const perBlock = new Map();
    for (const r of rows) perBlock.set(r.block, (perBlock.get(r.block) ?? 0) + 1);
    const secondInBlock = [...perBlock.values()].reduce((a, n) => a + Math.max(0, n - 1), 0);
    const crossing = rows.filter((r) => r.crossed_in_own_block === true).length;
    const stale = rows.filter((r) => r.crossed_in_own_block === false).length;
    const unread = rows.filter((r) => r.crossed_in_own_block === null || r.crossed_in_own_block === undefined).length;
    const bonusRate = median(rates);
    const medianGasUsd = median(gasUsd.filter((x) => Number.isFinite(x)));
    const smallest = priced.length ? Math.min(...debts) : null;
    const breakEven = Number.isFinite(bonusRate) && bonusRate > 0 && Number.isFinite(medianGasUsd) ? medianGasUsd / bonusRate : null;
    const nets = priced.map((r) => (Number.isFinite(r.gas_cost_usd) ? r.bonus_usd - r.gas_cost_usd : null));
    const netStats = statsText(nets);
    const reasons = [];
    let kind = 'unclear';
    if (rows.length >= 5 || secondInBlock > 0) {
      kind = 'bot with a rule';
      if (secondInBlock > 0) reasons.push(`${secondInBlock} second event${secondInBlock === 1 ? '' : 's'} in one block`);
      if (rows.length >= 5) reasons.push(`${rows.length} events in the window`);
      if (rates.length >= 3) reasons.push(`realised bonus ${round(bonusRate * 100, 2)}% every time`);
    } else if (rows.length <= 2) {
      kind = 'occasional manual actor';
      reasons.push(`only ${rows.length} event${rows.length === 1 ? '' : 's'} in the window`);
      if (secondInBlock === 0) reasons.push('never a second event in one block');
    } else {
      reasons.push(`${rows.length} events, no second event in a block, too few to separate a rule from luck`);
    }
    out.push({
      address,
      events: rows.length,
      pricedEvents: priced.length,
      collateralAssets: pots.collateral,
      debtAssets: pots.debt,
      smallestDebtUsd: smallest,
      medianDebtUsd: median(debts),
      largestDebtUsd: debts.length ? Math.max(...debts) : null,
      medianGas: median(gases.filter((x) => Number.isFinite(x))),
      medianTipGwei: median(tips.filter((x) => Number.isFinite(x))),
      medianGasCostUsd: medianGasUsd,
      bonusRate,
      breakEvenDebtUsd: breakEven,
      impliedFloorUsd: smallest,
      netPerEventUsd: netStats,
      crossingInOwnBlock: crossing,
      alreadyLiquidatable: stale,
      healthUnread: unread,
      secondEventInBlock: secondInBlock,
      blocks: [...perBlock.keys()].sort((a, b) => a - b),
      kind,
      reasons,
    });
  }
  return out.sort((a, b) => (b.pricedEvents - a.pricedEvents) || (b.events - a.events) || a.address.localeCompare(b.address));
}

// What the rivals left behind. We can only see accounts that emitted an event:
// Aave V3 has no on-chain borrower list, so a borrower who was liquidatable and
// never touched is invisible to a read-only RPC. That read is NOT MEASURED, and
// this function says so instead of guessing a number.
export function summariseSkipped(events, hfAtEnd) {
  const byUser = new Map();
  for (const e of events) {
    const key = `${e.pool}:${e.user}`;
    if (!byUser.has(key)) byUser.set(key, []);
    byUser.get(key).push(e);
  }
  const rows = [];
  for (const [key, list] of byUser) {
    const sorted = [...list].sort((a, b) => a.block - b.block || a.log_index - b.log_index);
    const last = sorted.at(-1);
    const afterBlock = sorted.filter((e) => Number.isFinite(e.hf_after_block)).at(-1);
    const hfAfter = afterBlock ? afterBlock.hf_after_block : null;
    const hfEnd = hfAtEnd.get(key) ?? null;
    rows.push({
      key,
      user: last.user,
      pool: last.pool,
      events: sorted.length,
      hfAfterOwnBlock: hfAfter,
      leftLiquidatableInBlock: Number.isFinite(hfAfter) ? hfAfter < 1 : null,
      hfAtWindowEnd: hfEnd,
      leftLiquidatableAtWindowEnd: Number.isFinite(hfEnd) ? hfEnd < 1 : null,
      lastBlock: last.block,
      takenBy: [...new Set(sorted.map((e) => e.liquidator))],
    });
  }
  const read = rows.filter((r) => r.leftLiquidatableInBlock !== null);
  const leftInBlock = read.filter((r) => r.leftLiquidatableInBlock).length;
  const endRead = rows.filter((r) => r.leftLiquidatableAtWindowEnd !== null);
  return {
    positionsSeen: rows.length,
    positionsRead: read.length,
    leftLiquidatableInBlock: leftInBlock,
    positionsReadAtEnd: endRead.length,
    leftLiquidatableAtWindowEnd: endRead.filter((r) => r.leftLiquidatableAtWindowEnd).length,
    rows,
    notMeasured: {
      what: 'liquidatable positions that were never touched and never borrowed-into an event',
      why: 'Aave V3 exposes no borrower list on chain. A read-only RPC cannot enumerate the pool borrowers, so a position that was liquidatable and ignored is invisible here.',
      command: 'needs an indexer (for example a subgraph query for borrowers per reserve); no eth_getLogs or eth_call answers it',
    },
  };
}

// Hypotheses, each with the money attached. Value per month = events per month at
// the measured rate x the median net of the events the rival did not take. Net =
// liquidation bonus minus gas; capital is assumed free, so every value is a
// lower bound on the upside, not a promise.
export function buildHypotheses(events, rivals, { chain, days }) {
  const priced = events.filter((e) => Number.isFinite(e.debt_usd) && Number.isFinite(e.net_usd));
  const perMonth = (n) => (days > 0 ? (n / days) * 30 : null);
  const netOf = (rows) => {
    const nets = rows.map((r) => r.net_usd).filter((x) => Number.isFinite(x));
    return nets.length ? median(nets) : null;
  };
  const hyp = [];
  // Every hypothesis keeps its number, but a habit worth $0 or less is not worth
  // exploiting: `worth` separates the market from the noise, and the report ranks
  // only what is positive.
  const push = (h) => {
    if (!Number.isFinite(h.usdPerMonth)) return;
    hyp.push({ ...h, smallSample: h.n < 10, worth: h.usdPerMonth > 0 });
  };

  const globalMin = priced.length ? Math.min(...priced.map((e) => e.debt_usd)) : null;
  const globalAssets = [...new Set(priced.map((e) => e.collateral_symbol))];

  for (const r of rivals) {
    // 1. The floor it prices at.
    // A floor is only a habit when it sits above the size at which this rival's
    // own gas would eat the bonus. Below that, gas explains it, not a rule.
    if (Number.isFinite(r.impliedFloorUsd) && r.impliedFloorUsd > 0 && globalMin !== null
      && r.impliedFloorUsd > globalMin && Number.isFinite(r.breakEvenDebtUsd)
      && r.impliedFloorUsd > r.breakEvenDebtUsd) {
      const under = priced.filter((e) => e.liquidator !== r.address && e.debt_usd < r.impliedFloorUsd);
      const net = netOf(under);
      const rate = perMonth(under.length);
      if (under.length > 0 && net !== null && rate !== null) {
        push({
          id: `floor-${r.address.slice(2, 8)}`,
          rival: r.address,
          kind: 'floor',
          mergeKey: `floor:${r.address}`,
          titlePlural: `do not take events under ${money(r.impliedFloorUsd)}`,
          positivePlural: `takes an event under ${money(r.impliedFloorUsd)}`,
          title: `${shortAddress(r.address)} does not take events under $${round(r.impliedFloorUsd, 2)}`,
          predicts: `In the next window this liquidator takes 0 events with debt under $${round(r.impliedFloorUsd, 2)}. One event under it kills the hypothesis.`,
          evidence: `${under.length} of ${priced.length} priced events in the window ${under.length === 1 ? 'is' : 'are'} under its floor of $${round(r.impliedFloorUsd, 2)}; ${r.events} event${r.events === 1 ? '' : 's'} in the window, smallest ${money(r.smallestDebtUsd)}, median gas ${money(r.medianGasCostUsd, 4)}.`,
          n: under.length,
          usdPerMonth: rate * net,
          medianNetUsd: net,
          assumptions: [`net = realised bonus ${round((r.bonusRate ?? 0) * 100, 2)}% of debt minus gas, capital assumed free`, `rate = ${under.length} event${under.length === 1 ? '' : 's'} in ${round(days, 2)} days`],
          test: `run \`node src/cli.js rivals --chain ${chain.key} --days 1\` tomorrow and check ${shortAddress(r.address)} has 0 events under ${money(r.impliedFloorUsd)}`,
        });
      }
    }

    // 2. The crossing block: does it fire when the position crosses, or only later?
    if (r.crossingInOwnBlock === 0 && r.alreadyLiquidatable >= 3) {
      const atCrossing = priced.filter((e) => e.liquidator !== r.address && e.crossed_in_own_block === true);
      const net = netOf(atCrossing);
      const rate = perMonth(atCrossing.length);
      if (atCrossing.length > 0 && net !== null && rate !== null && net > 0) {
        push({
          id: `latency-${r.address.slice(2, 8)}`,
          rival: r.address,
          kind: 'latency',
          mergeKey: 'latency:crossing',
          titlePlural: 'never fire in the block the position crosses',
          positivePlural: 'fires in the block a position crosses',
          title: `${shortAddress(r.address)} never fires in the block the position crosses`,
          predicts: 'In the next window every event from this liquidator is on a position that was already under 1.00 health factor at the block before. One event in a crossing block kills the hypothesis.',
          evidence: `${r.alreadyLiquidatable} of ${r.events} events were on positions already liquidatable at block-1; 0 in the crossing block.`,
          n: atCrossing.length,
          usdPerMonth: rate * net,
          medianNetUsd: net,
          assumptions: ['crossing = health factor >= 1.00 at block-1 and liquidatable at the liquidation block', 'capital assumed free'],
          test: `run \`node src/cli.js rivals --chain ${chain.key} --days 1\` and count events where hf_before >= 1 for ${shortAddress(r.address)}`,
        });
      }
    }

    // 3. An asset it ignores while others take it.
    for (const asset of globalAssets) {
      if ((r.collateralAssets[asset] ?? 0) > 0) continue;
      const onAsset = priced.filter((e) => e.collateral_symbol === asset && e.liquidator !== r.address);
      if (onAsset.length < 2) continue;
      const net = netOf(onAsset);
      const rate = perMonth(onAsset.length);
      if (net === null || rate === null || net <= 0) continue;
      push({
        id: `asset-${r.address.slice(2, 8)}-${asset}`,
        rival: r.address,
        kind: 'asset',
        mergeKey: `asset:${asset}`,
        assetName: clean(asset),
        titlePlural: `have never taken ${clean(asset)} collateral`,
        positivePlural: `takes ${clean(asset)} collateral`,
        title: `${shortAddress(r.address)} has never taken ${clean(asset)} collateral`,
        predicts: `In the next window this liquidator takes 0 events with ${clean(asset)} collateral. One such event kills the hypothesis.`,
        evidence: `${onAsset.length} events in the window seized ${clean(asset)} and this liquidator took none of them; it took ${Object.keys(r.collateralAssets).join(', ') || 'nothing'}.`,
        n: onAsset.length,
        usdPerMonth: rate * net,
        medianNetUsd: net,
        assumptions: ['the collateral asset is the seized asset in the event', 'capital assumed free'],
        test: `run \`node src/cli.js rivals --chain ${chain.key} --days 1\` and check the ${clean(asset)} rows for ${shortAddress(r.address)}`,
      });
    }

    // 4. Two events in one block, only one taken.
    const shared = new Map();
    for (const e of events) {
      if (!shared.has(e.block)) shared.set(e.block, []);
      shared.get(e.block).push(e);
    }
    const oneOfMany = [...shared.values()].filter((list) => list.length >= 2 && list.filter((e) => e.liquidator === r.address).length === 1);
    if (oneOfMany.length >= 1 && r.secondEventInBlock === 0) {
      const extra = oneOfMany.map((list) => list.find((e) => e.liquidator !== r.address)).filter(Boolean);
      const net = netOf(extra);
      const rate = perMonth(extra.length);
      if (net !== null && rate !== null && net > 0) {
        push({
          id: `second-${r.address.slice(2, 8)}`,
          rival: r.address,
          kind: 'second-event',
          mergeKey: `second:${r.address}`,
          titlePlural: 'stop at one event per block',
          positivePlural: 'takes two events in one block',
          title: `${shortAddress(r.address)} stops at one event per block`,
          predicts: 'In the next window this liquidator never takes a second liquidation in one block, even when two positions are liquidatable in the same block.',
          evidence: `${oneOfMany.length} block${oneOfMany.length === 1 ? '' : 's'} in the window had two or more liquidations; this liquidator took exactly one in each.`,
          n: extra.length,
          usdPerMonth: rate * net,
          medianNetUsd: net,
          assumptions: ['only blocks with two or more visible liquidations can show this', 'capital assumed free'],
          test: `run \`node src/cli.js rivals --chain ${chain.key} --days 1\` and look for two events from ${shortAddress(r.address)} in one block`,
        });
      }
    }
  }

  // The same pool of skipped events can show up for several rivals at once (for
  // example: none of the three biggest bots fires in a crossing block). Counting
  // that money three times would be a lie, so those habits are merged into one
  // hypothesis and the rivals are named together.
  const merged = new Map();
  for (const h of hyp.sort((a, b) => b.usdPerMonth - a.usdPerMonth || b.n - a.n)) {
    const key = h.mergeKey ?? h.id;
    const seen = merged.get(key);
    if (seen) {
      seen.rivals.push(h.rival);
      continue;
    }
    merged.set(key, { ...h, rivals: [h.rival] });
  }
  for (const h of merged.values()) {
    if (h.rivals.length > 1) {
      const names = h.rivals.map(shortAddress);
      const list = `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
      h.title = `${list} ${h.titlePlural}`;
      h.predicts = `In the next window none of these ${h.rivals.length} liquidators ${h.positivePlural}. One of them doing it kills the hypothesis.`;
      h.test = `run \`node src/cli.js rivals --chain ${chain.key} --days 1\` and check all ${h.rivals.length} addresses`;
      if (h.kind === 'asset') {
        h.evidence = `${h.n} event${h.n === 1 ? '' : 's'} in the window seized ${h.assetName}; none of these ${h.rivals.length} rivals took one.`;
      } else if (h.kind === 'latency') {
        h.evidence = `${h.n} events in the window were taken in the block a position crossed; none of these ${h.rivals.length} rivals took one.`;
      }
    }
    delete h.titlePlural;
    delete h.positivePlural;
    delete h.mergeKey;
  }
  return [...merged.values()].sort((a, b) => b.usdPerMonth - a.usdPerMonth || b.n - a.n);
}

function money(n, digits = 2) {
  if (!Number.isFinite(n)) return 'refused';
  if (Math.abs(n) >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  return `$${n.toFixed(digits)}`;
}

function num(n, digits = 2) {
  return Number.isFinite(n) ? Number(n).toFixed(digits) : 'n/a';
}

function was(n) {
  return `${n} ${n === 1 ? 'was' : 'were'}`;
}

// The one number that matters most: the lowest floor any rival prices at.
export function lowestFloor(rivals) {
  const floors = rivals.map((r) => r.impliedFloorUsd).filter((x) => Number.isFinite(x));
  return floors.length ? Math.min(...floors) : null;
}

// Narrow terminal summary, so the run says its own numbers.
export function renderSummary(result) {
  const L = [];
  L.push('');
  L.push(`RIVALS ${result.chain.label}`);
  L.push(`window blocks ${result.window.from_block}-${result.window.to_block} (${num(result.window.days, 2)} days, ${result.window.blocks} blocks)`);
  L.push(`events ${result.events}, distinct liquidators ${result.distinct_liquidators}, priced ${result.window.priced}, unpriced ${result.window.unpriced}`);
  L.push(`failures ${result.failures.length}${result.failures.length ? ' (counts are a lower bound)' : ''}`);
  if (result.window.eth_usd === null) L.push('WETH price READ FAILED: no event is valued in USD');
  if (result.events < 10) L.push('SAMPLE TOO SMALL: fewer than 10 events. No conclusion below is stronger than a first reading.');
  L.push('');
  L.push('FLOORS');
  for (const r of result.rivals) {
    L.push(`  ${r.address}  n=${r.events}  floor ${money(r.impliedFloorUsd)}  break-even ${money(r.breakEvenDebtUsd)}  gas ${money(r.medianGasCostUsd, 4)}  ${r.kind}`);
  }
  L.push('');
  L.push('HYPOTHESES (by money per month)');
  const worth = result.hypotheses.filter((h) => h.usdPerMonth > 0);
  if (worth.length === 0) L.push('  none worth money: every measured habit is worth $0 or less at this rate');
  worth.forEach((h, i) => {
    L.push(`  H${i + 1} ${money(h.usdPerMonth)}/month  n=${h.n}${h.smallSample ? ' (sample too small)' : ''}  ${h.title}`);
  });
  L.push('');
  L.push(`raw record ${result.eventsFile}`);
  L.push(`report ${result.mdFile}`);
  L.push('');
  return L.join('\n');
}

// RIVALS.md: the per-rival table, the floors, and the ranked hypotheses.
export function renderMarkdown(result) {
  const { window: w, rivals, hypotheses, skipped, chain, failures } = result;
  const count = result.events;
  const L = [];
  L.push('# Rivals: what the other liquidators do');
  L.push('');
  L.push(`Chain: ${chain.label} (${chain.key}). Window: blocks ${w.from_block}-${w.to_block} (${num(w.days, 2)} days, ${w.blocks} blocks).`);
  L.push('');
  L.push(`Source: Aave V3 \`LiquidationCall\` logs, one row per event, read with \`eth_getLogs\`; gas and tip from \`eth_getTransactionReceipt\` and the block header; health factor from \`getUserAccountData\` at block-1.`);
  L.push('');
  L.push(`Command: \`${result.command}\`.`);
  L.push('');
  L.push(`Pools: ${w.pools.map((p) => `${p.label} \`${p.address}\``).join(', ')}.`);
  L.push('');
  L.push(`Sources: logs \`${w.log_source}\` (${w.log_chunk} blocks per request, ${w.log_gap_ms} ms apart); receipts and health factors \`${w.state_source}\`; WETH price \`${w.price_source}\`${Number.isFinite(w.eth_usd) ? ` at ${money(w.eth_usd)}` : ' (READ FAILED)'}.`);
  L.push('');
  L.push(`Raw record: \`${result.eventsFileDisplay ?? result.eventsFile}\` (${count} rows).`);
  L.push('');
  if (count < 10) {
    L.push(`**Sample too small.** ${count} events is below 10. Nothing below is a conclusion; it is a first reading.`);
    L.push('');
  }
  if (failures.length > 0) {
    L.push(`**FAILED reads.** ${failures.length} block range${failures.length === 1 ? '' : 's'} were not read. The counts here are a lower bound.`);
    for (const f of failures.slice(0, 8)) L.push(`- blocks ${f.from}-${f.to}: ${f.reason}`);
    L.push('');
  }

  L.push('## 1. Who takes what');
  L.push('');
  L.push(`${count} liquidation events, ${rivals.length} distinct liquidators, ${w.priced} priced in USD (${w.unpriced} ${w.unpriced === 1 ? 'had no price and is' : 'had no price and are'} counted but not valued).`);
  L.push('');
  if (w.unpriced > 0) {
    const pairs = Object.entries(w.unpriced_pairs ?? {}).map(([k, n]) => `${clean(k)} x${n}`).join(', ');
    L.push(`Not priced: ${pairs}. No USD price from a real Uniswap V3 pool on this chain (or no decimals read), so these rows carry no dollar figure.`);
    L.push('');
  }
  if (w.gas_unread > 0 || w.hf_unread > 0) {
    L.push(`Unread: gas for ${w.gas_unread} event(s), health factor for ${w.hf_unread} event(s). Those calls are in the FAILED list; a median that ignores them says how many prices it used.`);
    L.push('');
  }
  L.push('| liquidator | events | debt assets | collateral assets | smallest | median | largest | median gas | median tip | gas cost |');
  L.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rivals) {
    L.push(`| \`${r.address}\` | ${r.events} | ${clean(Object.keys(r.debtAssets).join(', ') || 'none')} | ${clean(Object.keys(r.collateralAssets).join(', ') || 'none')} | ${money(r.smallestDebtUsd)} | ${money(r.medianDebtUsd)} | ${money(r.largestDebtUsd)} | ${r.medianGas ?? 'n/a'} | ${num(r.medianTipGwei, 6)} gwei | ${money(r.medianGasCostUsd, 4)} |`);
  }
  L.push('');
  L.push('### What each rival always does, and never does');
  L.push('');
  for (const r of rivals) {
    L.push(`- \`${r.address}\` — **${r.kind}**. ${r.events} event${r.events === 1 ? '' : 's'}, ${r.pricedEvents} priced. In the crossing block: ${r.crossingInOwnBlock}; already liquidatable before: ${r.alreadyLiquidatable}; health factor unread: ${r.healthUnread}. Second event in one block: ${r.secondEventInBlock}. Why: ${r.reasons.join('; ') || 'no read'}.`);
  }
  L.push('');

  L.push('## 2. What they skip');
  L.push('');
  L.push(`Positions seen (accounts that emitted at least one event): ${skipped.positionsSeen}. Health factor after the liquidation block was read for ${skipped.positionsRead}: ${was(skipped.leftLiquidatableInBlock)} still under 1.00 when the block closed and nobody touched them again in that block.`);
  L.push('');
  L.push(`At the end of the window, ${skipped.positionsReadAtEnd} positions were read: ${was(skipped.leftLiquidatableAtWindowEnd)} still under 1.00 with no later event.`);
  L.push('');
  L.push(`**NOT MEASURED:** ${skipped.notMeasured.what}. Reason: ${skipped.notMeasured.why} Cheapest way to measure it: ${skipped.notMeasured.command}.`);
  L.push('');

  L.push('## 3. The floor they price at');
  L.push('');
  L.push('Smallest event each rival accepted, the gas it paid, the bonus it realised, and the debt size at which its own gas would eat the whole bonus. Below the implied floor it does not fire: that is the market it has handed to us.');
  L.push('');
  L.push('| liquidator | smallest accepted | median gas cost | realised bonus | break-even debt | implied floor |');
  L.push('|---|---|---|---|---|---|');
  for (const r of rivals) {
    L.push(`| \`${r.address}\` | ${money(r.smallestDebtUsd)} | ${money(r.medianGasCostUsd, 4)} | ${Number.isFinite(r.bonusRate) ? `${num(r.bonusRate * 100, 2)}%` : 'n/a'} | ${money(r.breakEvenDebtUsd)} | **${money(r.impliedFloorUsd)}** |`);
  }
  L.push('');
  const floors = rivals.map((r) => r.impliedFloorUsd).filter((x) => Number.isFinite(x));
  if (floors.length > 0) {
    L.push(`Lowest implied floor: **${money(Math.min(...floors))}** of debt. Highest: ${money(Math.max(...floors))}.`);
    const dust = rivals.filter((r) => Number.isFinite(r.impliedFloorUsd) && r.impliedFloorUsd < 1);
    if (dust.length > 0) {
      L.push('');
      L.push(`${dust.length} rival${dust.length === 1 ? ' has' : 's have'} no floor that binds: ${dust.map((r) => shortAddress(r.address)).join(', ')} take events under $1, so size is not what stops them. The next thing that stops them is their time, not their price.`);
    }
    L.push('');
  }

  L.push('## 4. Habits worth exploiting');
  L.push('');
  L.push('Each value below is what the events behind the habit paid, at the measured rate over this window. It is the size of the prize, not a promise that we win it.');
  L.push('');
  const worth = hypotheses.filter((h) => h.usdPerMonth > 0);
  const noMoney = hypotheses.filter((h) => !(h.usdPerMonth > 0));
  if (worth.length === 0) {
    L.push('No habit found in this window is worth money. Every measured habit is worth $0 or less at the measured rate: a rival that leaves events behind at a loss is not leaving us a market.');
    L.push('');
  }
  worth.forEach((h, i) => {
    L.push(`### H${i + 1} — ${h.title}`);
    L.push('');
    L.push(`- **Predicts:** ${h.predicts}`);
    L.push(`- **Evidence:** ${h.evidence}`);
    L.push(`- **Worth per month:** ${money(h.usdPerMonth)} at the measured rate (n=${h.n}${h.smallSample ? ', sample too small to rely on' : ''}), median net ${money(h.medianNetUsd, 4)} per event.`);
    L.push(`- **Assumptions:** ${h.assumptions.join('; ')}.`);
    L.push(`- **Cheapest test:** ${h.test}.`);
    L.push('');
  });
  if (noMoney.length > 0) {
    L.push(`Measured and not worth taking: ${noMoney.map((h) => `${h.title} (${money(h.usdPerMonth)}/month)`).join('; ')}. They are kept in the JSON so a later window can flip them.`);
    L.push('');
  }

  L.push('## 5. What this cannot see');
  L.push('');
  L.push('- Liquidatable positions that nobody touched and that never emitted an event: no on-chain borrower list, so they are invisible (see the NOT MEASURED line above).');
  L.push('- Capital cost. Net per event is the liquidation bonus minus gas only, so every monthly value here is a lower bound.');
  L.push('- Assets with no price on this chain. They are counted, never valued.');
  L.push('- Identities. An address is an address. Nothing here names a person or claims who runs a bot.');
  L.push('');
  return `${L.join('\n')}\n`;
}

// The whole run: logs, one row per event, receipts, health factors, analysis,
// the raw file, the JSON result and RIVALS.md.
export async function runRivals(ctx, opts = {}) {
  const chainKey = opts.chain ?? 'ethereum';
  const chain = RIVAL_CHAINS[chainKey];
  if (!chain) throw new Error(`unknown chain ${chainKey} (use ${CHAIN_KEYS.join(' or ')})`);
  if (!ctx.config.chains[chainKey]) throw new Error(`chain ${chainKey} is not configured in src/config.js`);

  const rpc = ctx.rpcFor(chainKey);
  // Logs and state can come from different free endpoints: one that serves a
  // wide historic log window, one that serves receipts and archive state.
  const logRpcUrl = opts.logRpc ?? ctx.config.chains[chainKey]?.logRpc ?? null;
  const logsRpc = logRpcUrl
    ? new Rpc({
      chain: `${chainKey}:logs`,
      url: logRpcUrl,
      db: ctx.db,
      budget: ctx.budget,
      fetchImpl: ctx.fetchImpl,
      timeoutMs: ctx.config.rpcTimeoutMs,
      gapMs: 0,
      logWindow: 2000,
    })
    : rpc;
  const blockSeconds = opts.blockSeconds ?? ctx.config.chains[chainKey]?.blockSeconds ?? chain.blockSeconds;
  const blocksPerDay = Math.floor(86400 / blockSeconds);
  const head = opts.toBlock ?? (await rpc.blockNumber());
  if (!Number.isFinite(head)) throw new Error('FAILED read: eth_blockNumber returned no number');
  const days = opts.days ?? 4;
  const toBlock = head;
  const fromBlock = opts.fromBlock ?? Math.max(0, toBlock - Math.floor(days * blocksPerDay) + 1);
  const gap = opts.gap ?? ctx.config.rivals.gapMs;
  const chunk = opts.chunk ?? chain.logChunk ?? ctx.config.rivals.chunkBlocks;
  const retries = opts.retries ?? 4;
  const log = opts.log ?? (() => {});

  const pools = (opts.pools?.length ? chain.pools.filter((p) => opts.pools.includes(p.key) || opts.pools.includes(p.address)) : chain.pools);
  if (pools.length === 0) throw new Error(`no pool matches ${opts.pools.join(', ')} on ${chain.key}`);

  // Receipts, block headers, health factors and prices all go through one paced
  // retrier: a free endpoint that answers 429 is waited out, not skipped.
  const stateGap = Math.max(0, opts.stateGap ?? ctx.config.rivals.stateGapMs ?? 0);
  const stateCall = makeRetrier({ gapMs: stateGap, retries: opts.stateRetries ?? 5 });
  const prices = makeChainPrices(ctx, chain, { callContract: (to, data) => stateCall(() => rpc.callContract(to, data)) });
  const ethUsd = await prices.ethUsd();
  const decoded = [];
  const failures = [];
  const poolReport = [];
  const pacer = { gap: Math.max(0, gap) };

  for (const pool of pools) {
    // A pool that answers no code cannot emit the event: FAILED, not zero.
    let code = null;
    try {
      code = await stateCall(() => rpc.call('eth_getCode', [pool.address, 'latest']));
    } catch (err) {
      failures.push({ pool: pool.label, from: fromBlock, to: toBlock, reason: `eth_getCode failed: ${err.message}` });
    }
    if (code !== null && (typeof code !== 'string' || code.length <= 2)) {
      failures.push({ pool: pool.label, from: fromBlock, to: toBlock, reason: `eth_getCode returned no code at ${pool.address}: the pool address is wrong or the chain has no such contract` });
      poolReport.push({ ...pool, events: 0, read: false });
      continue;
    }
    const res = await readPoolLogs({ rpc: logsRpc, pool: pool.address, from: fromBlock, to: toBlock, chunk, gap, retries, pacer, onProgress: opts.onProgress ?? null });
    for (const f of res.failures) failures.push({ pool: pool.label, from: f.from, to: f.to, reason: f.error });
    const rows = res.logs.map((l) => decodeLiquidation(l)).filter(Boolean).map((d) => ({ ...d, poolKey: pool.key, poolLabel: pool.label }));
    decoded.push(...rows);
    poolReport.push({ ...pool, events: rows.length, read: true, chunk: res.chunk, requests: res.requests, failures: res.failures.length });
    log(`${pool.label}: ${rows.length} events, chunk ${res.chunk}, ${res.requests} log reads, ${res.failures.length} failed ranges`);
  }

  decoded.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);

  // One row per event: amounts in USD, gas, tip, and the position in the block.
  const events = [];
  const receiptCache = new Map();
  const blockCache = new Map();
  for (const d of decoded) {
    const symbolCollateral = await prices.symbol(d.collateralAsset);
    const symbolDebt = await prices.symbol(d.debtAsset);
    const decCollateral = await prices.decimals(d.collateralAsset);
    const decDebt = await prices.decimals(d.debtAsset);
    let receipt = receiptCache.get(d.txHash);
    if (receipt === undefined) {
      try {
        receipt = await stateCall(() => rpc.call('eth_getTransactionReceipt', [d.txHash]));
      } catch (err) {
        receipt = null;
        failures.push({ pool: d.poolLabel, from: d.block, to: d.block, reason: `receipt ${d.txHash}: ${err.message}` });
      }
      receiptCache.set(d.txHash, receipt);
    }
    let block = blockCache.get(d.block);
    if (block === undefined) {
      try {
        block = await stateCall(() => rpc.block(d.block));
      } catch (err) {
        block = null;
        failures.push({ pool: d.poolLabel, from: d.block, to: d.block, reason: `block ${d.block}: ${err.message}` });
      }
      blockCache.set(d.block, block);
    }
    const gas = gasFromReceipt(receipt, block);
    const debtAmount = decDebt === null ? null : toNumber(d.debtRaw, decDebt);
    const collateralAmount = decCollateral === null ? null : toNumber(d.collateralRaw, decCollateral);
    const debtPrice = await prices.priceOf(d.debtAsset);
    const collateralPrice = await prices.priceOf(d.collateralAsset);
    const debtUsd = debtAmount === null || debtPrice === null ? null : debtAmount * debtPrice;
    const collateralUsd = collateralAmount === null || collateralPrice === null ? null : collateralAmount * collateralPrice;
    const bonusUsd = debtUsd === null || collateralUsd === null ? null : collateralUsd - debtUsd;
    const gasCostUsd = gas.gasUsed !== null && gas.effectiveGasPriceWei !== null && Number.isFinite(ethUsd)
      ? (gas.gasUsed * Number(gas.effectiveGasPriceWei) * ethUsd) / 1e18
      : null;
    const hfBefore = await healthFactor(rpc, d.pool, d.user, d.block - 1, stateCall);
    const hfAfter = await healthFactor(rpc, d.pool, d.user, d.block, stateCall);
    events.push({
      chain: chain.key,
      pool: d.pool,
      pool_label: d.poolLabel,
      block: d.block,
      block_ts: block?.timestamp ? fromHex(block.timestamp) : null,
      tx: d.txHash,
      tx_index: gas.txIndex,
      log_index: d.logIndex,
      liquidator: d.liquidator,
      user: d.user,
      debt_asset: d.debtAsset,
      debt_symbol: symbolDebt,
      debt_decimals: decDebt,
      debt_amount: debtAmount,
      debt_usd: debtUsd,
      collateral_asset: d.collateralAsset,
      collateral_symbol: symbolCollateral,
      collateral_decimals: decCollateral,
      collateral_amount: collateralAmount,
      collateral_usd: collateralUsd,
      bonus_usd: bonusUsd,
      bonus_bps: Number.isFinite(bonusUsd) && debtUsd > 0 ? (bonusUsd / debtUsd) * 10000 : null,
      receive_atoken: d.receiveAToken,
      gas_used: gas.gasUsed,
      effective_gas_price_wei: gas.effectiveGasPriceWei === null ? null : String(gas.effectiveGasPriceWei),
      base_fee_wei: gas.baseFeeWei === null ? null : String(gas.baseFeeWei),
      tip_wei: gas.tipWei === null ? null : Number(gas.tipWei),
      gas_cost_usd: gasCostUsd,
      net_usd: bonusUsd === null || gasCostUsd === null ? null : bonusUsd - gasCostUsd,
      hf_before: hfBefore,
      hf_after: hfAfter,
      hf_after_block: hfAfter,
      crossed_in_own_block: hfBefore === null ? null : hfBefore >= 1,
      read_failures: [gas.failure].filter(Boolean),
    });
    log(`  ${d.block} ${shortAddress(d.liquidator)} ${symbolDebt} ${debtUsd === null ? 'unpriced' : money(debtUsd)}`);
  }

  // End of window: who is still under the line and untouched since.
  const hfAtEnd = new Map();
  const users = [...new Set(events.map((e) => `${e.pool}:${e.user}`))];
  for (const key of users.slice(0, opts.maxUsers ?? 200)) {
    const [pool, user] = key.split(':');
    hfAtEnd.set(key, await healthFactor(rpc, pool, user, toBlock, stateCall));
  }

  const pricedEvents = events.filter((e) => Number.isFinite(e.debt_usd));
  const rivals = summariseRivals(events);
  const skipped = summariseSkipped(events, hfAtEnd);
  const unpricedPairs = {};
  for (const e of events) {
    if (Number.isFinite(e.debt_usd)) continue;
    const key = `${e.debt_symbol}/${e.collateral_symbol}`;
    unpricedPairs[key] = (unpricedPairs[key] ?? 0) + 1;
  }
  const window = {
    from_block: fromBlock,
    to_block: toBlock,
    blocks: toBlock - fromBlock + 1,
    days: (toBlock - fromBlock + 1) / blocksPerDay,
    head,
    block_seconds: blockSeconds,
    pools: poolReport.map((p) => ({ label: p.label, address: p.address, events: p.events, read: p.read })),
    priced: pricedEvents.length,
    unpriced: events.length - pricedEvents.length,
    unpriced_pairs: unpricedPairs,
    gas_unread: events.filter((e) => !Number.isFinite(e.gas_used)).length,
    hf_unread: events.filter((e) => !Number.isFinite(e.hf_before)).length,
    eth_usd: ethUsd,
    price_source: chain.priceSource,
    log_source: logRpcUrl ?? ctx.config.chains[chainKey]?.rpc ?? 'unknown',
    state_source: ctx.config.chains[chainKey]?.rpc ?? 'unknown',
    log_chunk: poolReport.find((p) => p.read)?.chunk ?? chunk,
    log_gap_ms: pacer.gap,
    state_gap_ms: stateCall.state.gap,
  };
  const command = `node src/cli.js rivals --chain ${chain.key} --from ${fromBlock} --to ${toBlock} --days ${round(window.days, 2)}`;
  const hypotheses = buildHypotheses(events, rivals, { chain, days: window.days });

  const dataDir = opts.outDir ?? path.join(ctx.config.dataDir, 'rivals');
  fs.mkdirSync(dataDir, { recursive: true });
  const stem = `${chain.key}-${fromBlock}-${toBlock}`;
  const eventsFile = path.join(dataDir, `${stem}.jsonl`);
  const resultFile = path.join(dataDir, `${stem}.json`);
  const rel = (p) => path.relative(ctx.config.root, p) || p;
  fs.writeFileSync(eventsFile, events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : ''));

  const result = {
    generated_at: nowIso(ctx.now ?? Date.now()),
    chain: { key: chain.key, label: chain.label },
    command,
    window,
    events: events.length,
    distinct_liquidators: rivals.length,
    rivals,
    skipped,
    hypotheses,
    failures,
    prices: { eth_usd: ethUsd, source: chain.priceSource, errors: prices.errors },
    eventsFile,
    eventsFileDisplay: rel(eventsFile),
    resultFile,
    mdFile: null,
  };
  fs.writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`);

  const mdFile = opts.mdFile ?? path.join(ctx.config.root, 'RIVALS.md');
  fs.writeFileSync(mdFile, renderMarkdown(result));
  result.mdFile = mdFile;

  // The last reading, for `node src/cli.js rivals --last`.
  setJson(ctx.db, 'rivals:last', {
    at: result.generated_at,
    chain: chain.key,
    from_block: fromBlock,
    to_block: toBlock,
    events: events.length,
    distinct_liquidators: rivals.length,
    lowest_floor_usd: lowestFloor(rivals),
    top_hypothesis: hypotheses.find((h) => h.usdPerMonth > 0) ?? null,
    files: { events: eventsFile, result: resultFile, markdown: mdFile },
  });
  return result;
}

export function loadLastRivals(ctx) {
  return kvJson(ctx.db, 'rivals:last', null);
}
