#!/usr/bin/env node
// Entry point. npm run research / research:once / report / serve / ingest.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { config, ensureDirs } from './config.js';
import { closeDb, nowIso, openDb } from './db.js';
import { hubLine, postCycle } from './hub.js';
import { defaultLog, makeContext, runCycle } from './cycle.js';
import { rankedBacklog, seedBacklog, seedBaseline } from './backlog.js';
import { ingestInbox } from './docs/inbox.js';
import { DOCS_DIR, ingestFactDocs, registrySummary, allFacts } from './facts.js';
import { composePlans, rankedPlans, evaluatePlans, fundingAsk } from './plans.js';
import { ingestAll, ingestBlockWindow, baseFeeGweiNow } from './ingest.js';
import { renderText, writeReport, collectState, whyNoPlans } from './report.js';
import { loadSnapshot, statsPath } from './statsnap.js';
import { runDaemon } from './run.js';
import { CHAIN_KEYS, loadLastRivals, renderSummary, runRivals } from './rivals.js';
export { hostOf } from './drpc.js';

const cmd = process.argv[2] ?? 'help';

// Flags for the rivals command. Every flag is optional; the defaults scan the
// last four days on Ethereum mainnet.
const NUMERIC_FLAGS = {
  '--days': 'days', '--from': 'fromBlock', '--to': 'toBlock', '--chunk': 'chunk',
  '--gap': 'gap', '--retries': 'retries', '--max-calls': 'maxCalls',
};
const TEXT_FLAGS = { '--chain': 'chain', '--out': 'outDir', '--md': 'mdFile', '--rpc': 'rpc', '--log-rpc': 'logRpc' };

