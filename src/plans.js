// Compose plans from the fact registry, one pipeline:
// provider -> entry venue -> route -> exit venue -> repay.
//
// Every value in a plan config points at the registry row that states it.
// If a value is not in the registry, the plan is blocked on that fact, names
// it, and never reaches simulation.

import fs from 'node:fs';
import path from 'node:path';
import { allFacts } from './facts.js';
import { nowIso } from './db.js';
import { median, percentile, round } from './stats.js';

export const PROVIDERS = [
  { key: 'aave-flash', label: 'Aave V3 flash loan', venue: 'aave-v3', addressName: 'pool', fn: 'flashLoan', doc: 'docs/reference/aave-v3-base.md' },
  { key: 'morpho-flash', label: 'Morpho Blue flash loan', venue: 'morpho-blue', addressName: 'contract', fn: 'flashLoan', doc: 'docs/reference/morpho-blue-base.md' },
  { key: 'balancer-flash', label: 'Balancer V2 flash loan', venue: 'balancer-v2', addressName: 'vault', fn: 'flashLoan', doc: 'docs/reference/balancer-v2-base.md' },
  { key: 'compound-flash', label: 'Compound III flash loan', venue: 'compound-v3', addressName: 'comet', fn: 'flashLoan', doc: 'docs/reference/compound-v3-base.md' },
];

export const POOLS = [
  { key: 'uniswap-v3-500', label: 'Uniswap V3 WETH/USDC 0.05%', venue: 'uniswap-v3-500', addressName: 'pool', doc: 'docs/reference/uniswap-v3-weth-usdc-500.md' },
  { key: 'uniswap-v3-3000', label: 'Uniswap V3 WETH/USDC 0.30%', venue: 'uniswap-v3-3000', addressName: 'pool', doc: 'docs/reference/uniswap-v3-weth-usdc-3000.md' },
];

// Facts that would unblock the liquidations we cannot yet size.
export const LIQUIDATION_NEEDS = [
  { key: 'morpho-liquidate', title: 'Morpho Blue liquidation on one Base market', venue: 'morpho-blue', doc: 'docs/reference/morpho-blue-base.md', needs: [['function', 'liquidate'], ['oracle', 'oracle'], ['borrow_limit', 'borrow_limit_usd']] },
  { key: 'aave-liquidate', title: 'Aave V3 liquidation on Base', venue: 'aave-v3', doc: 'docs/reference/aave-v3-base.md', needs: [['function', 'liquidationCall'], ['fee_bps', 'liquidation_bonus_bps'], ['borrow_limit', 'borrow_limit_usd']] },
];

function pick(facts, kind, name, venue) {
  return facts.find((f) => f.kind === kind && f.name === name && f.venue === venue) ?? null;
}

// Tokens are the same on every pool, so the registry may hold them under any
// document. Fee and address facts stay scoped to their venue.
function pickGlobal(facts, kind, name) {
  return facts.find((f) => f.kind === kind && f.name === name) ?? null;
}

function needGlobal(facts, kind, label, name, doc, missing) {
  const f = pickGlobal(facts, kind, name);
  if (!f) missing.push({ what: `${label} (${kind} ${name})`, doc });
  return f;
}

function ref(fact) {
  return fact ? { value: fact.value, unit: fact.unit, fact_id: fact.id, source_doc: fact.source_doc, source_quote: fact.source_quote } : null;
}

function need(facts, kind, label, name, venue, doc, missing) {
  const f = pick(facts, kind, name, venue);
  if (!f) missing.push({ what: `${label} (${kind} ${name} @ ${venue})`, doc });
  return f;
}

