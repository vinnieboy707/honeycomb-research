// PURPOSE: Test file that checks db.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, closeDb, kvSet, kvGet, upsertEvent, eventsFor, addSample, countSamples } from '../src/db.js';

function dir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hc-db-'));
}

test('schema is idempotent and keeps state across reopen', () => {
  const p = path.join(dir(), 'db.sqlite');
  const a = openDb(p);
  kvSet(a, 'cursor:base:aave', '12345');
  closeDb(a);
  const b = openDb(p);
  assert.equal(kvGet(b, 'cursor:base:aave'), '12345');
  const tables = b.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ['kv', 'rpc_cache', 'blocks', 'venue_events', 'samples', 'hypotheses', 'runs', 'docs', 'findings', 'niches', 'alerts', 'cycles']) {
    assert.ok(tables.includes(t), `missing table ${t}`);
  }
  closeDb(b);
});

test('the same event is stored once, and pricing fills in later', () => {
  const db = openDb(path.join(dir(), 'db.sqlite'));
  const base = { chain: 'base', venue: 'aave-v3', event: 'LiquidationCall', block: 100, txHash: '0xaa', logIndex: 3, address: '0xabc' };
  assert.equal(upsertEvent(db, { ...base, debtUsd: null, bonusUsd: null }), true);
  assert.equal(upsertEvent(db, { ...base, debtUsd: null, bonusUsd: null }), false);
  assert.equal(eventsFor(db, { venue: 'aave-v3' }).length, 1);
  assert.equal(upsertEvent(db, { ...base, debtUsd: 1000, bonusUsd: 50 }), true);
  const rows = eventsFor(db, { venue: 'aave-v3' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].bonus_usd, 50);
  closeDb(db);
});

test('samples are counted per hypothesis and metric', () => {
  const db = openDb(path.join(dir(), 'db.sqlite'));
  addSample(db, { hypothesisId: 'dex_gap', metric: 'spread_bps', value: 3.5, unit: 'bps' });
  addSample(db, { hypothesisId: 'dex_gap', metric: 'spread_bps', value: 4.5, unit: 'bps' });
  addSample(db, { hypothesisId: 'dex_gap', metric: 'other', value: 1 });
  assert.equal(countSamples(db, 'dex_gap', 'spread_bps'), 2);
  assert.equal(countSamples(db, 'dex_gap'), 3);
  assert.equal(addSample(db, { hypothesisId: 'x', metric: 'y', value: NaN }), null);
  closeDb(db);
});
