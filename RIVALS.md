# Rivals: what the other liquidators do

Chain: Ethereum mainnet (ethereum). Window: blocks 26596440-26625239 (4.00 days, 28800 blocks).

Source: Aave V3 `LiquidationCall` logs, one row per event, read with `eth_getLogs`; gas and tip from `eth_getTransactionReceipt` and the block header; health factor from `getUserAccountData` at block-1.

Command: `node src/cli.js rivals --chain ethereum --from 26596440 --to 26625239 --days 4`.

Pools: Aave V3 Core `0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2`, Aave V3 Lido `0x4e033931ad43597d96d6bcc25c280717730b58b1`.

Sources: logs `https://rpc.flashbots.net` (2000 blocks per request, 250 ms apart); receipts and health factors `https://eth-mainnet.public.blastapi.io`; WETH price `Uniswap V3 WETH/USDC 0.05% on Ethereum mainnet` at $1,472.

Raw record: `data/rivals/ethereum-26596440-26625239.jsonl` (33 rows).

## 1. Who takes what

33 liquidation events, 10 distinct liquidators, 32 priced in USD (1 had no price and is counted but not valued).

Not priced: USDtb/WBTC x1. No USD price from a real Uniswap V3 pool on this chain (or no decimals read), so these rows carry no dollar figure.

| liquidator | events | debt assets | collateral assets | smallest | median | largest | median gas | median tip | gas cost |
|---|---|---|---|---|---|---|---|---|---|
| `0x3f7e751cb8dcd2819094a9b839661b1e5aacf3ab` | 7 | USDT, USDS, GHO, USDC | WETH, WBTC | $0.13 | $0.23 | $0.32 | 6844900 | 0.059505 gwei | $2.8897 |
| `0xeb08144eb947211571b729b25be4846e6a251e42` | 7 | USDC, USDS, USDtb, GHO, WBTC | WETH, wstETH, weETH, WBTC, USDC | $0.00 | $0.12 | $0.21 | 4328010 | 0.020984 gwei | $0.3766 |
| `0x6f33a527d716e034f0631d8e9ecf85df091386ac` | 5 | USDC | wstETH, WETH | $0.00 | $0.04 | $0.13 | 6844900 | 0.052775 gwei | $2.8897 |
| `0x00acd5005200e7009beb000000e35e1e002b5565` | 4 | crvUSD, USDC, USDe | cbBTC, WBTC, USDT | $0.72 | $5.77 | $49.37 | 506734 | 0.192469 gwei | $0.2228 |
| `0x39a4fda04c343e849114f62d1547087426e5e997` | 4 | USDC | WBTC, WETH | $53.51 | $1,554 | $4,503 | 1248258.5 | 0.000000 gwei | $0.7099 |
| `0x2f58c31578c6d8cd481d2e49a8e511d42ee54992` | 2 | USDC | WETH | $196.04 | $1,346 | $2,496 | 583090 | 0.000000 gwei | $0.7132 |
| `0x1f2f10d1c40777ae1da742455c65828ff36df387` | 1 | WETH | WETH | $278.04 | $278.04 | $278.04 | 284202 | 24.917665 gwei | $11.1215 |
| `0x4a00d2e63732932d00f3005c006141fe85000000` | 1 | USDT | DAI | $2.35 | $2.35 | $2.35 | 457298 | 0.000912 gwei | $0.0906 |
| `0x50d5a61268c2b5721b49f33d57d04e65fffc5783` | 1 | WETH | WETH | $279.63 | $279.63 | $279.63 | 388153 | 19.579756 gwei | $11.2243 |
| `0xaa8931c0c59901ff39fa6c9a2e046dbc31907b4b` | 1 | WETH | WETH | $279.15 | $279.15 | $279.15 | 334531 | 0.000000 gwei | $0.0394 |

### What each rival always does, and never does

