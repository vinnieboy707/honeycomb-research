// Figures of this moment, kept as history.
//
// Every report writes one row to stats_history and rewrites data/stats.json.
// Nothing is overwritten: the row is appended, so the change since the previous
// reading can always be shown, and a regression gate can compare the committed
// truth in data/stats.json against what the loop holds now.
//
// Measurement rule: a figure that cannot show n, the window, the source and a
// bound is stored with a refusal, never as a number.

import fs from 'node:fs';
import path from 'node:path';
import { nowIso } from './db.js';

export function statsPath(ctx) {
  return path.join(ctx.config.dataDir, 'stats.json');
}

export function testCountPath(ctx) {
  return path.join(ctx.config.dataDir, 'test-count.json');
}

// A measured block is valid only when all four parts are present.
export function measuredOk(m) {
  if (!m) return false;
  const n = Number(m.n);
  return Number.isFinite(n) && n > 0
    && String(m.window ?? '').trim() !== ''
    && String(m.source ?? '').trim() !== ''
    && String(m.bound ?? '').trim() !== '';
}

export function missingFields(m) {
  const out = [];
  if (!(Number(m?.n) > 0)) out.push('n');
  if (!String(m?.window ?? '').trim()) out.push('window');
  if (!String(m?.source ?? '').trim()) out.push('source');
  if (!String(m?.bound ?? '').trim()) out.push('bound');
  return out;
}

export function readTestCount(ctx) {
  try {
    const raw = JSON.parse(fs.readFileSync(testCountPath(ctx), 'utf8'));
    const n = Number(raw.count);
    return Number.isFinite(n) ? { count: n, at: raw.at ?? null, fail: Number(raw.fail ?? 0) } : null;
  } catch {
    return null;
  }
}

function figure(value, measured, name) {
  if (Number.isFinite(value) && measuredOk(measured)) {
    return { value, measured: { n: measured.n, window: measured.window, source: measured.source, bound: measured.bound }, refused: null };
  }
  const miss = missingFields(measured);
  return {
    value: null,
    measured: measured ?? null,
    refused: `refused: ${name} has no ${miss.length ? miss.join(', ') : 'measured value'}`,
  };
}

// state is the object collectState() returns, so the snapshot and the page can
// never disagree.
export function buildSnapshot(ctx, state) {
  const summary = state?.factsSummary ?? { facts: 0, docs: 0, byDoc: [] };
  const byDoc = Object.fromEntries((summary.byDoc ?? []).map((r) => [r.source_doc, r.n]));
  const tests = readTestCount(ctx);
  const plans = (state?.planRows ?? []).map((r) => {
    const p = r.plan;
    const measured = r.stats ? { n: r.stats.n, window: r.stats.window, source: r.stats.source, bound: r.stats.bound } : null;
    const fig = figure(p.net_per_trade_usd, measured, `${p.id} net per trade`);
    const blocked = p.status === 'blocked' && !Number.isFinite(p.net_per_trade_usd);
    return {
      id: p.id,
      title: p.title,
      status: p.status,
      verdict: p.status === 'closed' ? `closed: ${p.closed_reason ?? 'loses'}` : (p.verdict ?? p.status),
      samples: p.samples ?? 0,
      net_per_trade_usd: fig.value,
      usd_per_month: Number.isFinite(p.usd_per_month) ? p.usd_per_month : null,
      refused: blocked ? null : fig.refused,
      measured: fig.measured,
    };
  });

  const dex = state?.dex ?? {};
  const dexMeasured = dex.measured
    ? { n: dex.measured.n, window: dex.measured.window, source: dex.measured.source, bound: dex.measured.bound }
    : (Number.isFinite(dex.netMedian) && Number(dex.n) > 0
      ? { n: dex.n, window: null, source: null, bound: null }
      : null);
  const dexFig = figure(dex.netMedian, dexMeasured, 'DEX net');

  return {
    taken_at: nowIso(ctx.now ?? Date.now()),
    block: ctx.head ?? null,
    facts: { total: summary.facts ?? 0, documents: summary.docs ?? 0, by_document: byDoc },
    plans,
    dex: {
      net_bps: dexFig.value,
      gross_median_bps: Number.isFinite(dex.grossMedian) ? dex.grossMedian : null,
      fee_bps: Number.isFinite(dex.feeBps) ? dex.feeBps : null,
      samples: Number(dex.n ?? 0),
      closed: !!dex.closed,
      refused: dexFig.refused,
      measured: dexFig.measured,
    },
    tests: tests ? tests.count : null,
  };
}

