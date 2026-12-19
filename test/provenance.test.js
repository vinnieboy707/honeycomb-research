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

// Each half of the code test must hold alone: a read that says "no code" is
// refused even when it carries a byte count, and a read with zero bytes is
// refused even when it says code is present.
test('code_present false is refused even when code_bytes > 0, and code_bytes 0 is refused even when code_present is true', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-prov-'));
  try {
    const address = '0x1111111111111111111111111111111111111111';
    fs.writeFileSync(path.join(dir, 'x.md'), `# X\n\nchain: base\n\nAddress ${address}.\n`);
    const reads = path.join(dir, 'reads.json');
    const base = { address, chain_id: 8453, block: 1, read_at: '2026-12-18T00:00:00Z' };
    for (const read of [
      { ...base, code_present: false, code_bytes: 10 },
      { ...base, code_bytes: 10 },
      { ...base, code_present: 'yes', code_bytes: 10 },
      { ...base, code_present: true, code_bytes: 0 },
    ]) {
      fs.writeFileSync(reads, JSON.stringify({ taken_at: 'T', reads: [read] }));
      const row = checkProvenance({ docsDir: dir, readsPath: reads }).rows[0];
      assert.equal(row.ok, false, `accepted ${JSON.stringify(read)}`);
      assert.match(row.message, /has no code, block or read time/);
    }
    fs.writeFileSync(reads, JSON.stringify({ taken_at: 'T', reads: [{ ...base, code_present: true, code_bytes: 10 }] }));
    assert.equal(checkProvenance({ docsDir: dir, readsPath: reads }).rows[0].ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('addresses are read case-insensitively', () => {
  const mixed = 'x 0xAbCdEf0123456789abcdef0123456789ABCDEF01 and 0xabcdef0123456789abcdef0123456789abcdef01';
  assert.deepEqual(addressesInDoc(mixed), ['0xabcdef0123456789abcdef0123456789abcdef01']);
});
