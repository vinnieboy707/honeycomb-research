// PURPOSE: Long-lived loop. systemd starts this, it survives reboots, and it resumes on.
// Long-lived loop. systemd starts this, it survives reboots, and it resumes on
// the persisted schedule instead of repeating work.

import { ensureDirs } from './config.js';
import { closeDb, kvGet, kvSet, nowIso, openDb } from './db.js';
import { defaultLog, makeContext, runCycle } from './cycle.js';
import { hubLine, postCycle } from './hub.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sleepInChunks(ms, isStopping) {
  const end = Date.now() + ms;
  while (Date.now() < end && !isStopping()) {
    await sleep(Math.min(15_000, Math.max(200, end - Date.now())));
  }
}

export async function runDaemon(config) {
  ensureDirs(config);
  const db = openDb(config.dbPath);
  const ctx = makeContext({ config, db });
  let stopping = false;
  const stop = (sig) => {
    stopping = true;
    defaultLog('info', `received ${sig}; finishing current step`);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  defaultLog('info', `research loop start pid=${process.pid} every ${Math.round(config.intervalMs / 60000)} min db=${config.dbPath} inbox=${config.inboxDir} read-only`);

  while (!stopping) {
    const last = kvGet(db, 'last_cycle_at');
    const lastMs = last ? Date.parse(last) : null;
    const dueAt = lastMs === null ? Date.now() : lastMs + config.intervalMs;
    const wait = dueAt - Date.now();
    if (wait > 0) {
      await sleepInChunks(wait, () => stopping);
      continue;
    }
    kvSet(db, 'last_cycle_at', nowIso());
    try {
      const res = await runCycle(ctx);
      defaultLog('info', `cycle ${res.cycleId} done: head ${res.head} events +${res.eventsNew} docs +${res.docsIngested} facts +${res.facts.facts} plans ${res.plans.total} samples +${res.plans.samples} rpc ${res.rpcCalls}`);
      if (res.dex?.sentence) defaultLog('info', res.dex.sentence);
      if (res.fundingAsk) defaultLog('info', `funding ask: $${res.fundingAsk.usd} for ${res.fundingAsk.plan}`);
      // The project loop hub hears what is new, then a heartbeat. Off without its env.
      const hub = await postCycle(ctx, { cycleId: res.cycleId });
      if (!hub.off) defaultLog('info', hubLine(hub));
    } catch (err) {
      defaultLog('error', `cycle failed: ${err.message}`);
      const failed = db.prepare('SELECT id FROM cycles ORDER BY id DESC LIMIT 1').get();
      const hub = await postCycle(ctx, { cycleId: failed?.id ?? null, ok: false, error: err.message });
      if (!hub.off) defaultLog('info', hubLine(hub));
      await sleepInChunks(60_000, () => stopping);
    }
  }

  closeDb(db);
  defaultLog('info', 'research loop stopped cleanly');
}
