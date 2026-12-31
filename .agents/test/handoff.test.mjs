// PURPOSE: Tests for .agents/handoff.mjs. Every test runs the real tool against a real git repository with the real hooks.
// Tests for .agents/handoff.mjs. Every test runs the real tool against a real git repository with the real hooks
// installed and, where a push matters, a real (bare, on-disk) remote. Nothing is stubbed: the hooks fire because git
// fires them.
//
//   node --test .agents/test/handoff.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOL = path.join(KIT, '.agents', 'handoff.mjs');
const KIT_VERSION = fs.readFileSync(TOOL, 'utf8').match(/KIT_VERSION = '([^']+)'/)[1];
const KIT_RE = KIT_VERSION.replace(/\./g, '\\.');

function run(cmd, args, cwd, input) {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  delete env.HANDOFF_AGENT; delete env.HANDOFF_ROOT;
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', input, env });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
const git = (cwd, ...a) => run('git', a, cwd);
const tool = (cwd, ...a) => run(process.execPath, [path.join(cwd, '.agents', 'handoff.mjs'), ...a], cwd);

function repo({ gates = [], test: testCmd = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-'));
  const origin = path.join(root, 'origin.git');
  const dir = path.join(root, 'work');
  run('git', ['init', '-q', '--bare', '-b', 'main', origin], root);
  run('git', ['init', '-q', '-b', 'main', dir], root);
  for (const rel of ['.agents/handoff.mjs', '.githooks/pre-commit', '.githooks/commit-msg', '.githooks/pre-push']) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(KIT, rel), path.join(dir, rel));
  }
  fs.writeFileSync(path.join(dir, '.agents', 'config.json'), JSON.stringify({ gates, test: testCmd, versionFile: 'VERSION' }, null, 2));
  fs.writeFileSync(path.join(dir, 'OPEN-WORK.json'), JSON.stringify({ version: 1, items: [
    { id: 'item-a', title: 'Item A', state: 'open', opened: '2026-12-18T00:00:00Z', next: 'build a', route: 'none yet', progress: [] },
  ] }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'VERSION'), '1.0.0\n');
  for (const f of ['README.md', 'AGENTS.md', 'CONTRIBUTING.md', 'RELEASING.md', 'SECURITY.md', 'LICENSE']) fs.writeFileSync(path.join(dir, f), `# ${f}\n`);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init'); // before the hooks exist: history older than the protocol
  git(dir, 'push', '-q', 'origin', 'main');
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'config.json'), 'utf8'));
  cfg.protocolStart = git(dir, 'rev-parse', 'HEAD').out.trim();
  fs.writeFileSync(path.join(dir, '.agents', 'config.json'), JSON.stringify(cfg, null, 2));
  tool(dir, 'start', '--agent', 'chenzo', '--device', 'vdizzle');
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'chore: protocol start', '--next', 'none');
  git(dir, 'add', '-A');
  const c = git(dir, 'commit', '-q', '-m', 'chore: protocol start'); // the first commit made through the hooks
  if (c.code !== 0) throw new Error(c.out);
  git(dir, 'push', '-q', 'origin', 'main');
  git(dir, 'config', '--unset', 'core.hooksPath'); // each test installs (or not) for itself
  return { dir, origin };
}
const ledger = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'OPEN-WORK.json'), 'utf8'));
// A small real project for the final pass: a library, its tests, and a test command that runs them.
function project(dir, { extra = {}, testCmd = 'node --test test/*.test.mjs' } = {}) {
  const files = {
    'lib/add.mjs': "// add.mjs adds two whole numbers and refuses anything else.\nexport function add(a, b) {\n  if (!Number.isInteger(a) || !Number.isInteger(b)) throw new TypeError('whole numbers only');\n  return a + b;\n}\n// isPositive says whether a number is above zero.\nexport const isPositive = (n) => n > 0;\n",
    'test/add.test.mjs': "// add.test.mjs checks add() and isPositive() in lib/add.mjs.\nimport { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add, isPositive } from '../lib/add.mjs';\ntest('adds', () => { assert.equal(add(2, 3), 5); assert.throws(() => add('1', 2)); assert.throws(() => add(1, '2')); });\ntest('sign', () => { assert.equal(isPositive(1), true); assert.equal(isPositive(0), false); });\n",
    ...extra,
  };
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); write(dir, f, text); }
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'config.json'), 'utf8'));
  cfg.test = testCmd;
  if (extra['.final']) { cfg.finalPass = JSON.parse(extra['.final']); fs.rmSync(path.join(dir, '.final')); }
  write(dir, '.agents/config.json', JSON.stringify(cfg, null, 2));
  git(dir, 'add', '-A');
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'chore: project files', '--next', 'final pass');
  const c = git(dir, 'commit', '-q', '-m', 'chore: project');
  if (c.code !== 0) throw new Error(c.out);
  git(dir, 'push', '-q', 'origin', 'main');
}
const write = (dir, f, t) => fs.writeFileSync(path.join(dir, f), t);

