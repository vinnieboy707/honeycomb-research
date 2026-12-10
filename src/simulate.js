// Simulate a composed plan against real Base data, at one block per cycle.
//
// The swap maths is the Uniswap V3 formula, so slippage is measured from the
// pool's live liquidity, not assumed:
//   token0 in : sqrtP' = L*sqrtP / (L + amountIn*sqrtP)
//   token1 in : sqrtP' = sqrtP + amountIn/L
//   token0 out: L*(1/sqrtP - 1/sqrtP')   token1 out: L*(sqrtP - sqrtP')
// Net = USDC out - USDC borrowed - flash loan fee - gas at that block's base fee.
// The pool fee is charged on the input of each leg by the formula's input amount.

import { selector } from './keccak.js';
import { nowIso } from './db.js';
import { median, percentile, round } from './stats.js';

const Q96 = 2 ** 96;
const SEL = {
  slot0: selector('slot0()'),
  liquidity: selector('liquidity()'),
  token0: selector('token0()'),
};

function word(hex, index = 0) {
  const clean = String(hex || '').replace(/^0x/, '');
  return clean.slice(index * 64, index * 64 + 64) || null;
}

function hexToBig(h) {
  if (h === null || h === undefined || h === '') return null;
  const s = String(h).startsWith('0x') ? String(h).slice(2) : String(h);
  if (s === '') return null;
  try {
    return BigInt(`0x${s}`);
  } catch {
    return null;
  }
}

function addrFromWord(hex) {
  const w = word(hex, 0);
  return w ? `0x${w.slice(24)}`.toLowerCase() : null;
}

// Accepts a pool state with sqrtP96 (from chain) or sqrtP (already divided).
export function sqrtToPrice(pool) {
  const s = pool.sqrtP96 !== undefined ? Number(pool.sqrtP96) / Q96 : Number(pool.sqrtP);
  return s * s; // token1 raw per token0 raw
}

// USDC per WETH from a pool state (raw price corrected for decimals).
export function midUsdcPerWeth(p, wethIsToken0) {
  const raw = sqrtToPrice(p);
  const d0 = wethIsToken0 ? 18 : 6;
  const d1 = wethIsToken0 ? 6 : 18;
  const price0in1 = raw * 10 ** (d0 - d1); // human token1 per token0
  return wethIsToken0 ? price0in1 : 1 / price0in1;
}

// Swap an exact input through one pool, with the Uniswap V3 formulas:
//   token0 in: sqrtP' = L*sqrtP / (L + in*sqrtP),  token1 out = L*(sqrtP - sqrtP')
//   token1 in: sqrtP' = sqrtP + in/L,              token0 out = L*(1/sqrtP - 1/sqrtP')
// The pool fee is charged on the input. Impact is measured against the mid.
export function swap(p, { amountIn, tokenIn, wethIsToken0 }) {
  const fee = Number(p.feePpm) / 1_000_000;
  const a = p.sqrtP;
  const L = p.L;
  const token0In = (tokenIn === 'weth' && wethIsToken0) || (tokenIn === 'usdc' && !wethIsToken0);
  const inDecimals = tokenIn === 'usdc' ? 6 : 18;
  const outToken = tokenIn === 'usdc' ? 'weth' : 'usdc';
  const outDecimals = outToken === 'usdc' ? 6 : 18;
  const inRaw = amountIn * 10 ** inDecimals * (1 - fee);
  let outRaw;
  if (token0In) {
    const sqrtP2 = (L * a) / (L + inRaw * a);
    outRaw = L * (a - sqrtP2);
  } else {
    const sqrtP2 = a + inRaw / L;
    outRaw = L * (1 / a - 1 / sqrtP2);
  }
  const amountOut = outRaw / 10 ** outDecimals;
  const mid = midUsdcPerWeth(p, wethIsToken0);
  const ideal = outToken === 'usdc'
    ? (amountIn * (1 - fee)) * mid
    : (amountIn * (1 - fee)) / mid;
  const impactBps = ideal > 0 ? ((ideal - amountOut) / ideal) * 10000 : null;
  return { amountOut, impactBps };
}

export async function readPool(ctx, address, feePpm, block) {
  const rpc = ctx.rpcFor('base');
  const [slot0, liq, t0] = await Promise.all([
    rpc.callContractAt(address, SEL.slot0, block),
    rpc.callContractAt(address, SEL.liquidity, block),
    rpc.callContractAt(address, SEL.token0, block),
  ]);
  const sqrtP96 = hexToBig(word(slot0, 0));
  const L = Number(hexToBig(liq));
  const token0 = addrFromWord(t0);
  if (!sqrtP96 || !Number.isFinite(L) || L <= 0 || !token0) return null;
  return {
    address: address.toLowerCase(),
    feePpm,
    sqrtP96,
    sqrtP: Number(sqrtP96) / Q96,
    L,
    token0,
    wethIsToken0: token0 === '0x4200000000000000000000000000000000000006',
    block,
  };
}

