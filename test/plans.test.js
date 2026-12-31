// PURPOSE: Test file that checks plans.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config as baseConfig } from '../src/config.js';
import { openDb, closeDb } from '../src/db.js';
import { makeContext } from '../src/cycle.js';
import { ingestFactDocs, registrySummary } from '../src/facts.js';
import { composePlans, evaluatePlans, rankedPlans, fundingAsk } from '../src/plans.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-plans-'));
  const config = {
    ...baseConfig,
    dataDir: dir,
    dbPath: path.join(dir, 'db.sqlite'),
    inboxDir: path.join(dir, 'inbox'),
    reportPath: path.join(dir, 'report', 'index.html'),
    reportJsonPath: path.join(dir, 'report', 'state.json'),
    findingsDir: path.join(dir, 'findings'),
  };
  fs.mkdirSync(config.inboxDir, { recursive: true });
  const db = openDb(config.dbPath);
  const ctx = makeContext({ config, db, log: () => {} });
  ingestFactDocs(ctx);
  composePlans(ctx);
  return { dir, config, db, ctx };
}

test('plans are composed from registry facts only, with a fact id on every value', () => {
  const { db, ctx } = setup();
  const plans = rankedPlans(db);
  assert.ok(plans.length >= 8, `expected composed plans, got ${plans.length}`);
  const streaming = plans.find((p) => p.status === 'simulating');
  assert.ok(streaming, 'at least one plan can run');
  const cfg = JSON.parse(streaming.config_json);
  for (const key of ['provider', 'provider_fee_bps', 'pool_entry', 'pool_entry_fee_bps', 'pool_exit', 'pool_exit_fee_bps', 'token_weth', 'token_usdc']) {
    assert.ok(cfg[key]?.value !== undefined, `${key} has a value`);
    assert.ok(cfg[key]?.fact_id, `${key} points at a registry fact`);
    assert.ok(cfg[key]?.source_doc, `${key} names its document`);
  }
  const summary = registrySummary(db);
  assert.ok(summary.facts >= 20, `registry holds facts, got ${summary.facts}`);
  assert.ok(summary.docs >= 5);
  closeDb(db);
});

test('a plan without the facts to size it is blocked, and the fact is named', () => {
  const { db } = setup();
  const blocked = db.prepare("SELECT * FROM plans WHERE status = 'blocked'").all();
  assert.ok(blocked.length >= 1, 'liquidations are blocked');
  const liquidation = blocked.find((p) => p.id.includes('liquidate'));
  assert.ok(liquidation, 'a liquidation plan is blocked');
  assert.match(liquidation.blocked_on, /oracle|borrow_limit|liquidation_bonus/i);
  assert.match(liquidation.blocked_doc, /docs\/reference\//);
  closeDb(db);
});

test('a plan needs 30 samples before it survives, and gets one funding ask', () => {
  const { db, ctx } = setup();
  const plan = db.prepare("SELECT * FROM plans WHERE status = 'simulating' LIMIT 1").get();
  const insert = db.prepare('INSERT INTO plan_samples (plan_id, block, at, gross_bps, net_bps, net_usd, gas_usd, flash_fee_usd, slippage_bps) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 29; i += 1) insert.run(plan.id, 1000 + i, '2026-01-01T00:00:00Z', 100, 80, 20, 0.01, 1.25, 3);
  evaluatePlans(ctx);
  let row = db.prepare('SELECT * FROM plans WHERE id = ?').get(plan.id);
  assert.equal(row.status, 'simulating', '29 samples is not a verdict');
  assert.equal(row.funding_ask_usd, null);
  insert.run(plan.id, 2000, '2026-01-01T00:10:00Z', 100, 80, 20, 0.01, 1.25, 3);
  evaluatePlans(ctx);
  row = db.prepare('SELECT * FROM plans WHERE id = ?').get(plan.id);
  assert.equal(row.status, 'surviving');
  assert.equal(row.samples, 30);
  assert.ok(row.net_per_trade_usd > 0);
  assert.ok(row.usd_per_month > 0);
  assert.ok(row.funding_ask_usd >= ctx.config.caps.tradeUsd, 'funding ask covers the trade size');
  assert.equal(fundingAsk(db).id, plan.id);
  closeDb(db);
});

test('a losing plan is closed with the number that killed it', () => {
  const { db, ctx } = setup();
  const plan = db.prepare("SELECT * FROM plans WHERE status = 'simulating' LIMIT 1").get();
  const insert = db.prepare('INSERT INTO plan_samples (plan_id, block, at, gross_bps, net_bps, net_usd, gas_usd, flash_fee_usd, slippage_bps) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 30; i += 1) insert.run(plan.id, 3000 + i, '2026-01-01T00:00:00Z', 9.23, -31, -7.75, 0.01, 1.25, 2);
  evaluatePlans(ctx);
  const row = db.prepare('SELECT * FROM plans WHERE id = ?').get(plan.id);
  assert.equal(row.status, 'closed');
  assert.match(row.closed_reason, /-7\.75 usd net per trade/);
  assert.equal(row.samples, 30);
  closeDb(db);
});
