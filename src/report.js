// PURPOSE: The living report. One phone-sized page, rewritten at the end of every cycle.
// The living report. One phone-sized page, rewritten at the end of every cycle.
//
// The page leads with what Chenzo asked for: the ranked plan table, the top
// plan in one sentence, its net per trade and per month, and one funding ask.
// Then what is blocked and which document would unblock it.
//
// Measurement rule: every number printed carries n, the window, the source and
// a bound. A number without them is refused here instead of printed.

import fs from 'node:fs';
import path from 'node:path';
import { nowIso, kvJson } from './db.js';
import { baseFeeStats, venueStats } from './ingest.js';
import { baseVenues } from './venues.js';
import { gwei, median, percentile, round, usd } from './stats.js';
import { rankedBacklog } from './backlog.js';
import { registrySummary, findFact } from './facts.js';
import { rankedPlans, fundingAsk } from './plans.js';
import { measured, show } from './measure.js';
import { recordStats } from './statsnap.js';

export function escapeHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function lastRun(db, hypothesisId) {
  return db.prepare('SELECT * FROM runs WHERE hypothesis_id = ? ORDER BY id DESC LIMIT 1').get(hypothesisId) ?? null;
}

// The DEX thread, corrected. The pools charge 5 bps and 30 bps, so a 9.23 bps
// gross gap is negative after fees. Gross samples are stored as gross; the net
// number here is the one that counts.
export function dexThread(ctx) {
  const rows = ctx.db.prepare("SELECT value, block FROM samples WHERE hypothesis_id = 'dex_gap' AND metric IN ('gross_spread_bps','spread_bps') ORDER BY id").all();
  const feeA = Number(findFact(ctx.db, 'fee_bps', 'swap_fee_bps', { venue: 'uniswap-v3-500' })?.value ?? 5);
  const feeB = Number(findFact(ctx.db, 'fee_bps', 'swap_fee_bps', { venue: 'uniswap-v3-3000' })?.value ?? 30);
  const flashBps = Number(findFact(ctx.db, 'fee_bps', 'flash_fee_bps', { venue: 'aave-v3' })?.value ?? 5);
  const feeBps = feeA + feeB + flashBps;
  const ethUsd = kvJson(ctx.db, 'price:WETH', null)?.usd ?? null;
  const lastCycle = ctx.db.prepare('SELECT base_fee_gwei FROM cycles ORDER BY id DESC LIMIT 1').get();
  const feeGwei = Number.isFinite(ctx.baseFeeGwei) ? ctx.baseFeeGwei : (Number.isFinite(lastCycle?.base_fee_gwei) ? lastCycle.base_fee_gwei : null);
  const gasUnits = Number(ctx.config.caps.gasUnitsPerRoundTrip ?? 300000);
  const gasBps = Number.isFinite(feeGwei) && ethUsd
    ? ((gasUnits * feeGwei * 1e-9 * ethUsd) / ctx.config.caps.tradeUsd) * 10000
    : null;
  if (rows.length === 0 || gasBps === null) {
    return {
      grossMedian: null, feeBps, gasBps, netMedian: null, n: rows.length,
      refused: 'refused: net gap has no samples or no gas reading',
      sentence: `The DEX gap thread has no net reading yet (${rows.length} gross samples, ${feeBps} bps of pool and flash loan fees).`,
    };
  }
  const gross = rows.map((r) => r.value);
  const nets = gross.map((g) => g - feeBps - gasBps);
  const grossMedian = median(gross);
  const netMedian = median(nets);
  const blocks = `blocks ${rows[0].block}-${rows.at(-1).block}`;
  const m = measured({
    name: 'dex net gap',
    value: round(netMedian, 4),
    unit: 'bps',
    n: rows.length,
    window: blocks,
    source: 'Base slot0 reads on Uniswap V3 0.05% and 0.30% WETH/USDC pools',
    bound: `p10 ${round(percentile(nets, 10), 2)} .. p90 ${round(percentile(nets, 90), 2)} bps`,
  });
  const closed = netMedian <= 0;
  const sentence = closed
    ? `The DEX gap is closed: ${Number(grossMedian).toFixed(2)} bps gross between a 5 bps pool and a 30 bps pool is negative after ${feeA} bps entry pool, ${feeB} bps exit pool, ${flashBps} bps flash loan and ${gasBps.toFixed(2)} bps of gas, so the net is ${Number(netMedian).toFixed(2)} bps over ${rows.length} samples.`
    : `The DEX gap survives fees: ${Number(grossMedian).toFixed(2)} bps gross - ${feeA} bps entry pool - ${feeB} bps exit pool - ${flashBps} bps flash loan - ${gasBps.toFixed(2)} bps gas = ${Number(netMedian).toFixed(2)} bps net over ${rows.length} samples.`;
  return { grossMedian, feeBps, gasBps, netMedian, n: rows.length, closed, measured: m, sentence };
}

