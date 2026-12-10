# Aave V3 on Base

venue: aave-v3
chain: base
kind: provider
source: https://aave.com/docs/developers/deployed-contracts

Aave V3 is deployed on Base mainnet, chain id 8453.

The Aave V3 Pool proxy on Base is 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5.

Aave V3 charges a flash loan fee of 5 bps on the amount borrowed.

The flashLoan function signature is flashLoan(address,address[],uint256[],uint256[],address,bytes,uint16).

A flash loan requires no token approval from the borrower, because the pool takes the assets back in the same transaction.

WETH on Base is 0x4200000000000000000000000000000000000006.

USDC on Base is 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913.
