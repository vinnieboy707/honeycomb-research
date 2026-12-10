// Ranked backlog: load the seed file once, then order by priority.

import fs from 'node:fs';
import path from 'node:path';
import { root } from './config.js';
import { nowIso } from './db.js';

export const BACKLOG_FILE = path.join(root, 'data', 'backlog.sample.json');
export const BASELINE_FILE = path.join(root, 'data', 'baseline.json');

export function loadBacklog(file = BACKLOG_FILE) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data) ? data : data.hypotheses ?? [];
  } catch {
    return [];
  }
}

export function seedBacklog(db, file = BACKLOG_FILE) {
  const items = loadBacklog(file);
  let added = 0;
  for (const h of items) {
    if (!h.id || !h.title) continue;
    const exists = db.prepare('SELECT id FROM hypotheses WHERE id = ?').get(h.id);
    if (exists) continue;
    db.prepare(`INSERT INTO hypotheses (id, title, thread, kind, test_key, priority, status, source, created_at, updated_at)
      VALUES (?, ?, ?, 'code', ?, ?, 'open', ?, ?, ?)`).run(
      h.id, h.title, h.thread ?? h.id, h.test_key ?? h.testKey ?? h.id, h.priority ?? 50,
      h.source ?? 'seed backlog', nowIso(), nowIso(),
    );
    added += 1;
  }
  return added;
}

export function seedBaseline(db, file = BASELINE_FILE) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
      .run('baseline', JSON.stringify(data), nowIso());
    return data;
  } catch {
    return null;
  }
}

export function pickNext(db) {
  const open = db.prepare("SELECT * FROM hypotheses WHERE status = 'open' ORDER BY priority ASC, created_at ASC LIMIT 1").get();
  if (open) return open;
  return db.prepare("SELECT * FROM hypotheses WHERE status = 'collecting' ORDER BY priority ASC, updated_at ASC LIMIT 1").get() ?? null;
}

export function rankedBacklog(db) {
  return db.prepare(`SELECT * FROM hypotheses
    ORDER BY CASE status
      WHEN 'open' THEN 0 WHEN 'collecting' THEN 1 WHEN 'confirmed' THEN 2
      WHEN 'monitoring' THEN 3 WHEN 'found' THEN 4 WHEN 'blocked' THEN 5 ELSE 6 END,
      priority ASC`).all();
}
