// PURPOSE: Read-only JSON-RPC client for free publicnode endpoints.
// Read-only JSON-RPC client for free publicnode endpoints.
// Safety: only whitelisted read methods are allowed. Anything that could move
// funds or write state (eth_sendRawTransaction, eth_sign, personal_*, ...) is
// refused before a request is made.

export const READ_METHODS = new Set([
  'eth_chainId',
  'eth_blockNumber',
  'eth_gasPrice',
  'eth_getBlockByNumber',
  'eth_getBlockByHash',
  'eth_getLogs',
  'eth_getCode',
  'eth_getTransactionReceipt',
  'eth_call',
  'eth_feeHistory',
]);

export const FORBIDDEN_PREFIXES = ['eth_send', 'eth_sign', 'personal_', 'wallet_', 'account_', 'miner_', 'admin_', 'debug_', 'txpool_'];

export class RpcError extends Error {}
export class BudgetExceeded extends Error {}
export class ForbiddenMethod extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function toHex(n) {
  return `0x${Number(n).toString(16)}`;
}

export function fromHex(h) {
  if (typeof h !== 'string' || !h.startsWith('0x')) return NaN;
  return Number.parseInt(h, 16);
}

export function hexToBigInt(h) {
  if (typeof h !== 'string') return null;
  const clean = h === '0x' ? '0x0' : h;
  try {
    return BigInt(clean);
  } catch {
    return null;
  }
}

export class Rpc {
  constructor({ chain, url, db, budget = { max: Infinity, used: 0 }, fetchImpl = globalThis.fetch, timeoutMs = 15000, gapMs = 0, cache = true, logWindow = 2000 }) {
    this.chain = chain;
    this.url = url;
    this.db = db;
    this.window = logWindow;
    this.budget = budget;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.gapMs = gapMs;
    this.useCache = cache;
    this._id = 0;
    this._lastCall = 0;
  }

  assertAllowed(method) {
    if (FORBIDDEN_PREFIXES.some((p) => String(method).startsWith(p))) {
      throw new ForbiddenMethod(`refused ${method}: this research loop is read-only`);
    }
    if (!READ_METHODS.has(method)) {
      throw new ForbiddenMethod(`refused ${method}: not in the read-only allowlist`);
    }
  }

  cacheKey(method, params) {
    return `${this.chain}:${method}:${JSON.stringify(params)}`;
  }

  readCache(key) {
    if (!this.useCache || !this.db) return undefined;
    const row = this.db.prepare('SELECT body FROM rpc_cache WHERE key = ?').get(key);
    if (!row) return undefined;
    try {
      return JSON.parse(row.body);
    } catch {
      return undefined;
    }
  }

  writeCache(key, method, result) {
    if (!this.useCache || !this.db) return;
    this.db.prepare('INSERT OR REPLACE INTO rpc_cache (key, chain, method, body, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(key, this.chain, method, JSON.stringify(result), new Date().toISOString());
  }

  async call(method, params = [], { ttlMs = 0, fresh = false } = {}) {
    this.assertAllowed(method);
    const key = this.cacheKey(method, params);
    if (fresh) {
      // A moving value (head block) is never answered from cache.
    } else if (ttlMs > 0) {
      const row = this.db?.prepare('SELECT body, created_at FROM rpc_cache WHERE key = ?').get(key);
      if (row && Date.now() - Date.parse(row.created_at) < ttlMs) {
        try {
          return JSON.parse(row.body);
        } catch { /* strict: best-effort cleanup; failure is intentionally ignored (reviewed 2026-12-31) */ 
          /* refetch */
        }
      }
    } else if (ttlMs === 0) {
      const cached = this.readCache(key);
      if (cached !== undefined) return cached;
    }

    if (this.budget.used >= this.budget.max) throw new BudgetExceeded(`rpc budget for this cycle used (${this.budget.max} calls)`);
    this.budget.used += 1;

    const wait = this.gapMs - (Date.now() - this._lastCall);
    if (wait > 0) await sleep(wait);
    this._lastCall = Date.now();

    let lastErr;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const res = await this.fetchImpl(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: (this._id += 1), method, params }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (res.status === 429 || res.status >= 500) {
          lastErr = new RpcError(`${this.chain} ${method}: HTTP ${res.status}`);
          await sleep(250 * (attempt + 1));
          continue;
        }
        const json = await res.json();
        if (json.error) {
          const msg = json.error.message || JSON.stringify(json.error);
          // Public endpoints reject wide log ranges; keep the message but do not retry.
          if (/block range|too many|range/i.test(msg)) throw new RpcError(`${this.chain} ${method}: ${msg} (limit ${this.logWindow} blocks)`);
          throw new RpcError(`${this.chain} ${method}: ${msg}`);
        }
        this.writeCache(key, method, json.result);
        return json.result;
      } catch (err) {
        if (err instanceof RpcError) throw err;
        lastErr = err;
        await sleep(250 * (attempt + 1));
      }
    }
    throw new RpcError(`${this.chain} ${method} failed: ${lastErr?.message ?? 'unknown error'}`);
  }

  get logWindow() {
    return this.window;
  }

  async blockNumber() {
    return fromHex(await this.call('eth_blockNumber', [], { fresh: true }));
  }

  async gasPrice() {
    return hexToBigInt(await this.call('eth_gasPrice', [], { ttlMs: 60_000 }));
  }

  async block(number) {
    return this.call('eth_getBlockByNumber', [toHex(number), false]);
  }

  // eth_getLogs with a hard 2,000-block ceiling. Any wider request is split,
  // so the endpoint never refuses us for asking too much.
  async getLogs({ address, fromBlock, toBlock, topics = [] }, { chunk = this.logWindow } = {}) {
    const size = Math.min(chunk, this.logWindow);
    const out = [];
    for (let start = fromBlock; start <= toBlock; start += size) {
      const end = Math.min(start + size - 1, toBlock);
      if (end - start + 1 > this.logWindow) throw new RpcError(`log window ${end - start + 1} exceeds ${this.logWindow}`);
      const logs = await this.call('eth_getLogs', [{ address, fromBlock: toHex(start), toBlock: toHex(end), topics }]);
      if (Array.isArray(logs)) out.push(...logs);
    }
    return out;
  }

  async callContract(to, data) {
    return this.call('eth_call', [{ to, data }, 'latest'], { ttlMs: 5 * 60_000 });
  }

  // Read a contract value at one exact block. Read-only, allowlisted.
  async callContractAt(to, data, block) {
    const tag = typeof block === 'number' ? toHex(block) : String(block ?? 'latest');
    return this.call('eth_call', [{ to, data }, tag], { ttlMs: 0 });
  }
}

export function makeRpc(ctx, chainKey) {
  const chain = ctx.config.chains[chainKey];
  if (!chain) throw new Error(`unknown chain ${chainKey}`);
  return new Rpc({
    chain: chainKey,
    url: chain.rpc,
    db: ctx.db,
    budget: ctx.budget,
    fetchImpl: ctx.fetchImpl,
    timeoutMs: ctx.config.rpcTimeoutMs,
    gapMs: ctx.config.rpcGapMs,
    logWindow: ctx.config.logWindowBlocks,
  });
}