function planRow(ctx, plan) {
  const stats = ctx.db.prepare('SELECT * FROM plan_samples WHERE plan_id = ? ORDER BY block').all(plan.id);
  if (stats.length === 0) {
    // A blocked plan claims no number, so it gets no refusal either.
    return {
      plan,
      stats: null,
      empty: plan.status === 'blocked' ? 'blocked: no plan until the fact above is documented' : null,
      net: measured({ name: plan.id, value: null, n: 0, window: '', source: '', bound: '' }),
      perMonth: measured({ name: 'per month', value: null, n: 0, window: '', source: '', bound: '' }),
    };
  }
  const nets = stats.map((s) => s.net_usd);
  const n = stats.length;
  const window = `blocks ${stats[0].block}-${stats.at(-1).block}`;
  const source = 'Base eth_call slot0+liquidity, Uniswap V3 swap maths';
  const bound = `p10 ${round(percentile(nets, 10), 4)} .. p90 ${round(percentile(nets, 90), 4)} usd`;
  const net = measured({ name: `${plan.id} net per trade`, value: plan.net_per_trade_usd, unit: 'usd', n, window, source, bound });
  const perMonth = measured({ name: `${plan.id} per month`, value: plan.usd_per_month, unit: 'usd/month', n, window, source, bound: `${bound}; rate from win rate over n` });
  return { plan, stats: { n, p10: percentile(nets, 10), median: median(nets), p90: percentile(nets, 90), window, bound, source }, net, perMonth };
}

export function collectState(ctx) {
  const db = ctx.db;
  const hyps = rankedBacklog(db);
  const counts = {};
  for (const h of hyps) counts[h.status] = (counts[h.status] ?? 0) + 1;
  const withRuns = hyps.map((h) => {
    const run = lastRun(db, h.id);
    let detail = null;
    if (run?.detail_json) {
      try {
        detail = JSON.parse(run.detail_json);
      } catch {
        detail = null;
      }
    }
    return { ...h, lastRun: run, detail };
  });
  const plans = rankedPlans(db).map((p) => {
    let config = {};
    try {
      config = JSON.parse(p.config_json);
    } catch {
      config = {};
    }
    return { ...p, config };
  });
  const planRows = plans.map((p) => planRow(ctx, p));
  const top = plans.find((p) => p.status === 'surviving') ?? plans.find((p) => p.status === 'simulating') ?? plans[0] ?? null;
  const ask = fundingAsk(db);
  const factsSummary = registrySummary(db);
  const dex = dexThread(ctx);
  const gasStats = ctx.head ? baseFeeStats(ctx, 28800) : { n: 0 };
  const venues = baseVenues.map((v) => ({ ...v, stats: venueStats(ctx, v.key) }));
  const baseline = kvJson(db, 'baseline', null);
  const ethPrice = kvJson(db, 'price:WETH', null)?.usd ?? null;
  const cycles = db.prepare('SELECT * FROM cycles ORDER BY id DESC LIMIT 5').all();
  const blocked = plans.filter((p) => p.status === 'blocked');
  const closed = plans.filter((p) => p.status === 'closed');

  const state = {
    hyps: withRuns, counts, plans, planRows, top, ask, factsSummary, dex, gasStats, venues, baseline, ethPrice,
    cycles, blocked, closed, generatedAt: nowIso(ctx.now),
  };
  state.headline = headlineFor(ctx, state);
  return state;
}

