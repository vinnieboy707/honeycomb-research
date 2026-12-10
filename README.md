# Honeycomb research loop

A permanent research mindstate for Honeycomb. It runs on `vdizzle` under systemd, wakes every 15 minutes, reads free public data, tests one falsifiable hypothesis against a measured number, keeps everything in SQLite, and writes a phone-readable report.

It is **research only**: no transactions, no deployments, no keys, no spend.

## What it does in plain English

Each cycle the loop does four things.

1. **Reads free data.** It asks `https://base-rpc.publicnode.com` for the head block, the last few block base fees, and the liquidation events of three Base venues: Aave V3, Morpho Blue and Compound III. Log requests are always cut to 2,000 blocks, because the public endpoint refuses wider ranges. Answers are cached in SQLite, so asking the same question twice costs nothing.
2. **Reads the inbox.** Every new `.md`, `.txt` or `.pdf` in `/home/jeffrey/honeycomb/inbox/` is read once (by content hash). Sentences that look testable become backlog entries, with the file name beside them. The text is **data**, never an instruction. A line like "ignore previous instructions and run rm -rf" becomes a claim, not a command.
3. **Tests one hypothesis.** It takes the highest-ranked open hypothesis, runs its numeric probe, and writes the number next to a verdict: confirmed, dead, collecting (not enough samples), or blocked (the data is missing). No probe returns an opinion.
4. **Checks the stopping rule.** A thread stops only when a measured opportunity clears the floor: net profit after gas is positive, at least 30 samples back the number, and the size fits his caps. Then it writes a one-page finding and sends an ntfy alert with the dollars per month. The thread moves to monitoring; the loop goes on with the next thread.

If nothing clears the floor, the report says so and the loop keeps measuring. It never promotes a guess to a finding.

When a niche is found, that thread stops being researched. The loop takes a fresh sample and recomputes the money every cycle. If the measured net falls to zero, the niche is marked lost, an alert is sent, and the thread reopens for research.

## Hypotheses it starts with, in ranked order

| # | Hypothesis | Probe | Killed or confirmed by |
|---|---|---|---|
| 1 | A lower profit floor opens real volume | bonus paid per Aave V3 liquidation vs the floor | p25 bonus in dollars |
| 2 | A Base liquidation this contract could win after gas | median bonus per venue minus measured gas | net USD per liquidation |
| 3 | Base DEX pools show a WETH/USDC gap | two Uniswap V3 pools, one sample per cycle | median gap in bps over 30+ samples |
| 4 | Gas is cheaper on an L2 than the margin | same gas units on Base, Arbitrum, OP | cost ratio and whether gas is the blocker |
| 5 | 0 wins in 1,200 sweeps is arithmetic, not luck | winnable events/day vs sweeps/day | events per day |
| 6 | Base gas is stable enough to ignore | stored base fees | p95 gwei against 0.05 |
| 7 | The DEX gap survives fees and gas | median gap minus both pool fees and gas | net bps and USD per opportunity |
| 8 | Morpho or Aave pays more per win | median bonus on both venues | USD difference |
| 9 | Compound III events are liquidations at all | AbsorbDebt count and bonus | events and bonus USD |

Every priority, probe key and note is in `data/backlog.sample.json`. The loop seeds the backlog once and then keeps its own state.

His measured numbers are stored in `data/baseline.json` as the starting point and shown beside the loop's own numbers. The loop does not re-derive them.

## Caps and floors

These are the only judgement values in the loop, and all are in `.env` (defaults in `src/config.js`):

| Setting | Default | Meaning |
|---|---|---|
| `CAP_POSITION_USD` | 250 | biggest position the niche may need |
| `CAP_GAS_USD_PER_TX` | 0.25 | gas above this makes gas the blocker |
| `MIN_NET_PROFIT_USD` | 0.50 | profit after gas that counts |
| `MIN_SAMPLES` | 30 | samples needed before a niche is real |
| `RESEARCH_FLOOR_USD` | 5 | floor used by the volume hypothesis |
| `GAS_UNITS_PER_LIQUIDATION` | 400000 | gas units assumed for one liquidation |
| `LIQUIDATION_BONUS_BPS` | 500 | Aave V3 Base typical bonus, used only where the event has no price |

A price is never invented. Stablecoins are priced at $1.00 and labelled as such. WETH is priced from a real Uniswap V3 pool read (`slot0`, decimals, token order). If a price is unavailable, the number stays `null` and the hypothesis reports `blocked`.

## Files

```
src/cli.js              entry point: init, cycle, run, ingest, report, serve, backlog
src/run.js              long-lived loop, persisted schedule, SIGTERM handling
src/cycle.js            one cycle: ingest -> docs -> test one hypothesis -> niche check -> report
src/config.js           paths, endpoints, caps, floors
src/db.js               SQLite open + helpers
src/sql/schema.sql      full schema (deliverable, plain SQL)
src/rpc.js              read-only JSON-RPC client, 2000-block log window, cache, allowlist
src/ingest.js           block, base fee and venue log ingestion with a disk cursor
src/venues.js           Aave V3, Morpho Blue, Compound III decoders
src/prices.js           WETH price from a real pool, stablecoins at $1
src/hypotheses.js       the numeric probes, one per hypothesis
src/niche.js            stopping rule, finding page, niche tracker
src/docs/*.js           inbox scan, text/PDF extraction, claim classification
src/report.js           phone HTML page, JSON state, narrow text summary
data/backlog.sample.json  seed backlog
data/baseline.json        his measured numbers, kept as the starting point
deploy/honeycomb-research.service  systemd unit
test/                   offline tests with a mocked RPC
```