- `0x3f7e751cb8dcd2819094a9b839661b1e5aacf3ab` — **bot with a rule**. 7 events, 7 priced. In the crossing block: 0; already liquidatable before: 7; health factor unread: 0. Second event in one block: 3. Why: 3 second events in one block; 7 events in the window; realised bonus 3.78% every time.
- `0xeb08144eb947211571b729b25be4846e6a251e42` — **bot with a rule**. 7 events, 6 priced. In the crossing block: 0; already liquidatable before: 7; health factor unread: 0. Second event in one block: 3. Why: 3 second events in one block; 7 events in the window; realised bonus 5.46% every time.
- `0x6f33a527d716e034f0631d8e9ecf85df091386ac` — **bot with a rule**. 5 events, 5 priced. In the crossing block: 0; already liquidatable before: 5; health factor unread: 0. Second event in one block: 2. Why: 2 second events in one block; 5 events in the window; realised bonus 4.36% every time.
- `0x00acd5005200e7009beb000000e35e1e002b5565` — **unclear**. 4 events, 4 priced. In the crossing block: 2; already liquidatable before: 2; health factor unread: 0. Second event in one block: 0. Why: 4 events, no second event in a block, too few to separate a rule from luck.
- `0x39a4fda04c343e849114f62d1547087426e5e997` — **bot with a rule**. 4 events, 4 priced. In the crossing block: 4; already liquidatable before: 0; health factor unread: 0. Second event in one block: 2. Why: 2 second events in one block; realised bonus 5.27% every time.
- `0x2f58c31578c6d8cd481d2e49a8e511d42ee54992` — **bot with a rule**. 2 events, 2 priced. In the crossing block: 2; already liquidatable before: 0; health factor unread: 0. Second event in one block: 1. Why: 1 second event in one block.
- `0x1f2f10d1c40777ae1da742455c65828ff36df387` — **occasional manual actor**. 1 event, 1 priced. In the crossing block: 1; already liquidatable before: 0; health factor unread: 0. Second event in one block: 0. Why: only 1 event in the window; never a second event in one block.
- `0x4a00d2e63732932d00f3005c006141fe85000000` — **occasional manual actor**. 1 event, 1 priced. In the crossing block: 0; already liquidatable before: 1; health factor unread: 0. Second event in one block: 0. Why: only 1 event in the window; never a second event in one block.
- `0x50d5a61268c2b5721b49f33d57d04e65fffc5783` — **occasional manual actor**. 1 event, 1 priced. In the crossing block: 1; already liquidatable before: 0; health factor unread: 0. Second event in one block: 0. Why: only 1 event in the window; never a second event in one block.
- `0xaa8931c0c59901ff39fa6c9a2e046dbc31907b4b` — **occasional manual actor**. 1 event, 1 priced. In the crossing block: 1; already liquidatable before: 0; health factor unread: 0. Second event in one block: 0. Why: only 1 event in the window; never a second event in one block.

## 2. What they skip

Positions seen (accounts that emitted at least one event): 28. Health factor after the liquidation block was read for 28: 0 were still under 1.00 when the block closed and nobody touched them again in that block.

At the end of the window, 28 positions were read: 0 were still under 1.00 with no later event.

**NOT MEASURED:** liquidatable positions that were never touched and never borrowed-into an event. Reason: Aave V3 exposes no borrower list on chain. A read-only RPC cannot enumerate the pool borrowers, so a position that was liquidatable and ignored is invisible here. Cheapest way to measure it: needs an indexer (for example a subgraph query for borrowers per reserve); no eth_getLogs or eth_call answers it.

## 3. The floor they price at

Smallest event each rival accepted, the gas it paid, the bonus it realised, and the debt size at which its own gas would eat the whole bonus. Below the implied floor it does not fire: that is the market it has handed to us.

| liquidator | smallest accepted | median gas cost | realised bonus | break-even debt | implied floor |
|---|---|---|---|---|---|
| `0x3f7e751cb8dcd2819094a9b839661b1e5aacf3ab` | $0.13 | $2.8897 | 3.78% | $76.43 | **$0.13** |
| `0xeb08144eb947211571b729b25be4846e6a251e42` | $0.00 | $0.3766 | 5.46% | $6.90 | **$0.00** |
| `0x6f33a527d716e034f0631d8e9ecf85df091386ac` | $0.00 | $2.8897 | 4.36% | $66.35 | **$0.00** |
| `0x00acd5005200e7009beb000000e35e1e002b5565` | $0.72 | $0.2228 | 5.48% | $4.06 | **$0.72** |
| `0x39a4fda04c343e849114f62d1547087426e5e997` | $53.51 | $0.7099 | 5.27% | $13.46 | **$53.51** |
| `0x2f58c31578c6d8cd481d2e49a8e511d42ee54992` | $196.04 | $0.7132 | 8.40% | $8.49 | **$196.04** |
| `0x1f2f10d1c40777ae1da742455c65828ff36df387` | $278.04 | $11.1215 | 4.00% | $278.04 | **$278.04** |
| `0x4a00d2e63732932d00f3005c006141fe85000000` | $2.35 | $0.0906 | 4.02% | $2.25 | **$2.35** |
| `0x50d5a61268c2b5721b49f33d57d04e65fffc5783` | $279.63 | $11.2243 | 4.00% | $280.61 | **$279.63** |
| `0xaa8931c0c59901ff39fa6c9a2e046dbc31907b4b` | $279.15 | $0.0394 | 4.00% | $0.98 | **$279.15** |

