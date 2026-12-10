# Uniswap V3 factory and fee tiers on Base

venue: uniswap-v3
chain: base
kind: venue
source: https://docs.uniswap.org/contracts/v3/reference/deployments/base-deployments

Uniswap V3 is deployed on Base mainnet, chain id 8453.

The Uniswap V3 factory on Base is 0x33128a8fC17869897dcE68Ed026d694621f6FDfD.

Uniswap V3 pools charge a fixed fee per swap: 100, 500, 3000 or 10000 parts per million.

The pool fee is charged on the input amount of a swap.

A Uniswap V3 pool stores its price in slot0 as sqrtPriceX96, and its in-range depth as liquidity.

Swapping on a Uniswap V3 pool moves sqrtPriceX96 by the trade size divided by the liquidity, so a large trade pays more than the fee.

WETH on Base is 0x4200000000000000000000000000000000000006.

USDC on Base is 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913.
