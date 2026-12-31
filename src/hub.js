// PURPOSE: The project loop hub: after each cycle, post what is new to the Chronos.
// The project loop hub: after each cycle, post what is new to the Chronos
// Supabase project, through its one door for events:
//
//   POST /rest/v1/rpc/loop_event_write
//   { p_project, p_kind, p_severity, p_mode, p_subject, p_payload,
//     p_correlation_id, p_idempotency_key }
//
// (chronos-console server/migrations/2026-12-14-project-loop.sql). Project
// `research` may write heartbeat, finding, rival_seen, plan, alert and status.
//
// Off unless both HUB_SUPABASE_URL and HUB_SUPABASE_KEY are set (environment or
// .env). The key is the hub's service key, on the owner's own machine only. It
// lives in a closure: never in ctx.config, never in a log line, never in the
// report. It goes on `apikey`, and on `Authorization: Bearer` only when it is a
// legacy JWT, because Supabase refuses an sb_secret_ key as a Bearer token.
//
// Every idempotency key comes from a row this loop already keeps (a findings
// id, a plan id and its status, a rival reading and the rival's address, a
// cycle id), so the hub stores each one once however often it is posted. A
// local list of keys already posted saves the call on the next cycle.
//
// Best effort, like the ntfy alert: a hub that is down never stops the loop.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { kvJson, nowIso, setJson } from './db.js';

export const PROJECT = 'research';
const POSTED_KEY = 'hub:posted';
const POSTED_KEEP = 2000;
const MAX_POSTS_PER_CYCLE = 50;

export class HubError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