test('start installs the hooks and reads the setting back', () => {
  const { dir } = repo();
  const r = tool(dir, 'start', '--agent', 'claude', '--device', 'claude-cloud');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /hooks installed for claude/);
  assert.equal(git(dir, 'config', '--get', 'core.hooksPath').out.trim(), '.githooks');
});

test('a commit with no handoff entry is refused by the real pre-commit hook', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'claude', '--device', 'claude-cloud');
  write(dir, 'a.js', 'module.exports = 1;\n');
  git(dir, 'add', 'a.js');
  const r = git(dir, 'commit', '-m', 'feat: a');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /no handoff entry staged/);
});

test('claim → note → commit passes and the commit carries Agent, Work-Item and Handoff trailers', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'claude', '--device', 'claude-cloud');
  assert.equal(tool(dir, 'claim', 'item-a', '--agent', 'claude').code, 0);
  write(dir, 'a.js', 'module.exports = 1;\n');
  git(dir, 'add', 'a.js');
  const n = tool(dir, 'note', '--agent', 'claude', '--item', 'item-a', '--did', 'built a', '--next', 'test a');
  assert.equal(n.code, 0, n.out);
  const c = git(dir, 'commit', '-m', 'feat: a');
  assert.equal(c.code, 0, c.out);
  const trailers = git(dir, 'log', '-1', '--format=%(trailers)').out;
  assert.match(trailers, /Agent: claude/);
  assert.match(trailers, /Work-Item: item-a/);
  assert.match(trailers, /Device: claude-cloud/);
  assert.match(trailers, /Handoff: handoff\/log\/.+-claude-.+\.md/);
  const it = ledger(dir).items[0];
  assert.equal(it.claim.agent, 'claude');
  assert.equal(it.next, 'test a');
});

test('a second agent cannot claim or commit on an item another agent holds', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'claude', '--device', 'claude-cloud');
  tool(dir, 'claim', 'item-a', '--agent', 'claude');
  const c = tool(dir, 'claim', 'item-a', '--agent', 'freebuff');
  assert.equal(c.code, 3);
  assert.match(c.out, /claimed by claude/);
  write(dir, 'b.js', 'module.exports = 2;\n');
  git(dir, 'add', 'b.js');
  const n = tool(dir, 'note', '--agent', 'freebuff', '--item', 'item-a', '--did', 'x', '--next', 'y');
  assert.equal(n.code, 3);
  // Planted bug: write the entry by hand so the note command's own refusal is bypassed; the hook must still refuse.
  fs.mkdirSync(path.join(dir, 'handoff', 'log'), { recursive: true });
  write(dir, 'handoff/log/20261218T000000Z-freebuff-aaaaaa.md', '## 2026-12-18T00:00:00Z · agent: freebuff · device: freebuff-cloud · item: item-a · branch: main\n\n- did: x\n- next: y\n');
  git(dir, 'add', '-A');
  const r = git(dir, 'commit', '-m', 'feat: b');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /claimed by claude/);
});

test('a claim keeps the indentation of the ledger file', () => {
  const { dir } = repo();
  write(dir, 'OPEN-WORK.json', JSON.stringify(ledger(dir), null, 1) + '\n');
  const before = fs.readFileSync(path.join(dir, 'OPEN-WORK.json'), 'utf8');
  tool(dir, 'claim', 'item-a', '--agent', 'claude');
  const after = fs.readFileSync(path.join(dir, 'OPEN-WORK.json'), 'utf8');
  assert.match(after, /^\{\n "version"/);
  const changed = after.split('\n').filter((l, i) => l !== before.split('\n')[i]).length;
  assert.ok(changed <= 12, `a claim rewrote ${changed} lines`);
});

test('an expired claim is free again', () => {
  const { dir } = repo();
  tool(dir, 'claim', 'item-a', '--agent', 'claude');
  const db = ledger(dir);
  db.items[0].claim.expires = '2000-01-01T00:00:00Z';
  write(dir, 'OPEN-WORK.json', JSON.stringify(db, null, 2) + '\n');
  const r = tool(dir, 'claim', 'item-a', '--agent', 'freebuff');
  assert.equal(r.code, 0, r.out);
  assert.equal(ledger(dir).items[0].claim.agent, 'freebuff');
});

test('code under item "none" is refused unless it says chore/docs/deps/format', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'freebuff', '--device', 'freebuff-cloud');
  write(dir, 'c.js', '1;\n');
  git(dir, 'add', 'c.js');
  tool(dir, 'note', '--agent', 'freebuff', '--item', 'none', '--did', 'new engine', '--next', 'none');
  const r = git(dir, 'commit', '-m', 'feat: c');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /code changed under item "none"/);
});

