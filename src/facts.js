// The fact registry. The loop keeps only facts a plan can use:
// chain id, venue, contract address, function signature, fee in bps, borrow
// limit, decimals, auth requirement, cooldown, oracle source. Every fact keeps
// the document it came from and the exact sentence (quote) that states it.
//
// A capability that is not in this registry may not appear in a plan.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { root } from './config.js';
import { nowIso } from './db.js';
import { extractText } from './docs/extract.js';
import { sanitizeText } from './docs/claims.js';

export const DOCS_DIR = path.join(root, 'docs', 'reference');
export const FACT_KINDS = [
  'chain_id', 'address', 'function', 'fee_bps', 'decimals', 'auth', 'cooldown', 'borrow_limit', 'oracle',
];

export const KIND_LABEL = {
  chain_id: 'chain id',
  address: 'address',
  function: 'function',
  fee_bps: 'fee (bps)',
  decimals: 'decimals',
  auth: 'auth',
  cooldown: 'cooldown',
  borrow_limit: 'borrow limit',
  oracle: 'oracle',
};

const VENUE_WORDS = [
  ['aave', 'aave-v3'],
  ['morpho', 'morpho-blue'],
  ['compound', 'compound-v3'],
  ['comet', 'compound-v3'],
  ['uniswap', 'uniswap-v3'],
  ['balancer', 'balancer-v2'],
];

function venueFrom(text, fallback = null) {
  const t = String(text).toLowerCase();
  for (const [word, venue] of VENUE_WORDS) if (t.includes(word)) return venue;
  return fallback;
}

// Header lines at the top of a reference document: "venue: aave-v3".
export function docHeader(text) {
  const out = {};
  for (const line of String(text).split('\n').slice(0, 20)) {
    const m = line.match(/^\s*([a-z_]+)\s*:\s*(.+?)\s*$/i);
    if (m) out[m[1].toLowerCase()] = m[2];
  }
  return out;
}

