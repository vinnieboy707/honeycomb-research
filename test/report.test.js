// PURPOSE: Test file that checks report.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config as baseConfig } from '../src/config.js';
import { openDb, closeDb, addSample, setJson } from '../src/db.js';
import { makeContext } from '../src/cycle.js';
import { ingestFactDocs } from '../src/facts.js';
import { composePlans, evaluatePlans } from '../src/plans.js';
import { writeReport, renderHtml, renderText, collectState, escapeHtml, headlineFor } from '../src/report.js';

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
  const ctx = makeContext({ config, db, log: () => {} });
  ingestFactDocs(ctx);
  composePlans(ctx);
  setJson(db, 'price:WETH', { usd: 1500, at: new Date().toISOString(), source: 'test' });
  ctx.head = 100000;
  ctx.baseFeeGwei = 0.005;
  return { dir, config, db, ctx };
}

test('the page leads with the ranked plans, the top plan sentence and one funding ask', () => {
  const { db, ctx } = setup();
  const plan = db.prepare("SELECT * FROM plans WHERE status = 'simulating' LIMIT 1").get();
  const insert = db.prepare('INSERT INTO plan_samples (plan_id, block, at, gross_bps, net_bps, net_usd, gas_usd, flash_fee_usd, slippage_bps) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 30; i += 1) insert.run(plan.id, 1000 + i, '2026-01-01T00:00:00Z', 60, 45, 11.25, 0.01, 0, 2);
  evaluatePlans(ctx);
  const out = writeReport(ctx);
  const html = fs.readFileSync(out.htmlPath, 'utf8');

  assert.match(html, /Ranked plans/);
  assert.ok(html.indexOf('class=\"topline\"') < html.indexOf('Ranked plans'), 'the sentence comes first');
  assert.match(html, /Top plan:/);
  assert.match(html, /Funding ask/);
  assert.match(html, /\$\d+\.\d\d net per trade/);
  assert.match(html, /per month/);
  assert.match(html, /n=30/, 'every number carries n');
  assert.match(html, /blocks 1000-1029/, 'every number carries its window');
  assert.match(html, /p10 .* p90/, 'every number carries a bound');
  assert.match(html, /Base eth_call slot0\+liquidity/, 'every number carries its source');
  assert.match(html, /Fact registry/);
  assert.match(html, /\d+ facts from \d+ documents/);
  assert.match(html, /Blocked/);
  assert.match(html, /docs\/reference\//, 'a blocked plan names the document that would unblock it');

  const text = renderText(ctx, collectState(ctx));
  assert.match(text, /PLANS/);
  assert.match(text, /FUNDING ASK: \$/);
  assert.ok(text.split('\n').every((l) => l.length <= 120), 'summary stays phone-narrow');
  closeDb(db);
});

test('the DEX line is net, never the gross number dressed up as an edge', () => {
  const { db, ctx } = setup();
  for (let i = 0; i < 6; i += 1) {
    addSample(db, { hypothesisId: 'dex_gap', metric: 'gross_spread_bps', value: 9.23, unit: 'bps', chain: 'base', block: 90000 + i });
  }
  const state = collectState(ctx);
  const sentence = headlineFor(ctx, state).sentence;
  assert.match(sentence, /DEX gap is closed/);
  assert.match(sentence, /negative after/);
  assert.match(sentence, /9\.23 bps gross/);
  assert.ok(state.dex.netMedian < 0);
  assert.equal(state.dex.measured.ok, true, 'the net number carries n, window, source and bound');
  assert.equal(state.dex.measured.n, 6);
  closeDb(db);
});

test('a number without n, window, source and bound is refused, not printed', () => {
  const { db, ctx } = setup();
  db.prepare("UPDATE plans SET status = 'simulating' WHERE id = (SELECT id FROM plans LIMIT 1)").run();
  const html = renderHtml(ctx, collectState(ctx));
  assert.match(html, /refused:/, 'the page prints the refusal');
  assert.match(html, /has no n/, 'and names the missing part');
  closeDb(db);
});

test('the top line never calls the registry empty while the FACTS line counts facts', () => {
  // This is the state that printed the contradiction: facts ingested, no plan
  // row yet. The top line said "the fact registry is empty" and the FACTS line
  // said 38 facts from 7 docs in the same output.
  const { db, ctx } = setup();
  db.prepare('DELETE FROM plans').run();
  const state = collectState(ctx);
  assert.ok(state.factsSummary.facts > 0, 'the registry has facts');
  assert.doesNotMatch(state.headline.sentence, /registry is empty/, 'a full registry is never called empty');
  assert.match(state.headline.sentence, new RegExp(`${state.factsSummary.facts} facts from ${state.factsSummary.docs} document`),
    'the top line counts the registry it read');

  const text = renderText(ctx, state);
  const factsLine = text.match(/^FACTS (\d+) from (\d+) docs$/m);
  assert.ok(factsLine, 'the FACTS line prints');
  assert.equal(Number(factsLine[1]), state.factsSummary.facts, 'both lines count the same registry');
  assert.ok(state.headline.sentence.includes(`${factsLine[1]} facts from ${factsLine[2]} document`), 'the two lines agree');

  const plansSection = text.split('PLANS')[1].split('SINCE THE LAST READING')[0];
  assert.match(plansSection, /no plan composed: \d+ facts from \d+ documents/, 'an empty PLANS section says why, it is not silent');

  // An empty registry may still be called empty.
  db.prepare('DELETE FROM facts').run();
  assert.match(collectState(ctx).headline.sentence, /registry is empty/);
  closeDb(db);
});

test('document text is escaped, never rendered as markup', () => {
  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  const { db, ctx } = setup();
  db.prepare(`INSERT INTO hypotheses (id, title, thread, kind, test_key, priority, status, source, quote, created_at, updated_at)
    VALUES ('claim:x:1', '<img src=x onerror=alert(1)>', 'unmeasurable', 'claim', 'unmeasurable', 45, 'open', 'evil.md', '<b>quote</b>', '2026-01-01', '2026-01-01')`).run();
  const html = renderHtml(ctx, collectState(ctx));
  assert.ok(!html.includes('<img src=x'), 'no raw markup from a document');
  closeDb(db);
});