test('an existing handoff entry can never be edited', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'claude', '--device', 'claude-cloud');
  tool(dir, 'claim', 'item-a', '--agent', 'claude');
  tool(dir, 'note', '--agent', 'claude', '--item', 'item-a', '--did', 'one', '--next', 'two');
  assert.equal(git(dir, 'commit', '-m', 'docs: one').code, 0);
  const f = fs.readdirSync(path.join(dir, 'handoff', 'log'))[0];
  fs.appendFileSync(path.join(dir, 'handoff', 'log', f), 'rewritten\n');
  tool(dir, 'note', '--agent', 'claude', '--item', 'item-a', '--did', 'two', '--next', 'three');
  git(dir, 'add', '-A');
  const r = git(dir, 'commit', '-m', 'docs: two');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /never edited or deleted/);
});

test('a --no-verify commit is caught by the real pre-push hook against a real remote', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'claude', '--device', 'claude-cloud');
  write(dir, 'd.js', '1;\n');
  git(dir, 'add', 'd.js');
  assert.equal(git(dir, 'commit', '-q', '--no-verify', '-m', 'feat: sneaky').code, 0);
  const r = git(dir, 'push', 'origin', 'main');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /no Agent\/Device\/Work-Item trailers/);
  assert.equal(tool(dir, 'status').code, 0);
  assert.match(tool(dir, 'status').out, /carry no Agent\/Device\/Work-Item trailers/);
});

test('a branch that merges main with commits made without the hooks by someone else can still be pushed', () => {
  const { dir, origin } = repo();
  // Someone without the hooks pushes to main from another clone.
  const other = path.join(path.dirname(dir), 'other');
  run('git', ['clone', '-q', origin, other], path.dirname(dir));
  write(other, 'x.js', '1;\n');
  git(other, 'add', 'x.js');
  assert.equal(git(other, 'commit', '-q', '-m', 'feat: x without hooks').code, 0);
  assert.equal(git(other, 'push', '-q', 'origin', 'main').code, 0);
  // This agent works on a branch, merges main in, and pushes: only its own commits are checked.
  tool(dir, 'start', '--agent', 'claude', '--device', 'claude-cloud');
  git(dir, 'checkout', '-q', '-b', 'claude/b');
  tool(dir, 'note', '--agent', 'claude', '--item', 'none', '--did', 'docs: b', '--next', 'none');
  assert.equal(git(dir, 'commit', '-q', '-m', 'docs: b').code, 0);
  assert.equal(git(dir, 'push', '-q', '-u', 'origin', 'claude/b').code, 0);
  git(dir, 'fetch', '-q', 'origin');
  assert.equal(git(dir, 'merge', '-q', '--no-edit', 'origin/main').code, 0);
  const r = git(dir, 'push', 'origin', 'claude/b');
  assert.equal(r.code, 0, r.out);
});

test('guard-bash refuses ways around the hooks and allows ordinary commits', () => {
  const { dir } = repo();
  const g = (command) => run(process.execPath, [path.join(dir, '.agents', 'handoff.mjs'), 'guard-bash'], dir, JSON.stringify({ tool_input: { command } }));
  assert.equal(g('git commit --no-verify -m x').code, 2);
  assert.equal(g('git add -A && git commit -nm "x"').code, 2);
  assert.equal(g('git -c core.hooksPath=/dev/null commit -m x').code, 2);
  assert.equal(g('git config core.hooksPath .hooks-off').code, 2);
  assert.equal(g('git push --no-verify origin main').code, 2);
  assert.equal(g('git commit -m "explain why --no-verify is banned"').code, 0);
  assert.equal(g('git commit --amend -m x').code, 0);
  assert.equal(g('git config core.hooksPath .githooks').code, 0);
  assert.equal(g('ls -la').code, 0);
});

test('wrapup fails until the work is committed, documented and pushed, then passes', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'claude', '--device', 'claude-cloud');
  git(dir, 'checkout', '-q', '-b', 'claude/a');
  tool(dir, 'claim', 'item-a', '--agent', 'claude');
  write(dir, 'a.js', '1;\n');
  git(dir, 'add', 'a.js');
  tool(dir, 'note', '--agent', 'claude', '--item', 'item-a', '--did', 'a', '--next', 'b');
  assert.equal(git(dir, 'commit', '-q', '-m', 'feat: a').code, 0);
  let w = tool(dir, 'wrapup', '--agent', 'claude');
  assert.equal(w.code, 1);
  assert.match(w.out, /✗ pushed/);
  assert.match(w.out, /✗ documented/);
  assert.match(w.out, /✗ changelog/);
  write(dir, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n### Added\n- a\n');
  git(dir, 'add', 'CHANGELOG.md');
  tool(dir, 'note', '--agent', 'claude', '--item', 'item-a', '--did', 'changelog for a', '--next', 'review', '--docs', 'CHANGELOG.md');
  assert.equal(git(dir, 'commit', '-q', '-m', 'docs: changelog').code, 0);
  assert.equal(git(dir, 'push', '-q', '-u', 'origin', 'claude/a').code, 0);
  w = tool(dir, 'wrapup', '--agent', 'claude');
  assert.equal(w.code, 0, w.out);
  assert.match(w.out, /ALL CHECKS PASS/);
});