export function sentences(text) {
  return sanitizeText(text)
    .replace(/^[#>*\-\s]+/gm, '')
    .split(/(?<=[.!?])\s+|\n{2,}/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 20 && s.length <= 600);
}

function addrName(s) {
  const t = s.toLowerCase();
  if (t.includes('factory')) return 'factory';
  if (t.includes('vault')) return 'vault';
  if (t.includes('comet')) return 'comet';
  if (t.includes('pool')) return 'pool';
  if (t.includes('weth')) return 'weth';
  if (t.includes('usdc')) return 'usdc';
  return 'contract';
}

function feeName(s) {
  const t = s.toLowerCase();
  if (t.includes('flash')) return 'flash_fee_bps';
  if (t.includes('liquidation bonus')) return 'liquidation_bonus_bps';
  if (t.includes('pool fee') || t.includes('swap') || t.includes('pool charges')) return 'swap_fee_bps';
  return 'fee_bps';
}

function tokenName(s, kind) {
  const t = s.toLowerCase();
  if (t.includes('weth')) return `weth_${kind}`;
  if (t.includes('usdc')) return `usdc_${kind}`;
  return kind;
}

// One document -> fact rows. The quote is the exact sentence, untouched.
export function extractFacts(text, { source, chain = null, venue = null } = {}) {
  const header = docHeader(text);
  const docChain = (header.chain ?? chain ?? 'base').toLowerCase();
  const docVenue = header.venue ?? venue ?? venueFrom(text);
  const facts = [];
  const push = (kind, name, value, unit, quote, v = docVenue, c = docChain) => {
    facts.push({
      kind,
      chain: c,
      venue: v,
      name,
      value: String(value),
      unit: unit ?? null,
      source_doc: source,
      source_quote: quote,
    });
  };

  for (const s of sentences(text)) {
    // chain id
    const chainId = s.match(/chain id(?: is)?\s*[:=]?\s*(\d{2,7})/i);
    if (chainId) push('chain_id', 'chain_id', chainId[1], null, s);

    // addresses (one row per address, named by what the sentence says it is)
    for (const m of s.matchAll(/\b(0x[0-9a-fA-F]{40})\b/g)) {
      push('address', addrName(s), m[1].toLowerCase(), null, s);
    }

    // function signature
    const fn = s.match(/\b([a-zA-Z_][A-Za-z0-9_]*)\(([^()]*)\)/);
    if (fn && fn[2].trim().length > 0 && !/^0x/i.test(fn[1])) {
      push('function', fn[1], `${fn[1]}(${fn[2]})`, null, s);
    }

    // fee in bps: "5 bps", "0.05%", "500 parts per million"
    const bps = s.match(/(\d+(?:\.\d+)?)\s*(?:bps|basis points)\b/i);
    const pct = s.match(/(\d+(?:\.\d+)?)\s*%/);
    const ppm = s.match(/(\d{2,6})\s*parts? per million/i);
    if (ppm) push('fee_bps', feeName(s), Number(ppm[1]) / 100, 'bps', s);
    else if (pct) push('fee_bps', feeName(s), Number(pct[1]) * 100, 'bps', s);
    else if (bps) push('fee_bps', feeName(s), Number(bps[1]), 'bps', s);

    // decimals
    const dec = s.match(/(\d{1,2})\s*decimals\b/i);
    if (dec) push('decimals', tokenName(s, 'decimals'), Number(dec[1]), null, s);

    // auth requirement
    if (/\b(?:no\s+(?:token\s+)?approval|approval\s+(?:is\s+)?not\s+required|without\s+approval)\b/i.test(s)) {
      push('auth', 'flashloan_auth', 'none', null, s);
    } else if (/\brequires?\s+(?:an?\s+)?(?:token\s+)?approval\b/i.test(s)) {
      push('auth', 'flashloan_auth', 'required', null, s);
    }

    // cooldown
    const cd = s.match(/cooldown[^.]*?(\d+)\s*(second|minute|hour|day)s?/i);
    if (cd) {
      const mult = { second: 1, minute: 60, hour: 3600, day: 86400 }[cd[2].toLowerCase()];
      push('cooldown', 'cooldown_s', Number(cd[1]) * mult, 'seconds', s);
    }

    // borrow limit
    const bl = s.match(/(?:borrow limit|maximum borrow|max(?:imum)?\s+borrow)[^.]*?\$?\s*([\d,]{3,})/i);
    if (bl) push('borrow_limit', 'borrow_limit_usd', Number(bl[1].replace(/,/g, '')), 'usd', s);

    // oracle source
    const or = s.match(/oracle[^.]*?(0x[0-9a-fA-F]{40})/i) ?? s.match(/oracle[^.]*?\b(Chainlink|Pyth|RedStone)\b/i);
    if (or) push('oracle', 'oracle', or[1].toLowerCase(), null, s, docVenue);
  }

  // Remove duplicates inside one document (same kind/name/value).
  const seen = new Set();
  return facts.filter((f) => {
    const key = `${f.kind}|${f.chain}|${f.venue}|${f.name}|${f.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function factId(f) {
  const body = `${f.kind}|${f.chain ?? ''}|${f.venue ?? ''}|${f.name}|${f.value}`;
  return `fact:${crypto.createHash('sha256').update(body).digest('hex').slice(0, 16)}`;
}

export function upsertFact(db, f) {
  const id = factId(f);
  const exists = db.prepare('SELECT id FROM facts WHERE id = ?').get(id);
  if (exists) return false;
  db.prepare(`INSERT INTO facts (id, kind, chain, venue, name, value, unit, source_doc, source_quote, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, f.kind, f.chain ?? null, f.venue ?? null, f.name, f.value, f.unit ?? null,
    f.source_doc, f.source_quote, nowIso(),
  );
  return true;
}

function listFiles(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else if (e.isFile() && /\.(md|markdown|txt|rst|pdf|text)$/i.test(e.name)) out.push(p);
  }
  return out.sort();
}

// Read every reference document and every inbox document once (content hash),
// then rebuild the registry facts from the text.
export function ingestFactDocs(ctx, { dirs = [DOCS_DIR, ctx.config.inboxDir] } = {}) {
  let docs = 0;
  let newFacts = 0;
  for (const dir of dirs.filter(Boolean)) {
    for (const file of listFiles(dir)) {
      let buf;
      try {
        const stat = fs.statSync(file);
        if (stat.size > ctx.config.docMaxBytes) continue;
        buf = fs.readFileSync(file);
      } catch {
        continue;
      }
      const id = crypto.createHash('sha256').update(buf).digest('hex');
      const name = path.basename(file);
      let text = '';
      try {
        text = sanitizeText(extractText(buf, name)).slice(0, ctx.config.docMaxTextChars);
      } catch {
        continue;
      }
      const facts = extractFacts(text, { source: name });
      for (const f of facts) if (upsertFact(ctx.db, f)) newFacts += 1;
      const known = ctx.db.prepare('SELECT id FROM docs WHERE id = ?').get(id);
      if (!known) {
        ctx.db.prepare('INSERT INTO docs (id, path, name, bytes, chars, claims_found, ingested_at, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, file, name, buf.length, text.length, facts.length, nowIso(ctx.now),
            facts.length ? `${facts.length} facts registered` : 'no usable facts found');
        docs += 1;
      }
    }
  }
  return { docs, facts: newFacts };
}

export function allFacts(db) {
  return db.prepare('SELECT * FROM facts ORDER BY kind, venue, name').all();
}

export function findFact(db, kind, name, { venue = null, chain = null } = {}) {
  const rows = db.prepare('SELECT * FROM facts WHERE kind = ? AND name = ?').all(kind, name);
  const match = rows.find((r) => (venue === null || r.venue === venue) && (chain === null || r.chain === chain)) ?? null;
  // A fact scoped to another venue is not a fact for this one.
  if (venue !== null || chain !== null) return match;
  return match ?? rows[0] ?? null;
}

export function registrySummary(db) {
  const facts = db.prepare('SELECT COUNT(*) AS n FROM facts').get().n;
  const docs = db.prepare('SELECT COUNT(DISTINCT source_doc) AS n FROM facts').get().n;
  const byKind = Object.fromEntries(db.prepare('SELECT kind, COUNT(*) AS n FROM facts GROUP BY kind ORDER BY kind').all().map((r) => [r.kind, r.n]));
  const byDoc = db.prepare('SELECT source_doc, COUNT(*) AS n FROM facts GROUP BY source_doc ORDER BY source_doc').all();
  return { facts, docs, byKind, byDoc };
}
