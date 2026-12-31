// PURPOSE: Test file that checks mock Chain for honeycomb-research.
// A fake JSON-RPC endpoint for offline tests. It answers read methods the same
// way publicnode does, including refusing log ranges wider than 2,000 blocks.

import { selector } from '../../src/keccak.js';

export const SEL = {
  decimals: selector('decimals()'),
  symbol: selector('symbol()'),
  getPool: selector('getPool(address,address,uint24)'),
  slot0: selector('slot0()'),
  token0: selector('token0()'),
  token1: selector('token1()'),
  liquidity: selector('liquidity()'),
  gasPrice: selector('gasPrice()'),
  userAccountData: selector('getUserAccountData(address)'),
};

// An ABI-encoded string, the way ERC-20 symbol() and name() answer.
export function abiString(text) {
  const hex = Buffer.from(String(text), 'utf8').toString('hex');
  return `0x${(32).toString(16).padStart(64, '0')}${(hex.length / 2).toString(16).padStart(64, '0')}${hex.padEnd(64, '0')}`;
}

// getUserAccountData: six words, the last one is the health factor.
export function accountDataWords(hf) {
  const base = 1000n * 10n ** 8n;
  return `0x${[base, base / 2n, 0n, 8000n, 7500n, BigInt(Math.round(hf * 1e6)) * 10n ** 12n]
    .map((w) => w.toString(16).padStart(64, '0')).join('')}`;
}

export function word(value, decimals = 0) {
  const scaled = BigInt(Math.round(Number(value) * 10 ** decimals));
  return scaled.toString(16).padStart(64, '0');
}

export function addrWord(address) {
  return String(address).toLowerCase().replace(/^0x/, '').padStart(64, '0');
}

// sqrtPriceX96 for a token0 priced at `price1` token1 units per token0 unit.
export function sqrtPriceX96(price1) {
  return BigInt(Math.floor(Math.sqrt(price1) * 2 ** 96));
}

export function makeLog({ address, topic0, topics = [], data = '0x', block, index = 0, txHash }) {
  return {
    address,
    topics: [topic0, ...topics],
    data,
    blockNumber: `0x${block.toString(16)}`,
    logIndex: `0x${index.toString(16)}`,
    transactionHash: txHash,
  };
}

export function mockFetch({
  head = 100000,
  baseFeeGwei = 0.005,
  logs = [],
  gasPrices = {},
  ethPriceUsd = 3000,
  callHandler = null,
  receipts = {},
  noCode = [],
  baseFeeFor = null,
} = {}) {
  const stats = { calls: 0, byMethod: {}, logRanges: [], urls: {} };

  const respond = (id, result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, result }) });
  const fail = (id, message) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, error: { code: -32005, message } }) });

  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    stats.calls += 1;
    stats.byMethod[body.method] = (stats.byMethod[body.method] ?? 0) + 1;
    stats.urls[url] = (stats.urls[url] ?? 0) + 1;

    switch (body.method) {
      case 'eth_blockNumber':
        return respond(body.id, `0x${head.toString(16)}`);
      case 'eth_gasPrice': {
        const wei = gasPrices[url] ?? 1_000_000n;
        return respond(body.id, `0x${BigInt(wei).toString(16)}`);
      }
      case 'eth_getBlockByNumber': {
        const n = Number(body.params[0]);
        const fee = baseFeeFor ? baseFeeFor(n) : baseFeeGwei;
        return respond(body.id, {
          number: `0x${n.toString(16)}`,
          timestamp: `0x${(1700000000 + n * 2).toString(16)}`,
          baseFeePerGas: `0x${BigInt(Math.round(fee * 1e9)).toString(16)}`,
          gasUsed: '0x5208',
          gasLimit: '0x1c9c380',
        });
      }
      case 'eth_getCode': {
        const to = String(body.params[0]).toLowerCase();
        return respond(body.id, noCode.includes(to) ? '0x' : '0x6001600055');
      }
      case 'eth_getTransactionReceipt': {
        const hash = String(body.params[0]).toLowerCase();
        const given = receipts[hash] ?? {};
        const gasUsed = given.gasUsed ?? 200000;
        const effGas = given.effectiveGasPrice ?? (BigInt(Math.round(baseFeeGwei * 1e9)) + 1_000_000n);
        return respond(body.id, {
          transactionHash: hash,
          blockNumber: `0x${(given.block ?? head).toString(16)}`,
          transactionIndex: `0x${(given.transactionIndex ?? 0).toString(16)}`,
          gasUsed: `0x${BigInt(gasUsed).toString(16)}`,
          effectiveGasPrice: `0x${BigInt(effGas).toString(16)}`,
          status: '0x1',
        });
      }
      case 'eth_getLogs': {
        const f = body.params[0];
        const from = Number(f.fromBlock);
        const to = Number(f.toBlock);
        stats.logRanges.push([from, to]);
        if (to - from + 1 > 2000) return fail(body.id, 'block range too large');
        const out = logs.filter((l) => {
          if (Number(l.blockNumber) < from || Number(l.blockNumber) > to) return false;
          if (f.address && String(l.address).toLowerCase() !== String(f.address).toLowerCase()) return false;
          if (f.topics?.[0] && l.topics[0] !== f.topics[0]) return false;
          return true;
        });
        return respond(body.id, out);
      }
      case 'eth_call': {
        const { to, data } = body.params[0];
        if (callHandler) {
          const res = callHandler({ to: String(to).toLowerCase(), data: String(data), chainUrl: url, block: body.params[1] });
          if (res !== undefined) return respond(body.id, res);
        }
        const sel = String(data).slice(0, 10);
        if (sel === SEL.decimals) {
          // USDC-like tokens use 6 decimals in the mocks; WETH uses 18.
          const isUsdc = String(to).toLowerCase().startsWith('0x8335');
          return respond(body.id, `0x${(isUsdc ? 6 : 18).toString(16)}`);
        }
        if (sel === SEL.getPool) return respond(body.id, `0x${addrWord('0xd0b53D9277642d899DF5C87A3966A349A798F224')}`);
        if (sel === SEL.token0) return respond(body.id, `0x${addrWord('0x4200000000000000000000000000000000000006')}`);
        if (sel === SEL.liquidity) return respond(body.id, `0x${(10n ** 24n).toString(16).padStart(64, '0')}`);
        if (sel === SEL.slot0) return respond(body.id, `0x${sqrtPriceX96(ethPriceUsd * 1e6 / 1e18).toString(16).padStart(64, '0')}${'0'.repeat(192)}`);
        return fail(body.id, 'execution reverted');
      }
      default:
        return fail(body.id, `method not supported in mock: ${body.method}`);
    }
  };

  return { fetchImpl, stats };
}