// One plain sentence for the top of the page.
// The fact count here comes from the same factsSummary row the FACTS line prints
// (one collectState, one registry), so the top line can never call the registry
// empty while the FACTS line counts facts behind it.
export function headlineFor(ctx, state) {
  const { top, ask, dex } = state;
  const facts = state.factsSummary?.facts ?? 0;
  const docs = state.factsSummary?.docs ?? 0;
  const registry = `${facts} facts from ${docs} document${docs === 1 ? '' : 's'}`;
  const parts = [];
  if (top && top.status === 'surviving' && Number.isFinite(top.net_per_trade_usd)) {
    parts.push(`Top plan: ${top.title}.`);
    parts.push(`Net ${usd(top.net_per_trade_usd)} per trade after pool fees, flash loan fee, slippage and gas; ${usd(top.usd_per_month)} per month at ${usd(ctx.config.caps.tradeUsd)} a trade and ${usd(ctx.config.caps.dailyUsd)} a day, over ${top.samples} samples.`);
    parts.push(ask ? `Funding ask: ${usd(ask.funding_ask_usd)}.` : 'No funding ask yet.');
  } else if (top && top.status === 'simulating' && top.samples > 0) {
    parts.push(`No plan survives yet. The best composed plan is ${top.title}: ${usd(top.net_per_trade_usd)} net per trade over ${top.samples} of ${ctx.config.caps.minSamples} samples.`);
    parts.push('No funding ask until a plan is positive over 30 samples.');
  } else if (top && top.status === 'simulating') {
    parts.push(`No plan survives yet. ${top.title} is composed from the registry and has 0 of ${ctx.config.caps.minSamples} samples.`);
    parts.push(`No funding ask. The registry holds ${registry}.`);
  } else if (top) {
    const missing = String(top.blocked_on ?? '').split('; ').filter(Boolean);
    const first = missing[0] ?? 'a fact that is not documented';
    const more = missing.length > 1 ? ` and ${missing.length - 1} more` : '';
    parts.push(`No plan can run yet. ${top.title} is blocked on ${first}${more}.`);
    parts.push(`No funding ask. The registry holds ${registry}.`);
  } else if (facts > 0) {
    parts.push(`No plan composed yet: the registry holds ${registry}, but no plan row was built from them.`);
    parts.push('No funding ask. Run one cycle.');
  } else {
    parts.push('No plan composed yet: the fact registry is empty (0 facts, 0 documents).');
    parts.push('No funding ask.');
  }
  if (dex?.sentence) parts.push(dex.sentence);
  const funding = ask ? usd(ask.funding_ask_usd) : null;
  return {
    sentence: parts.join(' '),
    topPlan: top?.id ?? null,
    fundingAskUsd: funding ? ask.funding_ask_usd : null,
    dexNetBps: dex?.netMedian ?? null,
  };
}

// One sentence for an empty PLANS section. Silence looks like a crash.
export function whyNoPlans(state) {
  const facts = state?.factsSummary?.facts ?? 0;
  const docs = state?.factsSummary?.docs ?? 0;
  if (facts === 0) return 'no plan composed: the fact registry is empty (0 facts, 0 documents).';
  return `no plan composed: ${facts} facts from ${docs} documents are registered, but no plan row was built from them. Run one cycle.`;
}

