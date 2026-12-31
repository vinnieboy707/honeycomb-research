// PURPOSE: Venues worth reading for free on Base: Aave V3, Morpho Blue, Compound III.
// Venues worth reading for free on Base: Aave V3, Morpho Blue, Compound III.
// Topic hashes and selectors are computed from signatures at load time.

import { eventTopic, selector } from './keccak.js';
import { hexToBigInt } from './rpc.js';

export const WETH_BASE = '0x4200000000000000000000000000000000000006';

export const STABLES = new Map([
  ['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 'USDC'],
  ['0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca', 'USDbC'],
  ['0xfde4c96c8593536e31f229ea8f37b2ada2699bb2', 'USDT'],
  ['0x50c5725949a6f0c72e6c4a641f24049a917db0cb', 'DAI'],
]);

export const AAVE_POOL_BASE = '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5';
export const MORPHO_BLUE_BASE = '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb';
export const COMET_USDC_BASE = '0x46e6b214b524310239732D51387075E0e70970bf';

export const AAVE_LIQUIDATION_SIG =
  'LiquidationCall(address,address,address,uint256,uint256,address,bool)';
export const MORPHO_LIQUIDATE_SIG =
  'Liquidate(bytes32,address,address,uint256,uint256,uint256,uint256,uint256,uint256)';
export const COMET_ABSORB_SIG =
  'AbsorbDebt(address,address,uint256,uint256)';

export const MORPHO_MARKET_PARAMS_SELECTOR = selector('idToMarketParams(bytes32)');

export const topics = {
  aaveLiquidation: eventTopic(AAVE_LIQUIDATION_SIG),
  morphoLiquidate: eventTopic(MORPHO_LIQUIDATE_SIG),
  cometAbsorb: eventTopic(COMET_ABSORB_SIG),
};

function words(data) {
  const hex = String(data || '0x').replace(/^0x/, '');
  const out = [];
  for (let i = 0; i + 64 <= hex.length; i += 64) out.push(hexToBigInt(`0x${hex.slice(i, i + 64)}`) ?? 0n);
  return out;
}

function toNumber(big, decimals) {
  if (big === null || big === undefined) return null;
  const scale = 10n ** BigInt(decimals);
  const whole = big / scale;
  const frac = big % scale;
  return Number(whole) + Number(frac) / Number(scale);
}

function topicAddress(topic) {
  if (!topic) return null;
  return `0x${String(topic).slice(-40)}`.toLowerCase();
}

// Aave V3: bonus is the configured liquidation bonus on the debt covered.
export const aaveVenue = {
  key: 'aave-v3',
  label: 'Aave V3 Base',
  chain: 'base',
  address: AAVE_POOL_BASE,
  event: 'LiquidationCall',
  topic0: topics.aaveLiquidation,
  gasUnits: 400000,
  async decode(log, ctx) {
    const w = words(log.data);
    const debtAsset = topicAddress(log.topics?.[2]);
    const collateralAsset = topicAddress(log.topics?.[1]);
    const debtRaw = w[0] ?? 0n;
    const collateralRaw = w[1] ?? 0n;
    const debtDecimals = await ctx.decimals(debtAsset);
    const collateralDecimals = await ctx.decimals(collateralAsset);
    const debtAmount = toNumber(debtRaw, debtDecimals);
    const collateralAmount = toNumber(collateralRaw, collateralDecimals);
    const debtPrice = await ctx.priceOf(debtAsset);
    const collateralPrice = await ctx.priceOf(collateralAsset);
    const debtUsd = debtPrice === null || debtAmount === null ? null : debtAmount * debtPrice;
    const collateralUsd = collateralPrice === null || collateralAmount === null ? null : collateralAmount * collateralPrice;
    const bonusUsd = debtUsd === null ? null : (debtUsd * ctx.config.liquidationBonusBps) / 10000;
    return {
      debtUsd,
      bonusUsd,
      data: {
        debtAsset,
        collateralAsset,
        debtAmount,
        collateralAmount,
        debtUsd,
        collateralUsd,
        bonusBps: ctx.config.liquidationBonusBps,
        priced: bonusUsd !== null,
      },
    };
  },
};

// Morpho Blue: the market id is in topic1, so the loan token comes from the
// contract itself (cached per market id). No guessed asset addresses.
export const morphoVenue = {
  key: 'morpho-blue',
  label: 'Morpho Blue Base',
  chain: 'base',
  address: MORPHO_BLUE_BASE,
  event: 'Liquidate',
  topic0: topics.morphoLiquidate,
  gasUnits: 350000,
  async decode(log, ctx) {
    const w = words(log.data);
    const marketId = log.topics?.[1];
    const assetsRepaid = toNumber(w[0] ?? 0n, 18); // corrected after reading loan decimals
    let loanToken = null;
    let collateralToken = null;
    try {
      const res = await ctx.rpcFor('base').callContract(MORPHO_BLUE_BASE, `${MORPHO_MARKET_PARAMS_SELECTOR}${String(marketId).slice(2)}`);
      const hex = String(res || '').replace(/^0x/, '');
      loanToken = `0x${hex.slice(24, 64)}`.toLowerCase();
      collateralToken = `0x${hex.slice(88, 128)}`.toLowerCase();
    } catch {
      loanToken = null;
    }
    const loanDecimals = loanToken ? await ctx.decimals(loanToken) : 18;
    const repaid = toNumber(w[0] ?? 0n, loanDecimals);
    const loanPrice = loanToken ? await ctx.priceOf(loanToken) : null;
    const debtUsd = loanPrice === null || repaid === null ? null : repaid * loanPrice;
    const bonusUsd = debtUsd === null ? null : (debtUsd * ctx.config.liquidationBonusBps) / 10000;
    return {
      debtUsd,
      bonusUsd,
      data: { marketId, loanToken, collateralToken, repaid, assetsRepaidApprox: assetsRepaid, debtUsd, priced: debtUsd !== null },
    };
  },
};

// Compound III: AbsorbDebt is a bad-debt write-off, not a profitable
// liquidation. It is recorded with zero bonus so it cannot be mistaken for
// a winnable opportunity.
export const cometVenue = {
  key: 'compound-v3',
  label: 'Compound III Base (cUSDCv3)',
  chain: 'base',
  address: COMET_USDC_BASE,
  event: 'AbsorbDebt',
  topic0: topics.cometAbsorb,
  gasUnits: 0,
  async decode(log) {
    const w = words(log.data);
    return {
      debtUsd: null,
      bonusUsd: 0,
      data: {
        note: 'absorb = bad debt write-off, keeper profit 0',
        collateralAbsorbedRaw: String(w[0] ?? 0n),
        usdValueRaw: String(w[1] ?? 0n),
        priced: false,
      },
    };
  },
};

export const baseVenues = [aaveVenue, morphoVenue, cometVenue];
