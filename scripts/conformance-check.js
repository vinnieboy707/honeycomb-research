#!/usr/bin/env node
// PURPOSE: Operator script that runs conformance check for honeycomb-research.
// Conformance check for honeycomb-research against the root rule list (AGENT_RULES.md R01-R55)
// and this repo's AGENTS.md. Prints pass / n/a / BROKEN lines; exits 1 listing every broken rule ID.
// Usage: node scripts/conformance-check.js [root]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.argv[2] || path.join(here, '..'));
const abs = (rel) => path.join(root, rel);
const read = (rel) => (fs.existsSync(abs(rel)) ? fs.readFileSync(abs(rel), 'utf8') : null);
const readDir = (rel) => (fs.existsSync(abs(rel)) ? fs.readdirSync(abs(rel)) : []);
const isFile = (rel) => fs.existsSync(abs(rel)) && fs.statSync(abs(rel)).isFile();

const pass = [];
const na = [];
const fail = [];
function rule(id, title, fn) {
  let res;
  try { res = fn(); } catch (e) { res = { broken: `check threw: ${e.message}` }; }
  if (res && res.na) { na.push(`${id} ${title} — N/A: ${res.na}`); return; }
  if (res && res.broken) { fail.push(`${id} ${title} — ${res.broken}`); return; }
  pass.push(`${id} ${title}`);
}
// Strip the outer test runner marker so a nested `node --test` runs as its own process cleanly.
const childEnv = { ...process.env };
delete childEnv.NODE_TEST_CONTEXT;
const run = (args, timeout = 120000) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout, env: childEnv });

