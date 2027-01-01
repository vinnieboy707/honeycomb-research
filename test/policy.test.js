// PURPOSE: Test file that checks policy.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUIRED } from '../src/measure.js';
import { FORBIDDEN_PREFIXES, READ_METHODS } from '../src/rpc.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('measurement rule: REQUIRED is exactly n, window, source, bound and each is named in README and AGENTS', () => {
  assert.deepEqual(REQUIRED, ['n', 'window', 'source', 'bound']);
  const readme = read('README.md');
  const agents = read('AGENTS.md');
  for (const k of REQUIRED) assert.ok(readme.includes(`**${k}**`), `README measurement rule lost ${k}`);
  assert.match(readme, /Every number the report prints carries four things/);
  assert.match(agents, /one falsifiable hypothesis per cycle against measured numbers/);
});

test('research-only policy: no signing or sending methods are allowed at the RPC layer', () => {
  for (const prefix of ['eth_send', 'eth_sign', 'personal_', 'wallet_']) {
    assert.ok(FORBIDDEN_PREFIXES.includes(prefix), `FORBIDDEN_PREFIXES lost ${prefix}`);
  }
  for (const m of ['eth_sendRawTransaction', 'eth_sign', 'personal_sign']) {
    assert.equal(READ_METHODS.has(m), false, `${m} must never be a read method`);
  }
  const readme = read('README.md');
  assert.match(readme, /no transactions, no deployments, no wallet keys, no spend/);
  const agents = read('AGENTS.md');
  assert.match(agents, /no transactions, no deployments,\nno wallet keys, no spend/i);
});

test('every vocabulary term in docs/VOCABULARY.md names its source and plain meaning', () => {
  const text = read('docs/VOCABULARY.md');
  const blocks = text.split(/^### /m).slice(1);
  assert.ok(blocks.length >= 15, 'expected the shared vocabulary entries');
  for (const b of blocks) {
    const term = b.split('\n')[0].trim();
    assert.match(b, /^- Source: .+\S/m, `term missing Source: ${term}`);
    assert.match(b, /^- Meaning: .+\S/m, `term missing Meaning: ${term}`);
  }
  for (const t of ['measurement rule', 'n', 'window', 'source', 'bound', 'provenance', 'read-only', 'refused', 'complete']) {
    assert.ok(blocks.some((b) => b.split('\n')[0].trim() === t), `required term missing: ${t}`);
  }
});

test('complete requires the full check ran, exited 0, every test passed and strict gates clean', () => {
  const text = read('docs/VOCABULARY.md');
  const block = text.split(/^### /m).slice(1).find((b) => b.split('\n')[0].trim().toLowerCase() === 'complete');
  assert.ok(block, 'docs/VOCABULARY.md must define the term complete');
  assert.match(block, /^- Source: .+\S/m, 'complete term missing Source');
  const meaning = block.match(/^- Meaning: (.+)$/m);
  assert.ok(meaning, 'complete term missing Meaning');
  const plain = meaning[1].toLowerCase();
  for (const clause of ['exit 0', 'every test', 'strict lint', 'strict typescript', 'strict python']) {
    assert.ok(plain.includes(clause), `complete definition lost the clause "${clause}"`);
  }
  assert.match(plain, /was not run|skipped|did not exit 0/, 'complete definition must say an unrun, skipped or failing check is not complete');
  assert.match(plain, /not complete/, 'complete definition must state the negative case');
  assert.match(plain, /out of date|again/, 'complete definition must say a later code change makes the claim out of date');
});

test('no starred word in this repo policy files is left undefined', () => {
  const vocab = read('docs/VOCABULARY.md');
  const defined = new Set(vocab.split(/^### /m).slice(1).map((b) => b.split('\n')[0].trim().toLowerCase()));
  const files = ['AGENTS.md', 'README.md', 'SECURITY.md', 'CONTRIBUTING.md'];
  for (const f of files) {
    const text = read(f);
    for (const m of text.matchAll(/(?<!\*)\*([A-Za-z][A-Za-z0-9 _-]{1,40})\*(?!\*)/g)) {
      const w = m[1].trim().toLowerCase();
      if (w.length < 2) continue;
      assert.ok(defined.has(w), `starred word in ${f} not defined in docs/VOCABULARY.md: ${w}`);
    }
  }
});

test('env canon: every env name read by src/ and scripts/ is listed in .env.example', () => {
  const example = read('.env.example');
  const names = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (/\.(js|mjs)$/.test(e.name)) {
        for (const m of fs.readFileSync(path.join(ROOT, rel), 'utf8').matchAll(/process\.env\.([A-Z0-9_]+)/g)) names.add(m[1]);
      }
    }
  };
  walk('src');
  walk('scripts');
  const system = new Set(['TMPDIR']);
  const missing = [...names].filter((n) => !system.has(n) && !new RegExp(`^#?\\s*${n}=`, 'm').test(example));
  assert.deepEqual(missing, [], `env names read but not in .env.example: ${missing.join(', ')}`);
});

test('every docs/reference page is linked from README', () => {
  const readme = read('README.md');
  const dir = path.join(ROOT, 'docs', 'reference');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    assert.ok(readme.includes(f), `README does not link docs/reference/${f}`);
  }
});

test('package.json entry points exist and check:all is present', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const [name, cmd] of Object.entries(pkg.scripts)) {
    for (const m of cmd.matchAll(/node\s+([^\s&|]+)/g)) {
      assert.ok(fs.existsSync(path.join(ROOT, m[1])), `script ${name} points at missing file ${m[1]}`);
    }
  }
  assert.ok(pkg.scripts['check:all'], 'package.json lost the check:all command');
});

test('runtime output is not tracked and data/ holds only inputs', () => {
  const gitignore = read('.gitignore');
  for (const p of ['data/*.sqlite', 'data/test-report.tap', 'data/test-count.json']) assert.ok(gitignore.includes(p), `.gitignore lost ${p}`);
  let tracked = null;
  try { tracked = execFileSync('git', ['-C', ROOT, 'ls-files', 'data'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); } catch { /* strict: fixture tree without .git; the ignore list is checked above */ }
  if (tracked) {
    const runtime = tracked.filter((f) => /\.(sqlite|sqlite-.*|tap|log)$/.test(f) || f.endsWith('test-count.json'));
    assert.deepEqual(runtime, [], `runtime files committed: ${runtime.join(', ')}`);
  }
});
