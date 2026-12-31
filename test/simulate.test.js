// PURPOSE: Test file that checks simulate.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import { midUsdcPerWeth, swap, simulateOne } from '../src/simulate.js';

// A pool state built from a human price, with raw units and liquidity.
function pool(priceUsdcPerWeth, { feePpm = 500, liquidity = 1e24, wethIsToken0 = true, address = '0xpool0' } = {}) {
  // raw price = human price / 10^(d0-d1), so human = raw * 10^(d0-d1)
  const rawPrice0in1 = wethIsToken0 ? priceUsdcPerWeth * 10 ** (6 - 18) : (1 / priceUsdcPerWeth) * 10 ** (18 - 6);
  return {
    address,
    feePpm,
    sqrtP: Math.sqrt(rawPrice0in1),
    L: liquidity,
    wethIsToken0,
  };
}

test('the pool mid is read back as USDC per WETH', () => {
  assert.ok(Math.abs(midUsdcPerWeth(pool(3000), true) - 3000) < 1e-6);
  assert.ok(Math.abs(midUsdcPerWeth(pool(1500, { wethIsToken0: false }), false) - 1500) < 1e-6);
});

test('a swap through a 30 bps pool returns less than the mid price', () => {
  const p = pool(3000, { feePpm: 3000 });
  const out = swap(p, { amountIn: 2500, tokenIn: 'usdc', wethIsToken0: true });
  assert.ok(out.amountOut > 0 && out.amountOut < 2500 / 3000, 'paid the fee and the impact');
  assert.ok(out.impactBps > -1 && out.impactBps < 10, `impact is measured, got ${out.impactBps}`);
});

test('a plan clears only after both pool fees, the flash fee and gas', () => {
  const cheap = pool(3000, { feePpm: 500, address: '0xcheap' });
  const dear = pool(3030, { feePpm: 3000, address: '0xdear' }); // 100 bps gross
  const pools = new Map([[cheap.address, cheap], [dear.address, dear]]);
  const plan = {
    id: 'plan:test',
    config: {
      pool_entry: { value: cheap.address },
      pool_exit: { value: dear.address },
      provider_fee_bps: { value: '0' },
    },
  };
  const sample = simulateOne({ plan, pools, notionalUsd: 2500, gasUsd: 0.01, block: 1 });
  assert.ok(sample, 'sample taken');
  assert.ok(sample.gross_bps > 90 && sample.gross_bps < 110, `gross ${sample.gross_bps}`);
  assert.ok(sample.net_bps < sample.gross_bps, 'net is below gross');
  assert.ok(sample.net_usd < 2500 * 0.01, 'net is in dollars, not bps');
  assert.ok(sample.meta.entry_fee_bps === 5 && sample.meta.exit_fee_bps === 30);
});

test('a 9.23 bps gap between a 5 bps and a 30 bps pool is negative net', () => {
  const cheap = pool(3000, { feePpm: 500, address: '0xcheap' });
  const dear = pool(3000 * (1 + 9.23 / 10000), { feePpm: 10000, address: '0xdear' });
  const pools = new Map([[cheap.address, cheap], [dear.address, dear]]);
  const sample = simulateOne({
    plan: { id: 'p', config: { pool_entry: { value: cheap.address }, pool_exit: { value: dear.address }, provider_fee_bps: { value: '5' } } },
    pools, notionalUsd: 2500, gasUsd: 0.01, block: 1,
  });
  // 9.23 bps gross cannot pay 5 + 100 bps of pool fees plus 5 bps flash fee.
  assert.ok(sample.net_bps < 0, `net ${sample.net_bps} bps must be negative`);
  assert.ok(sample.net_usd < 0);
});
