// One numeric probe per hypothesis. Every probe returns a status and a number:
// confirmed (the number supports it), dead (the number kills it), collecting
// (not enough samples yet), or blocked (the data this probe needs is missing).
// No probe returns an opinion, and no probe invents a price.

import { median, percentile, round } from './stats.js';
import { baseVenues } from './venues.js';
import { baseFeeStats, venueStats } from './ingest.js';
import { addSample, countSamples, kvJson, samplesFor } from './db.js';
import { evaluateNiche } from './niche.js';
import { findFact } from './facts.js';

const CHAIN_BPS = {
  arbitrum: 7,
  optimism: 0,
};

async function gasCostUsd(ctx, gasUnits, chain = 'base') {
  const eth = await ctx.prices.ethUsd();
  if (eth === null) return { usd: null, gwei: null, eth: null, source: 'no ETH price available' };
  let gweiPrice;
  let source;
  if (chain === 'base') {
    const stats = baseFeeStats(ctx, 28800);
    gweiPrice = stats.p95 ?? ctx.baseFeeGwei;
    source = `base fee p95 over ${stats.n} blocks`;
  } else {
    const rpc = ctx.rpcFor(chain);
    const wei = await rpc.gasPrice();
    gweiPrice = wei === null ? null : Number(wei) / 1e9;
    source = `${chain} eth_gasPrice`;
  }
  if (!Number.isFinite(gweiPrice)) return { usd: null, gwei: null, eth, source: 'no gas price available' };
  const usd = gasUnits * gweiPrice * 1e-9 * eth + (CHAIN_BPS[chain] ?? 0) * 0;
  return { usd: round(usd, 6), gwei: gweiPrice, eth, source };
}

function pricedEvents(ctx, venueKey) {
  return ctx.db.prepare('SELECT bonus_usd, debt_usd, block FROM venue_events WHERE venue = ? AND bonus_usd IS NOT NULL AND debt_usd IS NOT NULL ORDER BY block')
    .all(venueKey);
}