test('release-check refuses without a changelog section or with a secret, and the last release must still be beaten', () => {
  const { dir } = repo({ gates: [{ name: 'unit', run: 'node -e "process.exit(Number(require(\'fs\').readFileSync(\'GATE\',\'utf8\')))"' }] });
  tool(dir, 'start', '--agent', 'chenzo', '--device', 'vdizzle');
  project(dir);
  write(dir, 'GATE', '0');
  git(dir, 'add', 'GATE');
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'chore: gate file', '--next', 'none');
  assert.equal(git(dir, 'commit', '-q', '-m', 'chore: gate').code, 0);
  assert.equal(git(dir, 'push', '-q', 'origin', 'main').code, 0);
  let r = tool(dir, 'release-check', '1.0.0');
  assert.equal(r.code, 1);
  assert.match(r.out, /✗ changelog section/);
  write(dir, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-12-18\n\n### Added\n- first\n');
  git(dir, 'add', 'CHANGELOG.md');
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'docs: 1.0.0 notes', '--next', 'release');
  git(dir, 'commit', '-q', '-m', 'docs: 1.0.0');
  git(dir, 'push', '-q', 'origin', 'main');
  r = tool(dir, 'release-check', '1.0.0');
  assert.equal(r.code, 1);
  assert.match(r.out, /✗ final pass by Claude\s+no handoff\/final-pass\/1\.0\.0\.json/);
  // Claude's final pass on this code: it passes, and its record is what release-check reads.
  const fp = tool(dir, 'final-pass', '1.0.0', '--agent', 'claude', '--device', 'claude-cloud');
  assert.equal(fp.code, 0, fp.out);
  assert.match(fp.out, /✓ tool handoff check\s+broke as it should/);
  assert.match(fp.out, /✓ tests test\s+1 test files go red with a canary; 2\/2 mutants and 0 planted bugs caught/);
  assert.match(fp.out, /✓ files do what they say\s+1 files state a purpose and are named by a test/);
  git(dir, 'add', '-A');
  tool(dir, 'note', '--agent', 'claude', '--device', 'claude-cloud', '--item', 'none', '--did', 'chore: final pass 1.0.0', '--next', 'release');
  assert.equal(git(dir, 'commit', '-q', '-m', 'chore: final pass 1.0.0').code, 0);
  git(dir, 'push', '-q', 'origin', 'main');
  r = tool(dir, 'release-check', '1.0.0');
  assert.equal(r.code, 0, r.out);
  // Code that changes after the final pass needs a new one; putting it back clears the check.
  const orig = fs.readFileSync(path.join(dir, 'lib', 'add.mjs'), 'utf8');
  write(dir, 'lib/add.mjs', orig + '// later edit\n');
  git(dir, 'add', '-A');
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'chore: late edit', '--next', 'undo');
  git(dir, 'commit', '-q', '-m', 'chore: late edit');
  git(dir, 'push', '-q', 'origin', 'main');
  assert.match(tool(dir, 'release-check', '1.0.0').out, /✗ final pass by Claude\s+code changed after it: lib\/add\.mjs/);
  write(dir, 'lib/add.mjs', orig);
  git(dir, 'add', '-A');
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'chore: undo late edit', '--next', 'release');
  git(dir, 'commit', '-q', '-m', 'chore: undo late edit');
  git(dir, 'push', '-q', 'origin', 'main');
  assert.match(tool(dir, 'release-check', '1.0.0').out, /✓ final pass by Claude/);
  // The older `## 1.0.0 — <ISO time>` heading is accepted too.
  write(dir, 'CHANGELOG.md', '# Changelog\n\n## 1.0.0 — 2026-12-18T03:50:00Z\nFirst release.\n');
  assert.match(tool(dir, 'release-check', '1.0.0', '--no-gates').out, /✓ changelog section/);
  git(dir, 'checkout', '--', 'CHANGELOG.md');
  // Planted secret: the scan must see it.
  write(dir, 'leak.env.txt', 'PRIVATE_KEY=0x' + 'ab'.repeat(32) + '\n');
  git(dir, 'add', 'leak.env.txt');
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'chore: planted', '--next', 'remove');
  git(dir, 'commit', '-q', '-m', 'chore: planted');
  git(dir, 'push', '-q', 'origin', 'main');
  r = tool(dir, 'release-check', '1.0.0');
  assert.equal(r.code, 1);
  assert.match(r.out, /✗ no secrets tracked\s+leak\.env\.txt: raw 32-byte key assigned/);
  git(dir, 'rm', '-q', 'leak.env.txt');
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'chore: remove planted', '--next', 'release');
  git(dir, 'commit', '-q', '-m', 'chore: unplant');
  git(dir, 'push', '-q', 'origin', 'main');
  // Finish 1.0.0: provenance records the gate as passed.
  const f = tool(dir, 'release-finish', '1.0.0');
  assert.equal(f.code, 0, f.out);
  const prov = JSON.parse(fs.readFileSync(path.join(dir, 'handoff', 'releases', '1.0.0', 'provenance.json'), 'utf8'));
  assert.equal(prov.gates[0].ok, true);
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'chore(release): 1.0.0', '--next', 'next version');
  assert.equal(git(dir, 'commit', '-q', '-m', 'chore(release): 1.0.0').code, 0);
  git(dir, 'tag', '-a', 'v1.0.0', '-m', '1.0.0');
  // 1.1.0 breaks the gate 1.0.0 passed: it must not replace 1.0.0.
  write(dir, 'GATE', '1');
  write(dir, 'VERSION', '1.1.0\n');
  write(dir, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - 2026-12-19\n\n### Changed\n- x\n\n## [1.0.0] - 2026-12-18\n\n### Added\n- first\n');
  git(dir, 'add', '-A');
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'chore: 1.1.0 candidate', '--next', 'release');
  git(dir, 'commit', '-q', '-m', 'chore: 1.1.0');
  git(dir, 'push', '-q', 'origin', 'main', 'v1.0.0');
  r = tool(dir, 'release-check', '1.1.0');
  assert.equal(r.code, 1);
  assert.match(r.out, /✗ beats or equals last release\s+passed at 1\.0\.0, not now: unit/);
  assert.doesNotMatch(tool(dir, 'release-check', '0.9.0').out, /✓ version increases/);
});

