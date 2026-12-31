// PURPOSE: Test file that checks schema invariants.test for honeycomb-research.
// Holds the schema invariants from the schema-invariants skill: names stay,
// and the E-012 constraint (one plan sample per plan per block) refuses a
// duplicate row. Uses a temp database so data/ is never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, closeDb } from '../src/db.js';
import { root } from '../src/config.js';

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-schema-'));
  return { dir, db: openDb(path.join(dir, 'db.sqlite')) };
}
const T = '2026-12-18T00:00:00.000Z';
const insert = (db, planId, block) => db.prepare(
  'INSERT INTO plan_samples (plan_id, block, at, gross_bps, net_bps, net_usd) VALUES (?, ?, ?, 10, 5, 1.25)',
).run(planId, block, T);

test('E-012: one plan sample per plan per block is refused', () => {
  const { dir, db } = tmpDb();
  try {
    insert(db, 'plan:a', 100);
    assert.throws(() => insert(db, 'plan:a', 100), /UNIQUE|constraint/i);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM plan_samples').get().n, 1);
    insert(db, 'plan:a', 101);
    insert(db, 'plan:b', 100);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM plan_samples').get().n, 3);
  } finally {
    closeDb(db);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the shipped schema keeps the table and column names the reports read', () => {
  const sql = fs.readFileSync(path.join(root, 'src', 'sql', 'schema.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS plan_samples/);
  for (const col of ['plan_id', 'block', 'at', 'gross_bps', 'net_bps', 'net_usd', 'gas_usd', 'flash_fee_usd', 'slippage_bps', 'meta_json']) {
    assert.match(sql, new RegExp(`\\b${col}\\b`), `plan_samples must keep column ${col}`);
  }
  assert.match(sql, /UNIQUE \(plan_id, block\)/);
});

test('openDb applies the schema to a new database', () => {
  const { dir, db } = tmpDb();
  try {
    const cols = db.prepare('PRAGMA table_info(plan_samples)').all().map((r) => r.name);
    assert.deepEqual(cols, ['id', 'plan_id', 'block', 'at', 'gross_bps', 'net_bps', 'net_usd', 'gas_usd', 'flash_fee_usd', 'slippage_bps', 'meta_json']);
  } finally {
    closeDb(db);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