const SECRET = /(0x)?[0-9a-fA-F]{64}|sk-[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY|eyJhbGciOi/;
const agents = read('AGENTS.md') || '';

// The strict meaning of complete (docs/VOCABULARY.md): the full check ran on the
// current code, exited 0, and every test passed with strict lint, strict
// TypeScript and strict Python clean where the project uses them. A check that was
// not run, was skipped or did not exit 0 is not complete.
const COMPLETE_CLAUSES = ['exit 0', 'every test', 'strict lint', 'strict typescript', 'strict python'];
const NEGATED_COMPLETE = /\b(?:not|never|isn't|is not|was not|no longer|without)\s+(?:yet\s+)?(?:complete|completed)\b|\bincomplete\b/gi;

function claimsComplete(text) {
  return /\b(?:complete|completed)\b/i.test(String(text).replace(NEGATED_COMPLETE, ' '));
}

function hasCheckProof(text) {
  return /\bexit(?:ed)? 0\b/i.test(text) && /npm run (?:check|check:all)/.test(text) && /\bpass(?:ed)?\b/i.test(text);
}

function completeDefinitionProblems() {
  const vocab = read('docs/VOCABULARY.md') || '';
  const block = vocab.split(/^### /m).slice(1).find((b) => b.split('\n')[0].trim().toLowerCase() === 'complete');
  if (!block) return ['docs/VOCABULARY.md has no complete term'];
  const problems = [];
  if (!/^- Source: .+\S/m.test(block)) problems.push('complete term has no Source');
  const meaning = block.match(/^- Meaning: (.+)$/m);
  if (!meaning) return [...problems, 'complete term has no Meaning'];
  const plain = meaning[1].toLowerCase();
  for (const clause of COMPLETE_CLAUSES) {
    if (!plain.includes(clause)) problems.push(`complete definition lost the clause "${clause}"`);
  }
  if (!/not complete/.test(plain)) problems.push('complete definition does not say a missing or failed check is not complete');
  if (!/was not run|skipped|did not exit 0/.test(plain)) problems.push('complete definition does not cover an unrun, skipped or failing check');
  return problems;
}

function completionClaimProblems() {
  const problems = [];
  const readme = read('README.md') || '';
  for (const line of readme.split('\n')) {
    if (!/^\s*>\s*\*\*Status\b/.test(line)) continue;
    if (claimsComplete(line) && !hasCheckProof(line)) {
      problems.push(`README.md status line claims complete without the check proof (npm run check/check:all, pass, exit 0): "${line.trim().slice(0, 120)}"`);
    }
  }
  const changelog = read('CHANGELOG.md') || '';
  const lines = changelog.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^#{1,6} /.test(lines[i]) || !claimsComplete(lines[i])) continue;
    if (!hasCheckProof(lines.slice(i, i + 4).join('\n'))) {
      problems.push(`CHANGELOG.md heading claims complete without the check proof: "${lines[i].trim().slice(0, 120)}"`);
    }
  }
  const raw = read('OPEN-WORK.json');
  if (raw) {
    try {
      const ledger = JSON.parse(raw);
      for (const item of Array.isArray(ledger.items) ? ledger.items : []) {
        if (!item || item.state !== 'done') continue;
        const claimText = `${item.title || ''} ${item.next || ''} ${item.proof || ''}`;
        if (!claimsComplete(claimText)) continue;
        if (!hasCheckProof(String(item.proof || ''))) {
          problems.push(`OPEN-WORK.json done item ${item.id || '<no id>'} claims complete without proof that names the check, pass and exit 0`);
        }
      }
    } catch (error) {
      problems.push(`OPEN-WORK.json does not parse: ${error.message}`);
    }
  }
  return problems;
}

rule('R01', 'handoff kit and directive present', () => {
  if (!isFile('.agents/handoff.mjs')) return { broken: '.agents/handoff.mjs missing' };
  if (!isFile('.githooks/pre-commit')) return { broken: '.githooks/pre-commit missing' };
  if (!/Shared handoff/.test(agents)) return { broken: 'AGENTS.md lost the handoff block' };
  return null;
});
rule('R02', 'claim before work is covered by the handoff test', () => {
  if (!isFile('.agents/test/handoff.test.mjs')) return { broken: '.agents/test/handoff.test.mjs missing' };
  const h = read('.agents/handoff.mjs') || '';
  if (!/claim/.test(h) || !/refus/i.test(h)) return { broken: 'handoff.mjs lost the claim/refuse logic' };
  const t = read('.agents/test/handoff.test.mjs') || '';
  if (!/claim/.test(t) || !/refus/i.test(t)) return { broken: 'handoff.test.mjs lost the claim refusal test' };
  return null;
});
rule('R03', 'wrapup gate exists and is covered', () => {
  const h = read('.agents/handoff.mjs') || '';
  if (!/wrapup/.test(h)) return { broken: 'handoff.mjs lost wrapup' };
  if (!/ALL CHECKS PASS/.test(h)) return { broken: 'handoff.mjs lost the ALL CHECKS PASS wrapup line' };
  const t = read('.agents/test/handoff.test.mjs') || '';
  if (!/wrapup/.test(t)) return { broken: 'handoff.test.mjs lost the wrapup test' };
  return null;
});
rule('R04', 'completeness gate (check:complete)', () => ({ na: 'no OPEN-WORK.json done-row gate in this research repo' }));
rule('R05', 'release final-pass in handoff kit', () => {
  const h = read('.agents/handoff.mjs') || '';
  return /release-check|final-pass/.test(h) ? null : { broken: 'handoff.mjs lost release-check/final-pass' };
});

for (const [id, title] of [
  ['R06', 'R1 money-safe-coding'], ['R07', 'R3 keeper-health-and-repair'], ['R08', 'R2 honeycomb-ops'],
  ['R09', 'R4 measured-edge'], ['R10', 'R7 profit-and-positions'], ['R11', 'profit floor removed'],
  ['R12', 'contract floor target 1 bps'], ['R13', 'owner-call spend ceiling'], ['R15', 'proof or refuse before send'],
]) {
  rule(id, title, () => ({ na: 'research only: no signing, sending, positions or profit ledger in this repo' }));
}
rule('R14', 'four facts and no secrets in tree', () => {
  for (const f of ['AGENTS.md', 'README.md', 'SECURITY.md']) {
    const t = read(f);
    if (t === null) return { broken: `missing ${f}` };
    if (SECRET.test(t)) return { broken: `secret-shaped string in ${f}` };
  }
  return null;
});

rule('R16', 'one gate command exists', () => {
  const pkg = JSON.parse(read('package.json') || '{}');
  for (const s of ['check', 'check:all']) if (!pkg.scripts?.[s]) return { broken: `package.json missing script ${s}` };
  return null;
});
rule('R17', 'root standards byte copies with pinned hash', () => ({ na: 'repo does not carry docs/standards copies' }));
rule('R18', 'tiered agent boards', () => ({ na: 'no agent board store in this repo' }));
rule('R19', 'handoff/AI config resolves', () => {
  if (!isFile('.agents/config.json')) return { broken: '.agents/config.json missing' };
  try { JSON.parse(read('.agents/config.json')); } catch (e) { return { broken: `.agents/config.json does not parse: ${e.message}` }; }
  return null;
});
rule('R20', 'model fallback order', () => ({ na: 'no model router in this repo' }));
rule('R21', 'API route registry', () => ({ na: 'no API route layer in this repo' }));
rule('R22', 'no key or handle in docs', () => {
  const docs = ['README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'AGENTS.md', ...readDir('docs').filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)];
  for (const f of docs) if (SECRET.test(read(f) || '')) return { broken: `secret-shaped string in ${f}` };
  return null;
});
rule('R23', 'no any / ts-ignore / ts-nocheck', () => ({ na: 'plain JavaScript, no TypeScript source' }));
rule('R24', 'strict compiler config', () => ({ na: 'no TypeScript compiler config' }));
rule('R25', 'no empty catch', () => {
  const bad = [];
  const scan = (dir) => {
    for (const e of readDir(dir)) {
      const rel = path.join(dir, e);
      if (fs.statSync(abs(rel)).isDirectory()) { if (e !== 'node_modules' && !e.startsWith('.')) scan(rel); continue; }
      if (!/\.(js|mjs)$/.test(e) || /\.test\.js$/.test(e)) continue;
      (read(rel) || '').split('\n').forEach((line, i) => {
        if (/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(line) && !/\/\/\s*strict:/.test(line)) bad.push(`${rel}:${i + 1}`);
      });
    }
  };
  scan('src'); scan('scripts');
  return bad.length ? { broken: `empty catch at ${bad.join(', ')}` } : null;
});
rule('R26', 'no secret in tracked files', () => {
  for (const f of ['README.md', 'AGENTS.md', 'CHANGELOG.md', 'SECURITY.md', 'CONTRIBUTING.md', 'RELEASING.md', 'RIVALS.md']) {
    if (SECRET.test(read(f) || '')) return { broken: `secret-shaped string in ${f}` };
  }
  return null;
});
rule('R27', 'terminal commands name their machine', () => {
  const bad = [];
  for (const f of ['README.md', 'AGENTS.md', 'CONTRIBUTING.md', 'docs/VOCABULARY.md']) {
    (read(f) || '').split('\n').forEach((line, i) => {
      if (/\b(pkg\s+(install|add)|termux-api|termux-wake-lock)\b/.test(line) && !/PHONE|Termux-only|Termux:/i.test(line)) bad.push(`${f}:${i + 1}`);
    });
  }
  return bad.length ? { broken: `Termux-only command without PHONE tag at ${bad.join(', ')}` } : null;
});
rule('R28', 'pickup box names a device', () => ({ na: 'no terminal pickup box in this repo' }));
rule('R29', 'dry run / read-only default', () => {
  const rpc = read('src/rpc.js') || '';
  if (!/FORBIDDEN_PREFIXES\s*=\s*\[[^\]]*'eth_send'/.test(rpc)) return { broken: 'src/rpc.js no longer forbids eth_send*' };
  if (/READ_METHODS[\s\S]{0,400}eth_sendRawTransaction/.test(rpc)) return { broken: 'eth_sendRawTransaction appears in READ_METHODS' };
  return null;
});
rule('R30', 'money limits in policy.json plus a test', () => ({ na: 'no policy.json; caps live in src/config.js and .env with tests' }));
rule('R31', 'generated blocks never hand-edited', () => ({ na: 'no generated control/criticality blocks in this repo' }));
rule('R32', 'evidence before claim', () => {
  if (!isFile('scripts/check-stats.js')) return { broken: 'scripts/check-stats.js missing' };
  if (!isFile('data/stats.json')) return { broken: 'data/stats.json missing' };
  const bad = [...completeDefinitionProblems(), ...completionClaimProblems()];
  return bad.length ? { broken: bad.join('; ') } : null;
});
rule('R33', 'fault fixes carry regression tests', () => {
  for (const t of ['test/conformance.test.js', 'test/policy.test.js', 'test/exports.test.js']) if (!isFile(t)) return { broken: `missing test ${t}` };
  return null;
});

rule('R34', 'env canon: env names read are listed in .env.example', () => {
  const example = read('.env.example') || '';
  const names = new Set();
  const scan = (dir) => {
    for (const e of readDir(dir)) {
      const rel = path.join(dir, e);
      if (fs.statSync(abs(rel)).isDirectory()) { if (e !== 'node_modules' && !e.startsWith('.')) scan(rel); continue; }
      if (/\.(js|mjs)$/.test(e)) for (const m of (read(rel) || '').matchAll(/process\.env\.([A-Z0-9_]+)/g)) names.add(m[1]);
    }
  };
  scan('src'); scan('scripts');
  const missing = [...names].filter((n) => n !== 'TMPDIR' && !new RegExp(`^#?\\s*${n}=`, 'm').test(example));
  return missing.length ? { broken: `env names read but not in .env.example: ${missing.join(', ')}` } : null;
});
for (const [id, title] of [
  ['R35', 'known-error ledger'], ['R36', 'profit tracking'], ['R37', 'verify:strict command'],
  ['R38', 'active listening heartbeats'], ['R39', 'one runner lock and state resume'], ['R40', 'dry-run default and fresh quotes'],
  ['R41', 'negative result written; UNKNOWN fee refused'], ['R42', 'dead stops and reports once, exits 3'],
  ['R43', 'host supervision installed'], ['R44', 'fire guardrails 1-10'], ['R45', 'backlog rules'],
]) {
  rule(id, title, () => ({ na: 'no live keeper/runner/signing loop in this research repo (systemd unit exists; not a money runner)' }));
}

rule('R46', 'root files in layout allowlist', () => ({ na: 'no layout-check script in this repo' }));
rule('R47', 'every docs/**/*.md is linked from README', () => {
  const readme = read('README.md') || '';
  const bad = [];
  const walk = (dir) => {
    for (const e of readDir(dir)) {
      const rel = path.join(dir, e);
      if (fs.statSync(abs(rel)).isDirectory()) walk(rel);
      else if (e.endsWith('.md') && !readme.includes(e)) bad.push(rel);
    }
  };
  walk('docs');
  return bad.length ? { broken: `unlinked docs: ${bad.join(', ')}` } : null;
});
rule('R48', 'root Markdown has one H1 and closed fences', () => {
  const bad = [];
  for (const f of readDir('').filter((x) => x.endsWith('.md'))) {
    const t = read(f) || '';
    const h1 = (t.match(/^# /gm) || []).length;
    if (h1 !== 1) bad.push(`${f}:${h1} H1`);
    const fences = t.split('\n').filter((l) => l.trim().startsWith('```')).length;
    if (fences % 2 !== 0) bad.push(`${f}:unclosed fence`);
  }
  return bad.length ? { broken: bad.join(', ') } : null;
});
rule('R49', 'package.json scripts and other entry points exist', () => {
  let pkg;
  try { pkg = JSON.parse(read('package.json') || '{}'); } catch (e) { return { broken: `package.json does not parse: ${e.message}` }; }
  for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
    for (const m of String(cmd).matchAll(/node\s+([^\s&|]+)/g)) {
      if (!isFile(m[1])) return { broken: `script ${name} points at missing ${m[1]}` };
    }
  }
  for (const f of ['src/cli.js', 'src/run.js', 'src/cycle.js', 'deploy/honeycomb-research.service']) if (!isFile(f)) return { broken: `missing entry point ${f}` };
  return null;
});
rule('R50', 'runtime output is never committed', () => {
  // Ask git for tracked files; a working-tree copy is not a commit.
  const r = spawnSync('git', ['-C', root, 'ls-files', 'data'], { encoding: 'utf8' });
  if (r.status !== 0) return { na: 'not a git clone: cannot read tracked files' };
  const tracked = r.stdout.split('\n').filter(Boolean);
  const runtime = tracked.filter((f) => /\.(sqlite|sqlite-.*|tap|log)$/.test(f) || f.endsWith('test-count.json'));
  return runtime.length ? { broken: `runtime files committed: ${runtime.join(', ')}` } : null;
});
rule('R51', 'coverage map exists and lists every src module and export', () => {
  const cm = read('docs/COVERAGE_MAP.md');
  if (!cm) return { broken: 'docs/COVERAGE_MAP.md missing' };
  const missing = [];
  const walk = (dir) => {
    for (const e of readDir(dir)) {
      const rel = path.join(dir, e);
      if (fs.statSync(abs(rel)).isDirectory()) { walk(rel); continue; }
      if (!e.endsWith('.js')) continue;
      if (!cm.includes(rel)) missing.push(rel);
      for (const m of (read(rel) || '').matchAll(/^export\s+(?:async\s+)?(?:function|const|class)\s+([A-Za-z0-9_$]+)/gm)) {
        if (!cm.includes(m[1])) missing.push(`${rel}#${m[1]}`);
      }
    }
  };
  walk('src');
  return missing.length ? { broken: `not in coverage map: ${missing.slice(0, 12).join(', ')}` } : null;
});
rule('R52', 'vocabulary and policy rules enforced by a failing test', () => {
  if (!isFile('test/policy.test.js')) return { broken: 'test/policy.test.js missing' };
  const r = run(['--test', 'test/policy.test.js']);
  return r.status === 0 ? null : { broken: `test/policy.test.js exited ${r.status}` };
});
rule('R53', 'one conformance check per repo', () => (isFile('scripts/conformance-check.js') ? null : { broken: 'scripts/conformance-check.js missing' }));
rule('R54', 'one command runs all checks', () => {
  if (!isFile('scripts/check-all.js')) return { broken: 'scripts/check-all.js missing' };
  const pkg = JSON.parse(read('package.json') || '{}');
  return pkg.scripts?.['check:all'] ? null : { broken: 'package.json has no check:all script' };
});
rule('R55', 'README purpose header and verified status kept', () => {
  const t = read('README.md');
  if (t === null) return { broken: 'README.md missing' };
  if (!/Purpose \(plain words\)/.test(t)) return { broken: 'README.md lost its purpose statement' };
  if (!/Status, verified \d{4}-\d{2}-\d{2}/.test(t)) return { broken: 'README.md lost its verified status line' };
  return null;
});

for (const p of pass) console.log(`pass ${p}`);
for (const n of na) console.log(`n/a  ${n}`);
for (const f of fail) console.log(`BROKEN ${f}`);
console.log(fail.length
  ? `\nconformance: ${fail.length} broken rule(s): ${fail.map((l) => l.split(' ')[0]).join(', ')}`
  : `\nconformance: all checks passed (${pass.length} pass, ${na.length} not applicable)`);
process.exit(fail.length ? 1 : 0);