function parseRivalsFlags(argv) {
  const out = { pools: null, last: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = () => argv[(i += 1)];
    if (flag === '--pools') {
      out.pools = String(value() ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      continue;
    }
    if (flag === '--last') {
      out.last = true;
      continue;
    }
    if (NUMERIC_FLAGS[flag]) {
      const n = Number(value());
      if (!Number.isFinite(n) || n < 0) throw new Error(`${flag} needs a number, got ${argv[i]}`);
      out[NUMERIC_FLAGS[flag]] = n;
      continue;
    }
    if (TEXT_FLAGS[flag]) {
      const v = value();
      if (!v) throw new Error(`${flag} needs a value`);
      out[TEXT_FLAGS[flag]] = v;
      continue;
    }
    throw new Error(`unknown option ${flag} (try: node src/cli.js help)`);
  }
  return out;
}

function banner(res) {
  if (!res) return;
  console.log(`cycle ${res.cycleId}: head ${res.head}, base fee ${res.baseFeeGwei} gwei, rpc calls ${res.rpcCalls}`);
  console.log(`events +${res.eventsNew}, docs +${res.docsIngested}, facts +${res.facts.facts}`);
  console.log(`plans: ${res.plans.total} composed, ${res.plans.samples} samples taken, top ${res.plans.top ?? 'none'} (${res.plans.topStatus ?? 'n/a'})`);
  if (res.dex?.sentence) console.log(res.dex.sentence);
  if (res.fundingAsk) console.log(`FUNDING ASK: $${res.fundingAsk.usd} for ${res.fundingAsk.plan}`);
}

// A command that reads or prints the registry must first register any document
// that arrived since the last cycle (a fresh clone, or a git pull). This is the
// fix for a page that said "FACTS 0 from 0 docs" while the docs were on disk.
function ingestDocs(ctx) {
  return ingestFactDocs(ctx);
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
      const ctx = makeContext({ config, db });
      const docs = ingestInbox(ctx);
      const factIngest = ingestFactDocs(ctx);
      const composed = composePlans(ctx);
      const summary = registrySummary(db);
      console.log(`initialised ${config.dbPath}`);
      console.log(`facts: ${summary.facts} from ${summary.docs} documents (${factIngest.facts} new this run)`);
      console.log(`plans composed: ${composed.length}, blocked: ${db.prepare("SELECT COUNT(*) AS n FROM plans WHERE status = 'blocked'").get().n}`);
      console.log(`backlog entries: ${seeded}, docs ingested: ${docs.ingested}, claims: ${docs.claimsAdded}`);
      console.log(`reference docs: ${DOCS_DIR}, inbox: ${config.inboxDir}`);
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
      const ctx = makeContext({ config, db });
      const res = await runCycle(ctx);
      banner(res);
      const hub = await postCycle(ctx, { cycleId: res.cycleId });
      if (!hub.off) console.log(hubLine(hub));
      const state = collectState(makeContext({ config, db }));
      console.log(renderText(ctxFor(db), state));
    } finally {
      closeDb(db);
    }
    return;
  }

  if (cmd === 'hub') {
    // Post what is new to the project loop hub and one heartbeat, without a
    // cycle. The owner's one-command proof that the hub hears this loop.
    ensureDirs(config);
    const db = openDb(config.dbPath);
    try {
      const res = await postCycle(makeContext({ config, db }), { cycleId: `manual-${nowIso()}` });
      console.log(hubLine(res));
      if (!res.off && (res.failed > 0 || res.heartbeat === null)) process.exitCode = 1;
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
      const ing = ingestDocs(ctx);
      if (ing.facts > 0) console.log(`facts +${ing.facts} from ${ing.docs} new document(s) before the report`);
      ctx.head = null;
      const last = db.prepare('SELECT * FROM cycles ORDER BY id DESC LIMIT 1').get();
      ctx.head = last?.head_block ?? null;
      ctx.baseFeeGwei = last?.base_fee_gwei ?? null;
      // Plans are built from the facts just registered, so the top line and the
      // FACTS line describe one registry, read once.
      composePlans(ctx);
      evaluatePlans(ctx);
      const state = collectState(ctx);
      const out = writeReport(ctx, state);
      console.log(renderText(ctx, state));
      console.log(`html: ${out.htmlPath}`);
    } finally {
      closeDb(db);
    }
    return;
  }

  if (cmd === 'serve') {
    // Register any new reference document and rebuild the page before serving it.
    withDb((db) => {
      const ctx = makeContext({ config, db });
      ingestDocs(ctx);
      composePlans(ctx);
      evaluatePlans(ctx);
      writeReport(ctx);
    });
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

  if (cmd === 'facts') {
    withDb((db) => {
      ingestDocs(makeContext({ config, db }));
      const s = registrySummary(db);
      console.log(`fact registry: ${s.facts} facts from ${s.docs} documents`);
      for (const [k, n] of Object.entries(s.byKind)) console.log(`  ${k.padEnd(14)} ${n}`);
      console.log('');
      for (const f of allFacts(db)) {
        console.log(`${f.kind.padEnd(13)} ${String(f.name).padEnd(16)} ${String(f.value).slice(0, 44).padEnd(46)} ${f.source_doc}`);
      }
    });
    return;
  }

  if (cmd === 'plans') {
    withDb((db) => {
      ingestDocs(makeContext({ config, db }));
      // Compose first, then evaluate: without this step a fresh pull printed
      // "plans (0)" and nothing else.
      composePlans(makeContext({ config, db }));
      evaluatePlans(makeContext({ config, db }));
      const rows = rankedPlans(db);
      console.log(`plans (${rows.length})`);
      if (rows.length === 0) console.log(`  ${whyNoPlans(collectState(makeContext({ config, db })))}`);
      for (const p of rows) {
        const net = Number.isFinite(p.net_per_trade_usd) ? `$${Number(p.net_per_trade_usd).toFixed(4)}/trade` : 'no net yet';
        const mo = Number.isFinite(p.usd_per_month) ? `$${Number(p.usd_per_month).toFixed(2)}/mo` : '';
        console.log(`  [${p.status}] ${p.id}`);
        console.log(`      ${net} ${mo} n=${p.samples}${p.closed_reason ? ` — ${p.closed_reason}` : ''}${p.blocked_on ? ` — blocked on ${p.blocked_on}` : ''}`);
      }
      const ask = fundingAsk(db);
      console.log(ask ? `FUNDING ASK: $${Number(ask.funding_ask_usd).toFixed(2)} for ${ask.id}` : 'FUNDING ASK: none yet');
    });
    return;
  }

  if (cmd === 'stats') {
    withDb((db) => {
      const ctx = makeContext({ config, db });
      ingestDocs(ctx);
      const last = db.prepare('SELECT * FROM cycles ORDER BY id DESC LIMIT 1').get();
      ctx.head = last?.head_block ?? null;
      ctx.baseFeeGwei = last?.base_fee_gwei ?? null;
      let snap;
      try {
        snap = loadSnapshot(ctx);
      } catch (err) {
        console.error(`FAIL ${err.message}`);
        process.exitCode = 1;
        return;
      }
      if (!snap) {
        console.log(`no snapshot yet at ${statsPath(ctx)} — run one cycle`);
        return;
      }
      console.log(`snapshot ${snap.taken_at} at block ${snap.block ?? 'n/a'}`);
      console.log(`facts ${snap.facts.total} from ${snap.facts.documents} documents`);
      for (const p of snap.plans) {
        const net = Number.isFinite(p.net_per_trade_usd) ? `$${Number(p.net_per_trade_usd).toFixed(2)}/trade` : (p.refused ?? 'no number');
        console.log(`  [${p.status}] ${p.id}: ${net} n=${p.samples}`);
      }
      const dex = Number.isFinite(snap.dex.net_bps) ? `${Number(snap.dex.net_bps).toFixed(2)} bps n=${snap.dex.samples}` : (snap.dex.refused ?? 'no reading');
      console.log(`DEX net ${dex}${snap.dex.closed ? ' (closed)' : ''}`);
      console.log(`tests ${snap.tests ?? 'not recorded'}`);
      console.log(`history rows: ${db.prepare('SELECT COUNT(*) AS n FROM stats_history').get().n}`);
    });
    return;
  }

  if (cmd === 'rivals') {
    ensureDirs(config);
    const opts = parseRivalsFlags(process.argv.slice(3));
    const db = openDb(config.dbPath);
    try {
      if (opts.last) {
        const last = loadLastRivals({ db });
        console.log(last ? JSON.stringify(last, null, 2) : 'no rivals reading yet: run node src/cli.js rivals --chain ethereum --days 1');
        return;
      }
      const chainKey = opts.chain ?? 'ethereum';
      if (opts.rpc) {
        if (!config.chains[chainKey]) throw new Error(`chain ${chainKey} is not configured (use ${CHAIN_KEYS.join(' or ')})`);
        config.chains[chainKey].rpc = opts.rpc;
      }
      const ctx = makeContext({ config, db });
      ctx.budget = { max: Number.isFinite(opts.maxCalls) ? opts.maxCalls : Infinity, used: 0 };
      const res = await runRivals(ctx, {
        chain: chainKey,
        days: opts.days,
        logRpc: opts.logRpc,
        fromBlock: opts.fromBlock,
        toBlock: opts.toBlock,
        chunk: opts.chunk,
        gap: opts.gap,
        retries: opts.retries,
        pools: opts.pools,
        outDir: opts.outDir,
        mdFile: opts.mdFile,
        log: (m) => console.log(`  ${m}`),
      });
      console.log(renderSummary(res));
      console.log(`rpc calls ${ctx.budget.used}`);
      if (res.events < 10) console.log(`SAMPLE too small for a conclusion: ${res.events} events (< 10).`);
      if (res.failures.length > 0) {
        console.error(`FAILED ${res.failures.length} read(s): the counts above are a lower bound, not the whole window.`);
        process.exitCode = 1;
      }
    } finally {
      closeDb(db);
    }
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
  node src/cli.js facts     print the fact registry
  node src/cli.js plans     print the ranked plans and the funding ask
  node src/cli.js stats     print the stats snapshot and the history count
  node src/cli.js backlog   print the ranked backlog
  node src/cli.js hub       post new findings, plans, rivals and a heartbeat to
                            the project loop hub (off without HUB_SUPABASE_URL
                            and HUB_SUPABASE_KEY)
  node src/cli.js rivals    read rivals' Aave V3 liquidations and write RIVALS.md
                            --chain ethereum|base --days 4 --from N --to N
                            --pools a,b --chunk N --gap MS --rpc URL
                            --log-rpc URL --md FILE --out DIR --max-calls N --last

Everything is read-only: no transactions, no wallet keys, no spend. The one key it
may hold, HUB_SUPABASE_KEY, only posts events to the hub.`);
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
