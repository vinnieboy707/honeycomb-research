# dRPC paid bounds and live readings

dRPC states its own host shape: `https://lb.drpc.live/{network}/{key}`, or the same key in a `Drpc-Key` header. This repo builds the first form in `src/config.js` `drpcKeyedRpc`, from `DRPC_API_KEY` and the chain's network name in `src/drpc.js` `PAID_NETWORKS` (`base`, `base-sepolia`, `arbitrum`, `optimism`). `hostOf` prints the host only; the key is never written here.

## Free tier, measured

- batch 3
- log range 100 blocks
- 10 000 log entries
- 2 s timeout
- 25 requests a second
- error codes 31 (batch), 35 (log range), 19 (internal)

## Paid plans, from the plan table

| plan | requests a second | call gap |
| --- | --- | --- |
| payg | 100 | 10 ms |
| pro | 300 | 3.33 ms |
| scale | 600 | 1.67 ms |
| enterprise | unstated | refusal: rate_unstated |

No dRPC page states a paid batch, log range or timeout, so a paid call keeps the free bounds. `PAID_BOUND_SOURCE = 'free_tier_only'` records that choice, and a test holds it.

## Refusals

A stated refusal is the correct answer to a gap: `plan_unread` for a plan not in the table, `rate_unstated` for enterprise, `network_unset` for a chain outside `PAID_NETWORKS`, `drpc_key_unset` for a missing key, and `paid_tier_method` for a method outside the read allowlist.

## Live readings

- 2026-12-18: keyed `eth_chainId` on base: not proved live. `DRPC_API_KEY` is not set in the audit environment, so no keyed request was sent and no key value is recorded.
