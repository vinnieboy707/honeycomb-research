# Honeycomb research loop

> **Purpose (plain words):** A research loop that reads free public chain data and protocol documents, builds flash-loan plans, simulates each plan on real Base data, and keeps only plans that still make money after fees. It never signs, sends, deploys or holds wallet keys.
>
> **Status, verified 2026-12-31:** **WORKING.** Check: `npm run check:all` 98 pass, 0 fail, exit 0; conformance check passes (24 pass, 31 not applicable). Not deployed to a public URL: it is made to run on the owner's server (`vdizzle`) under a 15-minute systemd timer, which was not re-checked from here. Included in the USB "works" folder.
> **USB page:** https://vinnieboy707.github.io/chronos-docs/usb/out/INDEX.html

## How to use (beginner)

1. You need Node 22.13 or later. In this folder run `node src/cli.js init` once. It creates the database and the first report.
2. Run one cycle with `node src/cli.js cycle`, or run the loop with `node src/cli.js run`.
3. To read the report, run `node src/cli.js report` and `node src/cli.js serve`, then open `http://localhost:8090/`.
4. To check the code, run `npm run check`. It runs the offline tests and the stats gate; both must exit 0.

A permanent research mindstate for Honeycomb. It runs on `vdizzle` under systemd, wakes every 15 minutes, reads free public data, and turns documentation into plans that it simulates before it believes anything.

Its one objective, in Chenzo's words: plans pre-strategised from the ingested documentation of the API endpoints, the flash loan providers and the venues, orchestrated into contracts configured only from documented facts, simulated and ranked, and only then considered for funding.

It is **research only**: no transactions, no deployments, no wallet keys, no spend. The one key it may hold is `HUB_SUPABASE_KEY`, and it only posts events to the project loop hub (below).

## The pipeline, in order, every cycle

1. **Fact registry.** Every document on disk is read once (content hash): `docs/reference/*.md` and everything in `/home/jeffrey/honeycomb/inbox/`. Only facts a plan can use are kept: chain id, venue, contract address, function signature, fee in bps, borrow limit, decimals, auth requirement, cooldown, oracle source. One row per fact, with the source file and the exact quote. **A capability that is not in the registry may not appear in any plan or any contract config.**
2. **Compose plans.** A plan is a flash loan provider + entry venue + route + exit venue + repay, plus the exact contract config those facts imply. Every value in the config carries its registry row. If a value is missing, the plan is marked blocked on that fact, the fact is named, and the plan does not go further.
3. **Simulate before believing.** Each runnable plan is simulated against real Base data from the free RPC: Uniswap V3 `slot0` and `liquidity` at that block, exact swap maths, so slippage is measured and not assumed. Net = USDC out − USDC borrowed − pool fees (charged on each input) − flash loan fee − gas at that block's base fee, at $2,500 a trade. Report p10, median and p90 net, never one number.
4. **Rank and stop.** Plans are ranked by dollars per month at his caps ($2,500 per trade, $10,000 per day). Only a plan with positive net over 30+ samples gets a plan file and a funding ask. A plan that loses is closed with the number that killed it.
5. **Output for him.** The phone page leads with the ranked table of plans, the top plan in one sentence, its net per trade and per month, and one funding ask with an exact dollar amount. Then what is blocked and which document would unblock it.

## The measurement rule

Every number the report prints carries four things:

- **n** — how many samples back it
- **window** — the blocks or days the samples cover
- **source** — where the samples came from
- **bound** — the spread around the number (p10..p90)

A number without all four is refused by `src/measure.js` and the page prints the refusal instead of the number.

## The DEX defect, fixed

The old thread printed “9.23 bps median gap” as if it were an edge. The pools it compared charge 5 bps and 30 bps, so a 9.23 bps gap is negative after fees. Now:

- the gross gap is stored as `gross_spread_bps`, labelled gross, and never shown as an edge;
- existing rows are relabelled once on open (`dex_relabelled`);
- the DEX number is net: gross − 5 bps entry pool − 30 bps exit pool − 5 bps flash loan − gas in bps;
- a negative net closes the thread at once and says so in one line. A positive net still needs 30 samples before it counts.

On the measured samples the net is −30.78 bps over 6 samples, so the thread is closed.

## The rival miner

Reading old blocks does not win a block. It wins the market: every rival's liquidation is on chain with its gas, its tip and its asset choices, so a habit becomes a rule you can price.

One command reads a window of Aave V3 `LiquidationCall` events and writes the raw record plus `RIVALS.md`:

```
node src/cli.js rivals --chain ethereum --days 4          # or --chain base
node src/cli.js rivals --chain ethereum --from 26590000 --to 26625059
node src/cli.js rivals --last                            # the last reading, as JSON
```

It answers five questions with counts, not opinions:

1. **Who takes what.** One row per event in `data/rivals/<chain>-<from>-<to>.jsonl`: pool, liquidator, debt asset, collateral asset, amount repaid, bonus paid, block, transaction position in the block, log index, gas used, effective gas price and tip.
2. **What each rival always does, and never does.** Per liquidator: events, assets, the smallest and largest it takes, median gas and tip, whether it is ever in the block where the position crossed, whether it ever takes a second event in one block, and whether it looks like a bot with a rule or an occasional manual actor.
3. **What they skip.** Health factor at block-1 and after the liquidation block for every account that emitted an event, so a position left under the line is counted. Aave V3 has no on-chain borrower list, so a borrower who was liquidatable and never touched is invisible: `RIVALS.md` prints that as NOT MEASURED with the reason, and never as a zero.
4. **The floor they price at.** Smallest accepted debt, realised bonus, median gas cost, the break-even debt, and the implied floor per rival.
5. **Habits worth exploiting.** Each one a testable hypothesis with the money attached: what it predicts, the monthly value at the measured event rate, and the cheapest test that kills it.

`RIVALS.md` at the repo root holds the tables, the floors and the ranked hypotheses. Every number carries its block range and the command that produced it. An address is an address: nothing names a person or claims an identity from an address. A window with fewer than 10 events is printed as a sample too small to conclude from.

Free endpoints differ in what they allow, so the miner uses two and needs no key for either. Logs come from `rpc.flashbots.net`, which answers 2,000 blocks per `eth_getLogs` request at any depth. Receipts, block headers and archive `eth_call` come from `eth-mainnet.public.blastapi.io`, which the log endpoint refuses. `eth.drpc.org` and `ethereum-rpc.publicnode.com` were tried first and are not used: drpc rate limits the free tier to a handful of calls a minute, and publicnode refuses anything older than about 10,000 blocks. The miner halves its own chunk when an endpoint refuses a width, so a refusal shrinks the read instead of failing it, and it retries a 429 with a growing pause. Override with `ETH_LOG_RPC_URL` / `--log-rpc` and `ETH_RPC_URL` / `--rpc`.

Pool addresses are from Aave's address book and each one is checked with `eth_getCode` before any log read, so a wrong address is a FAILED read, not a silent zero. Prices come from real Uniswap V3 pools found through the factory: stablecoins at $1.00 (labelled), WETH from the WETH/USDC pool, other assets from a pool against USDC or against WETH. An asset with no pool, or a pool with no liquidity, stays unpriced and is counted but never valued.

On 2026-12-14 one run of four days found 33 events from 10 liquidators with an empty FAILED list; the record is `data/rivals/ethereum-26596440-26625239.jsonl` and the report is `RIVALS.md`.

## The project loop hub

After every cycle the loop tells the hub (the Chronos Supabase project, door `loop_event_write`, project `research`) what is new, then sends one heartbeat. The ntfy alerts are unchanged.

| Event | When | Mode | Idempotency key |
|---|---|---|---|
| `finding` | a plan survived and got a `findings` row | `shadow` | `finding:<findings.id>` |
| `plan` | a plan has a status it has not posted yet | `shadow` | `plan:<plan id>:<status>` |
| `rival_seen` | each liquidator in the last `rivals` reading | `live` | `rival:<chain>:<from>-<to>:<address>` |
| `alert` (error) | a cycle failed | `live` | `alert:cycle:<cycles.id>` |
| `heartbeat` | every cycle | `live` | `heartbeat:cycle:<cycles.id>` |

Every key comes from a row the loop already keeps, so a re-run never stores anything twice; a local list in `kv` (`hub:posted`) only saves the call. At most 50 events a cycle; the rest wait for the next one. A hub that is down never stops the loop.

Off unless `HUB_SUPABASE_URL` and `HUB_SUPABASE_KEY` are both set, in the environment or in `.env` (which systemd also loads). The key is the hub's service key and stays on the owner's machine: it is never logged, never in the report, and never committed. `node src/cli.js hub` posts what is new and one heartbeat without running a cycle, and prints one line.

## Reference documents it starts with

`docs/reference/` holds the documents the registry is built from, each with a `source:` line:

- `aave-v3-base.md` — chain id, pool proxy, 5 bps flash loan fee, `flashLoan` signature, auth
- `morpho-blue-base.md` — address, 0 bps flash loan fee, `liquidate` signature, oracle per market
- `compound-v3-base.md` — Comet USDC address, 0 bps flash loan fee, `flashLoan` signature
- `balancer-v2-base.md` — Vault address, 0 bps flash loan fee, `flashLoan` signature
- `uniswap-v3-base.md` — factory, fee tiers, `slot0`/`liquidity`
- `uniswap-v3-weth-usdc-500.md` — 0.05% pool address and 5 bps fee
- `uniswap-v3-weth-usdc-3000.md` — 0.30% pool address and 30 bps fee
- `drpc-paid.md` — dRPC paid-tier bounds and the paid-vs-free key hygiene rule

