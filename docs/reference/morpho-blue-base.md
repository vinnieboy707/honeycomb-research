# Morpho Blue on Base

venue: morpho-blue
chain: base
kind: provider
source: https://docs.morpho.org/get-started/resources/addresses/

Morpho Blue is deployed on Base mainnet, chain id 8453.

Morpho Blue on Base is 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb.

Morpho Blue charges a flash loan fee of 0 bps.

The liquidate function signature is liquidate(MarketParams,address,uint256,uint256,bytes).

MarketParams holds loanToken, collateralToken, oracle, irm and lltv, so the oracle source is set per market.

Morpho Blue has no protocol fee on a liquidation; the liquidator is paid the liquidation incentive set by the market lltv.
