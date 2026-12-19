// The figures of each reading are kept as history, and the gate refuses a
// regression. These tests cover both.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config as baseConfig } from '../src/config.js';
import { openDb, closeDb, nowIso } from '../src/db.js';
import { makeContext } from '../src/cycle.js';
import { writeReport } from '../src/report.js';
import { upsertFact } from '../src/facts.js';
import { buildSnapshot, compareSnapshots, measuredOk, sinceRows, statsPath, testCountPath } from '../src/statsnap.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-stats-'));
  const config = {
    ...baseConfig,
    dataDir: dir,
    dbPath: path.join(dir, 'db.sqlite'),
    inboxDir: path.join(dir, 'inbox'),
    reportPath: path.join(dir, 'report', 'index.html'),
    reportJsonPath: path.join(dir, 'report', 'state.json'),
    findingsDir: path.join(dir, 'findings'),
    alertsEnabled: false,
  };
  fs.mkdirSync(config.inboxDir, { recursive: true });
  fs.writeFileSync(testCountPath({ config }), JSON.stringify({ count: 44, fail: 0, at: nowIso() }));
  const db = openDb(config.dbPath);
  const ctx = makeContext({ config, db, log: () => {} });
  ctx.now = Date.now();
  ctx.head = 1000;
  ctx.baseFeeGwei = 0.005;
  return { dir, config, db, ctx };
}

const T = '2026-12-10T00:00:00.000Z';

function plan(db, id, { status = 'simulating', net = -5, samples = 2, closed = null } = {}) {
  db.prepare(`INSERT INTO plans (id, title, status, config_json, samples, net_per_trade_usd, usd_per_month, verdict, closed_reason, created_at, updated_at)
    VALUES (?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, `plan ${id}`, status, samples, net, -100, 'collecting', closed, T, T);
  if (samples > 0) {
    for (let i = 0; i < samples; i += 1) {
      db.prepare(`INSERT INTO plan_samples (plan_id, block, at, gross_bps, net_bps, net_usd, gas_usd, flash_fee_usd, slippage_bps)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, 1000 + i, T, 10, net, net, 0.01, 0.2, 1);
    }
  }
}

function fact(db, name, doc) {
  upsertFact(db, {
    kind: 'fee_bps', chain: 'base', venue: 'uniswap-v3-500', name, value: '5', unit: 'bps',
    source_doc: doc, source_quote: 'The pool charges a 5 bps fee.',
  });
}

test('every report appends a history row and writes the snapshot with n, window, source and bound', () => {
  const { config, db, ctx } = setup();
  fact(db, 'swap_fee_bps', 'uniswap-v3-weth-usdc-500.md');
  fact(db, 'swap_fee_bps_3000', 'uniswap-v3-weth-usdc-3000.md');
  plan(db, 'plan:a', { net: -5, samples: 2 });

  writeReport(ctx);
  const rows = db.prepare('SELECT * FROM stats_history ORDER BY id').all();
  assert.equal(rows.length, 1, 'one reading, one row');

  const snap = JSON.parse(fs.readFileSync(statsPath({ config }), 'utf8'));
  assert.equal(snap.facts.total, 2);
  assert.equal(snap.facts.documents, 2);
  assert.deepEqual(snap.facts.by_document, {
    'uniswap-v3-weth-usdc-500.md': 1,
    'uniswap-v3-weth-usdc-3000.md': 1,
  });
  assert.equal(snap.tests, 44, 'the test count is stored');
  assert.equal(snap.block, 1000);
  assert.ok(snap.taken_at);

  const p = snap.plans.find((x) => x.id === 'plan:a');
  assert.equal(p.net_per_trade_usd, -5);
  assert.equal(p.measured.n, 2);
  assert.match(p.measured.window, /^blocks 1000-1001$/);
  assert.ok(p.measured.source);
  assert.ok(p.measured.bound);
  assert.ok(measuredOk(p.measured));

  // A second report appends; the first row is kept, not overwritten.
  plan(db, 'plan:b', { net: -4, samples: 2 });
  writeReport(ctx);
  const after = db.prepare('SELECT * FROM stats_history ORDER BY id').all();
  assert.equal(after.length, 2, 'history grows, it is not rewritten');
  closeDb(db);
});