test('check passes on a well-formed repo and fails on an open item with no next action', () => {
  const { dir } = repo();
  assert.equal(tool(dir, 'check').code, 0);
  const db = ledger(dir);
  db.items[0].next = '';
  write(dir, 'OPEN-WORK.json', JSON.stringify(db, null, 2) + '\n');
  const r = tool(dir, 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /open with no next action/);
});

test('a device must be a plain name: an IP address is refused, and every entry and commit names its device', () => {
  const { dir } = repo();
  const r = tool(dir, 'start', '--agent', 'chenzo', '--device', '192.168.1.4');
  assert.equal(r.code, 2);
  assert.match(r.out, /not a device name/);
  const ok = tool(dir, 'start', '--agent', 'chenzo', '--device', 'H8S8');
  assert.equal(ok.code, 0, ok.out);
  assert.equal(git(dir, 'config', '--get', 'handoff.device').out.trim(), 'H8S8');
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'docs: from the phone', '--next', 'none');
  assert.equal(git(dir, 'commit', '-q', '-m', 'docs: phone').code, 0);
  assert.match(git(dir, 'log', '-1', '--format=%(trailers)').out, /Device: H8S8/);
  const f = fs.readdirSync(path.join(dir, 'handoff', 'log')).find((x) => x.includes('-chenzo-H8S8-'));
  assert.ok(f, 'entry file names the device');
});

test('the strict audit finds a planted conflict, a syntax error and a silent catch, and passes once they are gone', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'claude', '--device', 'claude-cloud');
  write(dir, 'bad1.js', 'function x( {\n');
  write(dir, 'bad2.js', 'try { f(); } catch (e) ' + '{' + '}\n'); // built from pieces so the audit never flags this test file
  write(dir, 'bad3.py', 'try:\n    f()\nexcept Exception:\n    pass\n');
  write(dir, 'bad4.md', 'a\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> other\n');
  write(dir, 'ok.js', 'try { f(); } catch (e) { /* f is optional here */ }\n');
  git(dir, 'add', '-A');
  const r = tool(dir, 'audit', '--all', '--list');
  assert.equal(r.code, 1);
  assert.match(r.out, /bad1\.js: .*SyntaxError/);
  assert.match(r.out, /bad2\.js:1: empty catch/);
  assert.match(r.out, /bad3\.py:3: except: pass with no reason/);
  assert.match(r.out, /✗ no merge conflicts .*bad4\.md/);
  assert.doesNotMatch(r.out, /ok\.js/);
  for (const f of ['bad1.js', 'bad2.js', 'bad3.py', 'bad4.md']) fs.unlinkSync(path.join(dir, f));
  git(dir, 'add', '-A');
  assert.equal(tool(dir, 'audit', '--all').code, 0);
});

