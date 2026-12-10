// One cycle: read free data, ingest docs, test exactly one hypothesis, check
// the stopping rule, rewrite the report. State lives in SQLite, so a restart
// never repeats a finished test.

import { BudgetExceeded } from './rpc.js';
import { makeRpc } from './rpc.js';
import { makePrices } from './prices.js';
import { ingestAll, ingestBlockWindow, baseFeeGweiNow, venueStats } from './ingest.js';
import { ingestInbox } from './docs/inbox.js';
import { TESTS, testFor } from './hypotheses.js';
import { markNicheLost, recordNiche, updateNiche } from './niche.js';
import { sendAlert } from './alert.js';
import { pickNext, seedBacklog, seedBaseline } from './backlog.js';
import { writeReport } from './report.js';
import { nowIso } from './db.js';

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

async function runNextHypothesis(ctx) {
  const hyp = pickNext(ctx.db);
  if (!hyp) return null;
  const startedAt = nowIso();
  const test = testFor(hyp.test_key);
  let res;
  try {
    res = await test(ctx, hyp);
  } catch (err) {
    if (err instanceof BudgetExceeded) {
      ctx.log('info', `${hyp.id}: rpc budget hit mid-test; retrying next cycle`);
      return { hypothesis: hyp, deferred: true };
    }
    ctx.log('warn', `${hyp.id} failed: ${err.message}`);
    ctx.db.prepare('UPDATE hypotheses SET attempts = attempts + 1, updated_at = ? WHERE id = ?').run(nowIso(), hyp.id);
    return { hypothesis: hyp, error: err.message };
  }

  const status = res.status ?? 'dead';
  const nextStatus = status === 'confirmed' ? 'confirmed' : status;
  ctx.db.prepare('UPDATE hypotheses SET status = ?, attempts = attempts + 1, updated_at = ? WHERE id = ?')
    .run(nextStatus, nowIso(), hyp.id);
  ctx.db.prepare(`INSERT INTO runs (hypothesis_id, started_at, finished_at, status, metric, value, unit, sample_count, detail_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    hyp.id, startedAt, nowIso(), status, res.metric ?? null,
    Number.isFinite(res.value) ? res.value : null, res.unit ?? null, res.samples ?? 0,
    JSON.stringify({ notes: res.notes ?? null, evidence: res.evidence ?? null, niche: res.niche ?? null }),
  );
  ctx.log('info', `${hyp.id} -> ${status} (${res.metric ?? 'n/a'}=${res.value ?? 'n/a'} ${res.unit ?? ''}, samples ${res.samples ?? 0})`);
  return { hypothesis: hyp, result: res, status };
}

async function handleNiche(ctx, run) {
  if (!run?.result?.niche) return null;
  const niche = run.result.niche;
  const rec = recordNiche(ctx, niche, {
    hypothesisId: run.hypothesis.id,
    testKey: run.hypothesis.test_key,
    samplerKey: niche.sampler ?? null,
    thread: run.hypothesis.thread,
  });
  if (!rec.created) return { ...niche, created: false };
  // Stop researching this thread: everything else in it moves to monitoring.
  ctx.db.prepare("UPDATE hypotheses SET status = 'monitoring', updated_at = ? WHERE thread = ? AND id <> ? AND status IN ('open','collecting','confirmed')")
    .run(nowIso(), run.hypothesis.thread, run.hypothesis.id);
  ctx.db.prepare("UPDATE hypotheses SET status = 'found', updated_at = ? WHERE id = ?").run(nowIso(), run.hypothesis.id);
  await sendAlert(ctx, {
    title: 'Honeycomb research: niche found',
    body: `${niche.name}\nNet after gas: $${niche.netPerOpUsd.toFixed(4)} per opportunity\nSamples: ${niche.samples}\nWorth about $${niche.usdPerMonth.toFixed(2)} per month at his caps ($${niche.positionUsd}).\nFinding: ${rec.file}`,
    priority: 'high',
    tags: ['honeycomb', 'niche'],
  });
  return { ...niche, created: true, file: rec.file };
}

// A found niche is checked every cycle: take a fresh sample, recompute the
// money, and reopen the thread if the edge is gone.
async function monitorNiches(ctx) {
  const niches = ctx.db.prepare("SELECT * FROM niches WHERE status IN ('found','monitoring')").all();
  const out = [];
  for (const n of niches) {
    try {
      if (n.sampler_key && TESTS[n.sampler_key]) {
        await TESTS[n.sampler_key](ctx, { id: n.hypothesis_id, test_key: n.sampler_key, thread: n.thread });
      }
      if (!n.test_key || !TESTS[n.test_key]) continue;
      const startedAt = nowIso();
      const res = await TESTS[n.test_key](ctx, { id: n.hypothesis_id, test_key: n.test_key, thread: n.thread });
      ctx.db.prepare(`INSERT INTO runs (hypothesis_id, started_at, finished_at, status, metric, value, unit, sample_count, detail_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        n.hypothesis_id ?? n.key, startedAt, nowIso(), res.status, res.metric ?? null,
        Number.isFinite(res.value) ? res.value : null, res.unit ?? null, res.samples ?? 0,
        JSON.stringify({ monitor: true, notes: res.notes ?? null }),
      );
      if (res.niche && res.niche.usdPerMonth > 0) {
        updateNiche(ctx.db, { ...res.niche, key: n.key, name: n.name });
        out.push({ key: n.key, status: 'monitoring', usdPerMonth: res.niche.usdPerMonth, value: res.value });
        ctx.log('info', `niche ${n.key} still clears: $${res.niche.usdPerMonth}/month over ${res.niche.samples} samples`);
      } else if (res.status === 'dead') {
        const lost = markNicheLost(ctx, n.key);
        if (lost) {
          await sendAlert(ctx, {
            title: 'Honeycomb research: niche lost',
            body: `${n.name} no longer clears the floor. ${res.metric ?? 'net'} = ${res.value ?? 'n/a'} ${res.unit ?? ''}. The thread reopens for research.`,
            tags: ['honeycomb', 'niche'],
          });
        }
        out.push({ key: n.key, status: 'lost', value: res.value });
        ctx.log('warn', `niche ${n.key} lost: ${res.notes ?? res.value}`);
      } else {
        out.push({ key: n.key, status: res.status, value: res.value });
      }
    } catch (err) {
      ctx.log('warn', `monitor ${n.key}: ${err.message}`);
    }
  }
  return out;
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

    if (!skipIngest) {
      ctx.head = await ctx.rpcFor('base').blockNumber();
      blocksAdded = await ingestBlockWindow(ctx);
      ctx.baseFeeGwei = baseFeeGweiNow(ctx);
      ingested = await ingestAll(ctx);
      docs = ingestInbox(ctx);
    } else {
      ctx.head = await ctx.rpcFor('base').blockNumber();
      ctx.baseFeeGwei = baseFeeGweiNow(ctx);
    }

    const run = await runNextHypothesis(ctx);
    const niche = await handleNiche(ctx, run);
    const monitoring = await monitorNiches(ctx);
    const report = writeReport(ctx);

    ctx.db.prepare(`UPDATE cycles SET finished_at = ?, head_block = ?, base_fee_gwei = ?, events_new = ?, docs_new = ?, hypothesis_id = ?, verdict = ?, rpc_calls = ? WHERE id = ?`)
      .run(nowIso(), ctx.head, ctx.baseFeeGwei, ingested.newEvents, docs.ingested,
        run?.hypothesis?.id ?? null, run?.status ?? run?.error ?? null, ctx.budget.used, cycleId);

    return {
      cycleId,
      head: ctx.head,
      baseFeeGwei: ctx.baseFeeGwei,
      blocksAdded,
      eventsNew: ingested.newEvents,
      docsIngested: docs.ingested,
      claimsAdded: docs.claimsAdded,
      hypothesis: run?.hypothesis?.id ?? null,
      status: run?.status ?? null,
      result: run?.result ?? null,
      niche,
      monitoring,
      rpcCalls: ctx.budget.used,
      reportPath: report.htmlPath,
      venues: Object.fromEntries(['aave-v3', 'morpho-blue', 'compound-v3'].map((v) => {
        const s = venueStats(ctx, v);
        return [v, { events: s.events, priced: s.pricedEvents, perWeek: s.eventsPerWeek, medianBonusUsd: s.medianBonusUsd }];
      })),
    };
  } catch (err) {
    ctx.db.prepare('UPDATE cycles SET finished_at = ?, error = ?, rpc_calls = ? WHERE id = ?')
      .run(nowIso(), String(err.message).slice(0, 500), ctx.budget.used, cycleId);
    throw err;
  }
}