test('the page shows the last value and the change since the previous reading', () => {
  const { config, db, ctx } = setup();
  fact(db, 'swap_fee_bps', 'uniswap-v3-weth-usdc-500.md');
  plan(db, 'plan:a', { net: -5, samples: 2 });
  writeReport(ctx);

  fact(db, 'swap_fee_bps_3000', 'uniswap-v3-weth-usdc-3000.md');
  plan(db, 'plan:a2', { net: -3, samples: 2 });
  const out = writeReport(ctx);
  const since = out.state.since;
  const facts = since.find((r) => r.label === 'facts');
  assert.match(facts.now, /^2 from 2 docs$/);
  assert.equal(facts.change, '+1');
  const dex = since.find((r) => r.label === 'DEX net');
  assert.match(dex.change, /refused|bps/, 'a figure without both readings is refused, not invented');

  const html = fs.readFileSync(config.reportPath, 'utf8');
  assert.match(html, /Since the last reading/);
  assert.match(html, /\+1/);
  closeDb(db);
});

test('a stored figure with no window is refused, never stored as a number', () => {
  const { db, ctx } = setup();
  const state = {
    factsSummary: { facts: 1, docs: 1, byDoc: [{ source_doc: 'doc.md', n: 1 }] },
    planRows: [{
      plan: { id: 'plan:x', title: 'x', status: 'simulating', net_per_trade_usd: 7.5, samples: 3, usd_per_month: 10 },
      stats: { n: 3, window: '', source: 'Base', bound: 'p10 .. p90' },
    }],
    dex: { netMedian: -30.78, n: 6, measured: null },
  };
  const snap = buildSnapshot(ctx, state);
  assert.equal(snap.plans[0].net_per_trade_usd, null, 'no window, no number');
  assert.match(snap.plans[0].refused, /no window/);
  assert.equal(snap.dex.net_bps, null);
  assert.match(snap.dex.refused, /refused:/);
  closeDb(db);
});

test('the gate passes on identical readings and fails on every regression', () => {
  const base = {
    taken_at: T, block: 10,
    facts: { total: 2, documents: 1, by_document: { 'a.md': 2 } },
    plans: [
      { id: 'plan:a', status: 'simulating', verdict: 'collecting', samples: 2, net_per_trade_usd: -5, measured: { n: 2, window: 'blocks 1-2', source: 'Base', bound: 'p10 .. p90' } },
      { id: 'plan:b', status: 'blocked', verdict: 'blocked', samples: 0, net_per_trade_usd: null, measured: null },
    ],
    dex: { net_bps: -30.78, samples: 6, measured: { n: 6, window: 'blocks 1-6', source: 'Base', bound: 'p10 .. p90' } },
    tests: 44,
  };
  const same = JSON.parse(JSON.stringify(base));
  const okRows = compareSnapshots(base, same);
  assert.ok(okRows.every((r) => r.ok), 'identical readings pass');

  const fewerFacts = JSON.parse(JSON.stringify(base));
  fewerFacts.facts.total = 1;
  fewerFacts.facts.by_document = {};
  const factsRows = compareSnapshots(base, fewerFacts);
  assert.ok(factsRows.some((r) => !r.ok && r.rule === 'facts total'));
  assert.ok(factsRows.some((r) => !r.ok && r.rule === 'document a.md'), 'a dropped document fails');

  const noPlan = JSON.parse(JSON.stringify(base));
  noPlan.plans = [noPlan.plans[1]];
  assert.ok(compareSnapshots(base, noPlan).some((r) => !r.ok && r.rule === 'plan plan:a exists'), 'a lost plan fails');

  const noNumber = JSON.parse(JSON.stringify(base));
  noNumber.plans[0].net_per_trade_usd = null;
  noNumber.plans[0].refused = 'refused: plan:a net per trade has no n';
  assert.ok(compareSnapshots(base, noNumber).some((r) => !r.ok && r.rule === 'plan plan:a keeps a number'));

  const worseSameN = JSON.parse(JSON.stringify(base));
  worseSameN.plans[0].net_per_trade_usd = -6;
  assert.ok(compareSnapshots(base, worseSameN).some((r) => !r.ok && r.rule === 'plan plan:a net per trade'));

  const worseMoreN = JSON.parse(JSON.stringify(base));
  worseMoreN.plans[0].net_per_trade_usd = -6;
  worseMoreN.plans[0].samples = 5;
  const moreNRows = compareSnapshots(base, worseMoreN);
  assert.ok(moreNRows.every((r) => r.ok), 'worse with more samples is allowed');
  assert.match(moreNRows.find((r) => r.rule === 'plan plan:a net per trade').text, /more samples/);

  const dexMoved = JSON.parse(JSON.stringify(base));
  dexMoved.dex.net_bps = -20;
  assert.ok(compareSnapshots(base, dexMoved).some((r) => !r.ok && r.rule === 'dex net at same n'));

  const dexMoreN = JSON.parse(JSON.stringify(base));
  dexMoreN.dex.net_bps = -20;
  dexMoreN.dex.samples = 9;
  assert.ok(compareSnapshots(base, dexMoreN).every((r) => r.ok), 'a moved figure with more samples passes');

  const fewerTests = JSON.parse(JSON.stringify(base));
  fewerTests.tests = 40;
  assert.ok(compareSnapshots(base, fewerTests).some((r) => !r.ok && r.rule === 'test count'));

  const noWindow = JSON.parse(JSON.stringify(base));
  noWindow.plans[0].measured = { n: 2, window: '', source: 'Base', bound: 'p10 .. p90' };
  assert.ok(compareSnapshots(base, noWindow).some((r) => !r.ok && r.rule === 'measured fields'));
});