test('a commit header that is not Conventional Commits is refused by the real commit-msg hook', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'freebuff', '--device', 'freebuff-cloud');
  tool(dir, 'note', '--agent', 'freebuff', '--item', 'none', '--did', 'docs: tidy', '--next', 'none');
  const r = git(dir, 'commit', '-m', 'Tidied some stuff');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /not Conventional Commits/);
  assert.equal(git(dir, 'commit', '-q', '-m', 'docs: tidy').code, 0);
});

test('each commit records its device workspace (names, never values) and status flags drift from the baseline', () => {
  const { dir } = repo();
  write(dir, '.env', 'ARB_RPC_URL=https://example.invalid/secret-token-123\nexport OTHER=1\n');
  write(dir, '.gitignore', '.env\n');
  fs.mkdirSync(path.join(dir, 'handoff'), { recursive: true });
  write(dir, 'handoff/baseline.json', JSON.stringify({ kit: KIT_VERSION, nodeMajor: Number(process.versions.node.split('.')[0]), requiredEnv: ['ARB_RPC_URL', 'SUPABASE_URL'] }));
  tool(dir, 'start', '--agent', 'chenzo', '--device', 'vdizzle');
  tool(dir, 'note', '--agent', 'chenzo', '--item', 'none', '--did', 'chore: baseline', '--next', 'none');
  git(dir, 'add', '-A');
  assert.equal(git(dir, 'commit', '-q', '-m', 'chore: baseline').code, 0);
  const entryFile = fs.readdirSync(path.join(dir, 'handoff', 'log')).filter((x) => x.includes('-chenzo-vdizzle-')).sort().pop();
  const raw = fs.readFileSync(path.join(dir, 'handoff', 'log', entryFile), 'utf8');
  assert.match(raw, new RegExp(`^- workspace: v1\\.0\\.0 · kit ${KIT_RE} · node v\\d+.* · hooks on · env ARB_RPC_URL,OTHER$`, 'm'));
  assert.doesNotMatch(raw, /secret-token-123|example\.invalid/);
  assert.ok(!fs.existsSync(path.join(dir, 'handoff', 'devices')), 'no shared per-device file that two branches could both edit');
  const st = run(process.execPath, [path.join(dir, '.agents', 'handoff.mjs'), 'status'], dir);
  assert.match(st.out, new RegExp(`vdizzle · \\d{4}-.* · chenzo · main · v1\\.0\\.0 · kit ${KIT_RE}`));
  assert.match(st.out, /drifts from handoff\/baseline\.json: env names missing: SUPABASE_URL/);
});

test('final pass catches a tool that cannot break, a test file that cannot fail, a weak suite and a file that does not say what it does', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'chenzo', '--device', 'vdizzle');
  project(dir, {
    testCmd: 'node --test test/add.test.mjs test/weak.test.mjs',
    extra: {
      'lib/weak.mjs': 'export const tag = (s) => (s === "x" ? "yes" : "yes");\n',
      'test/weak.test.mjs': "// weak.test.mjs names lib/weak.mjs but cannot tell its branches apart.\nimport { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { tag } from '../lib/weak.mjs';\ntest('tag', () => assert.equal(tag('x'), 'yes'));\n",
      'test/orphan.test.mjs': "// orphan.test.mjs is never run by the test command.\nimport { test } from 'node:test';\ntest('nothing', () => {});\n",
      'README.md': '# README\n\nThe adder lives in `lib/add.mjs`; the subtractor in `lib/missing.mjs`. Run `npm run nope`.\n',
      '.final': JSON.stringify({ tools: [{ name: 'lazy', run: 'node -e "process.exit(0)"', break: { env: { LAZY_INPUT: 'broken' } } }] }),
    },
  });
  // Only Claude records a final pass; the others can look with --dry.
  const fb = tool(dir, 'final-pass', '1.0.0', '--agent', 'freebuff', '--device', 'freebuff-cloud');
  assert.equal(fb.code, 2);
  assert.match(fb.out, /the final pass is Claude's part/);
  const dry = tool(dir, 'final-pass', '1.0.0', '--agent', 'freebuff', '--device', 'freebuff-cloud', '--dry', '--list');
  assert.equal(dry.code, 1, dry.out);
  assert.ok(!fs.existsSync(path.join(dir, 'handoff', 'final-pass', '1.0.0.json')), '--dry writes no record');
  assert.match(dry.out, /✓ tool handoff check\s+broke as it should/);
  assert.match(dry.out, /✗ tool lazy\s+cannot break: exit 0 with broken input/);
  assert.match(dry.out, /✗ tests test\s+.*1 test file\(s\) cannot fail: test\/orphan\.test\.mjs/);
  assert.match(dry.out, /caught 2 of 3 mutants \(67%, needs 80%\)/);
  assert.match(dry.out, /survived lib\/weak\.mjs:1:=== to !==/);
  assert.match(dry.out, /✗ files do what they say\s+1 file\(s\) do not say what they do: lib\/weak\.mjs/);
  assert.match(dry.out, /README\.md:3: lib\/missing\.mjs does not exist/);
  assert.match(dry.out, /README\.md:3: npm run nope \(no such script\)/);
  // The scratch copy is gone and the working tree is untouched.
  assert.equal(git(dir, 'worktree', 'list').out.trim().split('\n').length, 1);
  assert.equal(git(dir, 'status', '--porcelain').out.trim(), '');
  // Claude's run of the same code writes a record that says it did not pass, and release-check refuses it.
  tool(dir, 'final-pass', '1.0.0', '--agent', 'claude', '--device', 'claude-cloud');
  const rec = JSON.parse(fs.readFileSync(path.join(dir, 'handoff', 'final-pass', '1.0.0.json'), 'utf8'));
  assert.equal(rec.ok, false);
  assert.equal(rec.agent, 'claude');
  assert.match(tool(dir, 'release-check', '1.0.0', '--no-gates').out, /✗ final pass by Claude\s+it did not pass/);
});

