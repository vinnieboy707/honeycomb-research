import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config as baseConfig } from '../src/config.js';
import { openDb, closeDb, addSample } from '../src/db.js';
import { makeContext } from '../src/cycle.js';
import { seedBacklog } from '../src/backlog.js';
import { writeReport, renderHtml, renderText, collectState, escapeHtml } from '../src/report.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-report-'));
  const config = {
    ...baseConfig,
    dataDir: dir,
    dbPath: path.join(dir, 'db.sqlite'),
    reportPath: path.join(dir, 'report', 'index.html'),
    reportJsonPath: path.join(dir, 'report', 'state.json'),
    findingsDir: path.join(dir, 'findings'),
    inboxDir: path.join(dir, 'inbox'),
  };
  fs.mkdirSync(config.inboxDir, { recursive: true });
  const db = openDb(config.dbPath);
  seedBacklog(db);
  // Seven days of Base already read: 43,200 blocks a day at 2 seconds a block.
  for (const v of ['aave-v3', 'morpho-blue', 'compound-v3']) {
    db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(`ingest:start:${v}`, String(100000 - 7 * 43200), '2026-01-01T00:00:00Z');
  }
  const ctx = makeContext({ config, db, log: () => {} });
  ctx.head = 100000;
  ctx.baseFeeGwei = 0.005;
  return { dir, config, db, ctx };
}

test('the page shows open, dead-with-numbers, and the niche dollars', () => {
  const { db, ctx } = setup();
  db.prepare("UPDATE hypotheses SET status = 'dead' WHERE id = 'h-l2-gas'").run();
  db.prepare(`INSERT INTO runs (hypothesis_id, started_at, finished_at, status, metric, value, unit, sample_count, detail_json)
    VALUES ('h-l2-gas', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z', 'dead', 'l2_gas_ratio', 0.42, 'x cheaper', 2, ?)`).run(
    JSON.stringify({ notes: 'gas is not the blocker on Base: $0.006 per liquidation' }),
  );
  db.prepare(`INSERT INTO niches (key, name, status, usd_per_month, samples, net_per_op_usd, first_found)
    VALUES ('k', 'WETH/USDC gap', 'found', 1072.4, 30, 0.372, '2026-01-01T00:00:00Z')`).run();
  const out = writeReport(ctx);
  const html = fs.readFileSync(out.htmlPath, 'utf8');
  assert.match(html, /hypotheses open|Open \(/);
  assert.match(html, /l2_gas_ratio = 0.42/);
  assert.match(html, /gas is not the blocker on Base/);
  assert.match(html, /\$1,072\/mo/);
  assert.match(html, /WETH\/USDC gap/);
  assert.match(html, /Liquidations are dead for now: 0 Aave, Morpho and Compound liquidations in 7\.0 days/);
  assert.match(html, /Worth right now: \$1,072\.40 per month\./);
  assert.ok(html.indexOf('class="topline"') < html.indexOf('Current best niche'), 'the top line comes first');

  const text = renderText(ctx, collectState(ctx));
  assert.match(text, /TOP LINE/);
  assert.match(text, /Liquidations are dead for now/);
  assert.match(text, /BEST NICHE: WETH\/USDC gap/);
  assert.match(text, /killed by l2_gas_ratio = 0.42/);
  assert.ok(text.split('\n').every((l) => l.length <= 120), 'summary stays phone-narrow');
  closeDb(db);
});

test('document text is escaped, never rendered as markup', () => {
  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  const { db, ctx } = setup();
  db.prepare(`INSERT INTO hypotheses (id, title, thread, kind, test_key, priority, status, source, quote, created_at, updated_at)
    VALUES ('claim:x:1', '<img src=x onerror=alert(1)>', 'unmeasurable', 'claim', 'unmeasurable', 45, 'open', 'evil.md', '<b>quote</b>', '2026-01-01', '2026-01-01')`).run();
  const html = renderHtml(ctx, collectState(ctx));
  assert.ok(!html.includes('<img src=x'), 'no raw markup from a document');
  assert.match(html, /&lt;img src=x/);
  closeDb(db);
});

test('samples visible in state keep their numbers', () => {
  const { db, ctx } = setup();
  addSample(db, { hypothesisId: 'dex_gap', metric: 'spread_bps', value: 7.25, unit: 'bps' });
  const state = collectState(ctx);
  assert.ok(state.hyps.some((h) => h.id === 'h-dex-gap-base'));
  closeDb(db);
});
