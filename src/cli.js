#!/usr/bin/env node
// Entry point. npm run research / research:once / report / serve / ingest.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { config, ensureDirs } from './config.js';
import { closeDb, openDb, kvGet } from './db.js';
import { defaultLog, makeContext, runCycle } from './cycle.js';
import { rankedBacklog, seedBacklog, seedBaseline } from './backlog.js';
import { ingestInbox } from './docs/inbox.js';
import { ingestAll, ingestBlockWindow, baseFeeGweiNow } from './ingest.js';
import { renderText, writeReport, collectState } from './report.js';
import { runDaemon } from './run.js';

const cmd = process.argv[2] ?? 'help';

function banner(res) {
  if (!res) return;
  console.log(`cycle ${res.cycleId}: head ${res.head}, base fee ${res.baseFeeGwei} gwei`);
  console.log(`events +${res.eventsNew}, docs +${res.docsIngested} (${res.claimsAdded} claims), rpc calls ${res.rpcCalls}`);
  if (res.hypothesis) console.log(`hypothesis ${res.hypothesis} -> ${res.status}: ${res.result?.notes ?? ''}`);
  if (res.niche) console.log(`NICHE: ${res.niche.name} = $${res.niche.usdPerMonth}/month`);
}

function withDb(fn) {
  ensureDirs(config);
  const db = openDb(config.dbPath);
  try {
    return fn(db);
  } finally {
    closeDb(db);
  }
}

async function main() {
  if (cmd === 'init') {
    ensureDirs(config);
    withDb((db) => {
      const seeded = seedBacklog(db);
      seedBaseline(db);
      const docs = ingestInbox(makeContext({ config, db }));
      console.log(`initialised ${config.dbPath}`);
      console.log(`backlog entries: ${seeded}, docs ingested: ${docs.ingested}, claims: ${docs.claimsAdded}`);
      console.log(`inbox: ${config.inboxDir}`);
    });
    const report = withDb((db) => writeReport(makeContext({ config, db })));
    console.log(renderText(makeContext({ config, db: openDb(config.dbPath) }), report.state));
    return;
  }

  if (cmd === 'run') {
    await runDaemon(config);
    return;
  }

  if (cmd === 'cycle' || cmd === 'research:once') {
    ensureDirs(config);
    const db = openDb(config.dbPath);
    try {
      const res = await runCycle(makeContext({ config, db }));
      banner(res);
      const state = collectState(makeContext({ config, db }));
      console.log(renderText(ctxFor(db), state));
    } finally {
      closeDb(db);
    }
    return;
  }

  if (cmd === 'ingest') {
    ensureDirs(config);
    const db = openDb(config.dbPath);
    try {
      const ctx = makeContext({ config, db });
      ctx.head = await ctx.rpcFor('base').blockNumber();
      await ingestBlockWindow(ctx);
      ctx.baseFeeGwei = baseFeeGweiNow(ctx);
      const ing = await ingestAll(ctx);
      const docs = ingestInbox(ctx);
      writeReport(ctx);
      console.log(`head ${ctx.head}, base fee ${ctx.baseFeeGwei} gwei, new events ${ing.newEvents}, docs ${docs.ingested} (${docs.claimsAdded} claims)`);
    } finally {
      closeDb(db);
    }
    return;
  }

  if (cmd === 'report') {
    ensureDirs(config);
    const db = openDb(config.dbPath);
    try {
      const ctx = makeContext({ config, db });
      ctx.head = null;
      const last = db.prepare('SELECT * FROM cycles ORDER BY id DESC LIMIT 1').get();
      ctx.head = last?.head_block ?? null;
      ctx.baseFeeGwei = last?.base_fee_gwei ?? null;
      const out = writeReport(ctx);
      console.log(renderText(ctx, collectState(ctx)));
      console.log(`html: ${out.htmlPath}`);
    } finally {
      closeDb(db);
    }
    return;
  }

  if (cmd === 'serve') {
    const dir = path.dirname(config.reportPath);
    fs.mkdirSync(dir, { recursive: true });
    const types = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.md': 'text/plain; charset=utf-8' };
    const server = http.createServer((req, res) => {
      const url = (req.url || '/').split('?')[0];
      const rel = url === '/' ? path.basename(config.reportPath) : url.replace(/^\/+/, '');
      const file = path.join(dir, rel);
      if (!file.startsWith(dir)) {
        res.writeHead(403).end('no');
        return;
      }
      fs.readFile(file, (err, data) => {
        if (err) {
          res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
          return;
        }
        res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(data);
      });
    });
    server.listen(config.reportPort, '0.0.0.0', () => {
      console.log(`report served on http://0.0.0.0:${config.reportPort}/ (open it from the phone on the same Wi-Fi)`);
      console.log(`file: ${config.reportPath}`);
    });
    return;
  }

  if (cmd === 'backlog') {
    withDb((db) => {
      seedBacklog(db);
      const rows = rankedBacklog(db);
      console.log(`ranked backlog (${rows.length})`);
      for (const h of rows) {
        console.log(`${String(h.priority).padStart(3)}  ${h.status.padEnd(10)} ${h.id.padEnd(26)} ${h.title}`);
      }
    });
    return;
  }

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(`honeycomb research loop

  node src/cli.js init      seed backlog + read inbox + write first report
  node src/cli.js cycle     run one cycle now
  node src/cli.js run       long-lived loop (used by systemd)
  node src/cli.js ingest    read chain data only
  node src/cli.js report    print the report summary, rewrite the page
  node src/cli.js serve     serve the report page on port ${config.reportPort}
  node src/cli.js backlog   print the ranked backlog

Everything is read-only: no transactions, no keys, no spend.`);
    return;
  }

  console.error(`unknown command: ${cmd} (try: node src/cli.js help)`);
  process.exitCode = 1;
}

function ctxFor(db) {
  const ctx = makeContext({ config, db });
  const last = db.prepare('SELECT * FROM cycles ORDER BY id DESC LIMIT 1').get();
  ctx.head = last?.head_block ?? null;
  ctx.baseFeeGwei = last?.base_fee_gwei ?? null;
  return ctx;
}

main().catch((err) => {
  defaultLog('error', err.stack ?? err.message);
  process.exitCode = 1;
});

export { kvGet };
