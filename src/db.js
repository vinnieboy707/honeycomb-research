import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  try {
    DatabaseSync = require('better-sqlite3');
  } catch {
    throw new Error('No SQLite driver. Use Node >= 22.13 (node:sqlite) or run: npm install better-sqlite3');
  }
}

export const SCHEMA_VERSION = 1;

export function openDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  const schemaPath = path.join(here, 'sql', 'schema.sql');
  db.exec(fs.readFileSync(schemaPath, 'utf8'));
  migrate(db);
  const set = db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at');
  set.run('schema_version', String(SCHEMA_VERSION), nowIso());
  return db;
}

// Add columns that an older database may not have yet. Data is kept.
function migrate(db) {
  const ensure = (table, cols) => {
    const existing = db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
    for (const [name, type] of Object.entries(cols)) {
      if (!existing.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
  };
  ensure('niches', {
    hypothesis_id: 'TEXT', test_key: 'TEXT', sampler_key: 'TEXT', thread: 'TEXT',
  });

  // Defect fix: the DEX thread used to store a spread with no fees in it and
  // call it "gap". Those rows are gross. Relabel them once; new rows are
  // written as gross_spread_bps from the start.
  const relabelled = db.prepare("SELECT value FROM kv WHERE key = 'dex_relabelled' AND value = '1'").get();
  if (!relabelled) {
    db.exec("UPDATE samples SET metric = 'gross_spread_bps' WHERE hypothesis_id = 'dex_gap' AND metric = 'spread_bps'");
    db.prepare("INSERT INTO kv (key, value, updated_at) VALUES ('dex_relabelled', '1', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(nowIso());
  }
}

export function nowIso(now = Date.now()) {
  return new Date(now).toISOString();
}

export function kvGet(db, key) {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function kvSet(db, key, value) {
  db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
    .run(key, value === null || value === undefined ? null : String(value), nowIso());
}

export function kvNum(db, key, fallback = null) {
  const v = kvGet(db, key);
  if (v === null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function kvJson(db, key, fallback = null) {
  const v = kvGet(db, key);
  if (!v) return fallback;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
}

export function setJson(db, key, obj) {
  kvSet(db, key, JSON.stringify(obj));
}

export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export function addSample(db, { hypothesisId, metric, value, unit = null, chain = null, block = null, meta = null, at = nowIso() }) {
  if (!Number.isFinite(value)) return null;
  return db.prepare('INSERT INTO samples (hypothesis_id, metric, value, unit, chain, block, at, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(hypothesisId, metric, value, unit, chain, block, at, meta ? JSON.stringify(meta) : null);
}

export function samplesFor(db, hypothesisId, metric = null) {
  if (metric) {
    return db.prepare('SELECT value, at, block, meta_json FROM samples WHERE hypothesis_id = ? AND metric = ? ORDER BY id').all(hypothesisId, metric);
  }
  return db.prepare('SELECT metric, value, at, block, meta_json FROM samples WHERE hypothesis_id = ? ORDER BY id').all(hypothesisId);
}

export function countSamples(db, hypothesisId, metric = null) {
  if (metric) {
    return db.prepare('SELECT COUNT(*) AS n FROM samples WHERE hypothesis_id = ? AND metric = ?').get(hypothesisId, metric).n;
  }
  return db.prepare('SELECT COUNT(*) AS n FROM samples WHERE hypothesis_id = ?').get(hypothesisId).n;
}

export function upsertEvent(db, e) {
  const res = db.prepare(`INSERT INTO venue_events (chain, venue, event, block, block_ts, tx_hash, log_index, address, debt_usd, bonus_usd, data_json, seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chain, tx_hash, log_index) DO UPDATE SET debt_usd=excluded.debt_usd, bonus_usd=excluded.bonus_usd, data_json=excluded.data_json
    WHERE venue_events.debt_usd IS NULL AND excluded.debt_usd IS NOT NULL`).run(
    e.chain, e.venue, e.event, e.block, e.blockTs ?? null, e.txHash, e.logIndex, e.address,
    e.debtUsd ?? null, e.bonusUsd ?? null, e.dataJson ?? null, nowIso(),
  );
  return Number(res.changes) > 0;
}

export function eventsFor(db, { venue = null, sinceBlock = 0 } = {}) {
  if (venue) return db.prepare('SELECT * FROM venue_events WHERE venue = ? AND block >= ? ORDER BY block').all(venue, sinceBlock);
  return db.prepare('SELECT * FROM venue_events WHERE block >= ? ORDER BY block').all(sinceBlock);
}

export function recordRun(db, run) {
  return db.prepare('INSERT INTO runs (hypothesis_id, started_at, finished_at, status, metric, value, unit, sample_count, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(run.hypothesisId, run.startedAt, run.finishedAt, run.status, run.metric ?? null, run.value ?? null, run.unit ?? null, run.sampleCount ?? 0, run.detail ? JSON.stringify(run.detail) : null);
}

export function closeDb(db) {
  try {
    db.close();
  } catch {
    /* ignore */
  }
}