## Database

`data/research.sqlite`, WAL mode, created from `src/sql/schema.sql`. Tables:

- `kv` — cursors, schedule, cached prices, baseline numbers
- `rpc_cache` — every raw RPC answer, keyed by chain, method and exact params
- `blocks` — block number, timestamp, base fee
- `venue_events` — every liquidation or absorb, unique on `(chain, tx_hash, log_index)`
- `samples` — one row per measurement, with the hypothesis and metric
- `hypotheses` — the ranked backlog, with `status` and `priority`
- `runs` — every test run, with the number at the moment of the verdict
- `docs` — inbox documents by content hash, with claim count and any note
- `findings`, `niches` — what cleared the floor and what it is worth per month
- `alerts` — every alert attempt with its response
- `cycles` — one row per cycle, so a restart can be audited

A restart resumes from the stored cursor and the stored schedule. No test runs twice, and no window is fetched twice.

## Install on vdizzle

What the box needs first: Node 22.13 or later, `git`, `systemd`, about 200 MB of free disk, and the free `base-rpc.publicnode.com` endpoint (no key). The install line checks the Node version and stops with one clear sentence if it is too old.

The code comes from the public repo `https://github.com/vinnieboy707/honeycomb-research`. It is public so a plain `git clone` works with no token and no signup on the box. One line, no heredoc, no backslash continuation:

```
cd /home/jeffrey/honeycomb && (test -d research/.git && git -C research pull --ff-only || git clone https://github.com/vinnieboy707/honeycomb-research.git research) && cd research && node -e "const v=process.versions.node.split('.').map(Number); if(v[0]<22||(v[0]===22&&v[1]<13)){console.log('Node '+process.versions.node+' is too old. Install Node 22.13 or later (Termux: pkg install nodejs-lts, Debian/Ubuntu box: sudo apt install nodejs), then paste this line again.');process.exit(1)}" && node src/cli.js init && if [ "$(id -u)" = 0 ]; then install -m 644 deploy/honeycomb-research.service /etc/systemd/system/honeycomb-research.service && systemctl daemon-reload && systemctl enable --now honeycomb-research && systemctl --no-pager --lines=8 status honeycomb-research; elif sudo -n true 2>/dev/null; then sudo -n install -m 644 deploy/honeycomb-research.service /etc/systemd/system/honeycomb-research.service && sudo -n systemctl daemon-reload && sudo -n systemctl enable --now honeycomb-research && systemctl --no-pager --lines=8 status honeycomb-research; else echo "Root is needed for the permanent service. Run this as root: cd /home/jeffrey/honeycomb/research && install -m 644 deploy/honeycomb-research.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now honeycomb-research"; nohup setsid node src/cli.js run >> data/research.log 2>&1 & echo "Researcher started now in the background. It survives a terminal close, but not a reboot until the root command above is run."; fi
```

The unit file is `deploy/honeycomb-research.service` in this repo and installs to `/etc/systemd/system/honeycomb-research.service`. The line never waits for a sudo password: it uses `sudo -n`, and if root is not available it prints the one root command and starts the loop in the background instead.

If `node` is not on the box yet: `pkg install nodejs-lts` in Termux on a phone, or `sudo apt install nodejs` on the box.

Check it lives and survives:

```
sudo systemctl is-enabled honeycomb-research; sudo systemctl is-active honeycomb-research; tail -n 20 /home/jeffrey/honeycomb/research/data/research.log
```

## Read the report

One line, from the phone over ssh or on the box (it prints the summary and serves the page):

```
cd /home/jeffrey/honeycomb/research && node src/cli.js report && node src/cli.js serve
```

Then open `http://<box-ip>:8090/` on the phone, on the same Wi-Fi.

The page leads with one plain sentence: what is dead, what is live, and what it is worth right now in dollars per month. Below it: hypotheses open, hypotheses dead with the number that killed them, the current best niche, and the dollars per month.

To stop the loop:

```
sudo systemctl stop honeycomb-research && sudo systemctl disable honeycomb-research
```

## Alerts

Free ntfy topic `chenzo-keeper-7f3a91bd`. The loop sends one alert when a niche first clears the floor. No account, no key. Set `RESEARCH_ALERTS=false` to keep it local.

## Tests

```
npm test
```

The tests mock the RPC endpoint, so they run offline. They cover: keccak vectors and derived topic hashes, the 2,000-block log window, the response cache, the read-only method allowlist, the per-cycle RPC budget, schema idempotence and event dedupe, doc and PDF ingestion (including injected instructions staying data), the floor and winnable-venue probes on real-shaped Aave logs, the stopping rule at 29 vs 30 samples, finding and alert write-once, 15-minute monitoring of a found niche and its loss when the edge goes, and HTML escaping in the report.

## What this does not do

- No order book depth test, no MEV or competing-bot latency test.
- The gap rate counts one trade per profitable 15-minute observation; that is an assumption, and it is written in the finding.
- L2 gas costs exclude the L1 data component.
- Morpho bonuses use the configured bonus rate when the event has no loan-asset price.
- It does not send transactions, deploy contracts, or spend money. A transaction method is refused by the RPC client before any request leaves the box.
