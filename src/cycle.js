// PURPOSE: One cycle of the pipeline, in the order Chenzo set.
// One cycle of the pipeline, in the order Chenzo set:
//   1. read free Base data and every document it has (fact registry)
//   2. compose plans from the registry, blocked plans named
//   3. simulate each runnable plan against real Base data at this block
//   4. rank, stop, and write a plan file plus one funding ask
//   5. write the phone report
// Read-only: no send, no sign, no spend.

import { BudgetExceeded, makeRpc } from './rpc.js';
import { makePrices } from './prices.js';
import { ingestAll, ingestBlockWindow, baseFeeGweiNow } from './ingest.js';
import { ingestInbox } from './docs/inbox.js';
import { ingestFactDocs } from './facts.js';
import { composePlans, evaluatePlans, recordPlanFindings, fundingAsk, rankedPlans } from './plans.js';
import { simulatePlans } from './simulate.js';
import { TESTS } from './hypotheses.js';
import { sendAlert } from './alert.js';
import { seedBacklog, seedBaseline } from './backlog.js';
import { writeReport, dexThread } from './report.js';
import { countSamples, nowIso } from './db.js';

export function makeContext({ config, db, fetchImpl = globalThis.fetch, log = defaultLog }) {
  const ctx = {
    config,
    db,
    fetchImpl,
    now: Date.now(),
    log,
    head: null,
    baseFeeGwei: null,
    budget: { max: config.rpcMaxCallsPerCycle, used: 0 },
    _rpcs: new Map(),
  };
  ctx.rpcFor = (chainKey) => {
    if (!ctx._rpcs.has(chainKey)) ctx._rpcs.set(chainKey, makeRpc(ctx, chainKey));
    return ctx._rpcs.get(chainKey);
  };
  ctx.prices = makePrices(ctx);
  ctx.decimals = (token) => ctx.prices.decimals(token);
  ctx.priceOf = (token) => ctx.prices.priceOf(token);
  return ctx;
}

