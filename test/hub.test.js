// PURPOSE: Test file that checks hub.test for honeycomb-research.
// The project loop hub: what this loop posts after a cycle, and the wire.
//
// Two stand-ins, each for one real thing:
//   - `doorsHub()` stands in for the hub's loop_event_write door (chronos-console
//     server/migrations/2026-12-14-project-loop.sql): project `research` may
//     write heartbeat, finding, rival_seen, plan, alert, status, and an
//     idempotency key is stored once.
//   - `fakePostgrest()` is a local node:http server that stands in for the
//     hub's PostgREST. The real client (`hubFromEnv` with the real global
//     fetch) talks to it over HTTP, so the exact path, headers and JSON body
//     are checked byte for byte.
// What neither proves: that the live hub accepts the key and grants the door
// to service_role. The owner proves that with `node src/cli.js hub`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openDb, closeDb, kvJson, setJson } from '../src/db.js';
import { hubFromEnv, idemKey, pendingEvents, postCycle, hubLine } from '../src/hub.js';

const JWT_KEY = `eyJ${'a'.repeat(30)}`; // shaped like a legacy JWT, not a real one
const NEW_KEY = `sb_secret_${'0'.repeat(30)}`; // shaped like a new secret key, not a real one
const KINDS = new Set(['heartbeat', 'finding', 'rival_seen', 'plan', 'alert', 'status']);

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-hub-'));
  const db = openDb(path.join(dir, 'db.sqlite'));
  const logs = [];
  const ctx = { db, now: Date.parse('2026-12-15T12:00:00Z'), log: (level, msg) => logs.push([level, msg]), fetchImpl: null };
  return { dir, db, ctx, logs };
}