export function appendHistory(ctx, snapshot) {
  ctx.db.prepare('INSERT INTO stats_history (taken_at, block, payload) VALUES (?, ?, ?)')
    .run(snapshot.taken_at, snapshot.block ?? null, JSON.stringify(snapshot));
}

export function historyRows(db, limit = 2) {
  return db.prepare('SELECT id, taken_at, block, payload FROM stats_history ORDER BY id DESC LIMIT ?')
    .all(limit)
    .map((r) => {
      let data = null;
      try {
        data = JSON.parse(r.payload);
      } catch {
        data = null;
      }
      return { id: r.id, taken_at: r.taken_at, block: r.block, data };
    });
}

function writeSnapshotFile(ctx, snapshot) {
  const file = statsPath(ctx);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);
  return file;
}

function fmt(n, digits = 4) {
  return Number.isFinite(n) ? Number(n).toFixed(digits) : 'none';
}

function change(now, before, digits = 0) {
  if (!Number.isFinite(now) || !Number.isFinite(before)) return 'refused: change needs both readings';
  const d = now - before;
  const sign = d > 0 ? '+' : d < 0 ? '' : '±';
  return `${sign}${d.toFixed(digits)}`;
}

// Last value plus the change since the previous reading.
export function sinceRows(now, before) {
  if (!before) return [];
  const rows = [];
  rows.push({
    label: 'facts',
    now: `${now.facts.total} from ${now.facts.documents} docs`,
    change: change(now.facts.total, before.facts.total),
  });
  if (Number.isFinite(now.tests) || Number.isFinite(before.tests)) {
    rows.push({ label: 'tests', now: `${now.tests ?? 'none'}`, change: change(now.tests, before.tests) });
  }
  rows.push({
    label: 'DEX net',
    now: Number.isFinite(now.dex.net_bps) ? `${fmt(now.dex.net_bps, 2)} bps n=${now.dex.samples}` : (now.dex.refused ?? 'refused: no reading'),
    change: Number.isFinite(now.dex.net_bps) && Number.isFinite(before.dex.net_bps)
      ? `${change(now.dex.net_bps, before.dex.net_bps, 2)} bps, n ${before.dex.samples} -> ${now.dex.samples}`
      : 'refused: change needs both readings',
  });
  const byId = new Map((before.plans ?? []).map((p) => [p.id, p]));
  for (const p of now.plans ?? []) {
    const b = byId.get(p.id);
    if (!b) {
      rows.push({ label: `plan ${p.id}`, now: Number.isFinite(p.net_per_trade_usd) ? `${fmt(p.net_per_trade_usd, 2)} USD/trade n=${p.samples}` : (p.refused ?? p.verdict), change: 'new' });
      continue;
    }
    const both = Number.isFinite(p.net_per_trade_usd) && Number.isFinite(b.net_per_trade_usd);
    rows.push({
      label: `plan ${p.id}`,
      now: Number.isFinite(p.net_per_trade_usd) ? `${fmt(p.net_per_trade_usd, 2)} USD/trade n=${p.samples}` : (p.refused ?? p.verdict),
      change: both
        ? `${change(p.net_per_trade_usd, b.net_per_trade_usd)} USD/trade, n ${b.samples} -> ${p.samples}`
        : 'refused: change needs both readings',
    });
  }
  return rows;
}

export function recordStats(ctx, state) {
  const snapshot = buildSnapshot(ctx, state);
  const prev = historyRows(ctx.db, 1)[0]?.data ?? null;
  appendHistory(ctx, snapshot);
  const file = writeSnapshotFile(ctx, snapshot);
  return { snapshot, previous: prev, since: sinceRows(snapshot, prev), file };
}

