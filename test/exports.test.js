// PURPOSE: Test file that checks exports.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, closeDb, kvNum, samplesFor, addSample, SCHEMA_VERSION } from '../src/db.js';
import { hostOf, planGapMs, drpcKeyedRpc, methodRefusal, PAID_NETWORKS, FREE_BOUNDS } from '../src/drpc.js';
import { toHex, fromHex, hexToBigInt, FORBIDDEN_PREFIXES } from '../src/rpc.js';
import { docHeader, sentences, extractFacts, factId } from '../src/facts.js';
import { percentile, round, gwei } from '../src/stats.js';
import { sqrtToPrice } from '../src/simulate.js';
import { baseVenues, STABLES } from '../src/venues.js';
import { seedBacklog, rankedBacklog, seedBaseline } from '../src/backlog.js';
import { splitSentences } from '../src/docs/claims.js';
import { listInboxFiles } from '../src/docs/inbox.js';
import { SUPPORTED_EXTENSIONS } from '../src/docs/extract.js';
import { ensureDirs } from '../src/config.js';
import { REQUIRED } from '../src/measure.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hc-exp-'));

test('db exports: kvNum parses numbers or returns the fallback; samplesFor filters by metric; SCHEMA_VERSION is 1', () => {
  assert.equal(SCHEMA_VERSION, 1);
  const db = openDb(path.join(tmp(), 'db.sqlite'));
  try {
    assert.equal(kvNum(db, 'missing', 7), 7);
    db.prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)').run('count', '42', new Date().toISOString());
    assert.equal(kvNum(db, 'count'), 42);
    addSample(db, { hypothesisId: 'h1', metric: 'net', value: 1.5 });
    addSample(db, { hypothesisId: 'h1', metric: 'gap', value: 2.5 });
    assert.equal(samplesFor(db, 'h1', 'net').length, 1);
    assert.equal(samplesFor(db, 'h1').length, 2);
  } finally { closeDb(db); }
});

test('drpc exports: hostOf drops the key; planGapMs reads the plan table; drpcKeyedRpc refuses bad input', () => {
  assert.equal(hostOf('https://lb.drpc.live/base/SECRETKEY123'), 'lb.drpc.live/base');
  assert.equal(hostOf('not a url'), 'invalid-url');
  assert.deepEqual(planGapMs('free'), { ok: true, requestsPerSecond: 25, gapMs: 40 });
  assert.equal(planGapMs('pro').gapMs, 3.33);
  assert.deepEqual(planGapMs('enterprise'), { ok: false, reason: 'rate_unstated' });
  assert.deepEqual(planGapMs('unknown'), { ok: false, reason: 'plan_unread' });
  assert.equal(drpcKeyedRpc('solana', 'key').reason, 'network_unset');
  assert.equal(drpcKeyedRpc('base', '  ').reason, 'drpc_key_unset');
  const r = drpcKeyedRpc('base', 'abc123', { plan: 'free' });
  assert.equal(r.ok, true);
  assert.equal(r.host, 'lb.drpc.live/base');
  assert.equal(r.bounds, FREE_BOUNDS);
  assert.equal(r.host, 'lb.drpc.live/base');
  assert.ok(!r.host.includes('abc123'), 'the printed host must not hold the key');
  assert.equal(hostOf(r.url), 'lb.drpc.live/base');
  assert.ok(PAID_NETWORKS.includes('base'));
  assert.equal(methodRefusal('eth_blockNumber').ok, true);
  assert.equal(methodRefusal('eth_sendRawTransaction').reason, 'paid_tier_method');
});

test('rpc exports: hex round trip and bigint parse; forbidden prefixes guard writes', () => {
  assert.equal(toHex(255), '0xff');
  assert.equal(fromHex('0xff'), 255);
  assert.ok(Number.isNaN(fromHex('255')));
  assert.equal(hexToBigInt('0x10'), 16n);
  assert.equal(hexToBigInt('0x'), 0n);
  assert.equal(hexToBigInt('nope'), null);
  assert.ok(FORBIDDEN_PREFIXES.includes('eth_send'));
});

