// The living report. One phone-sized HTML page rewritten at the end of every
// cycle, plus a JSON copy for scripts and a narrow text summary for Termux.

import fs from 'node:fs';
import path from 'node:path';
import { nowIso, kvJson } from './db.js';
import { baseFeeStats, venueStats } from './ingest.js';
import { baseVenues } from './venues.js';
import { gwei, pct, round, usd } from './stats.js';
import { rankedBacklog } from './backlog.js';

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

// One plain sentence at the top of the page: what is dead, what is live, and
// what it is worth right now. Built from measured rows only.
function headlineFor(ctx, { hyps, venues, best }) {
  const byId = Object.fromEntries(hyps.map((h) => [h.id, h]));
  const gap = byId['h-dex-gap-base'];
  const days = venues.length ? Math.min(...venues.map((v) => v.stats.days || 0)) : 0;
  const totalEvents = venues.reduce((a, v) => a + v.stats.events, 0);
  const worth = best ? best.usd_per_month : 0;
  const gapBps = gap?.lastRun?.value ?? null;
  const gapSamples = gap?.lastRun?.sample_count ?? 0;
  const minSamples = ctx.config.caps.minSamples;
  const measured = venues.length > 0 && days >= 1;
  const parts = [
    measured
      ? `Liquidations are dead for now: ${totalEvents} Aave, Morpho and Compound liquidations in ${days.toFixed(1)} days.`
      : 'Base liquidations: not measured yet, less than one day of blocks read so far.',
    gap
      ? `The WETH/USDC DEX gap is the only live thread: median ${gapBps === null ? 'n/a' : Number(gapBps).toFixed(2)} bps over ${gapSamples} of ${minSamples} samples.`
      : 'The DEX thread has no reading yet.',
    worth > 0
      ? `Worth right now: $${worth.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} per month.`
      : 'Worth right now: $0.00 per month, because no niche has cleared the floor.',
  ];
  return { sentence: parts.join(' '), worthUsd: worth, deadEvents: totalEvents, days, measured };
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
  const niches = db.prepare('SELECT * FROM niches ORDER BY usd_per_month DESC').all();
  const findings = db.prepare('SELECT * FROM findings ORDER BY id DESC').all();
  const cycles = db.prepare('SELECT * FROM cycles ORDER BY id DESC LIMIT 5').all();
  const docs = db.prepare('SELECT * FROM docs ORDER BY ingested_at DESC LIMIT 8').all();
  const docCount = db.prepare('SELECT COUNT(*) AS n FROM docs').get().n;
  const claimCount = db.prepare("SELECT COUNT(*) AS n FROM hypotheses WHERE kind = 'claim'").get().n;
  const gasStats = ctx.head ? baseFeeStats(ctx, 28800) : { n: 0 };
  const venues = baseVenues.map((v) => ({ ...v, stats: venueStats(ctx, v.key) }));
  const baseline = kvJson(db, 'baseline', null);
  const ethPrice = kvJson(db, 'price:WETH', null)?.usd ?? null;
  const alerts = db.prepare('SELECT * FROM alerts ORDER BY id DESC LIMIT 3').all();
  const best = niches[0] ?? null;
  const headline = headlineFor(ctx, { hyps: withRuns, venues, best });
  return { hyps: withRuns, counts, niches, findings, cycles, docs, docCount, claimCount, gasStats, venues, baseline, alerts, best, ethPrice, headline, generatedAt: nowIso(ctx.now) };
}

export function writeReport(ctx) {
  const state = collectState(ctx);
  const htmlPath = ctx.config.reportPath;
  const jsonPath = ctx.config.reportJsonPath;
  fs.mkdirSync(path.dirname(htmlPath), { recursive: true });
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
  fs.writeFileSync(htmlPath, renderHtml(ctx, state));
  fs.writeFileSync(jsonPath, JSON.stringify({
    generated_at: state.generatedAt,
    head: ctx.head,
    base_fee_gwei: ctx.baseFeeGwei,
    counts: state.counts,
    headline: state.headline,
    best_niche: state.best,
    niches: state.niches,
    hypotheses: state.hyps.map((h) => ({
      id: h.id, title: h.title, thread: h.thread, status: h.status, priority: h.priority, source: h.source,
      metric: h.lastRun?.metric ?? null, value: h.lastRun?.value ?? null, unit: h.lastRun?.unit ?? null,
      samples: h.lastRun?.sample_count ?? 0, notes: h.detail?.notes ?? null,
    })),
    venues: state.venues.map((v) => ({ key: v.key, events: v.stats.events, priced: v.stats.pricedEvents, per_week: v.stats.eventsPerWeek, median_bonus_usd: v.stats.medianBonusUsd })),
  }, null, 2));
  return { htmlPath, jsonPath, state };
}