test('a push straight to main must parse and carry no conflict markers; silent errors only warn there', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'freebuff', '--device', 'freebuff-cloud');
  write(dir, 'broken.mjs', 'export const x = ;\n');
  git(dir, 'add', '-A');
  tool(dir, 'note', '--agent', 'freebuff', '--item', 'none', '--did', 'chore: broken file', '--next', 'fix');
  assert.equal(git(dir, 'commit', '-q', '-m', 'chore: broken file').code, 0);
  const toMain = git(dir, 'push', 'origin', 'main');
  assert.notEqual(toMain.code, 0);
  assert.match(toMain.out, /broken\.mjs: .*pushing to main: it must parse/);
  assert.equal(git(dir, 'push', '-q', 'origin', 'main:freebuff/wip').code, 0, 'a work branch may hold unfinished code');
  write(dir, 'broken.mjs', 'export const x = 1;\ntry { JSON.parse("{"); } ' + 'catch ' + '{}\n'); // built in pieces so the kit's own audit stays clean
  git(dir, 'add', '-A');
  tool(dir, 'note', '--agent', 'freebuff', '--item', 'none', '--did', 'chore: fix broken file', '--next', 'none');
  assert.equal(git(dir, 'commit', '-q', '-m', 'chore: fix broken file').code, 0);
  const ok = git(dir, 'push', 'origin', 'main');
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /! 1 silent error\(s\) in files this push changes/);
});

test('mutants are planted only in code, never in comments, strings or docstrings', async () => {
  const { mutantsFor, codeMask, canary } = await import(TOOL);
  const py = '"""Module docstring.\n\nIt says x == 1 and True in prose.\n"""\nimport os\n\n# a comment with a == b\ndef f(a, b):\n    s = "a == b"\n    return a == b\n';
  const ms = mutantsFor('m.py', py);
  assert.deepEqual(ms.map((m) => `${m.line}:${m.op}`), ['10:== to !=']);
  const js = '/* block a === b\n   still && comment */\nconst t = `x ${1} === y`;\nexport const g = (a, b) => a === b && b > 0; // c === d\n';
  assert.deepEqual(mutantsFor('m.mjs', js).map((m) => `${m.line}:${m.op}`), ['4:=== to !==', '4: > to <=', '4:&& to ||']);
  assert.equal(codeMask('m.mjs', js)[1].some(Boolean), false, 'line 2 is inside the block comment');
  // The Python canary lands after a multi-line docstring and __future__ imports, where it really runs.
  const c = canary('t.py', '#!/usr/bin/env python3\n"""Tests for x.\n\nMore words.\n"""\nfrom __future__ import annotations\nimport unittest\n').split('\n');
  assert.equal(c[6], 'raise RuntimeError("final-pass canary: this test file must go red")');
  assert.equal(c[5], 'from __future__ import annotations');
  assert.equal(canary('t.py', '"""One line."""\nimport unittest\n').split('\n')[1].startsWith('raise RuntimeError'), true);
});

