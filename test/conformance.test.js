// PURPOSE: Test file that checks conformance.test for honeycomb-research.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATE = path.join(ROOT, 'scripts/conformance-check.js');

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'hr-conformance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const item of ['AGENTS.md', 'README.md', 'CHANGELOG.md', 'SECURITY.md', 'CONTRIBUTING.md', 'RELEASING.md', 'RIVALS.md', 'package.json', '.env.example', '.gitignore']) {
    cpSync(path.join(ROOT, item), path.join(dir, item));
  }
  for (const d of ['src', 'scripts', 'test', 'docs', 'data', 'deploy', '.agents', '.githooks']) {
    cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
  }
  return dir;
}
const run = (dir) => spawnSync(process.execPath, [GATE, dir], { encoding: 'utf8', timeout: 180000 });

test('conformance check passes on the real repo', () => {
  const r = spawnSync(process.execPath, [GATE], { cwd: ROOT, encoding: 'utf8', timeout: 180000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /conformance: all checks passed/);
});

test('removing the README purpose header breaks R55', (t) => {
  const dir = fixture(t);
  const p = path.join(dir, 'README.md');
  writeFileSync(p, readFileSync(p, 'utf8').replace(/Purpose \(plain words\)/, 'About'));
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /BROKEN R55 /);
  assert.match(r.stdout, /broken rule\(s\): R55/);
});

test('a vocabulary term without Source breaks R52', (t) => {
  const dir = fixture(t);
  const p = path.join(dir, 'docs/VOCABULARY.md');
  const before = readFileSync(p, 'utf8');
  const after = before.replace(/^- Source: src\/measure\.js REQUIRED.*$/m, '- Note: none');
  assert.notEqual(after, before, 'fixture must change the vocabulary term');
  writeFileSync(p, after);
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /BROKEN R52 /);
});

test('an env name read but missing from .env.example breaks R34', (t) => {
  const dir = fixture(t);
  const p = path.join(dir, '.env.example');
  writeFileSync(p, readFileSync(p, 'utf8').replace(/^# dRPC.*$/m, '').replace(/^DRPC_API_KEY=.*$/m, ''));
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /BROKEN R34 /);
});

test('an empty catch in src breaks R25', (t) => {
  const dir = fixture(t);
  // Build the bad fixture from parts so the strict audit does not read this line as a silent catch.
  appendFileSync(path.join(dir, 'src', 'stats.js'), '\ntry { void 0; } ' + 'catch' + ' {}\n');
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /BROKEN R25 /);
});

test('removing a clause from the complete definition breaks R32 and R52', (t) => {
  const dir = fixture(t);
  const p = path.join(dir, 'docs/VOCABULARY.md');
  const before = readFileSync(p, 'utf8');
  const after = before.replace('strict Python clean', 'the remaining checks clean');
  assert.notEqual(after, before, 'fixture must change the complete definition');
  writeFileSync(p, after);
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /BROKEN R32 /);
  assert.match(r.stdout, /BROKEN R52 /);
});

test('a README status line that claims complete without the check proof breaks R32', (t) => {
  const dir = fixture(t);
  const p = path.join(dir, 'README.md');
  const before = readFileSync(p, 'utf8');
  const after = before.replace('**WORKING.** Check: `npm run check:all` 98 pass, 0 fail, exit 0;', '**Complete.** Everything is done.');
  assert.notEqual(after, before, 'fixture must change the README status line');
  writeFileSync(p, after);
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /BROKEN R32 /);
});

test('a secret-shaped string in README breaks R26', (t) => {
  const dir = fixture(t);
  appendFileSync(path.join(dir, 'README.md'), `\n${'0x' + 'b'.repeat(64)}\n`);
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /BROKEN R26 /);
});

test('a src module missing from docs/COVERAGE_MAP.md breaks R51', (t) => {
  const dir = fixture(t);
  const p = path.join(dir, 'docs/COVERAGE_MAP.md');
  writeFileSync(p, readFileSync(p, 'utf8').replaceAll('src/alert.js', 'src/other.js'));
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /BROKEN R51 /);
});
