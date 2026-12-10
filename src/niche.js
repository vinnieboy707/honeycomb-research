// The stopping rule. A thread stops only when a measured opportunity type
// clears the floor: positive net profit after gas, at least 30 samples, and a
// size it can actually reach on his caps. Then it writes one page and alerts.
// A found niche is monitored every cycle; if the measured net falls to zero the
// niche is marked lost and its thread reopens.

import fs from 'node:fs';
import path from 'node:path';
import { nowIso } from './db.js';

export function evaluateNiche({ key, name, netPerOpUsd, samples, opsPerMonth, positionUsd, caps }) {
  const problems = [];
  if (!(samples >= caps.minSamples)) problems.push(`samples ${samples} < ${caps.minSamples}`);
  if (!Number.isFinite(netPerOpUsd) || netPerOpUsd <= 0) problems.push(`net per op ${netPerOpUsd} is not positive`);
  if (!(positionUsd <= caps.positionUsd)) problems.push(`size $${positionUsd} above cap $${caps.positionUsd}`);
  if (!Number.isFinite(opsPerMonth) || opsPerMonth <= 0) problems.push('no measured opportunity rate');
  const ok = problems.length === 0;
  const usdPerMonth = ok ? netPerOpUsd * opsPerMonth : 0;
  return { ok, problems, key, name, netPerOpUsd, samples, opsPerMonth, positionUsd, usdPerMonth: Math.round(usdPerMonth * 100) / 100 };
}

export function nicheExists(db, key) {
  return Boolean(db.prepare('SELECT 1 FROM niches WHERE key = ?').get(key));
}

export function upsertNiche(db, niche, meta = {}) {
  db.prepare(`INSERT INTO niches (key, name, status, usd_per_month, samples, net_per_op_usd, hypothesis_id, test_key, sampler_key, thread, first_found, last_checked)
    VALUES (?, ?, 'found', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET usd_per_month=excluded.usd_per_month, samples=excluded.samples, net_per_op_usd=excluded.net_per_op_usd, last_checked=excluded.last_checked`)
    .run(
      niche.key, niche.name, niche.usdPerMonth, niche.samples, niche.netPerOpUsd,
      meta.hypothesisId ?? null, meta.testKey ?? null, meta.samplerKey ?? null, meta.thread ?? null,
      nowIso(), nowIso(),
    );
}

export function updateNiche(db, niche) {
  db.prepare('UPDATE niches SET status = ?, usd_per_month = ?, samples = ?, net_per_op_usd = ?, last_checked = ? WHERE key = ?')
    .run(niche.usdPerMonth > 0 ? 'monitoring' : 'lost', niche.usdPerMonth, niche.samples, niche.netPerOpUsd, nowIso(), niche.key);
}

export function markNicheLost(ctx, key) {
  const row = ctx.db.prepare('SELECT * FROM niches WHERE key = ?').get(key);
  if (!row || row.status === 'lost') return false;
  ctx.db.prepare("UPDATE niches SET status = 'lost', last_checked = ? WHERE key = ?").run(nowIso(), key);
  if (row.thread) {
    ctx.db.prepare("UPDATE hypotheses SET status = 'open', updated_at = ? WHERE thread = ? AND status IN ('monitoring','found')")
      .run(nowIso(), row.thread);
  }
  return true;
}

export function writeFinding(ctx, niche) {
  fs.mkdirSync(ctx.config.findingsDir, { recursive: true });
  const slug = niche.key.replace(/[^a-z0-9-]+/gi, '-').toLowerCase();
  const file = path.join(ctx.config.findingsDir, `${slug}.md`);
  const body = `# Finding: ${niche.name}

**Measured:** ${new Date().toISOString()}

- Net profit per opportunity after gas: **$${niche.netPerOpUsd.toFixed(4)}**
- Samples behind the number: **${niche.samples}** (floor ${ctx.config.caps.minSamples})
- Opportunities per month at the measured rate: **${niche.opsPerMonth.toFixed(1)}**
- Size this works at, on the caps: **$${niche.positionUsd}**
- **Worth about $${niche.usdPerMonth.toFixed(2)} per month** at his caps.

## How it was measured

${niche.assumption ?? 'Every sample is a measured on-chain read; see the report for the raw numbers.'}

## What this does not include

- No order book depth test, no MEV or competing-bot latency test.
- Capital is assumed free at the size shown; borrowing cost is not included.
- The rate is the observed rate of profitable 15-minute windows, not a fill guarantee.

## Next step

Monitoring continues every ${Math.round(ctx.config.intervalMs / 60000)} minutes. The thread re-opens if the measured net goes to zero or below.
`;
  fs.writeFileSync(file, body);
  return file;
}

export function recordNiche(ctx, niche, meta = {}) {
  const already = nicheExists(ctx.db, niche.key);
  upsertNiche(ctx.db, niche, meta);
  if (already) return { created: false };
  const file = writeFinding(ctx, niche);
  ctx.db.prepare('INSERT INTO findings (niche_key, title, summary, usd_per_month, samples, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(niche.key, niche.name, `net $${niche.netPerOpUsd.toFixed(4)}/op over ${niche.samples} samples`, niche.usdPerMonth, niche.samples, file, nowIso());
  return { created: true, file };
}