Lowest implied floor: **$0.00** of debt. Highest: $279.63.

4 rivals have no floor that binds: 0x3f7e…f3ab, 0xeb08…1e42, 0x6f33…86ac, 0x00ac…5565 take events under $1, so size is not what stops them. The next thing that stops them is their time, not their price.

## 4. Habits worth exploiting

Each value below is what the events behind the habit paid, at the measured rate over this window. It is the size of the prize, not a promise that we win it.

### H1 — 0x3f7e…f3ab, 0xeb08…1e42 and 0x6f33…86ac never fire in the block the position crosses

- **Predicts:** In the next window none of these 3 liquidators fires in the block a position crosses. One of them doing it kills the hypothesis.
- **Evidence:** 11 events in the window were taken in the block a position crossed; none of these 3 rivals took one.
- **Worth per month:** $303.14 at the measured rate (n=11), median net $3.6745 per event.
- **Assumptions:** crossing = health factor >= 1.00 at block-1 and liquidatable at the liquidation block; capital assumed free.
- **Cheapest test:** run `node src/cli.js rivals --chain ethereum --days 1` and check all 3 addresses.

### H2 — 0x6f33…86ac, 0x2f58…4992, 0x1f2f…f387, 0x4a00…0000, 0x50d5…5783 and 0xaa89…7b4b have never taken WBTC collateral

- **Predicts:** In the next window none of these 6 liquidators takes WBTC collateral. One of them doing it kills the hypothesis.
- **Evidence:** 6 events in the window seized WBTC; none of these 6 rivals took one.
- **Worth per month:** $23.44 at the measured rate (n=6, sample too small to rely on), median net $0.5208 per event.
- **Assumptions:** the collateral asset is the seized asset in the event; capital assumed free.
- **Cheapest test:** run `node src/cli.js rivals --chain ethereum --days 1` and check all 6 addresses.

### H3 — 0x3f7e…f3ab, 0xeb08…1e42, 0x6f33…86ac, 0x39a4…e997, 0x2f58…4992, 0x1f2f…f387, 0x4a00…0000, 0x50d5…5783 and 0xaa89…7b4b have never taken USDT collateral

- **Predicts:** In the next window none of these 9 liquidators takes USDT collateral. One of them doing it kills the hypothesis.
- **Evidence:** 2 events in the window seized USDT; none of these 9 rivals took one.
- **Worth per month:** $0.18 at the measured rate (n=2, sample too small to rely on), median net $0.0121 per event.
- **Assumptions:** the collateral asset is the seized asset in the event; capital assumed free.
- **Cheapest test:** run `node src/cli.js rivals --chain ethereum --days 1` and check all 9 addresses.

Measured and not worth taking: 0xaa89…7b4b does not take events under $279.15 ($-76.25/month); 0x1f2f…f387 does not take events under $278.04 ($-93.32/month); 0x39a4…e997 does not take events under $53.51 ($-101.14/month); 0x2f58…4992 does not take events under $196.04 ($-108.85/month); 0x4a00…0000 does not take events under $2.35 ($-259.92/month). They are kept in the JSON so a later window can flip them.

## 5. What this cannot see

- Liquidatable positions that nobody touched and that never emitted an event: no on-chain borrower list, so they are invisible (see the NOT MEASURED line above).
- Capital cost. Net per event is the liquidation bonus minus gas only, so every monthly value here is a lower bound.
- Assets with no price on this chain. They are counted, never valued.
- Identities. An address is an address. Nothing here names a person or claims who runs a bot.

