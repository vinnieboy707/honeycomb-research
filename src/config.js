// PURPOSE: Read .env from the repo root, the same file systemd loads through.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drpcKeyedRpc as buildDrpcKeyedRpc, PAID_NETWORKS as DRPC_PAID_NETWORKS } from './drpc.js';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Read .env from the repo root, the same file systemd loads through
// EnvironmentFile, so `node src/cli.js report` honours it too. A value already
// in the environment wins; a missing file changes nothing.
function loadEnvFile(file = path.join(root, '.env')) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const quoted = /^(['"]).*\1$/.test(m[2]);
    const value = quoted ? m[2].slice(1, -1) : m[2];
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

loadEnvFile();

function str(name, fallback) {
  const v = process.env[name];
  return v === undefined || v.trim() === '' ? fallback : v.trim();
}

function num(name, fallback) {
  const v = str(name, null);
  if (v === null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function bool(name, fallback) {
  const v = str(name, null);
  if (v === null) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

function defaultInbox() {
  const live = '/home/jeffrey/honeycomb/inbox';
  try {
    if (fs.existsSync('/home/jeffrey/honeycomb')) return live;
  } catch {
    /* fall through */
  }
  return path.join(root, 'inbox');
}

const dataDir = str('RESEARCH_DATA_DIR', path.join(root, 'data'));

// The keyed dRPC host is built from DRPC_API_KEY and the chain's network name
// in PAID_NETWORKS (src/drpc.js). A refusal names the gap; it never prints a key.
export function drpcKeyedRpc(network, key = process.env.DRPC_API_KEY, opts) {
  return buildDrpcKeyedRpc(network, key, opts);
}
export const PAID_NETWORKS = DRPC_PAID_NETWORKS;

export const config = {
  root,
  dataDir,
  inboxDir: str('HONEYCOMB_INBOX', defaultInbox()),
  dbPath: str('RESEARCH_DB', path.join(dataDir, 'research.sqlite')),
  reportPath: str('REPORT_HTML', path.join(root, 'report', 'index.html')),
  reportJsonPath: str('REPORT_JSON', path.join(root, 'report', 'state.json')),
  findingsDir: str('FINDINGS_DIR', path.join(root, 'findings')),
  reportPort: num('REPORT_PORT', 8090),

  // Schedule
  intervalMs: num('CYCLE_INTERVAL_MINUTES', 15) * 60 * 1000,
  cycleStartupDelayMs: num('CYCLE_STARTUP_DELAY_SECONDS', 5) * 1000,

  // Free public RPC. No key, no account.
  chains: {
    base: {
      key: 'base',
      label: 'Base',
      rpc: str('BASE_RPC_URL', 'https://base-rpc.publicnode.com'),
      blockSeconds: 2,
      enabled: true,
    },
    arbitrum: {
      key: 'arbitrum',
      label: 'Arbitrum One',
      rpc: str('ARB_RPC_URL', 'https://arbitrum-one-rpc.publicnode.com'),
      blockSeconds: 0.25,
      enabled: bool('RESEARCH_L2_CHAINS', true),
    },
    optimism: {
      key: 'optimism',
      label: 'OP Mainnet',
      rpc: str('OP_RPC_URL', 'https://optimism-rpc.publicnode.com'),
      blockSeconds: 2,
      enabled: bool('RESEARCH_L2_CHAINS', true),
    },
    // Used by the rival miner only. Two free endpoints, no key: one for wide
    // historic logs, one for receipts and archive eth_call.
    ethereum: {
      key: 'ethereum',
      label: 'Ethereum mainnet',
      // blastapi answers historic receipts, block headers and eth_call without
      // a key; publicnode refuses anything older than ~10,000 blocks without a
      // token, and eth.drpc.org rate limits the free tier hard.
      rpc: str('ETH_RPC_URL', 'https://eth-mainnet.public.blastapi.io'),
      // rpc.flashbots.net is free and answers 2,000 blocks per eth_getLogs
      // request at any depth. It does not serve receipts or eth_call.
      logRpc: str('ETH_LOG_RPC_URL', 'https://rpc.flashbots.net'),
      blockSeconds: 12,
      enabled: true,
    },
  },

  // Hard limits
  logWindowBlocks: 2000, // publicnode refuses eth_getLogs wider than this
  backfillDays: num('BACKFILL_DAYS', 7),
  rpcMaxCallsPerCycle: num('RPC_MAX_CALLS_PER_CYCLE', 150),
  rpcTimeoutMs: num('RPC_TIMEOUT_MS', 15000),
  rpcGapMs: num('RPC_GAP_MS', 60),
  recentBlockWindow: num('RECENT_BLOCK_WINDOW', 8),

  // Caps and floors. These decide whether a niche is real for him.
  caps: {
    positionUsd: num('CAP_POSITION_USD', 250),
    tradeUsd: num('CAP_TRADE_USD', 2500),
    dailyUsd: num('CAP_DAILY_USD', 10000),
    gasUnitsPerRoundTrip: num('GAS_UNITS_PER_ROUND_TRIP', 300000),
    gasUsdPerTx: num('CAP_GAS_USD_PER_TX', 0.25),
    minNetProfitUsd: num('MIN_NET_PROFIT_USD', 0.5),
    minSamples: num('MIN_SAMPLES', 30),
    floorUsd: num('RESEARCH_FLOOR_USD', 5),
    gasUnitsPerLiquidation: num('GAS_UNITS_PER_LIQUIDATION', 400000),
  },

  // Gas economics
  liquidationBonusBps: num('LIQUIDATION_BONUS_BPS', 500), // Aave V3 Base typical 5%

  // Rival miner. The chunk is the eth_getLogs width; each chain sets its own and
  // this is only the last-resort default. The gap keeps a free endpoint from
  // rate limiting.
  rivals: {
    chunkBlocks: num('RIVALS_CHUNK_BLOCKS', 2000),
    gapMs: num('RIVALS_GAP_MS', 250),
    stateGapMs: num('RIVALS_STATE_GAP_MS', 250),
  },

  // Alerts: free ntfy topic. No key, no account.
  ntfyUrl: str('NTFY_URL', 'https://ntfy.sh'),
  ntfyTopic: str('NTFY_TOPIC', 'chenzo-keeper-7f3a91bd'),
  alertsEnabled: bool('RESEARCH_ALERTS', true),

  // Docs
  docMaxBytes: num('DOC_MAX_BYTES', 2000000),
  docMaxClaims: num('DOC_MAX_CLAIMS', 20),
  docMaxTextChars: num('DOC_MAX_TEXT_CHARS', 200000),

  logLevel: str('LOG_LEVEL', 'info'),
};

export function ensureDirs(cfg = config) {
  for (const p of [cfg.dataDir, path.dirname(cfg.dbPath), path.dirname(cfg.reportPath), cfg.findingsDir, cfg.inboxDir]) {
    fs.mkdirSync(p, { recursive: true });
  }
}