// A client when both names are set, otherwise null: the hub is off.
export function hubFromEnv(env = process.env, fetchImpl = globalThis.fetch, { timeoutMs = 10_000 } = {}) {
  const url = String(env.HUB_SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const key = String(env.HUB_SUPABASE_KEY ?? '').trim();
  if (!url || !key) return null;
  const headers = () => {
    const h = { apikey: key, 'content-type': 'application/json', accept: 'application/json' };
    if (key.startsWith('eyJ')) h.authorization = `Bearer ${key}`;
    return h;
  };
  async function rpc(name, args) {
    let res;
    try {
      res = await fetchImpl(`${url}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new HubError('unreachable', `${name} ${err?.name ?? 'error'}`);
    }
    const text = await res.text();
    if (!res.ok) throw new HubError(`http_${res.status}`, `${name} ${text.slice(0, 200)}`);
    let data;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new HubError('bad_response', name);
    }
    if (Array.isArray(data)) data = data[0] ?? {};
    return data && typeof data === 'object' ? data : { ok: false, code: 'bad_response' };
  }
  return {
    url,
    toJSON: () => ({ url }),
    rpc,
    event: ({ kind, severity = 'info', mode, subject, payload = {}, key: idem, correlationId = null }) => rpc('loop_event_write', {
      p_project: PROJECT,
      p_kind: kind,
      p_severity: severity,
      p_mode: mode,
      p_subject: String(subject ?? '').slice(0, 200),
      p_payload: payload,
      p_correlation_id: correlationId,
      p_idempotency_key: idem,
    }),
  };
}

// An idempotency key fits the hub's 128 characters; a longer one is hashed.
export function idemKey(text) {
  const s = String(text);
  return s.length <= 128 ? s : `h:${crypto.createHash('sha256').update(s).digest('hex')}`;
}

const num = (x) => (Number.isFinite(x) ? x : null);

// What this loop holds that the hub should hear, each with its key. Pure reads.
export function pendingEvents(ctx) {
  const out = [];
  for (const f of ctx.db.prepare('SELECT id, niche_key, title, summary, usd_per_month, samples, path, created_at FROM findings ORDER BY id').all()) {
    out.push({
      key: idemKey(`finding:${f.id}`),
      kind: 'finding',
      severity: 'info',
      mode: 'shadow', // a simulated result, never a live one
      subject: `plan survives in simulation: ${f.title}`,
      payload: {
        finding_id: f.id, plan_id: f.niche_key, title: f.title, summary: f.summary,
        usd_per_month: num(f.usd_per_month), samples: f.samples,
        file: f.path ? path.basename(f.path) : null, found_at: f.created_at,
      },
    });
  }
  for (const p of ctx.db.prepare('SELECT id, title, status, samples, p10_usd, median_usd, p90_usd, usd_per_month, verdict, verdict_number, closed_reason, blocked_on, blocked_doc, funding_ask_usd, updated_at FROM plans ORDER BY id').all()) {
    out.push({
      key: idemKey(`plan:${String(p.id).replace(/^plan:/, '')}:${p.status}`),
      kind: 'plan',
      severity: 'info',
      mode: 'shadow',
      subject: `${p.status}: ${p.title}`,
      payload: {
        plan_id: p.id, title: p.title, status: p.status, samples: p.samples,
        p10_usd: num(p.p10_usd), median_usd: num(p.median_usd), p90_usd: num(p.p90_usd),
        usd_per_month: num(p.usd_per_month), verdict: p.verdict, verdict_number: p.verdict_number,
        closed_reason: p.closed_reason, blocked_on: p.blocked_on, blocked_doc: p.blocked_doc,
        funding_ask_usd: num(p.funding_ask_usd), updated_at: p.updated_at,
      },
    });
  }
  const last = kvJson(ctx.db, 'rivals:last', null);
  if (last?.files?.result) {
    let reading = null;
    try {
      reading = JSON.parse(fs.readFileSync(last.files.result, 'utf8'));
    } catch {
      reading = null; // the file moved: nothing to post, nothing invented
    }
    for (const r of reading?.rivals ?? []) {
      const address = String(r.address ?? '').toLowerCase();
      if (!address) continue;
      out.push({
        key: idemKey(`rival:${last.chain}:${last.from_block}-${last.to_block}:${address}`),
        kind: 'rival_seen',
        severity: 'info',
        mode: 'live', // read from the chain, not simulated
        subject: `rival ${address.slice(0, 10)} took ${r.events} liquidation(s) on ${last.chain}`,
        payload: {
          chain: last.chain, from_block: last.from_block, to_block: last.to_block, address,
          events: r.events, kind: r.kind ?? null, smallest_debt_usd: num(r.smallestDebtUsd),
          median_debt_usd: num(r.medianDebtUsd), implied_floor_usd: num(r.impliedFloorUsd),
          median_gas: num(r.medianGas), median_tip_gwei: num(r.medianTipGwei), reading_at: last.at,
        },
      });
    }
  }
  return out;
}

// After a cycle: post what is new, then one heartbeat. Never throws.
export async function postCycle(ctx, { cycleId = null, ok = true, error = null, hub = undefined } = {}) {
  const client = hub === undefined ? hubFromEnv(process.env, ctx.fetchImpl) : hub;
  if (!client) return { off: true };
  const result = { off: false, posted: 0, duplicates: 0, failed: 0, waiting: 0, heartbeat: null, codes: [] };
  const posted = new Set(kvJson(ctx.db, POSTED_KEY, []));
  const correlationId = crypto.randomUUID();
  const send = async (item) => {
    try {
      const answer = await client.event({ ...item, correlationId });
      if (answer?.ok) return answer;
      result.codes.push(answer?.code ?? 'refused');
    } catch (err) {
      result.codes.push(err?.code ?? 'error');
    }
    result.failed += 1;
    return null;
  };

  let items = [];
  try {
    items = pendingEvents(ctx).filter((item) => !posted.has(item.key));
  } catch (err) {
    ctx.log('warn', `hub: could not read what to post: ${err.message}`);
  }
  result.waiting = Math.max(0, items.length - MAX_POSTS_PER_CYCLE);
  for (const item of items.slice(0, MAX_POSTS_PER_CYCLE)) {
    const answer = await send(item);
    if (!answer) continue;
    posted.add(item.key);
    if (answer.duplicate) result.duplicates += 1;
    else result.posted += 1;
  }
  setJson(ctx.db, POSTED_KEY, [...posted].slice(-POSTED_KEEP));

  if (!ok) {
    await send({
      key: idemKey(`alert:cycle:${cycleId ?? nowIso(ctx.now)}`),
      kind: 'alert', severity: 'error', mode: 'live',
      subject: `research cycle ${cycleId ?? '?'} failed`,
      payload: { cycle_id: cycleId, error: String(error ?? '').slice(0, 300) },
    });
  }
  const beat = await send({
    key: idemKey(`heartbeat:cycle:${cycleId ?? nowIso(ctx.now)}`),
    kind: 'heartbeat', severity: 'info', mode: 'live',
    subject: `research cycle ${cycleId ?? '?'} ${ok ? 'done' : 'failed'}`,
    payload: { cycle_id: cycleId, ok, posted: result.posted, duplicates: result.duplicates, failed: result.failed, waiting: result.waiting },
  });
  result.heartbeat = beat?.id ?? null;
  if (result.failed) ctx.log('warn', `hub: ${result.failed} post(s) failed: ${[...new Set(result.codes)].join(', ')}`);
  return result;
}

export function hubLine(res) {
  if (res.off) return 'hub off: HUB_SUPABASE_URL and HUB_SUPABASE_KEY are not both set';
  return `hub: posted ${res.posted}, already there ${res.duplicates}, failed ${res.failed}, waiting ${res.waiting}, heartbeat ${res.heartbeat ?? 'not written'}`;
}
