// Free data ingestion. Every read is a cached read, and every log request is
// cut to the endpoint's 2,000-block window.

import { baseVenues } from './venues.js';
import { upsertEvent, kvNum, kvSet, nowIso } from './db.js';
import { BudgetExceeded, RpcError, fromHex } from './rpc.js';
import { median, percentile, usd } from './stats.js';

export function blocksPerDay(config, chainKey) {
  const bs = config.chains[chainKey]?.blockSeconds ?? 2;
  return Math.floor(86400 / bs);
}

export async function ingestBlockWindow(ctx) {
  const rpc = ctx.rpcFor('base');
  const head = ctx.head;
  const size = Math.min(ctx.config.recentBlockWindow, 40);
  const from = Math.max(0, head - size + 1);
  let added = 0;
  for (let n = from; n <= head; n += 1) {
    const exists = ctx.db.prepare('SELECT 1 FROM blocks WHERE chain = ? AND number = ?').get('base', n);
    if (exists) continue;
    try {
      const b = await rpc.block(n);
      if (!b) continue;
      const baseFeeGwei = b.baseFeePerGas ? fromHex(b.baseFeePerGas) / 1e9 : null;
      ctx.db.prepare(`INSERT OR REPLACE INTO blocks (chain, number, block_ts, base_fee_gwei, gas_used, gas_limit, fetched_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        'base', n, fromHex(b.timestamp), baseFeeGwei,
        b.gasUsed ? fromHex(b.gasUsed) : null, b.gasLimit ? fromHex(b.gasLimit) : null, nowIso(ctx.now),
      );
      added += 1;
    } catch (err) {
      if (err instanceof BudgetExceeded) break;
      ctx.log('warn', `block ${n}: ${err.message}`);
    }
  }
  if (added > 0) {
    ctx.db.prepare('INSERT INTO samples (hypothesis_id, metric, value, unit, chain, block, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('gas_stability', 'base_fee_gwei', baseFeeGweiNow(ctx) ?? 0, 'gwei', 'base', head, nowIso(ctx.now));
  }
  return added;
}

export function baseFeeGweiNow(ctx, block = null) {
  const n = block ?? ctx.head;
  if (!Number.isFinite(n)) return null;
  const row = ctx.db.prepare('SELECT base_fee_gwei FROM blocks WHERE chain = ? AND number = ?').get('base', n);
  if (row?.base_fee_gwei) return row.base_fee_gwei;
  const latest = ctx.db.prepare('SELECT base_fee_gwei FROM blocks WHERE chain = ? AND base_fee_gwei IS NOT NULL ORDER BY number DESC LIMIT 1').get('base');
  return latest ? latest.base_fee_gwei : null;
}

export function baseFeeStats(ctx, windowBlocks = 28800) {
  const rows = ctx.db.prepare('SELECT base_fee_gwei FROM blocks WHERE chain = ? AND base_fee_gwei IS NOT NULL AND number >= ?')
    .all('base', Math.max(0, ctx.head - windowBlocks));
  const vals = rows.map((r) => r.base_fee_gwei);
  return {
    n: vals.length,
    median: median(vals),
    p95: percentile(vals, 95),
    min: vals.length ? Math.min(...vals) : null,
    max: vals.length ? Math.max(...vals) : null,
  };
}

function cursorKey(venue) {
  return `cursor:${venue.chain}:${venue.key}`;
}

// Walk forward in exact 2,000-block windows. The cursor is stored on disk, so a
// restart continues where it stopped and never repeats a paid-for read.
export async function ingestVenueLogs(ctx, venue) {
  const rpc = ctx.rpcFor(venue.chain);
  const window = ctx.config.logWindowBlocks;
  const head = ctx.head ?? (await rpc.blockNumber());
  const backfill = blocksPerDay(ctx.config, venue.chain) * ctx.config.backfillDays;
  let cursor = kvNum(ctx.db, cursorKey(venue));
  if (cursor === null) {
    const start = Math.max(0, head - backfill);
    cursor = Math.floor(start / window) * window;
    kvSet(ctx.db, cursorKey(venue), cursor);
    kvSet(ctx.db, `ingest:start:${venue.key}`, cursor);
  }

  let fetched = 0;
  let newEvents = 0;
  while (cursor + window - 1 <= head) {
    const from = cursor;
    const to = cursor + window - 1;
    try {
      const logs = await rpc.getLogs({ address: venue.address, fromBlock: from, toBlock: to, topics: [venue.topic0] });
      for (const log of logs) {
        const block = fromHex(log.blockNumber);
        const parsed = await venue.decode(log, ctx);
        const inserted = upsertEvent(ctx.db, {
          chain: venue.chain,
          venue: venue.key,
          event: venue.event,
          block,
          blockTs: null,
          txHash: log.transactionHash,
          logIndex: fromHex(log.logIndex),
          address: venue.address.toLowerCase(),
          debtUsd: parsed.debtUsd,
          bonusUsd: parsed.bonusUsd,
          dataJson: JSON.stringify(parsed.data),
        });
        if (inserted) newEvents += 1;
      }
      fetched += 1;
    } catch (err) {
      if (err instanceof BudgetExceeded) {
        ctx.log('info', `${venue.key}: rpc budget reached, ${head - cursor - window + 1} blocks left for next cycle`);
        break;
      }
      if (err instanceof RpcError) {
        ctx.log('warn', `${venue.key} logs ${from}-${to}: ${err.message}`);
        break; // do not skip a window silently; retry it next cycle
      }
      throw err;
    }
    cursor = to + 1;
    kvSet(ctx.db, cursorKey(venue), cursor);
  }
  return { fetched, newEvents, cursor, head };
}

export function venueStats(ctx, venueKey, { chain = 'base' } = {}) {
  const rows = ctx.db.prepare('SELECT * FROM venue_events WHERE venue = ? AND chain = ? ORDER BY block').all(venueKey, chain);
  const priced = rows.filter((r) => Number.isFinite(r.bonus_usd) && Number.isFinite(r.debt_usd));
  const bonuses = priced.map((r) => r.bonus_usd);
  const debts = priced.map((r) => r.debt_usd);
  const start = kvNum(ctx.db, `ingest:start:${venueKey}`) ?? (rows[0]?.block ?? ctx.head);
  const firstBlock = rows.length ? Math.min(start, rows[0].block) : start;
  const spanBlocks = Math.max(1, ctx.head - firstBlock + 1);
  const days = spanBlocks / blocksPerDay(ctx.config, chain);
  return {
    venue: venueKey,
    events: rows.length,
    pricedEvents: priced.length,
    medianBonusUsd: median(bonuses),
    p25BonusUsd: percentile(bonuses, 25),
    maxBonusUsd: bonuses.length ? Math.max(...bonuses) : null,
    medianDebtUsd: median(debts),
    fromBlock: firstBlock,
    toBlock: ctx.head,
    days,
    eventsPerDay: days > 0 ? rows.length / days : null,
    eventsPerWeek: days > 0 ? (rows.length / days) * 7 : null,
    rows,
  };
}

export async function ingestAll(ctx) {
  let newEvents = 0;
  const perVenue = {};
  for (const venue of baseVenues) {
    const res = await ingestVenueLogs(ctx, venue);
    newEvents += res.newEvents;
    perVenue[venue.key] = res;
    if (res.newEvents > 0) ctx.log('info', `${venue.key}: ${res.newEvents} new events`);
  }
  return { newEvents, perVenue };
}

export function describeVenues(ctx) {
  return baseVenues.map((v) => {
    const s = venueStats(ctx, v.key);
    return `${v.label}: ${s.events} events, median bonus ${usd(s.medianBonusUsd)}, ${s.eventsPerWeek?.toFixed(1) ?? 'n/a'}/week`;
  });
}
