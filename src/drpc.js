// PURPOSE: DRPC host shape and bounds, from the rpc-key-hygiene skill.
// dRPC host shape and bounds, from the rpc-key-hygiene skill.
// Free-tier numbers are the measured ones. No dRPC page states a paid batch,
// log range or timeout, so a paid call keeps the free bounds and
// PAID_BOUND_SOURCE records that choice.
import { READ_METHODS } from './rpc.js';

export const DRPC_HOST = 'https://lb.drpc.live';
export const PAID_NETWORKS = ['base', 'base-sepolia', 'arbitrum', 'optimism'];
export const FREE_BOUNDS = Object.freeze({ batch: 3, logRangeBlocks: 100, logEntries: 10000, timeoutMs: 2000, requestsPerSecond: 25 });
export const FREE_ERROR_CODES = Object.freeze({ batch: 31, logRange: 35, internal: 19 });
// Requests a second from the dRPC plan table. null means the table states none.
export const PAID_PLANS = Object.freeze({ free: 25, payg: 100, pro: 300, scale: 600, enterprise: null });
export const PAID_BOUND_SOURCE = 'free_tier_only';

// Print the host only: a keyed dRPC URL keeps the network and loses the key.
export function hostOf(url) {
  let u;
  try { u = new URL(String(url)); } catch { return 'invalid-url'; }
  if (u.host === 'lb.drpc.live') {
    const network = u.pathname.split('/').filter(Boolean)[0] ?? '';
    return network ? `${u.host}/${network}` : u.host;
  }
  return u.host;
}

export function planGapMs(plan) {
  if (typeof plan !== 'string' || !Object.prototype.hasOwnProperty.call(PAID_PLANS, plan)) return { ok: false, reason: 'plan_unread' };
  const rps = PAID_PLANS[plan];
  if (rps === null) return { ok: false, reason: 'rate_unstated' };
  return { ok: true, requestsPerSecond: rps, gapMs: Math.round((1000 / rps) * 100) / 100 };
}

export function drpcKeyedRpc(network, key, { plan = 'free' } = {}) {
  if (typeof network !== 'string' || !PAID_NETWORKS.includes(network)) return { ok: false, reason: 'network_unset' };
  if (typeof key !== 'string' || key.trim() === '') return { ok: false, reason: 'drpc_key_unset' };
  const gap = planGapMs(plan);
  if (!gap.ok) return gap;
  const url = `${DRPC_HOST}/${network}/${key.trim()}`;
  return { ok: true, url, host: hostOf(url), network, plan, bounds: FREE_BOUNDS, boundSource: PAID_BOUND_SOURCE, requestsPerSecond: gap.requestsPerSecond, gapMs: gap.gapMs };
}

// A method outside the read allowlist is refused as paid_tier_method; a keyed
// host does not turn a write or a paid-only method into a free read.
export function methodRefusal(method) {
  if (typeof method !== 'string' || method === '') return { ok: false, reason: 'paid_tier_method', method: String(method ?? '') };
  if (READ_METHODS.has(method)) return { ok: true, method };
  return { ok: false, reason: 'paid_tier_method', method };
}