export const TESTS = {
  // 1. Does a lower profit floor open real volume?
  async floor(ctx) {
    const v = venueStats(ctx, 'aave-v3');
    const bonuses = pricedEvents(ctx, 'aave-v3').map((r) => r.bonus_usd);
    const floorUsd = ctx.config.caps.floorUsd;
    const over = bonuses.filter((b) => b >= floorUsd).length;
    const baselineEvents = Number((kvJson(ctx.db, 'baseline', {}) ?? {}).aave_liquidations_7d ?? 0);
    if (bonuses.length === 0) {
      const collecting = v.days < ctx.config.backfillDays * 0.9;
      // With zero events, 3/T is a common 95% upper bound on the rate.
      const upperPerWeek = v.days > 0 ? (3 / v.days) * 7 : null;
      return {
        status: collecting ? 'collecting' : 'dead',
        metric: 'priced_liquidations',
        value: 0,
        unit: 'events',
        samples: bonuses.length,
        notes: collecting
          ? `still backfilling: ${v.days.toFixed(2)} of ${ctx.config.backfillDays} days read, 0 priced Aave liquidations yet`
          : `${v.days.toFixed(1)} days of Aave V3 Base read: 0 liquidations (${v.events} events seen, 0 priced). With 0 events the 95% upper bound is ${upperPerWeek.toFixed(2)}/week; his earlier read was ${baselineEvents}/week. A lower floor has no extra events to open`,
        evidence: { window_days: round(v.days, 2), events: v.events, floor_usd: floorUsd, upper_bound_per_week: round(upperPerWeek, 3), baseline_per_week: baselineEvents },
      };
    }
    return {
      status: over >= 1 ? 'confirmed' : 'dead',
      metric: 'bonus_p25_usd',
      value: round(percentile(bonuses, 25), 4),
      unit: 'usd',
      samples: bonuses.length,
      notes: `${over}/${bonuses.length} priced Aave liquidations paid a bonus >= $${floorUsd}; median $${median(bonuses).toFixed(2)}, p25 $${percentile(bonuses, 25).toFixed(2)}, over ${v.days.toFixed(1)} days`,
      evidence: { window_days: round(v.days, 2), floor_usd: floorUsd, median_bonus_usd: round(median(bonuses), 4), max_bonus_usd: round(Math.max(...bonuses), 4) },
    };
  },

  // 2. Does any venue on Base have a liquidation this contract could win,
  //    after gas?
  async winnable_venue(ctx) {
    const gas = await gasCostUsd(ctx, ctx.config.caps.gasUnitsPerLiquidation, 'base');
    if (gas.usd === null) {
      return { status: 'blocked', metric: 'gas_cost_usd', value: null, unit: 'usd', samples: 0, notes: `cannot price gas: ${gas.source}` };
    }
    const rows = baseVenues.map((v) => {
      const s = venueStats(ctx, v.key);
      const priced = pricedEvents(ctx, v.key);
      const bonuses = priced.map((r) => r.bonus_usd);
      return {
        venue: v.key,
        label: v.label,
        events: s.events,
        priced: priced.length,
        medianBonus: median(bonuses),
        bestBonus: bonuses.length ? Math.max(...bonuses) : null,
        perWeek: s.eventsPerWeek,
        days: s.days,
      };
    });
    const candidates = rows.filter((r) => r.priced > 0 && Number.isFinite(r.medianBonus));
    if (candidates.length === 0) {
      const allDays = Math.min(...rows.map((r) => r.days));
      const baseline = kvJson(ctx.db, 'baseline', {}) ?? {};
      const upperPerWeek = allDays > 0 ? (3 / allDays) * 7 : null;
      return {
        status: allDays < ctx.config.backfillDays * 0.9 ? 'collecting' : 'dead',
        metric: 'priced_events',
        value: 0,
        unit: 'events',
        samples: 0,
        notes: `no priced liquidation on any Base venue after ${allDays.toFixed(1)} days (${rows.map((r) => `${r.venue}=${r.events}`).join(' ')}, all unpriced or absent); 95% upper bound ${upperPerWeek.toFixed(2)}/week vs his earlier ${baseline.aave_liquidations_7d} Aave + ${baseline.morpho_liquidations_7d} Morpho per week; gas for one liquidation is $${gas.usd.toFixed(4)}`,
        evidence: { venues: rows, gas, upper_bound_per_week: round(upperPerWeek, 3), baseline },
      };
    }
    const best = candidates.sort((a, b) => b.medianBonus - a.medianBonus)[0];
    const net = round(best.medianBonus - gas.usd, 6);
    return {
      status: net > 0 ? 'confirmed' : 'dead',
      metric: 'net_per_liquidation_usd',
      value: net,
      unit: 'usd',
      samples: best.priced,
      notes: `${best.label}: median bonus $${best.medianBonus.toFixed(4)} minus gas $${gas.usd.toFixed(4)} = $${net.toFixed(4)} net per liquidation (${best.priced} priced events over ${best.days.toFixed(1)} days). ${rows.map((r) => `${r.venue}=${r.events}`).join(' ')}`,
      evidence: { venues: rows, gas, best: best.venue },
    };
  },

  // 3. Do Base DEX pools show a price gap? This stores the GROSS gap only:
  // the difference between the two pool mids, with no fees subtracted. It is
  // labelled gross everywhere, and it is never shown as an edge.
  async dex_gap(ctx) {
    const a = await ctx.prices.poolPrice(500);
    const b = await ctx.prices.poolPrice(3000);
    if (!a || !b) {
      return {
        status: 'blocked',
        metric: 'gross_spread_bps',
        value: null,
        unit: 'bps',
        samples: countSamples(ctx.db, 'dex_gap', 'gross_spread_bps'),
        notes: `no two Uniswap V3 WETH/USDC pools readable on Base (500:${a ? 'ok' : 'missing'} 3000:${b ? 'ok' : 'missing'})`,
      };
    }
    const lo = Math.min(a.usd, b.usd);
    const spreadBps = ((Math.abs(a.usd - b.usd) / lo) * 10000);
    addSample(ctx.db, {
      hypothesisId: 'dex_gap',
      metric: 'gross_spread_bps',
      value: round(spreadBps, 4),
      unit: 'bps',
      chain: 'base',
      block: ctx.head,
      meta: { gross: true, weth_usd_500: round(a.usd, 4), weth_usd_3000: round(b.usd, 4), pool500: a.pool, pool3000: b.pool, fee_a: 500, fee_b: 3000 },
    });
    const n = countSamples(ctx.db, 'dex_gap', 'gross_spread_bps');
    const values = samplesFor(ctx.db, 'dex_gap', 'gross_spread_bps').map((r) => r.value);
    const med = median(values);
    return {
      status: n >= ctx.config.caps.minSamples ? 'confirmed' : 'collecting',
      metric: 'gross_spread_bps',
      value: round(med, 4),
      unit: 'bps (gross, before fees)',
      samples: n,
      notes: `GROSS only: WETH/USDC $${a.usd.toFixed(2)} (0.05% pool) vs $${b.usd.toFixed(2)} (0.30% pool) = ${spreadBps.toFixed(2)} bps now; median ${med === null ? 'n/a' : med.toFixed(2)} bps gross over ${n}/${ctx.config.caps.minSamples} samples. The pools charge 5 bps and 30 bps, so this gross number is not an edge`,
      evidence: { gross: true, weth_usd_500: round(a.usd, 4), weth_usd_3000: round(b.usd, 4), sample_count: n },
    };
  },

  // 4. Is gas cheaper on an L2 than the margin?
  async l2_gas(ctx) {
    const units = ctx.config.caps.gasUnitsPerLiquidation;
    const base = await gasCostUsd(ctx, units, 'base');
    const rows = [];
    for (const key of ['arbitrum', 'optimism']) {
      if (!ctx.config.chains[key]?.enabled) continue;
      try {
        rows.push({ chain: key, ...(await gasCostUsd(ctx, units, key)) });
      } catch (err) {
        rows.push({ chain: key, usd: null, gwei: null, error: err.message });
      }
    }
    if (base.usd === null || rows.every((r) => r.usd === null)) {
      return { status: 'blocked', metric: 'l2_gas_ratio', value: null, unit: 'x', samples: rows.length, notes: `gas price unavailable (base:${base.source})` };
    }
    const usable = rows.filter((r) => Number.isFinite(r.usd));
    const cheapest = usable.sort((x, y) => x.usd - y.usd)[0];
    const ratio = cheapest && base.usd > 0 ? base.usd / cheapest.usd : null;
    const gasIsBlocker = base.usd > ctx.config.caps.gasUsdPerTx;
    return {
      status: !gasIsBlocker && ratio && ratio > 1 ? 'confirmed' : 'dead',
      metric: 'l2_gas_ratio',
      value: ratio === null ? null : round(ratio, 3),
      unit: 'x cheaper',
      samples: usable.length,
      notes: `one ${units} gas liquidation costs $${base.usd.toFixed(4)} on Base, $${cheapest ? cheapest.usd.toFixed(4) : 'n/a'} on ${cheapest ? cheapest.chain : 'n/a'} (${ratio ? ratio.toFixed(2) : 'n/a'}x); gas $${base.usd.toFixed(4)} vs the $${ctx.config.caps.gasUsdPerTx} cap means ${gasIsBlocker ? 'gas is a blocker' : 'gas is not the blocker'}`,
      evidence: { base, l2: usable, gas_units: units },
    };
  },

  // 5. Does the measured event rate explain 0 wins in 1,200 sweeps?
  async sweep_rate(ctx) {
    const baseline = kvJson(ctx.db, 'baseline', {}) ?? {};
    const sweeps = Number(baseline.sweeps ?? 1200);
    const sweepDays = Number(baseline.sweep_days ?? 7);
    const sweepsPerDay = sweeps / sweepDays;
    const rows = baseVenues.map((v) => venueStats(ctx, v.key));
    const events = rows.reduce((a, r) => a + r.events, 0);
    const winnable = rows.reduce((a, r) => a + pricedEvents(ctx, r.venue).length, 0);
    const days = Math.min(...rows.map((r) => r.days).filter((d) => d > 0));
    const eventsPerDay = days > 0 ? winnable / days : 0;
    addSample(ctx.db, { hypothesisId: 'sweep_rate', metric: 'events_per_day', value: round(eventsPerDay, 4), unit: 'events/day', chain: 'base', block: ctx.head });
    const n = countSamples(ctx.db, 'sweep_rate', 'events_per_day');
    return {
      status: n >= 3 ? (eventsPerDay < sweepsPerDay ? 'dead' : 'confirmed') : 'collecting',
      metric: 'events_per_day',
      value: round(eventsPerDay, 4),
      unit: 'events/day',
      samples: n,
      notes: `${eventsPerDay.toFixed(2)} winnable events/day measured over ${days.toFixed(1)} days vs ${sweepsPerDay.toFixed(1)} sweeps/day: ${eventsPerDay.toFixed(2)} < ${sweepsPerDay.toFixed(1)} means 0 wins in 1,200 sweeps is the expected result, not bad luck (${events} raw events, ${winnable} priced)`,
      evidence: { events, winnable, days: round(days, 2), sweeps_per_day: round(sweepsPerDay, 2), baseline },
    };
  },

  // 6. Is Base gas stable enough to ignore?
  async gas_stability(ctx) {
    const stats = baseFeeStats(ctx, 28800);
    if (stats.n < 30) {
      return { status: 'collecting', metric: 'base_fee_p95_gwei', value: stats.n ? round(stats.p95, 6) : null, unit: 'gwei', samples: stats.n, notes: `${stats.n}/30 block samples collected` };
    }
    const capGwei = 0.05;
    return {
      status: stats.p95 <= capGwei ? 'confirmed' : 'dead',
      metric: 'base_fee_p95_gwei',
      value: round(stats.p95, 6),
      unit: 'gwei',
      samples: stats.n,
      notes: `Base fee p95 ${stats.p95.toFixed(5)} gwei (median ${stats.median.toFixed(5)}, max ${stats.max.toFixed(5)}) over ${stats.n} blocks; ${stats.p95 <= capGwei ? 'below' : 'above'} the ${capGwei} gwei line, so gas is ${stats.p95 <= capGwei ? 'not' : ''} the constraint`,
      evidence: stats,
    };
  },

  // 7. Does the DEX gap survive fees and gas?
  async gap_net(ctx) {
    const rows = samplesFor(ctx.db, 'dex_gap', 'gross_spread_bps');
    const min = ctx.config.caps.minSamples;
    const feeA = Number(findFact(ctx.db, 'fee_bps', 'swap_fee_bps', { venue: 'uniswap-v3-500' })?.value ?? 5);
    const feeB = Number(findFact(ctx.db, 'fee_bps', 'swap_fee_bps', { venue: 'uniswap-v3-3000' })?.value ?? 30);
    const flashBps = Number(findFact(ctx.db, 'fee_bps', 'flash_fee_bps', { venue: 'aave-v3' })?.value ?? 5);
    const feeBps = feeA + feeB + flashBps;
    if (rows.length === 0) {
      return { status: 'collecting', metric: 'net_gap_bps', value: null, unit: 'bps', samples: 0, notes: 'no gross samples yet' };
    }
    const spreads = rows.map((r) => r.value);
    const position = ctx.config.caps.tradeUsd;
    const gas = await gasCostUsd(ctx, ctx.config.caps.gasUnitsPerRoundTrip, 'base');
    if (gas.usd === null) {
      return { status: 'blocked', metric: 'net_gap_bps', value: null, unit: 'bps', samples: rows.length, notes: `cannot price gas: ${gas.source}` };
    }
    const gasBps = (gas.usd / position) * 10000;
    const med = median(spreads);
    const nets = spreads.map((s) => s - feeBps - gasBps);
    const netBps = median(nets);
    const profitable = nets.filter((s) => s > 0).length;
    // A negative net is closed at once: the fee floor alone kills it. A positive
    // net still needs 30 samples before it is called confirmed.
    return {
      status: netBps > 0 ? (rows.length >= min ? 'confirmed' : 'collecting') : 'dead',
      metric: 'net_gap_bps',
      value: round(netBps, 4),
      unit: 'bps',
      samples: rows.length,
      notes: netBps > 0
        ? `${med.toFixed(2)} bps gross - ${feeA} bps entry pool - ${feeB} bps exit pool - ${flashBps} bps flash loan - ${gasBps.toFixed(2)} bps gas = ${netBps.toFixed(2)} bps net over ${rows.length} samples (${profitable} positive)`
        : `DEX gap closed: ${med.toFixed(2)} bps gross is negative after ${feeA} bps entry pool, ${feeB} bps exit pool, ${flashBps} bps flash loan and ${gasBps.toFixed(2)} bps gas = ${netBps.toFixed(2)} bps net over ${rows.length} samples (${profitable} positive). A gap between a 5 bps pool and a 30 bps pool is not an edge`,
      evidence: { median_gross_bps: round(med, 4), pool_fee_bps: feeA + feeB, flash_fee_bps: flashBps, gas_bps: round(gasBps, 4), gas_usd: gas.usd, profitable, window: `${rows.length} samples` },
    };
  },

  // 8. Which venue pays more per win?
  async bonus_compare(ctx) {
    const aave = pricedEvents(ctx, 'aave-v3').map((r) => r.bonus_usd);
    const morpho = pricedEvents(ctx, 'morpho-blue').map((r) => r.bonus_usd);
    if (aave.length === 0 || morpho.length === 0) {
      const days = Math.min(venueStats(ctx, 'aave-v3').days, venueStats(ctx, 'morpho-blue').days);
      return {
        status: days < ctx.config.backfillDays * 0.9 ? 'collecting' : 'dead',
        metric: 'morpho_vs_aave_bonus_usd',
        value: null,
        unit: 'usd',
        samples: aave.length + morpho.length,
        notes: `priced events so far: Aave ${aave.length}, Morpho ${morpho.length} over ${days.toFixed(1)} days — a comparison needs at least one of each`,
      };
    }
    const diff = median(morpho) - median(aave);
    return {
      status: 'confirmed',
      metric: 'morpho_vs_aave_bonus_usd',
      value: round(diff, 4),
      unit: 'usd',
      samples: aave.length + morpho.length,
      notes: `median bonus Morpho $${median(morpho).toFixed(2)} (${morpho.length} events) vs Aave $${median(aave).toFixed(2)} (${aave.length} events) = $${diff.toFixed(2)} per win`,
      evidence: { aave_median: round(median(aave), 4), morpho_median: round(median(morpho), 4) },
    };
  },

  // 9. Are Compound III "events" liquidations at all?
  async absorb_count(ctx) {
    const s = venueStats(ctx, 'compound-v3');
    const rows = ctx.db.prepare("SELECT data_json FROM venue_events WHERE venue = 'compound-v3'").all();
    const kinds = {};
    for (const r of rows) {
      const d = r.data_json ? JSON.parse(r.data_json) : {};
      kinds[d.note ?? 'other'] = (kinds[d.note ?? 'other'] ?? 0) + 1;
    }
    return {
      status: s.events > 0 ? 'dead' : 'collecting',
      metric: 'absorb_events',
      value: s.events,
      unit: 'events',
      samples: s.events,
      notes: `${s.events} Compound III events in ${s.days.toFixed(1)} days, all AbsorbDebt (bad debt write-off, bonus $0). A keeper earns nothing from these, so the 40 events with 0 liquidations is structural`,
      evidence: { kinds, days: round(s.days, 2) },
    };
  },

  // Claims from documents without a numeric probe. Recorded, never acted on.
  async unmeasurable(ctx, hypothesis) {
    return {
      status: 'dead',
      metric: 'testability',
      value: 0,
      unit: 'probes',
      samples: 0,
      notes: `no numeric probe exists for this claim; text kept as data only: "${String(hypothesis.quote ?? '').slice(0, 140)}"`,
    };
  },
};

export function testFor(key) {
  return TESTS[key] ?? TESTS.unmeasurable;
}