test('facts exports: docHeader reads the header, sentences filters short lines, extractFacts keeps only supported kinds', () => {
  const doc = 'venue: aave-v3\nchain: base\n\nAave V3 charges a flash loan fee of 5 bps on Base.\n\nShort line.\n';
  assert.deepEqual(docHeader(doc), { venue: 'aave-v3', chain: 'base' });
  const s = sentences(doc);
  assert.ok(s.some((x) => /flash loan fee of 5 bps/.test(x)));
  assert.ok(s.every((x) => x.length >= 20));
  const facts = extractFacts(doc, { source: 'test-doc' });
  assert.ok(facts.length >= 1);
  assert.equal(facts[0].source_doc, 'test-doc');
  assert.ok(facts[0].source_quote.length >= 20);
  assert.ok(factId(facts[0]).length > 0);
});

test('stats exports: percentile, round and gwei return exact values or null', () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 100), 5);
  assert.equal(percentile([1, 2, 3, 4, 100], 50), 3);
  assert.equal(percentile([], 50), null);
  assert.equal(round(1.23456, 2), 1.23);
  assert.equal(round(NaN), null);
  assert.equal(gwei(1.5), '1.50000 gwei');
  assert.equal(gwei(undefined), 'n/a');
});

test('simulate and venues exports: sqrtToPrice squares the sqrt price; baseVenues has the three read-only venues', () => {
  assert.equal(sqrtToPrice({ sqrtP: 2 }), 4);
  assert.equal(baseVenues.length, 3);
  assert.deepEqual(baseVenues.map((v) => v.key), ['aave-v3', 'morpho-blue', 'compound-v3']);
  for (const v of baseVenues) {
    assert.equal(v.chain, 'base');
    assert.match(v.address, /^0x[0-9a-fA-F]{40}$/);
    assert.match(v.topic0, /^0x[0-9a-f]{64}$/);
    assert.equal(typeof v.decode, 'function');
  }
  assert.equal(STABLES.get('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'), 'USDC');
});

test('backlog exports: seedBacklog is idempotent, rankedBacklog orders open first, seedBaseline stores kv', () => {
  const dir = tmp();
  const seed = path.join(dir, 'seed.json');
  fs.writeFileSync(seed, JSON.stringify([
    { id: 'h-open', title: 'Open one', priority: 20 },
    { id: 'h-blocked', title: 'Blocked one', priority: 1 },
  ]));
  const baseline = path.join(dir, 'baseline.json');
  fs.writeFileSync(baseline, JSON.stringify({ facts: 3 }));
  const db = openDb(path.join(dir, 'db.sqlite'));
  try {
    assert.equal(seedBacklog(db, seed), 2);
    assert.equal(seedBacklog(db, seed), 0);
    db.prepare("UPDATE hypotheses SET status = 'blocked' WHERE id = 'h-blocked'").run();
    const ranked = rankedBacklog(db);
    assert.deepEqual(ranked.map((r) => r.id), ['h-open', 'h-blocked']);
    assert.deepEqual(seedBaseline(db, baseline), { facts: 3 });
    assert.equal(kvNum(db, 'baseline', null), null);
  } finally { closeDb(db); }
});

test('doc pipeline exports: splitSentences keeps real sentences, listInboxFiles skips unsupported files, ensureDirs creates dirs', () => {
  const claims = splitSentences('Aave V3 charges five basis points for a flash loan.\n\nSecond sentence has enough length to pass the filter.');
  assert.equal(claims.length, 2);
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'a.md'), '# doc\n');
  fs.writeFileSync(path.join(dir, 'b.exe'), 'skip');
  fs.writeFileSync(path.join(dir, '.hidden.md'), 'skip');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'c.txt'), 'nested');
  assert.deepEqual(listInboxFiles(dir).map((p) => path.basename(p)), ['a.md', 'c.txt']);
  assert.ok(SUPPORTED_EXTENSIONS.includes('.pdf'));
  const target = path.join(tmp(), 'root');
  ensureDirs({ dataDir: path.join(target, 'data'), dbPath: path.join(target, 'db.sqlite'), reportPath: path.join(target, 'out', 'report.html'), findingsDir: path.join(target, 'findings'), inboxDir: path.join(target, 'inbox') });
  for (const d of ['data', 'out', 'findings', 'inbox']) assert.ok(fs.existsSync(path.join(target, d)), `ensureDirs missed ${d}`);
});

test('measure export REQUIRED lists the four parts in order', () => {
  assert.deepEqual(REQUIRED, ['n', 'window', 'source', 'bound']);
});