function addFinding(db, id, planId = 'plan:aave-flash:uniswap-v3-500-to-uniswap-v3-3000') {
  db.prepare(`INSERT INTO findings (id, niche_key, title, summary, usd_per_month, samples, path, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, planId, 'Aave flash, 500 to 3000', 'Net 1.2 USD per trade over 31 samples', 140.5, 31, '/x/findings/a.md', '2026-12-15T11:00:00.000Z');
}

function addPlan(db, id, status) {
  db.prepare(`INSERT INTO plans (id, title, status, config_json, samples, median_usd, created_at, updated_at)
    VALUES (?, ?, ?, '{}', 12, -0.4, '2026-12-15T10:00:00Z', '2026-12-15T11:00:00Z')
    ON CONFLICT(id) DO UPDATE SET status = excluded.status`).run(id, `title of ${id}`, status);
}

function addRivals(dir, db) {
  const result = path.join(dir, 'ethereum-100-200.json');
  fs.writeFileSync(result, JSON.stringify({ rivals: [
    { address: '0xAbC0000000000000000000000000000000000001', events: 4, kind: 'bot', smallestDebtUsd: 120, impliedFloorUsd: 40 },
    { address: '0xabc0000000000000000000000000000000000002', events: 1 },
  ] }));
  setJson(db, 'rivals:last', { at: '2026-12-14T01:34:56.464Z', chain: 'ethereum', from_block: 100, to_block: 200, files: { result } });
}

function doorsHub({ refuseKinds = [] } = {}) {
  const rows = [];
  let next = 100;
  const calls = [];
  return {
    rows,
    calls,
    event: async (e) => {
      calls.push(e);
      if (refuseKinds.includes(e.kind)) return { ok: false, code: 'bad_field' };
      if (!KINDS.has(e.kind)) return { ok: false, code: 'kind_not_allowed' };
      if (!['live', 'shadow', 'mock'].includes(e.mode)) return { ok: false, code: 'bad_mode' };
      const seen = rows.find((r) => r.key === e.key);
      if (seen) return { ok: true, id: seen.id, duplicate: true };
      next += 1;
      rows.push({ id: next, ...e });
      return { ok: true, id: next, duplicate: false };
    },
  };
}

test('the hub is off without both names, and posts nothing', async () => {
  assert.equal(hubFromEnv({}), null);
  assert.equal(hubFromEnv({ HUB_SUPABASE_URL: 'https://x.supabase.co' }), null);
  assert.equal(hubFromEnv({ HUB_SUPABASE_KEY: JWT_KEY }), null);
  const { db, ctx } = setup();
  addFinding(db, 1);
  const res = await postCycle(ctx, { cycleId: 1, hub: null });
  assert.deepEqual(res, { off: true });
  assert.equal(hubLine(res), 'hub off: HUB_SUPABASE_URL and HUB_SUPABASE_KEY are not both set');
  assert.equal(kvJson(db, 'hub:posted', null), null, 'nothing recorded as posted');
  closeDb(db);
});

test('every key comes from a row this loop already keeps', () => {
  const { dir, db, ctx } = setup();
  addFinding(db, 7);
  addPlan(db, 'plan:morpho-liquidate', 'blocked');
  addRivals(dir, db);
  const keys = pendingEvents(ctx).map((e) => `${e.kind} ${e.key} ${e.mode}`);
  assert.deepEqual(keys, [
    'finding finding:7 shadow',
    'plan plan:morpho-liquidate:blocked shadow',
    'rival_seen rival:ethereum:100-200:0xabc0000000000000000000000000000000000001 live',
    'rival_seen rival:ethereum:100-200:0xabc0000000000000000000000000000000000002 live',
  ]);
  assert.equal(idemKey('x'.repeat(128)), 'x'.repeat(128));
  assert.match(idemKey('x'.repeat(129)), /^h:[0-9a-f]{64}$/);
  closeDb(db);
});

test('a re-run never duplicates: same keys, and the second cycle only beats', async () => {
  const { dir, db, ctx } = setup();
  addFinding(db, 1);
  addPlan(db, 'plan:aave-liquidate', 'simulating');
  addRivals(dir, db);
  const hub = doorsHub();
  const first = await postCycle(ctx, { cycleId: 11, hub });
  assert.equal(first.posted, 4);
  assert.equal(first.failed, 0);
  assert.ok(first.heartbeat, 'a heartbeat row id');
  assert.equal(hub.rows.filter((r) => r.kind === 'heartbeat').length, 1);
  assert.equal(hub.rows.find((r) => r.kind === 'heartbeat').key, 'heartbeat:cycle:11');

  const second = await postCycle(ctx, { cycleId: 12, hub });
  assert.equal(second.posted, 0);
  assert.deepEqual(hub.calls.slice(5).map((c) => c.kind), ['heartbeat'], 'only the new heartbeat is sent');

  // The local list is lost (a fresh database copy): the hub still stores each once.
  setJson(db, 'hub:posted', []);
  const third = await postCycle(ctx, { cycleId: 12, hub });
  assert.equal(third.posted, 0);
  assert.equal(third.duplicates, 4);
  assert.equal(hub.rows.length, 6, '4 events and 2 heartbeats, nothing twice');

  // A status change is new: one more plan event, nothing else.
  addPlan(db, 'plan:aave-liquidate', 'closed');
  const fourth = await postCycle(ctx, { cycleId: 13, hub });
  assert.equal(fourth.posted, 1);
  assert.equal(hub.rows.filter((r) => r.kind === 'plan').map((r) => r.key).join(' '),
    'plan:aave-liquidate:simulating plan:aave-liquidate:closed');
  closeDb(db);
});

test('a refused post is not marked posted and is sent again next cycle', async () => {
  const { db, ctx, logs } = setup();
  addFinding(db, 3);
  const res = await postCycle(ctx, { cycleId: 1, hub: doorsHub({ refuseKinds: ['finding'] }) });
  assert.equal(res.failed, 1);
  assert.ok(res.heartbeat, 'the heartbeat still goes');
  assert.ok(logs.some(([level, msg]) => level === 'warn' && /bad_field/.test(msg)));
  const hub = doorsHub();
  const again = await postCycle(ctx, { cycleId: 2, hub });
  assert.equal(again.posted, 1);
  assert.equal(hub.rows[0].key, 'finding:3');
  closeDb(db);
});

test('a failed cycle posts an error alert and a heartbeat that says so', async () => {
  const { db, ctx } = setup();
  const hub = doorsHub();
  await postCycle(ctx, { cycleId: 9, ok: false, error: 'rpc timeout', hub });
  const alert = hub.rows.find((r) => r.kind === 'alert');
  assert.equal(alert.severity, 'error');
  assert.equal(alert.key, 'alert:cycle:9');
  assert.equal(hub.rows.find((r) => r.kind === 'heartbeat').payload.ok, false);
  closeDb(db);
});

test('a hub that cannot be reached never throws out of the cycle', async () => {
  const { db, ctx } = setup();
  addFinding(db, 1);
  const down = hubFromEnv({ HUB_SUPABASE_URL: 'http://127.0.0.1:9', HUB_SUPABASE_KEY: JWT_KEY },
    async () => { throw new TypeError('fetch failed'); });
  const res = await postCycle(ctx, { cycleId: 1, hub: down });
  assert.equal(res.failed, 2);
  assert.equal(res.heartbeat, null);
  assert.deepEqual(kvJson(db, 'hub:posted', []), []);
  closeDb(db);
});

function fakePostgrest(routes) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      const route = routes[`${req.method} ${req.url}`];
      const [status, body] = typeof route === 'function' ? route(requests.at(-1)) : (route ?? [404, { message: 'no route' }]);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((done) => server.close(done)),
  })));
}

test('the real client over HTTP: path, apikey, Bearer and the exact body', async () => {
  let next = 500;
  const fake = await fakePostgrest({
    'POST /rest/v1/rpc/loop_event_write': () => { next += 1; return [200, { ok: true, id: next, duplicate: false }]; },
  });
  try {
    const { db, ctx } = setup();
    addFinding(db, 42);
    const hub = hubFromEnv({ HUB_SUPABASE_URL: `${fake.url}/`, HUB_SUPABASE_KEY: JWT_KEY }, globalThis.fetch);
    assert.ok(!JSON.stringify(hub).includes(JWT_KEY), 'the client never serialises the key');
    const res = await postCycle(ctx, { cycleId: 77, hub });
    assert.equal(res.posted, 1);
    assert.equal(res.heartbeat, 502);
    assert.equal(fake.requests.length, 2);
    for (const r of fake.requests) {
      assert.equal(r.method, 'POST');
      assert.equal(r.url, '/rest/v1/rpc/loop_event_write');
      assert.equal(r.headers.apikey, JWT_KEY);
      assert.equal(r.headers.authorization, `Bearer ${JWT_KEY}`);
      assert.equal(r.headers['content-type'], 'application/json');
    }
    const finding = fake.requests[0].body;
    assert.match(finding.p_correlation_id, /^[0-9a-f-]{36}$/);
    assert.deepEqual({ ...finding, p_correlation_id: 'x' }, {
      p_project: 'research',
      p_kind: 'finding',
      p_severity: 'info',
      p_mode: 'shadow',
      p_subject: 'plan survives in simulation: Aave flash, 500 to 3000',
      p_payload: {
        finding_id: 42, plan_id: 'plan:aave-flash:uniswap-v3-500-to-uniswap-v3-3000',
        title: 'Aave flash, 500 to 3000', summary: 'Net 1.2 USD per trade over 31 samples',
        usd_per_month: 140.5, samples: 31, file: 'a.md', found_at: '2026-12-15T11:00:00.000Z',
      },
      p_correlation_id: 'x',
      p_idempotency_key: 'finding:42',
    });
    assert.equal(fake.requests[1].body.p_kind, 'heartbeat');
    assert.equal(fake.requests[1].body.p_idempotency_key, 'heartbeat:cycle:77');
    closeDb(db);
  } finally {
    await fake.close();
  }
});

test('the real client over HTTP: a new secret key goes on apikey only, a refusal keeps its status', async () => {
  const fake = await fakePostgrest({
    'POST /rest/v1/rpc/loop_event_write': [401, { message: 'Invalid API key' }],
  });
  try {
    const hub = hubFromEnv({ HUB_SUPABASE_URL: fake.url, HUB_SUPABASE_KEY: NEW_KEY }, globalThis.fetch);
    await assert.rejects(
      hub.event({ kind: 'heartbeat', mode: 'live', subject: 'beat', key: 'k' }),
      (err) => err.code === 'http_401' && !String(err.message).includes(NEW_KEY),
    );
    assert.equal(fake.requests[0].headers.apikey, NEW_KEY);
    assert.equal(fake.requests[0].headers.authorization, undefined);
  } finally {
    await fake.close();
  }
});