test('since rows refuse a change when one reading has no number', () => {
  const now = { facts: { total: 3, documents: 2 }, tests: 44, dex: { net_bps: null, samples: 6, refused: 'refused: DEX net has no window' }, plans: [] };
  const before = { facts: { total: 2, documents: 2 }, tests: 44, dex: { net_bps: -30.78, samples: 6 }, plans: [] };
  const rows = sinceRows(now, before);
  const dex = rows.find((r) => r.label === 'DEX net');
  assert.match(dex.now, /refused/);
  assert.match(dex.change, /refused/);
  assert.equal(rows.find((r) => r.label === 'facts').change, '+1');
});

// A corrupt data/stats.json must not look like a missing one: the gate and
// `cli stats` would otherwise pass on a file nobody can read.
test('loadSnapshot returns null for a missing file and throws "unreadable" for a corrupt one', async () => {
  const { loadSnapshot } = await import('../src/statsnap.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-snap-'));
  try {
    const config = { ...baseConfig, dataDir: dir };
    assert.equal(loadSnapshot({ config }), null);
    fs.writeFileSync(statsPath({ config }), '{ not json');
    assert.throws(() => loadSnapshot({ config }), /unreadable/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cli stats and check:stats exit 1 with "unreadable" on a corrupt snapshot, and cli stats exits 0 on a missing one', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-snap-cli-'));
  const env = { ...process.env, RESEARCH_DATA_DIR: dir, RESEARCH_DB: path.join(dir, 'db.sqlite'), RESEARCH_ALERTS: '0' };
  const run = (file, args) => spawnSync(process.execPath, [path.join(baseConfig.root, file), ...args], { env, encoding: 'utf8', timeout: 60000 });
  try {
    const missing = run('src/cli.js', ['stats']);
    assert.equal(missing.status, 0, missing.stderr);
    assert.match(missing.stdout, /no snapshot yet/);

    fs.writeFileSync(path.join(dir, 'stats.json'), '{ not json');
    const cli = run('src/cli.js', ['stats']);
    assert.equal(cli.status, 1, `cli stats exited ${cli.status}: ${cli.stdout}${cli.stderr}`);
    assert.match(cli.stdout + cli.stderr, /unreadable/);
    assert.doesNotMatch(cli.stdout, /no snapshot yet/);

    const gate = run('scripts/check-stats.js', []);
    assert.equal(gate.status, 1, `check:stats exited ${gate.status}`);
    assert.match(gate.stdout + gate.stderr, /unreadable/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
