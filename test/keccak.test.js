// PURPOSE: Test file that checks keccak.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak256, selector, eventTopic } from '../src/keccak.js';
import { topics, AAVE_LIQUIDATION_SIG, MORPHO_LIQUIDATE_SIG, COMET_ABSORB_SIG } from '../src/venues.js';

test('keccak256 matches known vectors', () => {
  assert.equal(keccak256(''), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(keccak256('abc'), '0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
  assert.equal(selector('transfer(address,uint256)'), '0xa9059cbb');
});

test('event topics are derived from signatures, not hardcoded', () => {
  assert.equal(eventTopic(AAVE_LIQUIDATION_SIG), topics.aaveLiquidation);
  assert.match(topics.aaveLiquidation, /^0xe413a321e8681d831f/);
  assert.equal(topics.morphoLiquidate, eventTopic(MORPHO_LIQUIDATE_SIG));
  assert.equal(topics.cometAbsorb, eventTopic(COMET_ABSORB_SIG));
  assert.equal(new Set(Object.values(topics)).size, 3);
});