export function renderHtml(ctx, state) {
  const dead = state.hyps.filter((h) => h.status === 'dead');
  const open = state.hyps.filter((h) => h.status === 'open' || h.status === 'collecting' || h.status === 'blocked');
  const confirmed = state.hyps.filter((h) => h.status === 'confirmed' || h.status === 'found' || h.status === 'monitoring');
  const best = state.best;
  const lastCycle = state.cycles[0];

  const row = (h) => `<li class="h ${escapeHtml(h.status)}">
      <div class="t">${escapeHtml(h.title)}</div>
      <div class="m">${escapeHtml(h.status)}${h.lastRun?.value !== null && h.lastRun?.value !== undefined ? ` · <b>${escapeHtml(h.lastRun.metric)} = ${escapeHtml(h.lastRun.value)} ${escapeHtml(h.lastRun.unit ?? '')}</b> · ${escapeHtml(h.lastRun.sample_count)} samples` : ''}</div>
      ${h.detail?.notes ? `<div class="n">${escapeHtml(h.detail.notes)}</div>` : ''}
      ${h.source && h.kind === 'claim' ? `<div class="s">from ${escapeHtml(h.source)} · text treated as data</div>` : ''}
    </li>`;

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Honeycomb research</title>
<style>
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; padding: 14px 14px 40px; font: 16px/1.45 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #111418; color: #e9edf2; max-width: 720px; }
h1 { font-size: 21px; margin: 0 0 2px; }
h2 { font-size: 15px; margin: 22px 0 8px; text-transform: uppercase; letter-spacing: .06em; color: #8b97a6; }
.sub { color: #8b97a6; font-size: 13px; }
.best { border: 1px solid #2b3a2c; background: #16241a; border-radius: 12px; padding: 14px; margin-top: 12px; }
.best .big { font-size: 30px; font-weight: 700; color: #63d27d; margin: 4px 0; }
.none { border: 1px solid #3a2b2b; background: #241616; border-radius: 12px; padding: 14px; margin-top: 12px; }
.topline { border: 1px solid #3a4553; background: #1b2129; border-left: 5px solid #63d27d; border-radius: 10px; padding: 14px; margin-top: 14px; font-size: 17px; line-height: 1.5; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 12px; }
.card { background: #1a1f26; border-radius: 10px; padding: 10px 12px; }
.card b { display: block; font-size: 20px; }
.card span { color: #8b97a6; font-size: 12px; }
ul { list-style: none; padding: 0; margin: 0; }
.h { background: #1a1f26; border-left: 4px solid #4a5568; border-radius: 8px; padding: 10px 12px; margin-bottom: 8px; }
.h.dead { border-left-color: #d2695f; }
.h.confirmed, .h.found, .h.monitoring { border-left-color: #63d27d; }
.h.collecting { border-left-color: #d8b45c; }
.h.blocked { border-left-color: #8b97a6; }
.h .t { font-weight: 600; }
.h .m { font-size: 13px; color: #9aa6b5; margin-top: 3px; }
.h .n { font-size: 13px; color: #c8d2de; margin-top: 6px; }
.h .s { font-size: 12px; color: #8b97a6; margin-top: 6px; font-style: italic; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
td, th { text-align: left; padding: 5px 4px; border-bottom: 1px solid #232a33; }
th { color: #8b97a6; font-weight: 500; font-size: 12px; }
.foot { margin-top: 26px; font-size: 12px; color: #8b97a6; }
</style></head><body>
<h1>Honeycomb research</h1>
<div class="sub">Updated ${escapeHtml(state.generatedAt)} · block ${escapeHtml(ctx.head ?? 'n/a')} · Base fee ${escapeHtml(gwei(ctx.baseFeeGwei))} · read-only</div>

<div class="topline">${escapeHtml(state.headline.sentence)}</div>

${best ? `<div class="best">
  <div class="sub">Current best niche (passed the floor)</div>
  <div class="big">${escapeHtml(usd(best.usd_per_month))}/mo</div>
  <div>${escapeHtml(best.name)}</div>
  <div class="sub">$${Number(best.net_per_op_usd ?? 0).toFixed(4)} net per op · ${escapeHtml(best.samples)} samples</div>
</div>` : `<div class="none">
  <b>No niche yet.</b> Nothing has cleared the floor: positive net after gas, 30+ samples, size on the caps. The loop keeps testing.
</div>`}

<div class="grid">
  <div class="card"><b>${state.counts.open ?? 0}</b><span>hypotheses open</span></div>
  <div class="card"><b>${state.counts.dead ?? 0}</b><span>dead, number recorded</span></div>
  <div class="card"><b>${state.counts.confirmed ?? 0}</b><span>confirmed</span></div>
  <div class="card"><b>${state.docCount}</b><span>docs read · ${state.claimCount} claims</span></div>
</div>

<h2>Open (${open.length})</h2>
<ul>${open.map(row).join('') || '<li class="h">none — backlog finished</li>'}</ul>

<h2>Dead, with the number that killed it (${dead.length})</h2>
<ul>${dead.map(row).join('') || '<li class="h">none yet</li>'}</ul>

${confirmed.length ? `<h2>Confirmed (${confirmed.length})</h2><ul>${confirmed.map(row).join('')}</ul>` : ''}

<h2>Venues measured on Base</h2>
<table>
<tr><th>Venue</th><th>Events</th><th>Priced</th><th>Median bonus</th><th>Per week</th></tr>
${state.venues.map((v) => `<tr><td>${escapeHtml(v.label)}</td><td>${v.stats.events}</td><td>${v.stats.pricedEvents}</td><td>${escapeHtml(usd(v.stats.medianBonusUsd))}</td><td>${v.stats.eventsPerWeek === null ? 'n/a' : v.stats.eventsPerWeek.toFixed(1)}</td></tr>`).join('')}
</table>

<h2>Gas</h2>
<table>
<tr><td>Base fee now</td><td>${escapeHtml(gwei(ctx.baseFeeGwei))}</td></tr>
<tr><td>p95 (last ${state.gasStats.n} block samples)</td><td>${escapeHtml(gwei(state.gasStats.p95))}</td></tr>
<tr><td>Cost of a ${escapeHtml(ctx.config.caps.gasUnitsPerLiquidation)} gas liquidation</td><td>${ctx.baseFeeGwei && state.ethPrice ? escapeHtml(usd(ctx.config.caps.gasUnitsPerLiquidation * ctx.baseFeeGwei * 1e-9 * state.ethPrice)) : 'n/a'}</td></tr>
<tr><td>ETH price used</td><td>${escapeHtml(state.ethPrice ? usd(state.ethPrice) : 'n/a')}</td></tr>
</table>

${state.baseline ? `<h2>His measured baseline (starting point)</h2>
<table>
<tr><td>Aave liquidations / 7 days</td><td>${escapeHtml(state.baseline.aave_liquidations_7d)}</td></tr>
<tr><td>Morpho liquidations / 7 days</td><td>${escapeHtml(state.baseline.morpho_liquidations_7d)}</td></tr>
<tr><td>Compound events / 7 days</td><td>${escapeHtml(state.baseline.compound_events_7d)} (${escapeHtml(state.baseline.compound_liquidations_7d)} liquidations)</td></tr>
<tr><td>Keeper sweeps</td><td>${escapeHtml(state.baseline.sweeps)} sweeps, ${escapeHtml(state.baseline.wins)} wins</td></tr>
<tr><td>Gas base fee</td><td>${escapeHtml(gwei(state.baseline.gas_base_fee_gwei))}</td></tr>
</table>` : ''}

${state.cycles.length ? `<h2>Last cycles</h2>
<table>
<tr><th>At</th><th>Hypothesis</th><th>Verdict</th><th>RPC</th></tr>
${state.cycles.map((c) => `<tr><td>${escapeHtml(String(c.started_at).slice(5, 16).replace('T', ' '))}</td><td>${escapeHtml(c.hypothesis_id ?? 'n/a')}</td><td>${escapeHtml(c.error ? `error: ${c.error}` : c.verdict ?? 'n/a')}</td><td>${escapeHtml(c.rpc_calls ?? 0)}</td></tr>`).join('')}
</table>` : ''}

${state.docs.length ? `<h2>Docs read</h2>
<table>${state.docs.map((d) => `<tr><td>${escapeHtml(d.name)}</td><td>${escapeHtml(d.claims_found)} claims</td><td>${escapeHtml(d.note ?? '')}</td></tr>`).join('')}</table>` : ''}

${state.findings.length ? `<h2>Findings</h2><ul>${state.findings.map((f) => `<li class="h found"><div class="t">${escapeHtml(f.title)}</div><div class="m">${escapeHtml(usd(f.usd_per_month))}/mo · ${escapeHtml(f.samples)} samples · ${escapeHtml(f.path ?? '')}</div></li>`).join('')}</ul>` : ''}

<div class="foot">Research only. This process reads public data and never sends a transaction. Report file: ${escapeHtml(ctx.config.reportPath)}</div>
</body></html>`;
}

// Narrow text summary for a phone terminal.
export function renderText(ctx, state) {
  const lines = [];
  const best = state.best;
  lines.push('');
  lines.push('HONEYCOMB RESEARCH');
  lines.push(`updated ${state.generatedAt.slice(0, 16).replace('T', ' ')}  block ${ctx.head ?? '?'}  fee ${gwei(ctx.baseFeeGwei)}`);
  lines.push('');
  lines.push(best ? `BEST NICHE: ${best.name}` : 'BEST NICHE: none yet (nothing cleared the floor)');
  if (best) {
    lines.push(`  $${Number(best.net_per_op_usd ?? 0).toFixed(4)}/op  ${best.samples} samples  = ${usd(best.usd_per_month)}/month at $${best.positionUsd ?? ctx.config.caps.positionUsd}`);
  }
  lines.push('');
  lines.push('TOP LINE');
  for (let i = 0; i < state.headline.sentence.length; i += 96) lines.push(`  ${state.headline.sentence.slice(i, i + 96)}`);
  lines.push('');
  lines.push(`open ${state.counts.open ?? 0}  collecting ${state.counts.collecting ?? 0}  dead ${state.counts.dead ?? 0}  confirmed ${state.counts.confirmed ?? 0}`);
  lines.push('');
  const open = state.hyps.filter((h) => ['open', 'collecting', 'blocked'].includes(h.status));
  if (open.length) {
    lines.push('OPEN');
    for (const h of open.slice(0, 8)) {
      lines.push(`  [${h.status}] ${h.title.slice(0, 62)}`);
      if (h.lastRun?.metric) lines.push(`      ${h.lastRun.metric} = ${h.lastRun.value} ${h.lastRun.unit ?? ''} (${h.lastRun.sample_count} samples)`);
    }
    lines.push('');
  }
  const dead = state.hyps.filter((h) => h.status === 'dead');
  if (dead.length) {
    lines.push('DEAD');
    for (const h of dead.slice(0, 10)) {
      lines.push(`  ${h.title.slice(0, 66)}`);
      if (h.lastRun?.metric) lines.push(`      killed by ${h.lastRun.metric} = ${h.lastRun.value} ${h.lastRun.unit ?? ''} (${h.lastRun.sample_count} samples)`);
      if (h.detail?.notes) lines.push(`      ${String(h.detail.notes).slice(0, 150)}`);
    }
    lines.push('');
  }
  lines.push('VENUES (Base)');
  for (const v of state.venues) {
    lines.push(`  ${v.key.padEnd(13)} ${String(v.stats.events).padStart(4)} events  median bonus ${usd(v.stats.medianBonusUsd)}  ${v.stats.eventsPerWeek === null ? '' : `${v.stats.eventsPerWeek.toFixed(1)}/wk`}`);
  }
  lines.push('');
  lines.push(`page: ${ctx.config.reportPath}`);
  lines.push(`phone: node src/cli.js serve  (port ${ctx.config.reportPort})`);
  lines.push('');
  return lines.join('\n');
}