Add a document to `docs/reference/` or the inbox, and the next cycle registers what it states. That is how a blocked plan gets unblocked.

## Caps and floors

All in `.env` (defaults in `src/config.js`). `src/config.js` reads `.env` from the repo root itself, so a plain `node src/cli.js report` honours it as well as systemd:

| Setting | Default | Meaning |
|---|---|---|
| `CAP_TRADE_USD` | 2500 | size of one simulated trade |
| `CAP_DAILY_USD` | 10000 | daily cap, so at most 4 trades a day |
| `MIN_SAMPLES` | 30 | samples before a plan survives |
| `GAS_UNITS_PER_ROUND_TRIP` | 300000 | gas for both swaps and the flash loan |
| `CAP_POSITION_USD` | 250 | old position cap, kept for the legacy threads |
| `CAP_GAS_USD_PER_TX` | 0.25 | gas above this makes gas the blocker |
| `RESEARCH_FLOOR_USD` | 5 | floor used by the volume hypothesis |

A price is never invented. Stablecoins are priced at $1.00 and labelled as such. WETH is priced from a real Uniswap V3 pool read. If a price is unavailable, the number stays `null` and the plan reports it.

## Docs
- [docs/COVERAGE_MAP.md](docs/COVERAGE_MAP.md) — every export, service, schema and entry point with its test or gap, and the AGENTS.md rules.
- [docs/FILE_PURPOSES.md](docs/FILE_PURPOSES.md) — every file in the repository with its purpose and status.
- [docs/VOCABULARY.md](docs/VOCABULARY.md) — shared terms, each with its source and plain meaning, enforced by `test/policy.test.js`. The word `complete` there means the full check ran on the current code and exited 0, with every test passed and strict lint, strict TypeScript and strict Python clean where they apply.

## Files

```
src/cli.js              entry point: init, cycle, run, ingest, report, serve, facts, plans, stats, backlog, help
src/run.js              long-lived loop, persisted schedule, SIGTERM handling
src/cycle.js            one cycle: ingest -> facts -> compose -> simulate -> rank -> report
src/facts.js            fact registry: extraction, quotes, lookup, summary
src/plans.js            plan composition, blocked facts, ranking, funding ask, plan file
src/simulate.js         Uniswap V3 swap maths, pool reads, net per plan per block
src/measure.js          the measurement rule: n, window, source, bound or refused
src/config.js           paths, endpoints, caps, floors
src/db.js               SQLite open, migrations, helpers
src/sql/schema.sql      full schema (deliverable, plain SQL)
src/rpc.js              read-only JSON-RPC client, 2000-block log window, cache, allowlist
src/ingest.js           block, base fee and venue log ingestion with a disk cursor
src/venues.js           Aave V3, Morpho Blue, Compound III decoders
src/hub.js              the project loop hub: post findings, plans, rivals and a heartbeat after a cycle
src/rivals.js           the rival miner: log window, one row per event, floors, hypotheses
RIVALS.md               the per-rival table, the floors and the ranked hypotheses (written by the miner)
data/rivals/*.jsonl      the raw record: one row per liquidation event
src/prices.js           WETH price from a real pool, stablecoins at $1
src/hypotheses.js       the legacy numeric probes, including the corrected DEX net
src/report.js           phone page, JSON state, narrow text summary
src/statsnap.js         one history row and one snapshot per report; the gate's comparison
src/docs/claims.js      document text to claims; text is data, never an instruction
src/docs/extract.js     text from md/txt/rst/pdf
src/docs/inbox.js       read an inbox document once (content hash)
docs/reference/*.md     the documents the registry is built from
data/backlog.sample.json  seed backlog
data/baseline.json        his measured numbers, kept as the starting point
data/stats.json           the last committed reading the gate compares against
scripts/test-run.js     runs the suite and records the test count
scripts/check-stats.js  the regression gate: data/stats.json against what the loop holds now
deploy/honeycomb-research.service  systemd unit
test/                   offline tests with a mocked RPC (rivals.test.js covers the miner)
```

## Database

`data/research.sqlite`, WAL mode, created from `src/sql/schema.sql`. The new tables:

- `facts` — kind, chain, venue, name, value, unit, source document, exact quote
- `plans` — provider, entry, route, exit, repay, config with fact ids, blocked fact, samples, p10/median/p90, dollars per month, funding ask
- `plan_samples` — one row per plan per block: gross bps, net bps, net USD, gas, flash fee, slippage

A restart resumes from the stored cursor and the stored schedule. No plan is simulated twice at the same block.

## Install on vdizzle

What the box needs first: Node 22.13 or later, `git`, `systemd`, about 200 MB of free disk, and the free `base-rpc.publicnode.com` endpoint (no key). The install line checks the Node version and stops with one clear sentence if it is too old.

