// PURPOSE: Test file that checks facts.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractFacts, upsertFact, findFact, registrySummary, factId } from '../src/facts.js';
import { openDb, closeDb } from '../src/db.js';

const DOC = `# Aave V3 on Base

venue: aave-v3
chain: base

Aave V3 is deployed on Base mainnet, chain id 8453.

The Aave V3 Pool proxy on Base is 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5.

Aave V3 charges a flash loan fee of 5 bps on the amount borrowed.

A flash loan requires no token approval from the borrower.

WETH on Base uses 18 decimals.
`;

test('extraction keeps the exact quote and the source document', () => {
  const facts = extractFacts(DOC, { source: 'aave-v3-base.md' });
  const chain = facts.find((f) => f.kind === 'chain_id');
  assert.equal(chain.value, '8453');
  assert.equal(chain.chain, 'base');
  assert.equal(chain.venue, 'aave-v3');
  assert.equal(chain.source_doc, 'aave-v3-base.md');
  assert.ok(chain.source_quote.includes('chain id 8453'), 'quote is the sentence');

  const pool = facts.find((f) => f.kind === 'address' && f.name === 'pool');
  assert.equal(pool.value, '0xa238dd80c259a72e81d7e4664a9801593f98d1c5');

  const fee = facts.find((f) => f.kind === 'fee_bps');
  assert.equal(fee.value, '5');
  assert.equal(fee.name, 'flash_fee_bps');

  const auth = facts.find((f) => f.kind === 'auth');
  assert.equal(auth.value, 'none');

  const dec = facts.find((f) => f.kind === 'decimals');
  assert.equal(dec.value, '18');
  assert.equal(dec.name, 'weth_decimals');
});

test('a percentage becomes bps, and parts per million too', () => {
  const pct = extractFacts('The pool charges a swap fee of 0.05% on the input amount.', { source: 'x.md', venue: 'uniswap-v3-500' });
  assert.equal(pct.find((f) => f.kind === 'fee_bps').value, '5');
  const ppm = extractFacts('The pool charges a swap fee of 3000 parts per million.', { source: 'y.md', venue: 'uniswap-v3-3000' });
  assert.equal(ppm.find((f) => f.kind === 'fee_bps').value, '30');
});

test('the registry refuses duplicates and counts documents', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-facts-'));
  const db = openDb(path.join(dir, 'db.sqlite'));
  const facts = extractFacts(DOC, { source: 'aave-v3-base.md' });
  let added = 0;
  for (const f of facts) if (upsertFact(db, f)) added += 1;
  assert.ok(added >= 5);
  for (const f of facts) upsertFact(db, f);
  const s = registrySummary(db);
  assert.equal(s.facts, added, 'no duplicate rows');
  assert.equal(s.docs, 1);
  assert.ok(findFact(db, 'fee_bps', 'flash_fee_bps', { venue: 'aave-v3' }));
  assert.equal(findFact(db, 'fee_bps', 'flash_fee_bps', { venue: 'morpho-blue' }), null);
  assert.equal(factId(facts[0]), factId(facts[0]));
  closeDb(db);
});

test('a capability with no fact is simply absent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-facts2-'));
  const db = openDb(path.join(dir, 'db.sqlite'));
  assert.equal(findFact(db, 'function', 'liquidationCall', { venue: 'aave-v3' }), null);
  closeDb(db);
});
