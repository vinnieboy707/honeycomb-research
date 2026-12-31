-- PURPOSE: Honeycomb research loop: persistent state.
-- Honeycomb research loop: persistent state.
-- One file, all tables. Re-running this is safe (IF NOT EXISTS everywhere).

PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

-- Small key/value store: cursors, schedule, cached prices, baseline numbers.
CREATE TABLE IF NOT EXISTS kv (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TEXT NOT NULL
);

-- Cached JSON-RPC responses. A repeated question costs nothing.
CREATE TABLE IF NOT EXISTS rpc_cache (
  key        TEXT PRIMARY KEY,
  chain      TEXT NOT NULL,
  method     TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Base blocks we already read: number, timestamp, base fee.
CREATE TABLE IF NOT EXISTS blocks (
  chain       TEXT NOT NULL,
  number      INTEGER NOT NULL,
  block_ts    INTEGER,
  base_fee_gwei REAL,
  gas_used    INTEGER,
  gas_limit   INTEGER,
  fetched_at  TEXT NOT NULL,
  PRIMARY KEY (chain, number)
);

-- Liquidation / absorb events seen on chain for each venue.
CREATE TABLE IF NOT EXISTS venue_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  chain       TEXT NOT NULL,
  venue       TEXT NOT NULL,
  event       TEXT NOT NULL,
  block       INTEGER NOT NULL,
  block_ts    INTEGER,
  tx_hash     TEXT NOT NULL,
  log_index   INTEGER NOT NULL,
  address     TEXT NOT NULL,
  debt_usd    REAL,
  bonus_usd   REAL,
  data_json   TEXT,
  seen_at     TEXT NOT NULL,
  UNIQUE (chain, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS venue_events_venue_block ON venue_events (venue, block);
CREATE INDEX IF NOT EXISTS venue_events_block ON venue_events (block);

-- One row per measurement the loop took.
CREATE TABLE IF NOT EXISTS samples (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  hypothesis_id TEXT NOT NULL,
  metric        TEXT NOT NULL,
  value         REAL NOT NULL,
  unit          TEXT,
  chain         TEXT,
  block         INTEGER,
  at            TEXT NOT NULL,
  meta_json     TEXT
);
CREATE INDEX IF NOT EXISTS samples_hyp ON samples (hypothesis_id, metric);

-- Ranked backlog. Every hypothesis is falsifiable and produces a number.
CREATE TABLE IF NOT EXISTS hypotheses (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  thread      TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'code',   -- code | claim
  test_key    TEXT,                            -- which numeric probe to run
  priority    REAL NOT NULL DEFAULT 50,
  status      TEXT NOT NULL DEFAULT 'open',    -- open | collecting | confirmed | dead | blocked | monitoring | found
  source      TEXT,
  quote       TEXT,
  claim_json  TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS hypotheses_status ON hypotheses (status, priority);

-- Every run of a test, with the number at the moment of the verdict.
CREATE TABLE IF NOT EXISTS runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  hypothesis_id TEXT NOT NULL,
  started_at    TEXT NOT NULL,
  finished_at   TEXT NOT NULL,
  status        TEXT NOT NULL,
  metric        TEXT,
  value         REAL,
  unit          TEXT,
  sample_count  INTEGER,
  detail_json   TEXT
);
CREATE INDEX IF NOT EXISTS runs_hyp ON runs (hypothesis_id, id);

-- Documentation dropped in the inbox. Hash = content, so re-reads are free.
CREATE TABLE IF NOT EXISTS docs (
  id           TEXT PRIMARY KEY,   -- sha256 of content
  path         TEXT NOT NULL,
  name         TEXT NOT NULL,
  bytes        INTEGER NOT NULL,
  chars        INTEGER NOT NULL,
  claims_found INTEGER NOT NULL DEFAULT 0,
  ingested_at  TEXT NOT NULL,
  note         TEXT
);

-- Findings: one page per niche that cleared the floor.
CREATE TABLE IF NOT EXISTS findings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  niche_key   TEXT NOT NULL,
  title       TEXT NOT NULL,
  summary     TEXT NOT NULL,
  usd_per_month REAL NOT NULL,
  samples     INTEGER NOT NULL,
  path        TEXT,
  created_at  TEXT NOT NULL
);

-- Niche tracker. One row per opportunity type that cleared the floor.
CREATE TABLE IF NOT EXISTS niches (
  key           TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'found',   -- found | monitoring | lost
  usd_per_month REAL NOT NULL DEFAULT 0,
  samples       INTEGER NOT NULL DEFAULT 0,
  net_per_op_usd REAL,
  hypothesis_id TEXT,                            -- the test that found it
  test_key      TEXT,
  sampler_key   TEXT,                            -- probe that takes a fresh sample
  thread        TEXT,
  first_found   TEXT NOT NULL,
  last_checked  TEXT
);

-- Fact registry: every usable fact, with the document and the exact quote.
CREATE TABLE IF NOT EXISTS facts (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,   -- chain_id | address | function | fee_bps | decimals | auth | cooldown | borrow_limit | oracle
  chain        TEXT,
  venue        TEXT,
  name         TEXT NOT NULL,
  value        TEXT NOT NULL,
  unit         TEXT,
  source_doc   TEXT NOT NULL,
  source_quote TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  UNIQUE (kind, chain, venue, name, value)
);
CREATE INDEX IF NOT EXISTS facts_kind ON facts (kind, name);

-- Composed plans: provider + entry + route + exit + repay, with a config
-- where every value points at its registry fact.
CREATE TABLE IF NOT EXISTS plans (
  id             TEXT PRIMARY KEY,
  title          TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'composing', -- blocked | simulating | surviving | closed
  provider       TEXT,
  entry_venue    TEXT,
  route          TEXT,
  exit_venue     TEXT,
  repay          TEXT,
  config_json    TEXT NOT NULL,
  blocked_on     TEXT,
  blocked_doc    TEXT,
  samples        INTEGER NOT NULL DEFAULT 0,
  p10_usd        REAL,
  median_usd     REAL,
  p90_usd        REAL,
  usd_per_month  REAL,
  net_per_trade_usd REAL,
  verdict        TEXT,
  verdict_number TEXT,
  closed_reason  TEXT,
  funding_ask_usd REAL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

-- One row per simulated plan per block: gross, net, gas, flash fee, slippage.
CREATE TABLE IF NOT EXISTS plan_samples (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id        TEXT NOT NULL,
  block          INTEGER NOT NULL,
  at             TEXT NOT NULL,
  gross_bps      REAL NOT NULL,
  net_bps        REAL NOT NULL,
  net_usd        REAL NOT NULL,
  gas_usd        REAL,
  flash_fee_usd  REAL,
  slippage_bps   REAL,
  meta_json      TEXT,
  UNIQUE (plan_id, block)
);

-- Figures of every reading, appended and never overwritten. One row per report.
CREATE TABLE IF NOT EXISTS stats_history (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  taken_at  TEXT NOT NULL,
  block     INTEGER,
  payload   TEXT NOT NULL   -- the whole snapshot: facts, plans, dex, tests
);

-- Alerts we sent (or failed to send).
CREATE TABLE IF NOT EXISTS alerts (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        TEXT NOT NULL,
  title     TEXT NOT NULL,
  body      TEXT NOT NULL,
  ok        INTEGER NOT NULL,
  response  TEXT
);

-- One row per cycle, so a restart can be audited.
CREATE TABLE IF NOT EXISTS cycles (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at     TEXT NOT NULL,
  finished_at    TEXT,
  head_block     INTEGER,
  base_fee_gwei  REAL,
  events_new     INTEGER DEFAULT 0,
  docs_new       INTEGER DEFAULT 0,
  hypothesis_id  TEXT,
  verdict        TEXT,
  rpc_calls      INTEGER DEFAULT 0,
  error          TEXT
);