// The regression gate. One line per rule, with the two numbers it compared.
export function compareSnapshots(base, cur, { label = 'data/stats.json' } = {}) {
  const out = [];
  const add = (rule, ok, text) => out.push({ rule, ok, text });

  const bf = base.facts?.total ?? 0;
  const cf = cur.facts?.total ?? 0;
  add('facts total', cf >= bf, `${cf} facts now vs ${bf} in ${label}`);

  for (const [doc, n] of Object.entries(base.facts?.by_document ?? {})) {
    const now = cur.facts?.by_document?.[doc] ?? 0;
    add(`document ${doc}`, now > 0, `${now} facts now vs ${n} in ${label}`);
  }

  const curPlans = new Map((cur.plans ?? []).map((p) => [p.id, p]));
  for (const bp of base.plans ?? []) {
    const cp = curPlans.get(bp.id);
    if (!cp) {
      add(`plan ${bp.id} exists`, false, `missing now vs ${bp.verdict} (${fmt(bp.net_per_trade_usd, 2)} USD/trade) in ${label}`);
      continue;
    }
    add(`plan ${bp.id} exists`, true, `${cp.status} now vs ${bp.status} in ${label}`);

    const bNum = Number.isFinite(bp.net_per_trade_usd);
    const cNum = Number.isFinite(cp.net_per_trade_usd);
    if (bNum) {
      add(`plan ${bp.id} keeps a number`, cNum, cNum
        ? `${fmt(cp.net_per_trade_usd, 2)} USD/trade now vs ${fmt(bp.net_per_trade_usd, 2)} in ${label}`
        : `no number now (${cp.refused ?? cp.verdict}) vs ${fmt(bp.net_per_trade_usd, 2)} in ${label}`);
    }
    if (bNum && cNum) {
      const sameSamples = (cp.samples ?? 0) === (bp.samples ?? 0);
      const gotWorse = cp.net_per_trade_usd < bp.net_per_trade_usd - 1e-9;
      if (!sameSamples && gotWorse) {
        add(`plan ${bp.id} net per trade`, true,
          `worse but more samples: ${fmt(cp.net_per_trade_usd, 2)} now vs ${fmt(bp.net_per_trade_usd, 2)} in ${label}, n ${bp.samples} -> ${cp.samples} (allowed)`);
      } else if (!sameSamples) {
        add(`plan ${bp.id} net per trade`, true,
          `${fmt(cp.net_per_trade_usd, 2)} now vs ${fmt(bp.net_per_trade_usd, 2)} in ${label}, n ${bp.samples} -> ${cp.samples}`);
      } else {
        add(`plan ${bp.id} net per trade`, !gotWorse,
          `${fmt(cp.net_per_trade_usd, 2)} now vs ${fmt(bp.net_per_trade_usd, 2)} in ${label}, n ${bp.samples} unchanged`);
      }
    }
  }

  const bDex = base.dex ?? {};
  const cDex = cur.dex ?? {};
  if (Number.isFinite(bDex.net_bps) && Number.isFinite(cDex.net_bps)) {
    const sameN = (cDex.samples ?? 0) === (bDex.samples ?? 0);
    const moved = Math.abs(cDex.net_bps - bDex.net_bps) > 1e-9;
    add('dex net at same n', !(sameN && moved),
      `${fmt(cDex.net_bps, 2)} bps at n=${cDex.samples} now vs ${fmt(bDex.net_bps, 2)} bps at n=${bDex.samples} in ${label}`);
  } else {
    add('dex net at same n', true,
      `${Number.isFinite(cDex.net_bps) ? `${fmt(cDex.net_bps, 2)} bps` : 'no reading'} now vs ${Number.isFinite(bDex.net_bps) ? `${fmt(bDex.net_bps, 2)} bps` : 'no reading'} in ${label}`);
  }

  if (Number.isFinite(base.tests)) {
    const nowTests = Number.isFinite(cur.tests) ? cur.tests : null;
    add('test count', nowTests !== null && nowTests >= base.tests,
      nowTests === null ? `no test count recorded now vs ${base.tests} in ${label} (run npm test)` : `${nowTests} tests now vs ${base.tests} in ${label}`);
  }

  const bad = [];
  for (const p of cur.plans ?? []) {
    if (Number.isFinite(p.net_per_trade_usd) && !measuredOk(p.measured)) bad.push(`plan ${p.id}`);
  }
  if (Number.isFinite(cDex.net_bps) && !measuredOk(cDex.measured)) bad.push('dex net');
  add('measured fields', bad.length === 0,
    bad.length ? `no n, window, source or bound on: ${bad.join(', ')}` : 'every stored figure has n, window, source and bound');

  return out;
}

export function allOk(rows) {
  return rows.every((r) => r.ok);
}

export function formatRules(rows) {
  return rows.map((r) => `${r.ok ? 'PASS' : 'FAIL'} ${r.rule}: ${r.text}`).join('\n');
}

// Reads the committed snapshot (data/stats.json). Returns null only when the
// file does not exist; a file that exists but cannot be read or parsed throws
// an Error whose message starts "unreadable snapshot", so a corrupt file is
// never reported as a missing one.
export function loadSnapshot(ctx) {
  const file = statsPath(ctx);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw new Error(`unreadable snapshot at ${file}: ${err.message}`, { cause: err });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`unreadable snapshot at ${file}: ${err.message}`, { cause: err });
  }
}
