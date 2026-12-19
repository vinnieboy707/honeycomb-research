// Address provenance rule (from the stats-gate skill): every address a
// reference document states must have a chain read on its own chain. A
// document names its chain in the header (`chain: base`) and, when it does,
// its numeric chain id (`chain id 8453`). The reads live in data/chain-reads.json.
import fs from 'node:fs';
import path from 'node:path';

const ADDRESS_RE = /0x[0-9a-fA-F]{40}/g;
const CHAIN_IDS = { base: 8453, 'base-sepolia': 84532, arbitrum: 42161, optimism: 10 };

export function addressesInDoc(text) {
  return [...new Set((text.match(ADDRESS_RE) ?? []).map((a) => a.toLowerCase()))];
}

export function chainOfDoc(text) {
  const named = text.match(/^\s*chain:\s*([a-z0-9-]+)\s*$/im);
  const id = text.match(/chain id\s+(\d+)/i);
  const chain = named ? named[1].toLowerCase() : null;
  const chainId = id ? Number(id[1]) : (chain && CHAIN_IDS[chain]) || null;
  return { chain, chainId };
}

export function loadChainReads(file) {
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const reads = Array.isArray(doc.reads) ? doc.reads : [];
  const map = new Map();
  for (const read of reads) map.set(`${String(read.chain_id)}:${String(read.address).toLowerCase()}`, read);
  return { doc, map };
}

// One row per stated address: ok only when data/chain-reads.json holds a read
// on the document's chain with code_present === true, code_bytes > 0, a block
// and a read time; every other case is a refusal row with the reason.
export function checkProvenance({ docsDir, readsPath }) {
  const { doc, map } = loadChainReads(readsPath);
  const files = fs.readdirSync(docsDir).filter((f) => f.endsWith('.md')).sort();
  const rows = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(docsDir, file), 'utf8');
    const { chain, chainId } = chainOfDoc(text);
    for (const address of addressesInDoc(text)) {
      if (chainId === null) {
        rows.push({ ok: false, file, address, chain_id: null, message: `${file} states ${address} but names no chain` });
        continue;
      }
      const read = map.get(`${chainId}:${address}`);
      if (!read) {
        rows.push({ ok: false, file, address, chain_id: chainId, message: `${file} states ${address} on chain ${chain} (${chainId}) with no chain read in data/chain-reads.json` });
        continue;
      }
      if (read.code_present !== true || !(read.code_bytes > 0) || !Number.isFinite(read.block) || !read.read_at) {
        rows.push({ ok: false, file, address, chain_id: chainId, message: `${file} states ${address} on chain ${chainId} and the chain read has no code, block or read time` });
        continue;
      }
      rows.push({ ok: true, file, address, chain_id: chainId, block: read.block, code_bytes: read.code_bytes, read_at: read.read_at, message: `${address} on chain ${chainId} has ${read.code_bytes} code bytes at block ${read.block} (${file})` });
    }
  }
  return { rows, readsCount: map.size, docs: files, takenAt: doc.taken_at ?? null };
}