export function composePlans(ctx) {
  const facts = allFacts(ctx.db);
  const notional = Number(ctx.config.caps.tradeUsd);
  const out = [];

  for (const provider of PROVIDERS) {
    for (const entry of POOLS) {
      for (const exit of POOLS) {
        if (entry.key === exit.key) continue;
        const id = `plan:${provider.key}:${entry.key}-to-${exit.key}`;
        if (ctx.db.prepare('SELECT id FROM plans WHERE id = ?').get(id)) continue;
        const missing = [];

        const providerAddress = [provider.addressName, 'contract', 'pool', 'vault', 'comet']
          .map((name) => pick(facts, 'address', name, provider.venue))
          .find(Boolean) ?? null;
        if (!providerAddress) missing.push({ what: `${provider.label} address (address @ ${provider.venue})`, doc: provider.doc });
        const flashFee = need(facts, 'fee_bps', `${provider.label} fee`, 'flash_fee_bps', provider.venue, provider.doc, missing);
        const entryPool = need(facts, 'address', `${entry.label} pool`, entry.addressName, entry.venue, entry.doc, missing);
        const entryFee = need(facts, 'fee_bps', `${entry.label} fee`, 'swap_fee_bps', entry.venue, entry.doc, missing);
        const exitPool = need(facts, 'address', `${exit.label} pool`, exit.addressName, exit.venue, exit.doc, missing);
        const exitFee = need(facts, 'fee_bps', `${exit.label} fee`, 'swap_fee_bps', exit.venue, exit.doc, missing);
        const weth = needGlobal(facts, 'address', 'WETH address', 'weth', entry.doc, missing);
        const usdc = needGlobal(facts, 'address', 'USDC address', 'usdc', entry.doc, missing);
        const wethDec = needGlobal(facts, 'decimals', 'WETH decimals', 'weth_decimals', entry.doc, missing);
        const usdcDec = needGlobal(facts, 'decimals', 'USDC decimals', 'usdc_decimals', entry.doc, missing);

        const address = providerAddress;
        const config = {
          provider: ref(address),
          provider_fee_bps: ref(flashFee),
          pool_entry: ref(entryPool),
          pool_entry_fee_bps: ref(entryFee),
          pool_exit: ref(exitPool),
          pool_exit_fee_bps: ref(exitFee),
          token_weth: ref(weth),
          token_usdc: ref(usdc),
          weth_decimals: ref(wethDec),
          usdc_decimals: ref(usdcDec),
          notional_usd: { value: notional, unit: 'usd', cap: `CAP_TRADE_USD ${notional}` },
          gas_units: { value: Number(ctx.config.caps.gasUnitsPerRoundTrip), unit: 'gas', cap: 'GAS_UNITS_PER_ROUND_TRIP' },
        };

        const blocked = missing.length > 0;
        const plan = {
          id,
          title: `${provider.label} -> buy WETH on ${entry.label} -> sell on ${exit.label} -> repay`,
          provider: provider.venue,
          entry_venue: entry.venue,
          exit_venue: exit.venue,
          route: `${entry.venue} -> ${exit.venue}`,
          repay: provider.venue,
          status: blocked ? 'blocked' : 'simulating',
          config,
          blocked_on: blocked ? missing.map((m) => m.what).join('; ') : null,
          blocked_doc: blocked ? [...new Set(missing.map((m) => m.doc))].join(', ') : null,
        };
        ctx.db.prepare(`INSERT INTO plans (id, title, status, provider, entry_venue, route, exit_venue, repay, config_json, blocked_on, blocked_doc, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          plan.id, plan.title, plan.status, plan.provider, plan.entry_venue, plan.route, plan.exit_venue, plan.repay,
          JSON.stringify(config), plan.blocked_on, plan.blocked_doc, nowIso(), nowIso(),
        );
        out.push(plan);
      }
    }
  }

  // Liquidation plans stay blocked until the registry holds the facts that
  // size them. They are recorded, with the document that would unblock them.
  for (const spec of LIQUIDATION_NEEDS) {
    const id = `plan:${spec.key}`;
    if (ctx.db.prepare('SELECT id FROM plans WHERE id = ?').get(id)) continue;
    const missing = spec.needs
      .filter(([kind, name]) => !pick(facts, kind, name, spec.venue))
      .map(([kind, name]) => ({ what: `${name} (${kind} @ ${spec.venue})`, doc: spec.doc }));
    const blocked = missing.length > 0;
    const config = {
      venue: { value: spec.venue, source_doc: 'compose:liquidation' },
      notional_usd: { value: notional, unit: 'usd', cap: `CAP_TRADE_USD ${notional}` },
    };
    ctx.db.prepare(`INSERT INTO plans (id, title, status, provider, entry_venue, route, exit_venue, repay, config_json, blocked_on, blocked_doc, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, spec.title, blocked ? 'blocked' : 'simulating', spec.venue, spec.venue, 'liquidate -> collateral -> repay',
      spec.venue, spec.venue, JSON.stringify(config),
      blocked ? missing.map((m) => m.what).join('; ') : null,
      blocked ? spec.doc : null, nowIso(), nowIso(),
    );
    out.push({ id, status: blocked ? 'blocked' : 'simulating', title: spec.title });
  }

  return out;
}

export function rankedPlans(db) {
  return db.prepare(`SELECT * FROM plans
    ORDER BY CASE status
      WHEN 'surviving' THEN 0 WHEN 'simulating' THEN 1 WHEN 'blocked' THEN 2 WHEN 'closed' THEN 3 ELSE 4 END,
      usd_per_month DESC, samples DESC`).all();
}

export function planById(db, id) {
  return db.prepare('SELECT * FROM plans WHERE id = ?').get(id) ?? null;
}

// Rank and stop. A plan needs 30 samples and a positive median net after every
// fee and gas before it gets a plan file and a funding ask.
export function evaluatePlans(ctx) {
  const minSamples = ctx.config.caps.minSamples;
  const cyclesPerDay = 86400000 / ctx.config.intervalMs;
  const tradeUsd = Number(ctx.config.caps.tradeUsd);
  const dailyUsd = Number(ctx.config.caps.dailyUsd);
  const touched = [];
  const rows = ctx.db.prepare('SELECT * FROM plans').all();

  for (const p of rows) {
    const samples = ctx.db.prepare('SELECT * FROM plan_samples WHERE plan_id = ? ORDER BY block').all(p.id);
    if (samples.length === 0) continue;
    const nets = samples.map((s) => s.net_usd);
    const p10 = percentile(nets, 10);
    const med = median(nets);
    const p90 = percentile(nets, 90);
    const wins = nets.filter((n) => n > 0).length;
    const winRate = wins / nets.length;
    const tradesPerDay = Math.min(dailyUsd / tradeUsd, cyclesPerDay * winRate);
    const usdPerMonth = Math.max(0, med) * tradesPerDay * 30;
    const gasPerTrade = median(samples.map((s) => s.gas_usd ?? 0));
    const fundingAsk = med > 0 && samples.length >= minSamples ? tradeUsd + gasPerTrade * tradesPerDay * 30 : null;
    const window = `blocks ${samples[0].block}-${samples.at(-1).block}`;
    const bound = `p10 ${round(p10, 4)} .. p90 ${round(p90, 4)} usd`;

    let status = p.status;
    let verdict;
    let verdictNumber;
    let closedReason = null;
    if (samples.length < minSamples) {
      status = 'simulating';
      verdict = 'collecting';
      verdictNumber = `${samples.length}/${minSamples} samples, median ${round(med, 4)} usd net per trade`;
    } else if (med > 0) {
      status = 'surviving';
      verdict = 'positive net after every fee and gas';
      verdictNumber = `${round(med, 4)} usd net per trade over ${samples.length} samples`;
    } else {
      status = 'closed';
      verdict = 'closed: loses after fees and gas';
      verdictNumber = `${round(med, 4)} usd net per trade over ${samples.length} samples`;
      closedReason = `${round(med, 4)} usd net per trade (${bound}) over ${samples.length} samples, ${window}`;
    }

    ctx.db.prepare(`UPDATE plans SET status = ?, samples = ?, p10_usd = ?, median_usd = ?, p90_usd = ?, usd_per_month = ?, net_per_trade_usd = ?, verdict = ?, verdict_number = ?, closed_reason = ?, funding_ask_usd = ?, updated_at = ? WHERE id = ?`).run(
      status, samples.length, round(p10, 4), round(med, 4), round(p90, 4), round(usdPerMonth, 2), round(med, 4),
      verdict, verdictNumber, closedReason, fundingAsk === null ? null : round(fundingAsk, 2), nowIso(), p.id,
    );
    touched.push({ ...p, status, samples: samples.length, median: med, p10, p90, usdPerMonth, winRate, window, bound, closedReason });
  }
  return touched;
}

export function fundingAsk(db) {
  return db.prepare("SELECT * FROM plans WHERE status = 'surviving' AND funding_ask_usd IS NOT NULL ORDER BY usd_per_month DESC, funding_ask_usd ASC LIMIT 1").get() ?? null;
}

// A surviving plan gets one page and one funding ask, written once.
export function recordPlanFindings(ctx, survivors) {
  const created = [];
  for (const plan of survivors) {
    const already = ctx.db.prepare('SELECT id FROM findings WHERE niche_key = ?').get(plan.id);
    if (already) continue;
    const stats = ctx.db.prepare('SELECT * FROM plan_samples WHERE plan_id = ? ORDER BY block').all(plan.id);
    const nets = stats.map((s) => s.net_usd);
    const p10 = percentile(nets, 10);
    const p90 = percentile(nets, 90);
    const window = stats.length ? `blocks ${stats[0].block}-${stats.at(-1).block}` : 'no window';
    fs.mkdirSync(ctx.config.findingsDir, { recursive: true });
    const file = path.join(ctx.config.findingsDir, `${plan.id.replace(/[^a-z0-9-]+/gi, '-')}.md`);
    const body = [
      `# ${plan.title}`,
      '',
      `Verdict: positive net after every fee and gas, over ${stats.length} samples.`,
      `Net per trade: ${round(plan.net_per_trade_usd, 4)} USD (n=${stats.length}, ${window}, Base eth_call slot0+liquidity, p10 ${round(p10, 4)} .. p90 ${round(p90, 4)} usd).`,
      `Dollars per month: ${round(plan.usd_per_month, 2)} USD at ${ctx.config.caps.tradeUsd} USD a trade and ${ctx.config.caps.dailyUsd} USD a day.`,
      `Funding ask: ${round(plan.funding_ask_usd, 2)} USD.`,
      '',
      'Every value below came from the fact registry, with its document.',
      '',
    ].join('\n');
    const config = JSON.parse(plan.config_json);
    const configLines = Object.entries(config).map(([k, v]) => `- ${k}: ${v?.value ?? v?.cap ?? 'n/a'}${v?.fact_id ? ` (fact ${v.fact_id}, ${v.source_doc})` : v?.cap ? ` (${v.cap})` : ''}`);
    fs.writeFileSync(file, `${body}${configLines.join('\n')}\n`);
    ctx.db.prepare(`INSERT INTO findings (niche_key, title, summary, usd_per_month, samples, path, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      plan.id, plan.title, `Net ${round(plan.net_per_trade_usd, 4)} USD per trade over ${stats.length} samples`, round(plan.usd_per_month, 2), stats.length, file, nowIso(),
    );
    created.push({ plan, file });
  }
  return created;
}
