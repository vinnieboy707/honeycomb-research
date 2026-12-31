// PURPOSE: Test file that checks provenance.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { root } from '../src/config.js';
import { checkProvenance, addressesInDoc } from '../src/provenance.js';

const docsDir = path.join(root, 'docs', 'reference');
const readsPath = path.join(root, 'data', 'chain-reads.json');

test('every address a reference document states has a chain read on its own chain', () => {
  const out = checkProvenance({ docsDir, readsPath });
  assert.ok(out.rows.length >= 9, `expected at least 9 address rows, got ${out.rows.length}`);
  assert.deepEqual(out.rows.filter((r) => !r.ok), []);
  for (const row of out.rows) {
    assert.equal(row.ok, true, row.message);
    assert.equal(row.chain_id, 8453);
    assert.ok(row.code_bytes > 0);
    assert.ok(row.read_at);
  }
});

test('a stated address without a chain read is refused, not passed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-prov-'));
  try {
    fs.writeFileSync(path.join(dir, 'x.md'), '# X\n\nchain: base\n\nThe pool is 0x1111111111111111111111111111111111111111.\n');
    const reads = path.join(dir, 'reads.json');
    fs.writeFileSync(reads, JSON.stringify({ taken_at: 'T', reads: [] }));
    const out = checkProvenance({ docsDir: dir, readsPath: reads });
    assert.equal(out.rows.length, 1);
    assert.equal(out.rows[0].ok, false);
    assert.match(out.rows[0].message, /no chain read/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a read with no code or on the wrong chain does not satisfy provenance', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-prov-'));
  try {
    const address = '0x1111111111111111111111111111111111111111';
    fs.writeFileSync(path.join(dir, 'x.md'), `# X\n\nchain: base\n\nAddress ${address}.\n`);
    const reads = path.join(dir, 'reads.json');
    fs.writeFileSync(reads, JSON.stringify({ taken_at: 'T', reads: [
      { address, chain_id: 8453, block: 1, code_present: false, code_bytes: 0, read_at: '2026-12-18T00:00:00Z' },
    ] }));
    assert.equal(checkProvenance({ docsDir: dir, readsPath: reads }).rows[0].ok, false);
    fs.writeFileSync(reads, JSON.stringify({ taken_at: 'T', reads: [
      { address, chain_id: 1, block: 1, code_present: true, code_bytes: 10, read_at: '2026-12-18T00:00:00Z' },
    ] }));
    assert.match(checkProvenance({ docsDir: dir, readsPath: reads }).rows[0].message, /no chain read/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('addresses are read case-insensitively', () => {
  const mixed = 'x 0xAbCdEf0123456789abcdef0123456789ABCDEF01 and 0xabcdef0123456789abcdef0123456789abcdef01';
  assert.deepEqual(addressesInDoc(mixed), ['0xabcdef0123456789abcdef0123456789abcdef01']);
});