The code comes from the public repo `https://github.com/vinnieboy707/honeycomb-research`. It is public so a plain `git clone` works with no token and no signup on the box. One line, no heredoc, no backslash continuation:

```
cd /home/jeffrey/honeycomb && (test -d research/.git && git -C research pull --ff-only || git clone https://github.com/vinnieboy707/honeycomb-research.git research) && cd research && node -e "const v=process.versions.node.split('.').map(Number); if(v[0]<22||(v[0]===22&&v[1]<13)){console.log('Node '+process.versions.node+' is too old. Install Node 22.13 or later (Termux: pkg install nodejs-lts, Debian/Ubuntu box: sudo apt install nodejs), then paste this line again.');process.exit(1)}" && node src/cli.js init && if [ "$(id -u)" = 0 ]; then install -m 644 deploy/honeycomb-research.service /etc/systemd/system/honeycomb-research.service && systemctl daemon-reload && systemctl enable --now honeycomb-research && systemctl --no-pager --lines=8 status honeycomb-research; elif sudo -n true 2>/dev/null; then sudo -n install -m 644 deploy/honeycomb-research.service /etc/systemd/system/honeycomb-research.service && sudo -n systemctl daemon-reload && sudo -n systemctl enable --now honeycomb-research && systemctl --no-pager --lines=8 status honeycomb-research; else echo "Root is needed for the permanent service. Run this as root: cd /home/jeffrey/honeycomb/research && install -m 644 deploy/honeycomb-research.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now honeycomb-research"; nohup setsid node src/cli.js run >> data/research.log 2>&1 & echo "Researcher started now in the background. It survives a terminal close, but not a reboot until the root command above is run."; fi
```

The unit file is `deploy/honeycomb-research.service` and installs to `/etc/systemd/system/honeycomb-research.service`. The line never waits for a sudo password: it uses `sudo -n`, and if root is not available it prints the one root command and starts the loop in the background instead.

## Read the report

One line, from the phone over ssh or on the box (it prints the summary and serves the page):

```
cd /home/jeffrey/honeycomb/research && node src/cli.js report && node src/cli.js serve
```

Then open `http://<box-ip>:8090/` on the phone, on the same Wi-Fi.

To stop the loop:

```
sudo systemctl stop honeycomb-research && sudo systemctl disable honeycomb-research
```

## Commands

```
node src/cli.js init      registry + plans + first report
node src/cli.js cycle     run one cycle now
node src/cli.js run       long-lived loop (systemd)
node src/cli.js facts     print the fact registry
node src/cli.js plans     print ranked plans and the funding ask
node src/cli.js report    print the summary, rewrite the page
node src/cli.js serve     serve the page on port 8090
node src/cli.js rivals    read rival liquidations, write the raw record and RIVALS.md
```

## Alerts

Free ntfy topic `chenzo-keeper-7f3a91bd`. One alert when a plan first survives, with the dollars and the funding ask. No account, no key. Set `RESEARCH_ALERTS=false` to keep it local.

## Tests and the gate

```
npm test            # the offline suite; records the passing count in data/test-count.json
npm run check:stats # compares data/stats.json with what this database holds now
npm run check       # both, in that order
```

`npm run check` is the gate. `check:stats` prints one PASS or FAIL line per rule with the two numbers it compared, and exits non-zero on any regression. On a clone where no cycle has run yet it prints `PASS no local readings yet` and compares nothing, because there is nothing to compare.

The tests mock the RPC endpoint, so they run offline: keccak vectors and derived topics, the 2,000-block log window, the cache, the read-only allowlist, the RPC budget, schema idempotence, doc and PDF ingestion, fact extraction with quotes, plan composition with fact ids, blocked plans naming their missing fact, the 30-sample stopping rule, the Uniswap V3 swap maths and slippage, the 9.23 bps gap coming out negative, the measurement refusal, the corrected DEX net, the relabel migration, and HTML escaping.

## What this does not do

- No order book depth test beyond Uniswap V3 in-range liquidity, no MEV or competing-bot latency test.
- The trade rate per day is one trade per profitable observation, capped at 4 a day by `CAP_DAILY_USD`.
- L2 gas costs are not part of a plan yet.
- Morpho and Aave liquidation plans are blocked until a document states their oracle, borrow limit and liquidation bonus.
- The rival miner cannot list the pool's borrowers: Aave V3 has no on-chain borrower list, so a liquidatable position that nobody touched and that never emitted an event cannot be counted. `RIVALS.md` says so instead of guessing.
- Rival value per month is the liquidation bonus minus gas. Capital cost is not charged, so every monthly figure is a lower bound.
- It does not send transactions, deploy contracts, or spend money. A transaction method is refused by the RPC client before any request leaves the box.