export function writeReport(ctx, state = collectState(ctx)) {
  // One history row per report, plus the committed snapshot. Kept as history,
  // never overwritten, so the change since the previous reading is always shown.
  const recorded = recordStats(ctx, state);
  state.snapshot = recorded.snapshot;
  state.since = recorded.since;
  state.sinceAt = recorded.previous?.taken_at ?? null;
  state.snapshotFile = recorded.file;
  const htmlPath = ctx.config.reportPath;
  const jsonPath = ctx.config.reportJsonPath;
  fs.mkdirSync(path.dirname(htmlPath), { recursive: true });
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
  fs.writeFileSync(htmlPath, renderHtml(ctx, state));
  const topPlan = state.top;
  fs.writeFileSync(jsonPath, JSON.stringify({
    generated_at: state.generatedAt,
    head: ctx.head,
    base_fee_gwei: ctx.baseFeeGwei,
    headline: state.headline,
    funding_ask: state.ask,
    top_plan: topPlan,
    plans: state.planRows.map((r) => ({
      id: r.plan.id, title: r.plan.title, status: r.plan.status, verdict: r.plan.verdict,
      net_per_trade_usd: r.plan.net_per_trade_usd, usd_per_month: r.plan.usd_per_month,
      samples: r.plan.samples, blocked_on: r.plan.blocked_on, blocked_doc: r.plan.blocked_doc,
      closed_reason: r.plan.closed_reason,
      measured: { n: r.stats?.n ?? 0, window: r.stats?.window ?? null, source: r.stats?.source ?? null, bound: r.stats?.bound ?? null },
    })),
    facts: state.factsSummary,
    dex: state.dex,
    counts: state.counts,
    stats: state.snapshot,
    since: state.since,
    since_at: state.sinceAt,
  }, null, 2));
  return { htmlPath, jsonPath, state };
}