export function defaultLog(level, msg) {
  if (level === 'debug') return;
  const line = `${new Date().toISOString()} ${level.toUpperCase()} ${msg}`;
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

// Keep taking the gross DEX sample, then check the net. If the net is negative
// the thread is closed with the number that closed it.
async function checkDexThread(ctx) {
  const gross = countSamples(ctx.db, 'dex_gap', 'gross_spread_bps');
  if (gross === 0) {
    try {
      await TESTS.dex_gap(ctx, { id: 'h-dex-gap-base', test_key: 'dex_gap', thread: 'dex' });
    } catch (err) {
      if (!(err instanceof BudgetExceeded)) ctx.log('warn', `dex_gap sample: ${err.message}`);
    }
  }
  const n = countSamples(ctx.db, 'dex_gap', 'gross_spread_bps');
  if (n === 0) return null;
  const startedAt = nowIso(ctx.now);
  let res;
  try {
    res = await TESTS.gap_net(ctx, { id: 'h-gap-net', test_key: 'gap_net', thread: 'dex' });
  } catch (err) {
    ctx.log('warn', `gap_net: ${err.message}`);
    return null;
  }
  ctx.db.prepare(`INSERT INTO runs (hypothesis_id, started_at, finished_at, status, metric, value, unit, sample_count, detail_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'h-gap-net', startedAt, nowIso(), res.status, res.metric ?? null,
    Number.isFinite(res.value) ? res.value : null, res.unit ?? null, res.samples ?? 0,
    JSON.stringify({ notes: res.notes ?? null, evidence: res.evidence ?? null }),
  );
  if (res.status === 'dead') {
    ctx.db.prepare("UPDATE hypotheses SET status = 'dead', attempts = attempts + 1, updated_at = ? WHERE thread = 'dex' OR id = 'h-dex-gap-base'")
      .run(nowIso());
  } else if (res.status === 'confirmed') {
    ctx.db.prepare("UPDATE hypotheses SET status = 'confirmed', attempts = attempts + 1, updated_at = ? WHERE id = 'h-gap-net'").run(nowIso());
  }
  return res;
}

export async function runCycle(ctx, { skipIngest = false } = {}) {
  seedBacklog(ctx.db);
  seedBaseline(ctx.db);
  ctx.now = Date.now();
  ctx.budget.used = 0;
  ctx._rpcs = new Map();

  const startedAt = nowIso(ctx.now);
  const cycleId = Number(ctx.db.prepare('INSERT INTO cycles (started_at) VALUES (?)').run(startedAt).lastInsertRowid);

  try {
    let blocksAdded = 0;
    let ingested = { newEvents: 0, perVenue: {} };
    let docs = { ingested: 0, claimsAdded: 0 };
    let factIngest = { docs: 0, facts: 0 };

    ctx.head = await ctx.rpcFor('base').blockNumber();
    if (!skipIngest) {
      blocksAdded = await ingestBlockWindow(ctx);
      ingested = await ingestAll(ctx);
      docs = ingestInbox(ctx);
    }
    // The base fee needs blocks in the table first; fall back to the head block.
    ctx.baseFeeGwei = baseFeeGweiNow(ctx);
    if (!Number.isFinite(ctx.baseFeeGwei)) {
      try {
        const head = await ctx.rpcFor('base').block(ctx.head);
        const wei = head?.baseFeePerGas ? Number(BigInt(head.baseFeePerGas)) : null;
        ctx.baseFeeGwei = Number.isFinite(wei) ? wei / 1e9 : null;
      } catch {
        ctx.baseFeeGwei = null;
      }
    }

    // 1. Fact registry, from every document on disk (reference docs + inbox).
    factIngest = ingestFactDocs(ctx);

    // 2. Compose plans. Missing facts block a plan and name themselves.
    const composed = composePlans(ctx);

    // 3. Simulate at this block: net after pool fees, flash fee, slippage, gas.
    const sim = await simulatePlans(ctx);

    // 4. Rank and stop.
    const verdicts = evaluatePlans(ctx);
    const survivors = verdicts.filter((p) => p.status === 'surviving');
    const newFindings = recordPlanFindings(ctx, survivors);
    for (const f of newFindings) {
      await sendAlert(ctx, {
        title: 'Honeycomb research: plan survives',
        body: `${f.plan.title}\nNet ${Number(f.plan.net_per_trade_usd).toFixed(4)} USD per trade over ${f.plan.samples} samples.\n${Number(f.plan.usd_per_month).toFixed(2)} USD per month at ${ctx.config.caps.tradeUsd} USD a trade.\nFunding ask: ${Number(f.plan.funding_ask_usd).toFixed(2)} USD.\nPlan file: ${f.file}`,
        priority: 'high',
        tags: ['honeycomb', 'plan'],
      });
    }

    // The DEX thread, corrected: gross minus both pool fees, flash fee and gas.
    const dexProbe = await checkDexThread(ctx);
    const dex = { ...dexThread(ctx), probe: dexProbe ? { metric: dexProbe.metric ?? null, value: dexProbe.value ?? null, status: dexProbe.status ?? null } : null };

    // 5. Report.
    const report = writeReport(ctx);
    const plans = rankedPlans(ctx.db);
    const top = plans.find((p) => p.status === 'surviving') ?? plans.find((p) => p.status === 'simulating') ?? plans[0] ?? null;
    const ask = fundingAsk(ctx.db);

    ctx.db.prepare(`UPDATE cycles SET finished_at = ?, head_block = ?, base_fee_gwei = ?, events_new = ?, docs_new = ?, verdict = ?, rpc_calls = ? WHERE id = ?`)
      .run(nowIso(), ctx.head, ctx.baseFeeGwei, ingested.newEvents, docs.ingested + factIngest.docs,
        top ? `${top.id}:${top.status}` : null, ctx.budget.used, cycleId);

    return {
      cycleId,
      head: ctx.head,
      baseFeeGwei: ctx.baseFeeGwei,
      blocksAdded,
      eventsNew: ingested.newEvents,
      docsIngested: docs.ingested + factIngest.docs,
      facts: factIngest,
      plans: { composed: composed.length, samples: sim.samples, total: plans.length, top: top?.id ?? null, topStatus: top?.status ?? null },
      fundingAsk: ask ? { plan: ask.id, usd: ask.funding_ask_usd } : null,
      dex,
      rpcCalls: ctx.budget.used,
      reportPath: report.htmlPath,
      reportState: report.state,
    };
  } catch (err) {
    ctx.db.prepare('UPDATE cycles SET finished_at = ?, error = ?, rpc_calls = ? WHERE id = ?')
      .run(nowIso(), String(err.message).slice(0, 500), ctx.budget.used, cycleId);
    throw err;
  }
}