test('a Python test file with a module docstring goes red with its canary (real unittest run)', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'chenzo', '--device', 'vdizzle');
  project(dir, {
    testCmd: 'python3 -m unittest discover -s tests',
    extra: {
      'lib/__init__.py': '',
      'lib/sign.py': '"""sign.py tells whether a number is above zero."""\n\n\ndef positive(n):\n    return n > 0\n',
      'tests/__init__.py': '',
      'tests/test_sign.py': '"""Tests for lib/sign.py.\n\nThey check both sides of zero.\n"""\nimport unittest\n\nfrom lib.sign import positive\n\n\nclass T(unittest.TestCase):\n    def test_sides(self):\n        self.assertTrue(positive(1))\n        self.assertFalse(positive(0))\n',
      'test/add.test.mjs': '// add.test.mjs is not part of this run.\n',
      '.final': JSON.stringify({ tests: [{ name: 'py', run: 'python3 -m unittest discover -s tests', files: ['tests/test_*.py'], targets: ['lib/*.py'] }] }),
    },
  });
  const r = tool(dir, 'final-pass', '1.0.0', '--agent', 'claude', '--device', 'claude-cloud', '--dry', '--only', 'tests');
  assert.match(r.out, /✓ tests py\s+1 test files go red with a canary; 1\/1 mutants and 0 planted bugs caught/);
  assert.match(r.out, /· \S+ py: canary 1\/1 tests\/test_sign\.py/, 'progress is printed as it runs');
});

test('final pass checks every public function: it says what it does, a test calls it, and every function the docs name exists', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'chenzo', '--device', 'vdizzle');
  project(dir, {
    extra: {
      'lib/more.mjs': '// more.mjs holds two helpers, one documented and one not.\n// double returns twice its input.\nexport function double(n) { return n * 2; }\n\nexport const silent = (n) => n;\nfunction hidden() { return 1; }\n',
      'test/more.test.mjs': "// more.test.mjs checks double() in lib/more.mjs.\nimport { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { double } from '../lib/more.mjs';\ntest('double', () => assert.equal(double(2), 4));\n",
      'README.md': '# README\n\nCall `add()` or `double()`; `triple()` was promised too.\n',
    },
  });
  const r = tool(dir, 'final-pass', '1.0.0', '--agent', 'claude', '--device', 'claude-cloud', '--dry', '--only', 'functions', '--list');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /function says nothing: lib\/more\.mjs:5: silent\(\)/);
  assert.match(r.out, /no test calls: lib\/more\.mjs:5: silent\(\)/);
  assert.match(r.out, /README\.md:3: `triple\(\)` is not defined in this repository/);
  assert.doesNotMatch(r.out, /double\(\)|hidden|add\(\)` is not/, 'documented, called, private and defined functions pass');
  assert.match(r.out, /✗ functions exist and say\s+1 of 4 public function\(s\) do not say what they do/);
});

test('Solidity: interface declarations are not this repo functions; public functions with a body are, and NatSpec counts as saying what they do', async () => {
  const { functionsIn } = await import(TOOL);
  const sol = 'interface IPool {\n  function flashLoanSimple(address a) external;\n}\ncontract C {\n  /// @notice run does the thing\n  function run(uint a) external returns (uint) {\n    return a;\n  }\n  function quiet() public {\n  }\n  function inner() internal {\n  }\n}\n';
  assert.deepEqual(functionsIn('C.sol', sol).map((f) => `${f.name}:${f.documented}`), ['run:true', 'quiet:false']);
  const py = 'def visible(a):\n    """visible returns a."""\n    return a\n\n\ndef _private():\n    return 1\n\n\n@decorator\ndef bare():\n    return 2\n';
  assert.deepEqual(functionsIn('m.py', py).map((f) => `${f.name}:${f.documented}`), ['visible:true', 'bare:false']);
});

test('function check: a script with no exports is all public; Solidity errors and events and SQL functions the docs name count as defined', () => {
  const { dir } = repo();
  tool(dir, 'start', '--agent', 'chenzo', '--device', 'vdizzle');
  project(dir, {
    extra: {
      'web/page.js': '// page.js draws the board in the browser.\n\nfunction draw(rows) { return rows.length; }\n',
      'contracts/C.sol': '// C.sol is a contract with one custom error and one event.\ncontract C {\n  error BadPrice(uint p);\n  event Paid(uint a);\n}\n',
      'db/f.sql': '-- f.sql defines one database function.\ncreate or replace function public.claim_next() returns void language sql as $$ select 1 $$;\n',
      'README.md': '# README\n\nIt raises `BadPrice()`, emits `Paid()` and calls `claim_next()`.\n',
    },
  });
  const r = tool(dir, 'final-pass', '1.0.0', '--agent', 'claude', '--device', 'claude-cloud', '--dry', '--only', 'functions', '--list');
  assert.match(r.out, /function says nothing: web\/page\.js:3: draw\(\)/, 'a script function is checked');
  assert.match(r.out, /no test calls: web\/page\.js:3: draw\(\)/);
  assert.doesNotMatch(r.out, /is not defined in this repository/);
});
