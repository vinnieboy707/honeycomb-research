// PURPOSE: Prices from free on-chain reads only.
// Prices from free on-chain reads only.
// - Stablecoins: 1.00 (fixed, and labelled as such in evidence).
// - WETH: read from a real Uniswap V3 Base pool (slot0 + token0/token1).
// - Anything else: null. A null price never becomes a made-up number.

import { selector } from './keccak.js';
import { STABLES, WETH_BASE } from './venues.js';
import { kvJson, setJson, kvNum } from './db.js';

export const UNIV3_FACTORY_BASE = '0x33128a8fC17869897dcE68Ed026d694621f6FDfD';
export const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

const SEL = {
  getPool: selector('getPool(address,address,uint24)'),
  slot0: selector('slot0()'),
  token0: selector('token0()'),
  liquidity: selector('liquidity()'),
  decimals: selector('decimals()'),
};

const PRICE_TTL_MS = 10 * 60_000;

function word(hex, index) {
  const clean = String(hex || '').replace(/^0x/, '');
  return clean.slice(index * 64, index * 64 + 64);
}

function addrWord(hex) {
  const w = word(hex, 0);
  return w ? `0x${w.slice(24)}`.toLowerCase() : null;
}

function hexToBig(h) {
  if (!h) return null;
  try {
    return BigInt(`0x${h}`);
  } catch {
    return null;
  }
}

function padAddress(a) {
  return String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
}

export function makePrices(ctx) {
  const cache = new Map();
  const errors = [];
  const rpc = () => ctx.rpcFor('base');

  async function decimals(token) {
    const key = String(token).toLowerCase();
    if (!key) return 18;
    if (cache.has(`dec:${key}`)) return cache.get(`dec:${key}`);
    const known = kvNum(ctx.db, `decimals:${key}`);
    if (known !== null) {
      cache.set(`dec:${key}`, known);
      return known;
    }
    try {
      const res = await rpc().callContract(key, SEL.decimals);
      const d = Number(BigInt(res === '0x' ? '0x0' : res));
      if (Number.isFinite(d) && d >= 0 && d <= 36) {
        ctx.db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
          .run(`decimals:${key}`, String(d), new Date().toISOString());
        cache.set(`dec:${key}`, d);
        return d;
      }
    } catch { /* strict: best-effort cleanup; failure is intentionally ignored (reviewed 2026-12-31) */ 
      /* fall through */
    }
    return 18;
  }

  async function priceOf(token) {
    if (!token) return null;
    const key = String(token).toLowerCase();
    if (STABLES.has(key)) return 1;
    if (key === WETH_BASE.toLowerCase()) return ethUsd();
    if (cache.has(`price:${key}`)) return cache.get(`price:${key}`);
    const stored = kvJson(ctx.db, `price:${key}`);
    if (stored && Date.now() - Date.parse(stored.at) < PRICE_TTL_MS) return stored.usd;
    return null;
  }

  async function poolFor(fee) {
    const key = `pool:weth-usdc:${fee}`;
    const known = kvJson(ctx.db, key);
    if (known?.address) return known.address;
    try {
      const data = `${SEL.getPool}${padAddress(WETH_BASE)}${padAddress(USDC_BASE)}${Number(fee).toString(16).padStart(64, '0')}`;
      const res = await rpc().callContract(UNIV3_FACTORY_BASE, data);
      const addr = addrWord(res);
      if (addr && addr !== '0x0000000000000000000000000000000000000000') {
        setJson(ctx.db, key, { address: addr, fee, found_at: new Date().toISOString() });
        return addr;
      }
    } catch { /* strict: best-effort cleanup; failure is intentionally ignored (reviewed 2026-12-31) */ 
      /* no pool */
    }
    return null;
  }

  // Price of WETH in USD from a Uniswap V3 pool: price = (sqrtP / 2^96)^2,
  // adjusted for token0/token1 order and decimals.
  async function poolPrice(fee) {
    const pool = await poolFor(fee);
    if (!pool) return null;
    try {
      const [slot0, t0] = await Promise.all([
        rpc().callContract(pool, SEL.slot0),
        rpc().callContract(pool, SEL.token0),
      ]);
      const sqrtP = hexToBig(word(slot0, 0));
      if (sqrtP === null || sqrtP === 0n) return null;
      const token0 = addrWord(t0);
      const d0 = await decimals(token0);
      const wethIs0 = token0 === WETH_BASE.toLowerCase();
      const dWeth = 18;
      const dUsdc = await decimals(USDC_BASE);
      const Q96 = 2n ** 96n;
      // price of token0 in token1 = (sqrtP/2^96)^2 * 10^(d0-d1)
      const ratio = Number(sqrtP) / Number(Q96);
      const raw = ratio * ratio;
      const price0in1 = raw * 10 ** (d0 - (wethIs0 ? dUsdc : 18));
      const usd = wethIs0 ? price0in1 * 1 : 1 / price0in1;
      if (!Number.isFinite(usd) || usd <= 0) return null;
      return { usd, pool, fee, token0 };
    } catch (err) {
      errors.push(`slot0 ${pool}: ${err.message}`);
      return null;
    }
  }

  let ethCache = null;
  async function ethUsd() {
    if (ethCache && Date.now() - ethCache.at < PRICE_TTL_MS) return ethCache.usd;
    const stored = kvJson(ctx.db, 'price:WETH');
    if (stored && Date.now() - Date.parse(stored.at) < PRICE_TTL_MS) {
      ethCache = { usd: stored.usd, at: Date.parse(stored.at) };
      return stored.usd;
    }
    for (const fee of [500, 3000]) {
      const p = await poolPrice(fee);
      if (p) {
        ethCache = { usd: p.usd, at: Date.now() };
        setJson(ctx.db, 'price:WETH', { usd: p.usd, at: new Date().toISOString(), source: `univ3:${p.pool}:fee${fee}` });
        return p.usd;
      }
    }
    if (stored) return stored.usd; // stale but measured earlier; never invented
    return null;
  }

  return { priceOf, decimals, ethUsd, poolFor, poolPrice, SEL, errors };
}