// One sample for one plan, from pool states already read this cycle.
export function simulateOne({ plan, pools, notionalUsd, gasUsd, block }) {
  const cfg = plan.config ?? {};
  const entryAddr = cfg.pool_entry?.value?.toLowerCase();
  const exitAddr = cfg.pool_exit?.value?.toLowerCase();
  const entry = pools.get(entryAddr);
  const exit = pools.get(exitAddr);
  if (!entry || !exit) return null;
  const flashBps = Number(cfg.provider_fee_bps?.value ?? 0);

  const midEntry = midUsdcPerWeth(entry, entry.wethIsToken0);
  const midExit = midUsdcPerWeth(exit, exit.wethIsToken0);
  const grossBps = (Math.max(midEntry, midExit) / Math.min(midEntry, midExit) - 1) * 10000;

  const buy = swap(entry, { amountIn: notionalUsd, tokenIn: 'usdc', wethIsToken0: entry.wethIsToken0 });
  if (!Number.isFinite(buy.amountOut) || buy.amountOut <= 0) return null;
  const sell = swap(exit, { amountIn: buy.amountOut, tokenIn: 'weth', wethIsToken0: exit.wethIsToken0 });
  if (!Number.isFinite(sell.amountOut) || sell.amountOut <= 0) return null;

  const flashFeeUsd = (notionalUsd * flashBps) / 10000;
  const usdcOut = sell.amountOut;
  const netUsd = usdcOut - notionalUsd - flashFeeUsd - gasUsd;
  const netBps = (netUsd / notionalUsd) * 10000;
  return {
    block,
    gross_bps: round(grossBps, 4),
    net_bps: round(netBps, 4),
    net_usd: round(netUsd, 6),
    gas_usd: round(gasUsd, 6),
    flash_fee_usd: round(flashFeeUsd, 6),
    slippage_bps: round((buy.impactBps ?? 0) + (sell.impactBps ?? 0), 4),
    meta: {
      notional_usd: notionalUsd,
      mid_entry_usd: round(midEntry, 4),
      mid_exit_usd: round(midExit, 4),
      flash_fee_bps: flashBps,
      entry_fee_bps: entry.feePpm / 100,
      exit_fee_bps: exit.feePpm / 100,
      usdc_out: round(usdcOut, 6),
      weth_out: round(buy.amountOut, 8),
      entry_pool: entry.address,
      exit_pool: exit.address,
      liquidity_entry: entry.L,
      liquidity_exit: exit.L,
    },
  };
}

// Take one sample per simulating plan at the current head block. Pool states
// are read once, so eight plans cost two pools of reads, not sixteen.
export async function simulatePlans(ctx) {
  const plans = ctx.db.prepare("SELECT * FROM plans WHERE status IN ('simulating','surviving')").all();
  const out = { samples: 0, plans: [] };
  if (plans.length === 0) return out;
  const block = ctx.head;
  const notional = Number(ctx.config.caps.tradeUsd);
  const ethUsd = await ctx.prices.ethUsd();
  const baseFeeGwei = ctx.baseFeeGwei;
  if (!ethUsd || !Number.isFinite(baseFeeGwei)) return out;
  const gasUsd = (Number(ctx.config.caps.gasUnitsPerRoundTrip) * baseFeeGwei * 1e-9) * ethUsd;

  const wanted = new Map();
  for (const p of plans) {
    const cfg = JSON.parse(p.config_json);
    for (const key of ['pool_entry', 'pool_exit']) {
      const f = cfg[key];
      if (!f?.value) continue;
      const feePpm = key === 'pool_entry' ? Number(cfg.pool_entry_fee_bps?.value) * 100 : Number(cfg.pool_exit_fee_bps?.value) * 100;
      wanted.set(String(f.value).toLowerCase(), feePpm);
    }
  }

  const pools = new Map();
  for (const [address, feePpm] of wanted) {
    try {
      const state = await readPool(ctx, address, feePpm, block);
      if (state) pools.set(address, state);
    } catch (err) {
      ctx.log('warn', `pool ${address}: ${err.message}`);
    }
  }

  for (const p of plans) {
    const cfg = JSON.parse(p.config_json);
    const sample = simulateOne({ plan: { ...p, config: cfg }, pools, notionalUsd: notional, gasUsd, block });
    if (!sample) continue;
    const res = ctx.db.prepare(`INSERT OR IGNORE INTO plan_samples (plan_id, block, at, gross_bps, net_bps, net_usd, gas_usd, flash_fee_usd, slippage_bps, meta_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      p.id, sample.block, nowIso(ctx.now), sample.gross_bps, sample.net_bps, sample.net_usd,
      sample.gas_usd, sample.flash_fee_usd, sample.slippage_bps, JSON.stringify(sample.meta),
    );
    if (Number(res.changes) > 0) {
      out.samples += 1;
      out.plans.push({ id: p.id, netUsd: sample.net_usd, netBps: sample.net_bps, grossBps: sample.gross_bps, gasUsd: sample.gas_usd });
    }
  }
  return out;
}

export function planStats(db, planId) {
  const rows = db.prepare('SELECT * FROM plan_samples WHERE plan_id = ? ORDER BY block').all(planId);
  if (rows.length === 0) return null;
  const nets = rows.map((r) => r.net_usd);
  return {
    n: rows.length,
    p10: percentile(nets, 10),
    median: median(nets),
    p90: percentile(nets, 90),
    wins: nets.filter((n) => n > 0).length,
    window: `blocks ${rows[0].block}-${rows.at(-1).block}`,
    source: 'Base eth_call slot0+liquidity at each sampled block',
    bound: `p10 ${round(percentile(nets, 10), 4)} .. p90 ${round(percentile(nets, 90), 4)} usd`,
  };
}