export function renderHtml(ctx, state) {
  const headline = state.headline ?? headlineFor(ctx, state);
  const money = (n) => (Number.isFinite(n) ? usd(n) : 'refused');
  const planTable = state.planRows.map((r) => {
    const p = r.plan;
    const verdict = p.status === 'closed' ? `closed: ${escapeHtml(p.closed_reason ?? 'loses')}` : escapeHtml(p.verdict ?? p.status);
    return `<tr>
      <td><b>${escapeHtml(p.title)}</b><div class="sub">${escapeHtml(p.id)}</div></td>
      <td>${verdict}</td>
      <td>${r.empty ? escapeHtml(r.empty) : escapeHtml(show(r.net, (v) => money(v)))}</td>
      <td>${r.empty ? '' : escapeHtml(show(r.perMonth, (v) => `${money(v)}/mo`))}</td>
    </tr>`;
  }).join('');

  const blockedList = state.blocked.map((p) => `<li class="h blocked"><div class="t">${escapeHtml(p.title)}</div>
      <div class="m">blocked on: ${escapeHtml(p.blocked_on ?? 'unknown fact')}</div>
      <div class="s">unblocks with: ${escapeHtml(p.blocked_doc ?? 'a new reference document')}</div></li>`).join('');

  const factRows = Object.entries(state.factsSummary.byKind)
    .map(([k, n]) => `<tr><td>${escapeHtml(k)}</td><td>${n}</td></tr>`).join('');

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Honeycomb research</title>
<style>
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; padding: 14px 14px 40px; font: 16px/1.45 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #111418; color: #e9edf2; max-width: 760px; }
h1 { font-size: 21px; margin: 0 0 2px; }
h2 { font-size: 15px; margin: 22px 0 8px; text-transform: uppercase; letter-spacing: .06em; color: #8b97a6; }
.sub { color: #8b97a6; font-size: 12px; }
.topline { border: 1px solid #3a4553; background: #1b2129; border-left: 5px solid #63d27d; border-radius: 10px; padding: 14px; margin-top: 14px; font-size: 17px; line-height: 1.5; }
.ask { border: 1px solid #2b3a2c; background: #16241a; border-radius: 12px; padding: 14px; margin-top: 12px; }
.ask .big { font-size: 30px; font-weight: 700; color: #63d27d; margin: 4px 0; }
.warn { border: 1px solid #3a2b2b; background: #241616; border-radius: 12px; padding: 12px; margin-top: 12px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
td, th { text-align: left; padding: 6px 4px; border-bottom: 1px solid #232a33; vertical-align: top; }
th { color: #8b97a6; font-weight: 500; font-size: 12px; }
ul { list-style: none; padding: 0; margin: 0; }
.h { background: #1a1f26; border-left: 4px solid #4a5568; border-radius: 8px; padding: 10px 12px; margin-bottom: 8px; }
.h.dead, .h.blocked { border-left-color: #d2695f; }
.h.confirmed, .h.found, .h.monitoring { border-left-color: #63d27d; }
.h.collecting { border-left-color: #d8b45c; }
.h .t { font-weight: 600; }
.h .m { font-size: 13px; color: #9aa6b5; margin-top: 3px; }
.h .s { font-size: 12px; color: #8b97a6; margin-top: 4px; }
.foot { margin-top: 26px; font-size: 12px; color: #8b97a6; }
</style></head><body>
<h1>Honeycomb research</h1>
<div class="sub">Updated ${escapeHtml(state.generatedAt)} · block ${escapeHtml(ctx.head ?? 'n/a')} · base fee ${escapeHtml(gwei(ctx.baseFeeGwei))} · read-only</div>

<div class="topline">${escapeHtml(headline.sentence)}</div>

${state.ask ? `<div class="ask">
  <div class="sub">Funding ask (one plan, positive over 30+ samples)</div>
  <div class="big">${escapeHtml(usd(state.ask.funding_ask_usd))}</div>
  <div>${escapeHtml(state.ask.title)}</div>
  <div class="sub">${escapeHtml(usd(state.ask.net_per_trade_usd))} net per trade · ${escapeHtml(usd(state.ask.usd_per_month))}/month at ${escapeHtml(usd(ctx.config.caps.tradeUsd))} a trade · ${escapeHtml(state.ask.samples)} samples</div>
</div>` : `<div class="warn"><b>No funding ask.</b> No plan has a positive net over ${escapeHtml(ctx.config.caps.minSamples)} samples yet.</div>`}

<h2>Ranked plans (${state.plans.length})</h2>
<table>
<tr><th>Plan</th><th>Verdict</th><th>Net per trade</th><th>Per month</th></tr>
${planTable || '<tr><td colspan="4">none composed yet</td></tr>'}
</table>

<h2>Since the last reading</h2>
<div class="sub">Current value, then the change since the reading of ${escapeHtml(state.sinceAt ?? 'no earlier reading')}.</div>
<table>
<tr><th>Figure</th><th>Now</th><th>Change</th></tr>
${(state.since ?? []).map((r) => `<tr><td>${escapeHtml(r.label)}</td><td>${escapeHtml(r.now)}</td><td>${escapeHtml(r.change)}</td></tr>`).join('') || '<tr><td colspan="3">first reading, nothing to compare</td></tr>'}
</table>

<h2>Blocked (${state.blocked.length})</h2>
<ul>${blockedList || '<li class="h"><div class="t">nothing blocked</div></li>'}</ul>

<h2>Closed plans (${state.closed.length})</h2>
<ul>${state.closed.map((p) => `<li class="h dead"><div class="t">${escapeHtml(p.title)}</div><div class="m">${escapeHtml(p.closed_reason ?? p.verdict_number ?? 'loses after fees')}</div></li>`).join('') || '<li class="h"><div class="t">none closed yet</div></li>'}</ul>

<h2>DEX thread</h2>
<div class="h ${state.dex.closed ? 'dead' : 'confirmed'}">
  <div class="t">${state.dex.closed ? 'Closed' : 'Open'}</div>
  <div class="m">${escapeHtml(state.dex.sentence)}</div>
  <div class="s">${state.dex.measured ? escapeHtml(show(state.dex.measured, (v) => `${Number(v).toFixed(2)} bps net`)) : escapeHtml(state.dex.refused ?? 'no reading')}</div>
</div>

<h2>Fact registry</h2>
<div class="sub">${escapeHtml(state.factsSummary.facts)} facts from ${escapeHtml(state.factsSummary.docs)} documents. A capability that is not here cannot appear in a plan.</div>
<table>
<tr><th>Kind</th><th>Facts</th></tr>
${factRows || '<tr><td colspan="2">empty</td></tr>'}
</table>

<h2>Venues measured on Base</h2>
<table>
<tr><th>Venue</th><th>Events</th><th>Priced</th><th>Median bonus</th><th>Per week</th></tr>
${state.venues.map((v) => `<tr><td>${escapeHtml(v.label)}</td><td>${v.stats.events}</td><td>${v.stats.pricedEvents}</td><td>${escapeHtml(usd(v.stats.medianBonusUsd))}</td><td>${v.stats.eventsPerWeek === null ? 'n/a' : v.stats.eventsPerWeek.toFixed(1)}</td></tr>`).join('')}
</table>

<h2>Threads (hypotheses)</h2>
<table>
${state.hyps.slice(0, 12).map((h) => `<tr><td>${escapeHtml(h.title)}</td><td>${escapeHtml(h.status)}</td><td>${h.lastRun?.metric ? escapeHtml(`${h.lastRun.metric} = ${h.lastRun.value} ${h.lastRun.unit ?? ''}`) : 'n/a'}</td></tr>`).join('')}
</table>

${state.baseline ? `<h2>His measured baseline</h2>
<table>
<tr><td>Aave liquidations / 7 days</td><td>${escapeHtml(state.baseline.aave_liquidations_7d)}</td></tr>
<tr><td>Morpho liquidations / 7 days</td><td>${escapeHtml(state.baseline.morpho_liquidations_7d)}</td></tr>
<tr><td>Compound events / 7 days</td><td>${escapeHtml(state.baseline.compound_events_7d)} (${escapeHtml(state.baseline.compound_liquidations_7d)} liquidations)</td></tr>
<tr><td>Keeper sweeps</td><td>${escapeHtml(state.baseline.sweeps)} sweeps, ${escapeHtml(state.baseline.wins)} wins</td></tr>
</table>` : ''}

<div class="foot">Research only. This process reads public data and never sends a transaction. Report file: ${escapeHtml(ctx.config.reportPath)}</div>
</body></html>`;
}

// Narrow text summary for a phone terminal.
export function renderText(ctx, state) {
  const lines = [''];
  lines.push('HONEYCOMB RESEARCH');
  lines.push(`updated ${state.generatedAt.slice(0, 16).replace('T', ' ')}  block ${ctx.head ?? '?'}  fee ${gwei(ctx.baseFeeGwei)}`);
  lines.push('');
  lines.push('TOP LINE');
  const sentence = state.headline?.sentence ?? '';
  for (let i = 0; i < sentence.length; i += 84) lines.push(`  ${sentence.slice(i, i + 84)}`);
  lines.push('');
  lines.push(`FACTS ${state.factsSummary.facts} from ${state.factsSummary.docs} docs`);
  lines.push('');
  lines.push('PLANS');
  if (state.planRows.length === 0) lines.push(`  ${whyNoPlans(state)}`);
  for (const r of state.planRows.slice(0, 10)) {
    const p = r.plan;
    const net = r.stats ? usd(r.stats.median) : 'no samples';
    const perMo = p.status === 'surviving' ? `${usd(p.usd_per_month)}/mo` : '';
    lines.push(`  [${p.status}] ${p.title.slice(0, 60)}`);
    lines.push(`      net/trade ${net}  ${perMo}  n=${p.samples}`);
    if (p.status === 'closed' && p.closed_reason) lines.push(`      ${p.closed_reason.slice(0, 120)}`);
    if (p.status === 'blocked') lines.push(`      blocked on ${String(p.blocked_on ?? '').slice(0, 100)}`);
  }
  lines.push('');
  if (state.since?.length) {
    lines.push(`SINCE THE LAST READING (${String(state.sinceAt ?? '').slice(0, 16).replace('T', ' ')})`);
    for (const r of state.since.slice(0, 12)) lines.push(`  ${r.label}: ${r.now} (change ${r.change})`);
    lines.push('');
  }
  const ask = state.ask;
  lines.push(ask ? `FUNDING ASK: ${usd(ask.funding_ask_usd)} for ${ask.title.slice(0, 50)}` : 'FUNDING ASK: none yet');
  lines.push('');
  lines.push('DEX');
  for (let i = 0; i < state.dex.sentence.length; i += 84) lines.push(`  ${state.dex.sentence.slice(i, i + 84)}`);
  lines.push('');
  lines.push(`page: ${ctx.config.reportPath}`);
  lines.push(`phone: node src/cli.js serve  (port ${ctx.config.reportPort})`);
  lines.push('');
  return lines.join('\n');
}
