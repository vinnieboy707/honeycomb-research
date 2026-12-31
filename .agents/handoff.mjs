#!/usr/bin/env node
// PURPOSE: HANDOFF — one shared handoff for every agent that commits here (Claude sessions, Freebuff, Chenzo).
// HANDOFF — one shared handoff for every agent that commits here (Claude sessions, Freebuff, Chenzo).
//
// Why: two agents working from two queues finished the same task twice. This file makes the repository itself the
// meeting point: who has which item (a claim with an expiry), what each commit did and what comes next (a handoff
// entry per commit), and what a session or a release must prove before it ends. Git hooks call it, so the rules
// hold whether or not the agent remembers them. No dependencies: Node 18+ and git.
//
//   node .agents/handoff.mjs start   --agent <claude|freebuff|chenzo>     # install hooks + show the board (every session)
//   node .agents/handoff.mjs status                                      # claims, free items, latest entries, unlogged commits
//   node .agents/handoff.mjs claim   <item> --agent <a> [--hours 4]      # take an item; refused if another agent holds it
//   node .agents/handoff.mjs release <item> --agent <a>                  # give it back
//   node .agents/handoff.mjs add     "<title>" --next "<next>" --agent <a> [--estimate <min>]   # new ledger item, claimed
//   node .agents/handoff.mjs note    --agent <a> --item <id|none> --did "<what>" --next "<next>" [--docs "<files>"] [--verify "<cmd → result>"] [--done "<proof>"]
//   node .agents/handoff.mjs wrapup  --agent <a> [--no-test]             # session end: committed, pushed, logged, documented
//   node .agents/handoff.mjs release-check <version> [--no-gates]       # release gate (read-only)
//   node .agents/handoff.mjs final-pass <version> --agent claude        # Claude's last word: tools break, tests fail, files do what they say
//   node .agents/handoff.mjs release-finish <version>                   # provenance + roll the log; prints the tag line
//   node .agents/handoff.mjs audit   [--all] [--list]                    # strict: syntax, conflicts, silent errors
//   node .agents/handoff.mjs check                                       # ledger + log + claims well-formed (CI/trigger)
//   (hooks) pre-commit · commit-msg <file> · pre-push · guard-bash
//
// Files: OPEN-WORK.json (the ledger, items with a `claim`), handoff/log/*.md (one entry per commit, never edited),
// handoff/releases/<version>.md (entries rolled up at a release), .agents/config.json (per-repo commands and paths).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const KIT_VERSION = '1.2.1';
export const AGENTS = ['claude', 'freebuff', 'chenzo'];
const ENTRY_RE = /^## (\S+) · agent: (\S+) · device: (\S+) · item: (\S+) · branch: (\S+)\s*$/m;
const DEVICE_RE = /^[A-Za-z][A-Za-z0-9._-]{1,39}$/; // a name only: never an IP, a place or a person
const DEFAULT_CONFIG = {
  ledger: 'OPEN-WORK.json',
  logDir: 'handoff/log',
  releaseDir: 'handoff/releases',
  changelog: 'CHANGELOG.md',
  versionFile: null, // e.g. "package.json" (reads .version) or "VERSION"
  defaultBranch: 'main',
  claimHours: 4,
  test: null, // the command `wrapup` runs, e.g. "npm test"
  gates: [], // [{name, run}] commands release-check runs in order; each must exit 0
  artifacts: [], // paths hashed into provenance.json at release-finish
  codeGlobs: ['**/*.js', '**/*.cjs', '**/*.mjs', '**/*.ts', '**/*.tsx', '**/*.py', '**/*.sol', '**/*.sh', '**/*.sql', '**/*.html'],
  docGlobs: ['README.md', 'CHANGELOG.md', 'AGENTS.md', 'CONTRIBUTING.md', 'RELEASING.md', 'docs/**', '**/*.md'],
  requiredFiles: ['README.md', 'AGENTS.md', 'CONTRIBUTING.md', 'RELEASING.md', 'CHANGELOG.md', 'SECURITY.md'],
  recommendedFiles: ['LICENSE'],
  protocolStart: null, // first commit the trailers rule applies to; older history is exempt
  envFiles: ['.env'], // files whose variable NAMES (never values) go in the device profile
  baseline: 'handoff/baseline.json', // what every workspace should match: node major, kit, required env names
  conventional: true, // commit headers follow Conventional Commits 1.0.0 (feat, fix, docs, chore, ...)
  auditIgnore: ['history/**', 'archive/**', '**/vendor/**', '**/node_modules/**', '**/*.min.js', '**/dist/**', '**/build/**'],
};

// ---- small helpers ----------------------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i > -1 ? argv[i + 1] : null; };
const has = (name) => argv.includes(name);
const now = () => new Date();
const iso = (d = now()) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
function git(args, opts = {}) {
  const r = spawnSync('git', args, { cwd: opts.cwd || ROOT, encoding: 'utf8', input: opts.input });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim(), status: r.status };
}
function findRoot() {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : process.cwd();
}
const ROOT = process.env.HANDOFF_ROOT || findRoot();
const p = (rel) => path.join(ROOT, rel);
function loadConfig() {
  const f = p('.agents/config.json');
  const user = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  return { ...DEFAULT_CONFIG, ...user };
}
const CFG = loadConfig();
const die = (msg, code = 1) => { console.error(`✗ ${msg}`); process.exit(code); };
function agentArg(required = true) {
  const a = (flag('--agent') || process.env.HANDOFF_AGENT || '').toLowerCase();
  if (!a && required) die(`name yourself: --agent ${AGENTS.join('|')} (or set HANDOFF_AGENT)`, 2);
  if (a && !AGENTS.includes(a)) die(`unknown agent "${a}" (known: ${AGENTS.join(', ')})`, 2);
  return a;
}
// Which machine is writing: set once per clone with `start --device <name>`, or HANDOFF_DEVICE, or git config
// handoff.device (--global works for a whole machine). On a Chronos device use its pairing code (`chronos device`).
function deviceName(required = true) {
  const d = String(flag('--device') || process.env.HANDOFF_DEVICE || git(['config', '--get', 'handoff.device']).out || '').trim();
  if (!d && required) die('name this machine once: node .agents/handoff.mjs start --agent <you> --device <name> (vdizzle, H8S8, EJCZ, oracle-vm, claude-cloud, freebuff-cloud)', 2);
  if (d && (!DEVICE_RE.test(d) || /^\d+[.-]\d+[.-]\d+/.test(d))) die(`"${d}" is not a device name (letters, digits, . _ -, starting with a letter; never an IP)`, 2);
  return d;
}
// ---- device workspace profiles ---------------------------------------------------------------------------------
// Each terminal has its own files and parameters. Every handoff entry records what this
// workspace is (branch, commit, version, runtimes, env NAMES present, hooks), so agents can see which workspace sits on
// which device and when it was last seen, and `status` flags where it drifts from handoff/baseline.json.
function envNames() {
  const names = new Set();
  for (const f of CFG.envFiles) {
    let t = '';
    try { t = fs.readFileSync(p(f), 'utf8'); } catch { continue; } // no such file on this device: nothing to list
    for (const line of t.split('\n')) { const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/); if (m) names.add(m[1]); }
  }
  return [...names].sort(); // names only: the values are never read into memory beyond this line split, never written
}
function toolVersion(cmd, args) { const r = spawnSync(cmd, args, { encoding: 'utf8' }); return r.status === 0 ? (r.stdout || r.stderr).trim().split('\n')[0] : null; }
export function workspaceProfile(device, agent) {
  return {
    device, lastAgent: agent, lastSeen: iso(), workspace: path.basename(ROOT), branch: branch(), commit: git(['rev-parse', 'HEAD']).out || null,
    version: readVersionSafe(), kit: KIT_VERSION, platform: process.platform, node: process.version, python: toolVersion('python3', ['--version']),
    hooks: git(['config', '--get', 'core.hooksPath']).out === '.githooks', envNames: envNames(),
  };
}
function readVersionSafe() { try { return readVersion(); } catch { return null; } } // a broken version file is reported by release-check, not here
export function drift(profile, baseline) {
  const d = [];
  if (!baseline) return d;
  if (baseline.kit && profile.kit !== baseline.kit) d.push(`kit ${profile.kit}, baseline ${baseline.kit}`);
  if (baseline.nodeMajor && Number(String(profile.node).replace(/^v/, '').split('.')[0]) !== Number(baseline.nodeMajor)) d.push(`node ${profile.node}, baseline major ${baseline.nodeMajor}`);
  if (baseline.version && profile.version && profile.version !== baseline.version) d.push(`version ${profile.version}, baseline ${baseline.version}`);
  const missing = (baseline.requiredEnv || []).filter((n) => !profile.envNames.includes(n));
  if (missing.length) d.push(`env names missing: ${missing.join(', ')}`);
  if (!profile.hooks) d.push('hooks not installed');
  return d;
}
const readBaseline = () => { try { return JSON.parse(fs.readFileSync(p(CFG.baseline), 'utf8')); } catch { return null; } }; // no baseline yet: no drift to report
// The profile travels inside the handoff entry (one new file per commit), so two branches never edit the same file
// and merges never conflict on it.
export function workspaceLine(prof) {
  return `v${prof.version || '?'} · kit ${prof.kit} · node ${prof.node} · python ${(prof.python || 'none').replace(/^Python /, '')} · ${prof.platform} · hooks ${prof.hooks ? 'on' : 'off'} · env ${prof.envNames.join(',') || 'none'}`;
}

function globToRe(g) {
  const s = g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0000').replace(/\*\*/g, '\u0001').replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '(?:.*/)?').replace(/\u0001/g, '.*');
  return new RegExp(`^${s}$`);
}
const matchAny = (file, globs) => globs.some((g) => globToRe(g).test(file));
const branch = () => git(['rev-parse', '--abbrev-ref', 'HEAD']).out || 'unknown';

// ---- ledger -----------------------------------------------------------------------------------------------------
function readLedger(source = 'worktree') {
  if (source === 'index') {
    const r = git(['show', `:${CFG.ledger}`]);
    if (r.ok) return JSON.parse(r.out);
  }
  if (source === 'HEAD') {
    const r = git(['show', `HEAD:${CFG.ledger}`]);
    return r.ok ? JSON.parse(r.out) : { version: 1, items: [] };
  }
  const f = p(CFG.ledger);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { version: 1, items: [] };
}
function writeLedger(db) {
  // Same order and format as tooling/openwork.mjs in chronos-console, so the two tools never fight over the file.
  db.items.sort((a, b) => String(a.state).localeCompare(String(b.state)) || String(a.opened).localeCompare(String(b.opened)));
  // Keep the file's own indentation, so a claim changes a few lines, not the whole file.
  let indent = 2;
  try { const m = fs.readFileSync(p(CFG.ledger), 'utf8').match(/^\{\r?\n( +|\t)"/); if (m) indent = m[1] === '\t' ? '\t' : m[1].length; } catch { /* new ledger: two spaces */ }
  fs.writeFileSync(p(CFG.ledger), JSON.stringify(db, null, indent) + '\n');
}
const live = (claim, at = now()) => !!(claim && claim.agent && Date.parse(claim.expires) > at.getTime());
const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'item';

export function ledgerProblems(db, at = now()) {
  const bad = [];
  const ids = new Set();
  for (const it of db.items || []) {
    if (ids.has(it.id)) bad.push(`${it.id}: listed twice`);
    ids.add(it.id);
    if (it.state === 'open' && !String(it.next || '').trim()) bad.push(`${it.id}: open with no next action`);
    if (it.state === 'done' && !String(it.proof || '').trim()) bad.push(`${it.id}: closed without proof`);
    if (it.claim) {
      if (!AGENTS.includes(it.claim.agent)) bad.push(`${it.id}: claimed by unknown agent "${it.claim.agent}"`);
      if (Number.isNaN(Date.parse(it.claim.expires))) bad.push(`${it.id}: claim has no valid expiry`);
      if (it.state === 'done' && live(it.claim, at)) bad.push(`${it.id}: closed but still claimed (release it)`);
    }
  }
  return bad;
}

// ---- handoff entries --------------------------------------------------------------------------------------------
export function parseEntry(text) {
  const m = text.match(ENTRY_RE);
  if (!m) return null;
  const field = (k) => { const r = text.match(new RegExp(`^- ${k}: (.+)$`, 'm')); return r ? r[1].trim() : ''; };
  return { at: m[1], agent: m[2], device: m[3], item: m[4], branch: m[5], did: field('did'), next: field('next'), docs: field('docs'), verify: field('verify'), done: field('done'), workspace: field('workspace') };
}
export function entryProblems(e) {
  if (!e) return ['entry header must read: ## <time> · agent: <a> · device: <d> · item: <id|none> · branch: <b>'];
  const bad = [];
  if (!AGENTS.includes(e.agent)) bad.push(`unknown agent "${e.agent}"`);
  if (!DEVICE_RE.test(e.device || '') || /^\d+[.-]\d+[.-]\d+/.test(e.device)) bad.push(`bad device "${e.device}" (a short name such as vdizzle, H8S8, EJCZ, oracle-vm, claude-cloud, freebuff-cloud)`);
  if (Number.isNaN(Date.parse(e.at))) bad.push(`bad time "${e.at}"`);
  if (!e.did) bad.push('missing "- did:" line (what this commit changed)');
  if (!e.next) bad.push('missing "- next:" line (the exact next action, or "none")');
  return bad;
}
function listEntries(limit = 10) {
  const dir = p(CFG.logDir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().reverse().slice(0, limit)
    .map((f) => ({ file: path.join(CFG.logDir, f), ...(parseEntry(fs.readFileSync(path.join(dir, f), 'utf8')) || {}) }));
}
function renderEntry(e) {
  const lines = [`## ${e.at} · agent: ${e.agent} · device: ${e.device} · item: ${e.item} · branch: ${e.branch}`, '', `- did: ${e.did}`, `- next: ${e.next}`];
  if (e.docs) lines.push(`- docs: ${e.docs}`);
  if (e.verify) lines.push(`- verify: ${e.verify}`);
  if (e.done) lines.push(`- done: ${e.done}`);
  if (e.workspace) lines.push(`- workspace: ${e.workspace}`);
  return lines.join('\n') + '\n';
}
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// ---- commands ---------------------------------------------------------------------------------------------------
function cmdStatus() {
  const db = readLedger();
  const at = now();
  console.log(`HANDOFF · ${path.basename(ROOT)} · branch ${branch()} · ${iso(at)} · kit ${KIT_VERSION}`);
  const hooks = git(['config', '--get', 'core.hooksPath']).out;
  console.log(hooks === '.githooks' ? '✓ hooks installed (.githooks)' : `✗ hooks NOT installed — run: node .agents/handoff.mjs start --agent <you>`);
  const open = (db.items || []).filter((i) => i.state === 'open');
  const claimed = open.filter((i) => live(i.claim, at));
  const stale = open.filter((i) => i.claim && !live(i.claim, at));
  console.log(`\nCLAIMED (${claimed.length}) — do not touch these unless you hold the claim`);
  for (const i of claimed) console.log(`  ${i.id} · ${i.claim.agent}${i.claim.device ? `@${i.claim.device}` : ''} · ${i.claim.branch} · until ${i.claim.expires}`);
  console.log(`\nFREE (${open.length - claimed.length}) — claim one before you start: node .agents/handoff.mjs claim <id> --agent <you>`);
  for (const i of open.filter((x) => !live(x.claim, at))) console.log(`  ${i.id}${i.estimateMin ? ` · ${i.estimateMin} min` : ''} · next: ${oneLine(i.next).slice(0, 110)}`);
  if (stale.length) console.log(`\n  (${stale.length} expired claim(s) above are free again: ${stale.map((i) => i.id).join(', ')})`);
  console.log('\nLATEST HANDOFF ENTRIES');
  for (const e of listEntries(5)) console.log(`  ${e.at} · ${e.agent}@${e.device} · ${e.item} · next: ${oneLine(e.next).slice(0, 100)}`);
  const byDevice = new Map();
  for (const e of listEntries(10000)) if (e.device && !byDevice.has(e.device)) byDevice.set(e.device, e);
  if (byDevice.size) {
    console.log('\nWORKSPACES (newest entry per device: when, who, branch, workspace)');
    for (const [d, e] of [...byDevice].sort()) console.log(`  ${d} · ${e.at} · ${e.agent} · ${e.branch} · ${e.workspace || 'no workspace line'}`);
  }
  const me = deviceName(false);
  if (me) {
    const dr = drift(workspaceProfile(me, agentArg(false) || 'unknown'), readBaseline());
    console.log(dr.length ? `\n✗ this workspace (${me}) drifts from ${CFG.baseline}: ${dr.join('; ')}` : `\n✓ this workspace (${me}) matches ${CFG.baseline}`);
  }
  const unlogged = commitsMissingTrailers(`${CFG.protocolStart || ''}`);
  if (unlogged.length) {
    console.log(`\n✗ ${unlogged.length} commit(s) on this branch carry no Agent/Device/Work-Item trailers (made without the hooks):`);
    for (const c of unlogged.slice(0, 5)) console.log(`  ${c.sha.slice(0, 8)} ${c.subject}`);
  }
  const bad = ledgerProblems(db, at);
  if (bad.length) { console.log('\n✗ ledger problems:'); for (const b of bad) console.log(`  ${b}`); }
}

function cmdStart() {
  const agent = agentArg();
  const device = deviceName();
  if (!fs.existsSync(p('.githooks/pre-commit'))) die('.githooks/ is missing from this checkout');
  if (flag('--device')) git(['config', 'handoff.device', device]);
  for (const h of ['pre-commit', 'commit-msg', 'pre-push']) { try { fs.chmodSync(p(`.githooks/${h}`), 0o755); } catch { /* read-only checkout */ } }
  const r = git(['config', 'core.hooksPath', '.githooks']);
  if (!r.ok) die(`could not install hooks: ${r.err}`);
  const back = git(['config', '--get', 'core.hooksPath']).out; // second road: read the setting back
  if (back !== '.githooks') die(`hooks path reads back as "${back}", not .githooks`);
  console.log(`✓ hooks installed for ${agent} on device ${device} (core.hooksPath = .githooks, read back)`);
  cmdStatus();
}

function cmdClaim() {
  const id = argv[1];
  const agent = agentArg();
  const hours = Number(flag('--hours') || CFG.claimHours);
  const db = readLedger();
  const it = (db.items || []).find((x) => x.id === id);
  if (!it) die(`no such item "${id}" — add it first: node .agents/handoff.mjs add "<title>" --next "<next>" --agent ${agent}`, 2);
  if (it.state !== 'open') die(`${id} is ${it.state}, not open`, 2);
  if (live(it.claim) && it.claim.agent !== agent) die(`${id} is claimed by ${it.claim.agent} on ${it.claim.branch} until ${it.claim.expires} — pick another item or ask Chenzo`, 3);
  it.claim = { agent, device: deviceName(), branch: branch(), at: iso(), expires: iso(new Date(Date.now() + hours * 3600e3)) };
  writeLedger(db);
  git(['add', CFG.ledger]);
  console.log(`✓ ${id} claimed by ${agent} until ${it.claim.expires} (staged). Commit and push it now so the other agents see it.`);
}

function cmdRelease() {
  const id = argv[1];
  const agent = agentArg();
  const db = readLedger();
  const it = (db.items || []).find((x) => x.id === id);
  if (!it) die(`no such item "${id}"`, 2);
  if (live(it.claim) && it.claim.agent !== agent && agent !== 'chenzo') die(`${id} is held by ${it.claim.agent}; only that agent or chenzo can release it`, 3);
  delete it.claim;
  writeLedger(db);
  git(['add', CFG.ledger]);
  console.log(`✓ ${id} released (staged)`);
}

function cmdAdd() {
  const title = argv[1];
  const agent = agentArg();
  const next = flag('--next');
  if (!title || title.startsWith('--')) die('usage: add "<title>" --next "<next action>" --agent <a> [--estimate <min>]', 2);
  if (!next) die('an item needs --next (the exact next action)', 2);
  const db = readLedger();
  const id = slug(title);
  if ((db.items || []).some((x) => x.id === id)) die(`${id} already exists — claim it instead`, 2);
  const it = { id, title, state: 'open', opened: iso(), next, route: flag('--route') || 'not started', owner: agent, progress: [] };
  if (flag('--estimate')) it.estimateMin = Number(flag('--estimate'));
  it.claim = { agent, device: deviceName(), branch: branch(), at: iso(), expires: iso(new Date(Date.now() + CFG.claimHours * 3600e3)) };
  db.items = (db.items || []).concat(it);
  writeLedger(db);
  git(['add', CFG.ledger]);
  console.log(`✓ added and claimed ${id} (staged)`);
}

function cmdNote() {
  const agent = agentArg();
  const item = flag('--item') || 'none';
  const did = oneLine(flag('--did'));
  const next = oneLine(flag('--next'));
  const doneProof = oneLine(flag('--done'));
  const e = { at: iso(), agent, device: deviceName(), item, branch: branch(), did, next: next || (doneProof ? 'none' : ''), docs: oneLine(flag('--docs')), verify: oneLine(flag('--verify')), done: doneProof };
  e.workspace = workspaceLine(workspaceProfile(e.device, agent));
  const bad = entryProblems(e);
  if (bad.length) die(`handoff entry refused: ${bad.join('; ')}`, 2);
  const db = readLedger();
  if (item !== 'none') {
    const it = (db.items || []).find((x) => x.id === item);
    if (!it) die(`no such item "${item}" in ${CFG.ledger}`, 2);
    if (live(it.claim) && it.claim.agent !== agent) die(`${item} is claimed by ${it.claim.agent} until ${it.claim.expires}`, 3);
    it.progress = (it.progress || []).concat({ at: e.at, note: `${agent}: ${did}` });
    it.next = e.next && e.next !== 'none' ? e.next : it.next;
    if (doneProof) {
      it.state = 'done'; it.closed = e.at; it.proof = doneProof; delete it.claim;
    } else {
      it.claim = { agent, device: e.device, branch: e.branch, at: e.at, expires: iso(new Date(Date.now() + CFG.claimHours * 3600e3)) }; // a note renews the lease
    }
    writeLedger(db);
    git(['add', CFG.ledger]);
  }
  fs.mkdirSync(p(CFG.logDir), { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('.', ''); // milliseconds, so two entries in one second still sort in order
  const name = `${stamp}-${agent}-${e.device}-${crypto.randomBytes(3).toString('hex')}.md`;
  const rel = path.join(CFG.logDir, name);
  fs.writeFileSync(p(rel), renderEntry(e));
  git(['add', rel]);
  console.log(`✓ handoff entry ${rel} written and staged${item !== 'none' ? `; ${item} ${doneProof ? 'closed with proof' : 'lease renewed'}` : ''}`);
}

function stagedFiles() {
  const r = git(['diff', '--cached', '--name-status', '--no-renames']);
  return r.out ? r.out.split('\n').map((l) => { const [st, ...f] = l.split('\t'); return { st, file: f.join('\t') }; }) : [];
}
const isMerge = () => fs.existsSync(p('.git/MERGE_HEAD')) || git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).ok;

// pre-commit: a commit that changes anything must carry exactly one new handoff entry that is well-formed, and must
// not touch an item another agent holds.
export function preCommit() {
  if (isMerge()) return { ok: true, why: 'merge commit: the merged commits carry their own entries' };
  const staged = stagedFiles();
  const work = staged.filter((s) => !s.file.startsWith(`${CFG.logDir}/`) && s.file !== CFG.ledger);
  const entries = staged.filter((s) => s.st === 'A' && s.file.startsWith(`${CFG.logDir}/`) && s.file.endsWith('.md'));
  const edited = staged.filter((s) => s.st !== 'A' && s.file.startsWith(`${CFG.logDir}/`));
  const problems = [];
  if (edited.length) problems.push(`handoff entries are never edited or deleted (${edited.map((s) => s.file).join(', ')}) — write a new one`);
  if (!staged.length) return { ok: true, why: 'nothing staged' };
  if (!entries.length) problems.push('no handoff entry staged. Run: node .agents/handoff.mjs note --agent <you> --item <id|none> --did "<what>" --next "<next>"');
  if (entries.length > 1) problems.push(`one entry per commit, found ${entries.length}`);
  const db = readLedger('index');
  for (const s of entries.slice(0, 1)) {
    const text = git(['show', `:${s.file}`]).out;
    const e = parseEntry(text);
    const eb = entryProblems(e);
    if (eb.length) { problems.push(`${s.file}: ${eb.join('; ')}`); continue; }
    if (e.item !== 'none') {
      const it = (db.items || []).find((x) => x.id === e.item);
      if (!it) problems.push(`${s.file}: item "${e.item}" is not in ${CFG.ledger}`);
      else if (live(it.claim) && it.claim.agent !== e.agent) problems.push(`${e.item} is claimed by ${it.claim.agent} until ${it.claim.expires}: you are ${e.agent}`);
      else if (it.state === 'open' && !(it.claim && it.claim.agent === e.agent)) problems.push(`${e.item} is not claimed by ${e.agent}: claim it first (node .agents/handoff.mjs claim ${e.item} --agent ${e.agent})`);
    } else if (work.some((w) => matchAny(w.file, CFG.codeGlobs)) && !/(chore|docs|fix typo|merge|format|deps)/i.test(e.did)) {
      // Code work with no ledger item is how a second agent ends up redoing it: it was never visible as taken.
      problems.push('code changed under item "none": add an item (node .agents/handoff.mjs add ...) or say why in --did (chore/docs/deps/format)');
    }
  }
  for (const b of ledgerProblems(db)) problems.push(`ledger: ${b}`);
  return { ok: !problems.length, problems };
}

// commit-msg: every commit message carries trailers that point at its handoff entry.
export function commitMsg(file) {
  if (isMerge()) return { ok: true };
  let msg = fs.readFileSync(file, 'utf8');
  const staged = stagedFiles().filter((s) => s.st === 'A' && s.file.startsWith(`${CFG.logDir}/`));
  if (!staged.length) return { ok: true }; // pre-commit already decided; an empty commit (e.g. --allow-empty) has no entry
  const e = parseEntry(git(['show', `:${staged[0].file}`]).out);
  if (!e) return { ok: false, problems: ['staged handoff entry does not parse'] };
  const header = msg.split('\n').find((l) => l.trim() && !l.startsWith('#')) || '';
  if (CFG.conventional && !CONVENTIONAL.test(header) && !/^(Merge|Revert) /.test(header)) return { ok: false, problems: [`header "${header.slice(0, 60)}" is not Conventional Commits: start with feat:, fix:, docs:, chore:, test:, refactor:, perf:, build:, ci:, style: or revert: (optional (scope) and !)`] };
  const want = { Agent: e.agent, Device: e.device, 'Work-Item': e.item, Handoff: staged[0].file };
  const problems = [];
  for (const [k, v] of Object.entries(want)) {
    const m = msg.match(new RegExp(`^${k}: (.+)$`, 'mi'));
    if (m && m[1].trim() !== v) problems.push(`trailer ${k}: says "${m[1].trim()}", the handoff entry says "${v}"`);
  }
  if (problems.length) return { ok: false, problems };
  const add = Object.entries(want).filter(([k]) => !new RegExp(`^${k}: `, 'mi').test(msg)).map(([k, v]) => `${k}: ${v}`);
  if (add.length) {
    msg = msg.replace(/\s*$/, '');
    const paras = msg.split(/\n\s*\n/);
    const lastPara = paras[paras.length - 1];
    const endsWithTrailers = paras.length > 1 && /^[A-Za-z-]+: .+$/m.test(lastPara) && lastPara.split('\n').every((l) => /^[A-Za-z-]+: .+$/.test(l) || /^\s/.test(l));
    msg += (endsWithTrailers ? '\n' : '\n\n') + add.join('\n') + '\n';
    fs.writeFileSync(file, msg);
  }
  return { ok: true };
}

function commitsMissingTrailers(since) {
  const base = since || git(['merge-base', 'HEAD', `origin/${CFG.defaultBranch}`]).out;
  const range = base ? `${base}..HEAD` : 'HEAD~20..HEAD';
  const r = git(['log', '--no-merges', '--format=%H%x1f%s%x1f%(trailers:key=Agent,valueonly)%x1f%(trailers:key=Work-Item,valueonly)%x1f%(trailers:key=Device,valueonly)%x1e', range]);
  if (!r.ok || !r.out) return [];
  return r.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((s) => { const [sha, subject, agent, item, device] = s.split('\x1f'); return { sha, subject, agent: (agent || '').trim(), item: (item || '').trim(), device: (device || '').trim() }; })
    .filter((c) => !c.agent || !c.item || !c.device);
}

// pre-push: nothing leaves this machine without the trailers (a --no-verify commit is caught here).
export function prePush(stdinText) {
  const problems = [];
  for (const line of String(stdinText || '').split('\n').filter(Boolean)) {
    const [, localSha, remoteRef, remoteSha] = line.split(' ');
    if (!localSha || /^0+$/.test(localSha)) continue; // deleting a branch
    // Only the commits this push brings to the remote: anything the remote already has (main merged into a branch,
    // another agent's pushed work) was checked when it was pushed, or predates the protocol.
    const range = [localSha, '--not', '--remotes'];
    if (remoteSha && !/^0+$/.test(remoteSha)) range.push(remoteSha);
    if (CFG.protocolStart && git(['cat-file', '-e', `${CFG.protocolStart}^{commit}`]).ok) range.push(CFG.protocolStart);
    const r = git(['log', '--no-merges', '--format=%H%x1f%s%x1f%(trailers:key=Agent,valueonly)%x1f%(trailers:key=Work-Item,valueonly)%x1f%(trailers:key=Device,valueonly)%x1e', ...range]);
    for (const s of (r.out || '').split('\x1e').map((x) => x.trim()).filter(Boolean)) {
      const [sha, subject, agent, item, device] = s.split('\x1f');
      if (!String(agent || '').trim() || !String(item || '').trim() || !String(device || '').trim()) problems.push(`${sha.slice(0, 8)} "${subject}" has no Agent/Device/Work-Item trailers (committed without the hooks). Amend it with a handoff entry before pushing.`);
    }
    // Straight to main (Freebuff's normal road): the files this push changes must parse and hold no conflict markers.
    // Silent errors are listed but do not stop the push; release-check stops the version on them.
    if (remoteRef === `refs/heads/${CFG.defaultBranch}`) {
      const from = remoteSha && !/^0+$/.test(remoteSha) && git(['cat-file', '-e', `${remoteSha}^{commit}`]).ok ? remoteSha : git(['merge-base', localSha, `origin/${CFG.defaultBranch}`]).out;
      const files = (from ? git(['diff', '--name-only', '--diff-filter=AM', `${from}..${localSha}`]).out : '').split('\n').filter(Boolean).filter((f) => !matchAny(f, CFG.auditIgnore));
      const a = auditBlobs(localSha, files);
      for (const f of a.conflicts) problems.push(`${f}: merge conflict markers (pushing to ${CFG.defaultBranch})`);
      for (const f of a.syntax) problems.push(`${f} (pushing to ${CFG.defaultBranch}: it must parse)`);
      if (a.silent.length) console.error(`! ${a.silent.length} silent error(s) in files this push changes; release-check will stop the version on them:\n  ${a.silent.slice(0, 5).join('\n  ')}`);
    }
  }
  return { ok: !problems.length, problems };
}

// The audit on a commit's content (not the working tree), for the push check.
function auditBlobs(sha, files) {
  const out = { conflicts: [], syntax: [], silent: [] };
  if (!files.length) return out;
  const tmp = fs.mkdtempSync(path.join((process.env.TMPDIR || '/tmp'), 'push-audit-'));
  try {
    for (const f of files) {
      const r = spawnSync('git', ['show', `${sha}:${f}`], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
      if (r.status !== 0 || r.stdout.length > 2e6 || r.stdout.includes(0)) continue;
      const text = r.stdout.toString('utf8');
      if (conflictMarkers(text)) out.conflicts.push(f);
      out.silent.push(...silentErrors(f, text));
      const abs = path.join(tmp, f);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, r.stdout);
      const se = syntaxErrorAt(abs, f);
      if (se) out.syntax.push(`${f}: ${se}`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  return out;
}

// guard-bash: a Claude Code PreToolUse hook. It refuses the two ways an agent can skip the hooks.
export function guardBash(json) {
  let cmd = '';
  try { cmd = String(JSON.parse(json || '{}').tool_input?.command || ''); } catch { return { ok: true }; }
  const bare = cmd.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""'); // quoted text (a commit message) is not a flag
  for (const part of bare.split(/&&|\|\||;|\||\n/)) {
    const isGit = /\bgit\b/.test(part);
    if (isGit && /\b(commit|push|merge|am|rebase|cherry-pick)\b/.test(part) && /--no-verify\b/.test(part)) return { ok: false, why: 'refused: --no-verify skips the shared handoff hooks. Write the entry instead: node .agents/handoff.mjs note --agent claude --item <id|none> --did "..." --next "..."' };
    if (isGit && /\bcommit\b/.test(part) && /(^|\s)-[a-zA-Z]*n[a-zA-Z]*(\s|$)/.test(part)) return { ok: false, why: 'refused: git commit -n is --no-verify; it skips the shared handoff hooks' };
    if (/core\.hooksPath/.test(part) && !/--get\b/.test(part) && !/core\.hooksPath[\s=]+\.githooks\b/.test(part)) return { ok: false, why: 'refused: core.hooksPath must stay .githooks (the shared handoff hooks)' };
  }
  return { ok: true };
}

function changedSince(base) {
  const r = git(['diff', '--name-only', `${base}..HEAD`]);
  return r.out ? r.out.split('\n') : [];
}
function remoteHead(br) {
  const r = git(['ls-remote', 'origin', `refs/heads/${br}`]);
  return r.ok && r.out ? r.out.split(/\s+/)[0] : null;
}

function cmdWrapup() {
  const agent = agentArg();
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  const dirty = git(['status', '--porcelain', '--untracked-files=normal']).out;
  add('committed', !dirty, dirty ? `uncommitted: ${dirty.split('\n').slice(0, 4).join(' | ')}` : 'working tree clean');
  const br = branch();
  const head = git(['rev-parse', 'HEAD']).out;
  const remote = remoteHead(br);
  add('pushed', remote === head, remote === head ? `origin/${br} = ${head.slice(0, 8)} (read from the remote, not the local ref)` : `origin/${br} is ${remote ? remote.slice(0, 8) : 'missing'}, local is ${head.slice(0, 8)}`);
  git(['fetch', '-q', 'origin', CFG.defaultBranch]);
  const base = git(['merge-base', 'HEAD', `origin/${CFG.defaultBranch}`]).out;
  const entries = listEntries(200).filter((e) => e.agent === agent && e.branch === br);
  add('handoff entry', entries.length > 0, entries.length ? `latest ${entries[0].file}: next = ${oneLine(entries[0].next).slice(0, 80)}` : `no entry by ${agent} on ${br}`);
  const db = readLedger();
  const mine = (db.items || []).filter((i) => i.state === 'open' && live(i.claim) && i.claim.agent === agent);
  const unnoted = mine.filter((i) => !entries.some((e) => e.item === i.id));
  add('claims accounted for', !unnoted.length, unnoted.length ? `claimed with no entry this session: ${unnoted.map((i) => i.id).join(', ')} — note, close (--done) or release them` : `${mine.length} open claim(s), each with an entry and a next step`);
  const files = base ? changedSince(base) : [];
  const code = files.filter((f) => matchAny(f, CFG.codeGlobs) && !f.startsWith('handoff/'));
  const docs = files.filter((f) => matchAny(f, CFG.docGlobs) && !f.startsWith('handoff/'));
  add('documented', !code.length || docs.length > 0, code.length ? (docs.length ? `${code.length} code file(s), docs updated: ${docs.slice(0, 4).join(', ')}` : `${code.length} code file(s) changed and no doc or ${CFG.changelog} change on this branch`) : 'no code changed');
  auditChecks(files.filter((f) => fs.existsSync(p(f))), add);
  const changelogTouched = files.includes(CFG.changelog);
  const userFacing = git(['log', '--no-merges', '--format=%s', base ? `${base}..HEAD` : 'HEAD~1..HEAD']).out.split('\n').some((s) => /^(feat|fix|perf)(\(.+\))?!?:/.test(s));
  add('changelog', !userFacing || changelogTouched, userFacing ? (changelogTouched ? `${CFG.changelog} updated under Unreleased` : `feat/fix commits on this branch but ${CFG.changelog} was not changed`) : 'no feat/fix commits');
  const unlogged = commitsMissingTrailers(base);
  add('trailers', !unlogged.length, unlogged.length ? `${unlogged.length} commit(s) without Agent/Device/Work-Item: ${unlogged.slice(0, 3).map((c) => c.sha.slice(0, 8)).join(', ')}` : 'every commit on this branch names its agent and item');
  const dr = drift(workspaceProfile(deviceName(), agent), readBaseline());
  checks.push({ name: 'workspace baseline', ok: !dr.length, warn: true, detail: dr.length ? dr.join('; ') : `matches ${CFG.baseline}` });
  if (CFG.test && !has('--no-test')) {
    const t0 = Date.now();
    const r = spawnSync(CFG.test, { cwd: ROOT, shell: true, encoding: 'utf8' });
    add('tests', r.status === 0, `${CFG.test} → exit ${r.status} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  report('WRAP-UP', checks);
}

function report(title, checks) {
  console.log(`${title} · ${path.basename(ROOT)} · ${iso()}`);
  for (const c of checks) console.log(`  ${c.ok ? '✓' : c.warn ? '!' : '✗'} ${c.name.padEnd(22)} ${c.detail}`);
  const failed = checks.filter((c) => !c.ok && !c.warn);
  console.log(failed.length ? `\n✗ NOT DONE: ${failed.length} check(s) failed — ${failed.map((c) => c.name).join(', ')}` : '\n✓ ALL CHECKS PASS');
  process.exit(failed.length ? 1 : 0);
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
export function semverGt(a, b) {
  const pa = a.match(SEMVER); const pb = b.match(SEMVER);
  if (!pa || !pb) return false;
  for (let i = 1; i <= 3; i++) { if (Number(pa[i]) !== Number(pb[i])) return Number(pa[i]) > Number(pb[i]); }
  if (pa[4] && !pb[4]) return false;
  if (!pa[4] && pb[4]) return true;
  return String(pa[4] || '') > String(pb[4] || '');
}
function readVersion() {
  if (!CFG.versionFile) return null;
  const f = p(CFG.versionFile);
  if (!fs.existsSync(f)) return null;
  const t = fs.readFileSync(f, 'utf8');
  if (CFG.versionFile.endsWith('.json')) return JSON.parse(t).version || null;
  const m = t.match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
  return m ? m[1] : null;
}
export const CONVENTIONAL = /^(feat|fix|docs|chore|test|refactor|perf|build|ci|style|revert)(\([^)]+\))?!?: \S/;
export const SECRET_PATTERNS = [
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['raw 32-byte key assigned', /(PRIVATE_KEY|SECRET|MNEMONIC|SEED)[A-Z_]*\s*[:=]\s*["']?(0x)?[0-9a-fA-F]{64}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['OpenAI/Anthropic-style key', /\bsk-(ant-)?[A-Za-z0-9_-]{32,}\b/],
  ['Slack token', /\bxox[abpr]-[A-Za-z0-9-]{10,}\b/],
  ['Supabase service JWT', /\beyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{40,}\.[A-Za-z0-9_-]{20,}\b/],
];
function secretScan() {
  const allowF = p('.agents/secret-allow.txt');
  const allow = fs.existsSync(allowF) ? fs.readFileSync(allowF, 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#')) : [];
  const files = git(['ls-files']).out.split('\n').filter(Boolean);
  const hits = [];
  for (const f of files) {
    if (allow.some((a) => f === a || f.startsWith(a.endsWith('/') ? a : `${a}/`))) continue;
    let buf;
    try { buf = fs.readFileSync(p(f)); } catch { continue; }
    if (buf.length > 2e6 || buf.includes(0)) continue;
    const text = buf.toString('utf8');
    for (const [name, re] of SECRET_PATTERNS) if (re.test(text)) hits.push(`${f}: ${name}`);
  }
  return hits;
}
// ---- strict audit: zero syntax errors, zero conflicts, zero silent errors ------------------------------------------
const SILENT = [
  ['empty catch', /catch\s*(\([^)]*\))?\s*\{\s*\}/g, /\.(c|m)?[jt]sx?$/],
  ['empty .catch handler', /\.catch\(\s*\(?[^()]*\)?\s*=>\s*\{\s*\}\s*\)/g, /\.(c|m)?[jt]sx?$/],
  ['except: pass with no reason', /except[^\n:]*:[ \t]*\n[ \t]*pass[ \t]*(?:\n|$)/g, /\.py$/],
  ['empty catch (Solidity)', /catch\s*(\([^)]*\))?\s*(\([^)]*\))?\s*\{\s*\}/g, /\.sol$/],
];
export function silentErrors(file, text) {
  const hits = [];
  for (const [name, re, ext] of SILENT) {
    if (!ext.test(file)) continue;
    for (const m of text.matchAll(re)) hits.push(`${file}:${text.slice(0, m.index).split('\n').length}: ${name} (say why in a comment, or handle it)`);
  }
  return hits;
}
export function conflictMarkers(text) { return /^<{7} /m.test(text) && /^>{7} /m.test(text) && /^={7}\s*$/m.test(text); }
function syntaxError(file) { return syntaxErrorAt(p(file), file); }
function syntaxErrorAt(abs, file) {
  if (/\.(c|m)?js$/.test(file)) { const r = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8' }); return r.status === 0 ? null : (r.stderr || '').split('\n').find((l) => /Error/.test(l)) || 'does not parse'; }
  if (/\.json$/.test(file)) { try { JSON.parse(fs.readFileSync(abs, 'utf8')); return null; } catch (e) { return e.message; } }
  if (/\.py$/.test(file)) { const r = spawnSync('python3', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1]).read(), sys.argv[1])', abs], { encoding: 'utf8' }); return r.status === 0 || r.error ? null : (r.stderr || '').trim().split('\n').pop(); }
  if (/\.(sh|bash)$/.test(file)) { const r = spawnSync('bash', ['-n', abs], { encoding: 'utf8' }); return r.status === 0 || r.error ? null : (r.stderr || '').trim().split('\n')[0]; }
  return null;
}
export function strictAudit(files) {
  const out = { unmerged: [], conflicts: [], syntax: [], silent: [], scanned: 0 };
  out.unmerged = git(['ls-files', '-u']).out.split('\n').filter(Boolean).map((l) => l.split('\t').pop());
  for (const f of files) {
    if (matchAny(f, CFG.auditIgnore)) continue;
    let buf;
    try { buf = fs.readFileSync(p(f)); } catch { continue; } // deleted in the working tree: nothing to scan
    if (buf.length > 2e6 || buf.includes(0)) continue;
    out.scanned++;
    const text = buf.toString('utf8');
    if (conflictMarkers(text)) out.conflicts.push(f);
    const se = syntaxError(f);
    if (se) out.syntax.push(`${f}: ${se}`);
    out.silent.push(...silentErrors(f, text));
  }
  return out;
}
function auditChecks(files, add) {
  const a = strictAudit(files);
  add('no merge conflicts', !a.unmerged.length && !a.conflicts.length, a.unmerged.length || a.conflicts.length ? `unmerged: ${a.unmerged.slice(0, 3).join(', ') || 'none'} · markers: ${a.conflicts.slice(0, 3).join(', ') || 'none'}` : `${a.scanned} files, no conflict markers`);
  add('no syntax errors', !a.syntax.length, a.syntax.length ? `${a.syntax.length}: ${a.syntax.slice(0, 2).join(' | ')}` : 'every JS, JSON, Python and shell file parses');
  add('no silent errors', !a.silent.length, a.silent.length ? `${a.silent.length}: ${a.silent.slice(0, 2).join(' | ')}` : 'no empty catch or bare except: pass');
  return a;
}
function cmdAudit() {
  const all = has('--all');
  const base = git(['merge-base', 'HEAD', `origin/${CFG.defaultBranch}`]).out;
  const files = all || !base ? git(['ls-files']).out.split('\n').filter(Boolean) : changedSince(base).concat(git(['diff', '--name-only']).out.split('\n')).filter(Boolean);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  const a = auditChecks([...new Set(files)], add);
  if (has('--list')) for (const l of [...a.syntax, ...a.silent, ...a.conflicts]) console.log(l);
  report(`STRICT AUDIT (${all ? 'all tracked files' : 'files changed on this branch'})`, checks);
}

function lastTag() { return git(['describe', '--tags', '--abbrev=0']).out || null; }

function releaseChecks(version, { gates = true } = {}) {
  const checks = [];
  const add = (name, ok, detail, warn = false) => checks.push({ name, ok, detail, warn });
  add('version format', SEMVER.test(version), `${version} ${SEMVER.test(version) ? 'is' : 'is not'} SemVer 2.0.0`);
  const br = branch();
  add('default branch', br === CFG.defaultBranch, `on ${br}`);
  const dirty = git(['status', '--porcelain']).out;
  add('clean tree', !dirty, dirty ? 'uncommitted changes' : 'clean');
  const head = git(['rev-parse', 'HEAD']).out;
  const remote = remoteHead(CFG.defaultBranch);
  add('in sync with origin', remote === head, `origin/${CFG.defaultBranch} ${remote ? remote.slice(0, 8) : 'unreadable'} vs local ${head.slice(0, 8)}`);
  const tag = lastTag();
  const prev = tag ? tag.replace(/^v/, '') : null;
  add('version increases', !prev || semverGt(version, prev), prev ? `${prev} → ${version}` : 'first tagged release');
  const fileVersion = readVersion();
  if (CFG.versionFile) add('version file agrees', fileVersion === version, `${CFG.versionFile} says ${fileVersion}`);
  const cl = fs.existsSync(p(CFG.changelog)) ? fs.readFileSync(p(CFG.changelog), 'utf8') : '';
  // Keep a Changelog form `## [1.2.0] - 2026-12-18`, and the `## 1.2.0 — 2026-12-18T03:50:00Z` form older changelogs use.
  const sec = cl.match(new RegExp(`^## \\[?v?${version.replace(/\./g, '\\.')}\\]?\\s+[-—–]\\s+(\\d{4}-\\d{2}-\\d{2})[^\\n]*$([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm'));
  add('changelog section', !!(sec && sec[2].trim()), sec ? `## [${version}] - ${sec[1]} with ${sec[2].trim().split('\n').filter((l) => l.trim()).length} lines` : `${CFG.changelog} has no "## [${version}] - YYYY-MM-DD" section (Keep a Changelog 1.1.0)`);
  const since = tag || CFG.protocolStart;
  const unlogged = commitsMissingTrailers(since);
  add('every commit handed off', !unlogged.length, unlogged.length ? `${unlogged.length} commit(s) since ${since || 'start'} without Agent/Device/Work-Item` : `all commits since ${since || 'start'} name agent + item`);
  const db = readLedger();
  const claims = (db.items || []).filter((i) => i.state === 'open' && live(i.claim));
  add('no work in flight', !claims.length, claims.length ? `still claimed: ${claims.map((i) => `${i.id} (${i.claim.agent})`).join(', ')}` : 'no live claims');
  const blocking = (db.items || []).filter((i) => i.state === 'open' && i.blocking);
  add('no blocking items', !blocking.length, blocking.length ? blocking.map((i) => i.id).join(', ') : 'none open');
  const lb = ledgerProblems(db);
  add('ledger well-formed', !lb.length, lb.length ? lb.slice(0, 3).join(' | ') : `${(db.items || []).length} items`);
  for (const f of CFG.requiredFiles) add(`file ${f}`, fs.existsSync(p(f)), fs.existsSync(p(f)) ? 'present' : 'missing');
  for (const f of CFG.recommendedFiles) add(`file ${f}`, fs.existsSync(p(f)), fs.existsSync(p(f)) ? 'present' : 'missing (owner choice: pick a licence)', true);
  auditChecks(git(['ls-files']).out.split('\n').filter(Boolean), add);
  finalPassCheck(version, add);
  const secrets = secretScan();
  add('no secrets tracked', !secrets.length, secrets.length ? secrets.slice(0, 4).join(' | ') : 'no key patterns in tracked files');
  // Promotion rule: a version replaces the current one only if it passes every gate the last release passed.
  const prevProv = prev ? path.join(CFG.releaseDir, prev, 'provenance.json') : null;
  const prevGates = prevProv && fs.existsSync(p(prevProv)) ? JSON.parse(fs.readFileSync(p(prevProv), 'utf8')).gates || [] : [];
  const results = [];
  if (gates) {
    for (const g of CFG.gates) {
      const t0 = Date.now();
      const r = spawnSync(g.run, { cwd: ROOT, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      const tail = ((r.stdout || '') + (r.stderr || '')).trim().split('\n').filter(Boolean).slice(-1)[0] || '';
      results.push({ name: g.name, run: g.run, ok: r.status === 0, exit: r.status, seconds: Math.round((Date.now() - t0) / 1000), tail: tail.slice(0, 200) });
      add(`gate ${g.name}`, r.status === 0, `${g.run} → exit ${r.status} · ${tail.slice(0, 90)}`);
    }
    const lost = prevGates.filter((g) => g.ok && !results.some((r) => r.name === g.name && r.ok));
    add('beats or equals last release', !lost.length, lost.length ? `passed at ${prev}, not now: ${lost.map((g) => g.name).join(', ')}` : prevGates.length ? `every gate ${prev} passed still passes` : 'no earlier provenance to compare');
  } else add('gates', false, 'skipped (--no-gates): a release cannot be finished without them', true);
  return { checks, results, head, prev };
}

function cmdReleaseCheck() {
  const version = argv[1];
  if (!version) die('usage: release-check <version>', 2);
  const { checks } = releaseChecks(version, { gates: !has('--no-gates') });
  report(`RELEASE CHECK ${version}`, checks);
}

function cmdReleaseFinish() {
  const version = argv[1];
  if (!version) die('usage: release-finish <version>', 2);
  const { checks, results, head, prev } = releaseChecks(version, { gates: true });
  const failed = checks.filter((c) => !c.ok && !c.warn);
  if (failed.length) { report(`RELEASE CHECK ${version}`, checks); return; }
  const dir = p(path.join(CFG.releaseDir, version));
  fs.mkdirSync(dir, { recursive: true });
  const artifacts = CFG.artifacts.filter((a) => fs.existsSync(p(a))).map((a) => ({ path: a, sha256: crypto.createHash('sha256').update(fs.readFileSync(p(a))).digest('hex') }));
  const prov = {
    version, previous: prev, commit: head, builtAt: iso(), node: process.version, git: git(['--version']).out, kit: KIT_VERSION,
    builder: 'local (SLSA Build L1: provenance exists; not a hosted builder)', gates: results, artifacts,
  };
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify(prov, null, 2) + '\n');
  // Roll the handoff entries since the last tag into one release file; the entries stay where they are.
  const entries = listEntries(10000).filter((e) => !prev || !e.at || Date.parse(e.at) > Date.parse(git(['log', '-1', '--format=%cI', `v${prev}`]).out || prev));
  const body = [`# ${version} — handoff roll-up`, '', `Commit ${head}. ${entries.length} handoff entries since ${prev || 'the start'}.`, '']
    .concat(entries.map((e) => `- ${e.at} · ${e.agent} · ${e.item}: ${e.did}`)).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'HANDOFF.md'), body);
  git(['add', path.join(CFG.releaseDir, version)]);
  console.log(`✓ ${CFG.releaseDir}/${version}/provenance.json and HANDOFF.md written and staged (${results.length} gates, ${artifacts.length} artifacts).`);
  console.log(`Next (one line, after a handoff note and commit): git commit -m "chore(release): ${version}" && git tag -a v${version} -m "${version}" && git push origin ${CFG.defaultBranch} v${version}`);
}

function cmdCheck() {
  const problems = ledgerProblems(readLedger()).map((b) => `ledger: ${b}`);
  for (const e of listEntries(10000)) { const b = entryProblems(e.at ? e : null); if (b.length) problems.push(`${e.file}: ${b.join('; ')}`); }
  for (const f of ['.githooks/pre-commit', '.githooks/commit-msg', '.githooks/pre-push']) if (!fs.existsSync(p(f))) problems.push(`${f} missing`);
  if (problems.length) { for (const b of problems) console.error(`✗ ${b}`); process.exit(1); }
  console.log(`✓ handoff: ledger, ${listEntries(10000).length} log entries and hooks well-formed`);
}

// ---- final pass: Claude's proof before a version is called done ----------------------------------------------------
// Freebuff is the agent that is around the most, so it pushes straight to main. Claude's part is the last word on a
// version: before release-check lets it out, `final-pass` proves three things in a scratch copy of HEAD:
//   1. every tool can break   – each listed tool passes when healthy and FAILS when its input or dependency is broken
//   2. every test can fail    – each test file goes red when a canary is planted in it (so it is really run), and the
//                               suite goes red on planted bugs and on most automatic mutations of the code it covers
//   3. every file does what it says – each code file states its purpose, is exercised by a test (or says why not),
//                               every path and npm script the docs name exists, and every listed claim's command passes
// The record goes to handoff/final-pass/<version>.json; release-check refuses a version without a passing one by Claude.
const FINAL_DEFAULT = {
  tools: [], // [{name, run, break: {write: {"path": "content"}, remove: ["path"], env: {K: "v"}, args: "--x"}, healthy: true}]
  tests: [], // [{name, run, files: [globs], perFile: "node --test {file}", targets: [globs], plant: [{file, find, replace}]}]
  claims: [], // [{file, says, verify}] — verify runs in the scratch copy and must exit 0
  untested: {}, // {"path": "why no test exercises it"}
  waive: [], // ["file:line:operator"] surviving mutants a reviewer judged equivalent (the code means the same either way)
  mutantsPerFile: 3,
  maxTargets: 20,
  maxTestFiles: 200,
  minKill: 0.8, // share of automatic mutants the suite must kill; every planted bug must be killed
  timeoutSec: 600,
  link: ['node_modules', '.venv', 'venv'], // untracked dependency folders shared into the scratch copy (never .env)
  scope: null, // globs that must state a purpose and be exercised (default: codeGlobs minus tests and auditIgnore)
  testGlobs: ['**/*.test.*', '**/*.spec.*', '**/test/**', '**/tests/**', '**/__tests__/**', '**/test_*.py', '**/*_test.py', '**/*.t.sol'],
  record: 'handoff/final-pass',
  exclude: ['.agents/**', '.githooks/**', 'handoff/**'], // the kit proves itself with its own suite (.agents/test)
  knownExternal: [], // functions the docs name that live outside this repo (a library's, a chain's), e.g. "balanceOf"
  generated: ['FINAL.md', 'provenance.json', 'HANDOFF.md', 'handoff/**'], // made at release or kept on `final`: a doc may name them
};
const FP = { ...FINAL_DEFAULT, ...(CFG.finalPass || {}) };
// A long run says what it is doing as it goes (on stderr, so the summary on stdout stays clean).
const progress = (msg) => { if (!has('--quiet')) process.stderr.write(`· ${iso()} ${msg}\n`); };
const isTestFile = (f) => matchAny(f, FP.testGlobs);
const excluded = (f) => matchAny(f, CFG.auditIgnore) || matchAny(f, FP.exclude);

function scratchCopy() {
  const dir = fs.mkdtempSync(path.join((process.env.TMPDIR || '/tmp'), 'final-pass-'));
  const r = git(['worktree', 'add', '-q', '--detach', dir, 'HEAD']);
  if (!r.ok) die(`could not make a scratch copy of HEAD: ${r.err}`);
  const links = [];
  for (const l of FP.link) {
    // dependency folders at the root and one or two levels down (ingest/app/node_modules), never secrets
    const found = spawnSync('find', ['.', '-maxdepth', '3', '-name', l, '-not', '-path', '*/node_modules/*/*', '-prune'], { cwd: ROOT, encoding: 'utf8' }).stdout || '';
    for (const rel of found.split('\n').map((s) => s.replace(/^\.\//, '')).filter(Boolean)) {
      if (git(['ls-files', '--error-unmatch', rel]).ok || fs.existsSync(path.join(dir, rel))) continue;
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.symlinkSync(path.join(ROOT, rel), path.join(dir, rel));
      links.push(rel);
    }
  }
  const reset = () => {
    git(['checkout', '-q', '--', '.'], { cwd: dir });
    git(['clean', '-fdq', ...links.flatMap((l) => ['-e', l])], { cwd: dir });
  };
  const drop = () => { git(['worktree', 'remove', '--force', dir]); fs.rmSync(dir, { recursive: true, force: true }); };
  return { dir, reset, drop, links };
}
function runIn(dir, cmd, env = {}) {
  const e = { ...process.env, ...env };
  delete e.HANDOFF_ROOT; delete e.GIT_DIR; delete e.GIT_INDEX_FILE;
  delete e.NODE_TEST_CONTEXT; // when this runs under node --test, a nested runner would report to the outer one and exit 0
  const t0 = Date.now();
  const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', env: e, timeout: FP.timeoutSec * 1000, maxBuffer: 64 * 1024 * 1024 });
  const lines = ((r.stdout || '') + (r.stderr || '')).trim().split('\n').filter(Boolean);
  const tail = (r.status !== 0 && lines.filter((l) => /error|fail|not ok|cannot|refused/i.test(l) && !/^# (fail|pass) 0$/.test(l.trim())).slice(-1)[0]) || lines.slice(-1)[0] || '';
  return { exit: r.status, timedOut: !!(r.error && r.error.code === 'ETIMEDOUT'), seconds: Math.round((Date.now() - t0) / 1000), tail: tail.slice(0, 160) };
}
const red = (r) => r.exit !== 0; // a timeout (exit null) counts as red too: the suite did not pass

// 1. tools can break. The kit's own `check` is always on the list, broken by a ledger that is not JSON.
function proveTools(s) {
  const tools = [{ name: 'handoff check', run: 'node .agents/handoff.mjs check', break: { write: { [CFG.ledger]: '{ not json' } } }, ...FP.tools];
  return tools.map((t, ti) => {
    progress(`tool ${ti + 1}/${tools.length}: ${t.name}`);
    const out = { name: t.name, run: t.run };
    s.reset();
    if (t.healthy !== false) { const h = runIn(s.dir, t.run); out.healthy = h; if (red(h)) { out.ok = false; out.why = `fails even when healthy: ${h.tail}`; return out; } }
    const b = t.break || {};
    if (!b.write && !b.remove && !b.env && !b.args) { out.ok = false; out.why = 'no way to break it is listed (break.write, break.remove, break.env or break.args)'; return out; }
    for (const [f, text] of Object.entries(b.write || {})) { fs.mkdirSync(path.dirname(path.join(s.dir, f)), { recursive: true }); fs.writeFileSync(path.join(s.dir, f), text); }
    for (const f of b.remove || []) fs.rmSync(path.join(s.dir, f), { recursive: true, force: true });
    const r = runIn(s.dir, b.args ? `${t.run} ${b.args}` : t.run, b.env || {});
    out.broken = r;
    out.ok = red(r);
    out.why = out.ok ? `broke as it should (exit ${r.exit})` : `cannot break: exit 0 with broken input (${r.tail})`;
    s.reset();
    return out;
  });
}

// A failing first line that each runner treats as a red test file.
export function canary(file, text) {
  const lines = text.split('\n');
  let at = lines[0] && lines[0].startsWith('#!') ? 1 : 0;
  if (/\.py$/.test(file)) {
    // After comments, the module docstring (one line or many) and `from __future__` imports, which must come first.
    const skipBlank = () => { while (at < lines.length && /^\s*(#.*)?$/.test(lines[at])) at++; };
    skipBlank();
    const open = lines[at] && lines[at].match(/^\s*[rRuUbB]{0,2}("""|''')/);
    if (open) {
      const rest = lines[at].slice(lines[at].indexOf(open[1]) + 3);
      if (!rest.includes(open[1])) { at++; while (at < lines.length && !lines[at].includes(open[1])) at++; }
      at++;
    }
    for (;;) { skipBlank(); if (lines[at] && /^\s*from __future__ import/.test(lines[at])) at++; else break; }
    lines.splice(at, 0, 'raise RuntimeError("final-pass canary: this test file must go red")');
  } else if (/\.(c|m)?[jt]sx?$/.test(file)) {
    lines.splice(at, 0, 'throw new Error("final-pass canary: this test file must go red");');
  } else if (/\.t\.sol$/.test(file)) {
    const i = lines.findIndex((l) => /function\s+(setUp|test\w*)\s*\([^)]*\)[^{]*\{/.test(l));
    if (i < 0) return null;
    lines.splice(i + 1, 0, '        revert("final-pass canary");');
  } else if (/\.(sh|bash)$/.test(file)) {
    lines.splice(at, 0, 'echo "final-pass canary" >&2; exit 1');
  } else return null;
  return lines.join('\n');
}

// Automatic mutants: one small change on one code line, the kind of slip a test should notice.
const OPS = [
  ['=== to !==', /===/g, '!=='], ['!== to ===', /!==/g, '==='],
  ['== to !=', /(?<![=!<>])==(?!=)/g, '!='], ['!= to ==', /!=(?!=)/g, '=='],
  ['>= to <', /(?<![=>])>=/g, '<'], ['<= to >', /(?<![<=])<=(?!>)/g, '>'],
  [' > to <=', / > /g, ' <= '], [' < to >=', / < /g, ' >= '],
  ['&& to ||', /&&/g, '||'], ['|| to &&', /\|\|(?!=)/g, '&&'],
  ['true to false', /\btrue\b/g, 'false'], ['false to true', /\bfalse\b/g, 'true'],
  ['True to False', /\bTrue\b/g, 'False'], ['False to True', /\bFalse\b/g, 'True'],
  [' and to or', / and /g, ' or '], [' or to and', / or /g, ' and '],
  ['+ 1 to - 1', /\+ 1\b/g, '- 1'], ['- 1 to + 1', /- 1\b/g, '+ 1'],
];
// Which characters of each line are code: not inside a comment, a string, a docstring or a template literal.
export function codeMask(file, text) {
  const py = /\.py$/.test(file);
  const out = [];
  let st = 'n'; let q = '';
  for (const line of text.split('\n')) {
    const mask = new Array(line.length).fill(false);
    if (st === 'line' || (st === 's' && q !== '`')) st = 'n'; // line comments and ordinary strings end with the line
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (st === 'n') {
        const three = line.slice(i, i + 3);
        if (py && (three === '"""' || three === "'''")) { st = 'tri'; q = three; i += 2; continue; }
        if (py ? c === '#' : line.startsWith('//', i)) { st = 'line'; break; }
        if (!py && line.startsWith('/*', i)) { st = 'block'; i++; continue; }
        if (c === '"' || c === "'" || (!py && c === '`')) { st = 's'; q = c; continue; }
        mask[i] = true;
      } else if (st === 'block') { if (line.startsWith('*/', i)) { st = 'n'; i++; } }
      else if (st === 'tri') { if (line.startsWith(q, i)) { st = 'n'; i += 2; } }
      else if (c === '\\') i++;
      else if (c === q) st = 'n';
    }
    out.push(mask);
  }
  return out;
}
export function mutantsFor(file, text) {
  const py = /\.py$/.test(file);
  const out = [];
  const masks = codeMask(file, text);
  text.split('\n').forEach((line, n) => {
    if (!masks[n].some(Boolean) || /^\s*(import|from|require|export \* from|#include|pragma)\b/.test(line)) return;
    for (const [op, re, to] of OPS) {
      if (py && /===|!==|&&|\|\||true|false/.test(op)) continue;
      if (!py && /True|False| and | or /.test(op)) continue;
      for (const m of line.matchAll(re)) {
        if (!masks[n][m.index]) continue; // inside a comment, a string or a docstring: not code
        const mutated = line.slice(0, m.index) + to + line.slice(m.index + m[0].length);
        out.push({ file, line: n + 1, op, from: line.trim().slice(0, 100), to: mutated.trim().slice(0, 100), apply: (t) => { const ls = t.split('\n'); ls[n] = mutated; return ls.join('\n'); } });
        break; // one mutant per operator per line
      }
    }
  });
  return out;
}
const seeded = (key) => { let h = crypto.createHash('sha256').update(key).digest(); let i = 0; return () => { if (i >= 28) { h = crypto.createHash('sha256').update(h).digest(); i = 0; } const v = h.readUInt32BE(i) / 0x100000000; i += 4; return v; }; };
function pick(list, n, key) { const rnd = seeded(key); const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); }

function scopeFiles(tracked) {
  return tracked.filter((f) => (FP.scope ? matchAny(f, FP.scope) : matchAny(f, CFG.codeGlobs)) && !excluded(f) && !isTestFile(f));
}

// 2. tests can fail.
function proveTests(s, tracked, key) {
  const suites = FP.tests.length ? FP.tests : CFG.test ? [{ name: 'test', run: CFG.test }] : [];
  if (!suites.length) return [{ name: 'tests', ok: false, why: 'no test command: set "test" or finalPass.tests in .agents/config.json' }];
  return suites.map((t) => {
    const out = { name: t.name, run: t.run, canaries: [], mutants: [], planted: [] };
    progress(`${t.name}: baseline run`);
    s.reset();
    const base = runIn(s.dir, t.run);
    out.baseline = base;
    if (red(base)) { out.ok = false; out.why = `suite is red before anything is planted: ${base.tail}`; return out; }
    // a. every test file is really run: a canary in it turns the run red
    const files = tracked.filter((f) => (t.files ? matchAny(f, t.files) : isTestFile(f)) && !excluded(f));
    files.slice(0, FP.maxTestFiles).forEach((f, fi, arr) => {
      progress(`${t.name}: canary ${fi + 1}/${arr.length} ${f}`);
      const text = fs.readFileSync(path.join(s.dir, f), 'utf8');
      const c = canary(f, text);
      if (c == null) { out.canaries.push({ file: f, ok: null, why: 'no canary for this kind of file' }); return; }
      fs.writeFileSync(path.join(s.dir, f), c);
      const r = runIn(s.dir, t.perFile ? t.perFile.replace('{file}', f) : t.run);
      out.canaries.push({ file: f, ok: red(r), why: red(r) ? 'went red' : 'stayed green: this file is never run or its failures are swallowed' });
      s.reset();
    });
    const skipped = files.length - Math.min(files.length, FP.maxTestFiles);
    // b. planted bugs must all be caught
    for (const pl of t.plant || []) {
      progress(`${t.name}: planted bug in ${pl.file}`);
      const abs = path.join(s.dir, pl.file);
      const text = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
      if (text == null || !text.includes(pl.find)) { out.planted.push({ ...pl, ok: false, why: 'the text to replace is not in the file any more' }); continue; }
      fs.writeFileSync(abs, text.replace(pl.find, pl.replace));
      const r = runIn(s.dir, t.run);
      out.planted.push({ file: pl.file, find: pl.find, ok: red(r), why: red(r) ? 'caught' : 'not caught: the suite passes with this bug in it' });
      s.reset();
    }
    // c. automatic mutants on the code the suite covers
    const targets = (t.targets ? tracked.filter((f) => matchAny(f, t.targets) && !isTestFile(f)) : scopeFiles(tracked)).filter((f) => /\.((c|m)?[jt]sx?|py|sol)$/.test(f));
    // The sample depends only on the file's content, so two runs on unchanged code plant the same mutants.
    const chosen = pick(targets, FP.maxTargets, `final-pass:${t.name}`);
    chosen.forEach((f, fi) => {
      const text = fs.readFileSync(path.join(s.dir, f), 'utf8');
      const sample = pick(mutantsFor(f, text), FP.mutantsPerFile, `${f}:${crypto.createHash('sha256').update(text).digest('hex')}`);
      progress(`${t.name}: mutants in ${f} (${fi + 1}/${chosen.length})`);
      for (const m of sample) {
        const id = `${m.file}:${m.line}:${m.op}`;
        if (FP.waive.includes(id)) { out.mutants.push({ id, ok: true, waived: true }); continue; }
        fs.writeFileSync(path.join(s.dir, f), m.apply(text));
        const r = runIn(s.dir, t.run);
        out.mutants.push({ id, from: m.from, to: m.to, ok: red(r) });
        s.reset();
      }
    });
    const auto = out.mutants.filter((m) => !m.waived);
    const killed = auto.filter((m) => m.ok).length;
    out.killRate = auto.length ? killed / auto.length : null;
    const deadCanaries = out.canaries.filter((c) => c.ok === false);
    const missedPlants = out.planted.filter((x) => !x.ok);
    const why = [];
    if (!files.length) why.push('no test files found');
    if (deadCanaries.length) why.push(`${deadCanaries.length} test file(s) cannot fail: ${deadCanaries.slice(0, 3).map((c) => c.file).join(', ')}`);
    if (skipped) why.push(`${skipped} test file(s) over the ${FP.maxTestFiles}-file limit were not checked`);
    if (missedPlants.length) why.push(`${missedPlants.length} planted bug(s) not caught`);
    if (auto.length && out.killRate < FP.minKill) why.push(`caught ${killed} of ${auto.length} mutants (${Math.round(out.killRate * 100)}%, needs ${Math.round(FP.minKill * 100)}%)`);
    if (!auto.length && !(t.plant || []).length) why.push('no mutants or planted bugs: list targets or plant');
    out.ok = !why.length;
    out.why = why.length ? why.join('; ') : `${files.length} test files go red with a canary; ${killed}/${auto.length} mutants and ${out.planted.length} planted bugs caught`;
    return out;
  });
}

// 3. files do what they say.
const PURPOSE_WORDS = 4;
export function purposeLine(file, text) {
  const head = text.split('\n').slice(0, 25);
  for (const l of head) {
    const m = l.match(/^\s*(?:\/\/+|#+(?!!)|\*|\/\*+|--|<!--|"""|''')\s*(.*?)\s*(?:\*\/|-->|"""|''')?\s*$/);
    if (!m) continue;
    const words = m[1].replace(/^(SPDX-License-Identifier|eslint|@ts-|prettier|noqa|type:|pylint|-\*-|coding[:=]).*$/i, '').split(/\s+/).filter((w) => /[A-Za-z]{2,}/.test(w));
    if (words.length >= PURPOSE_WORDS) return m[1];
  }
  const doc = text.match(/^\s*(?:"""|''')([\s\S]*?)(?:"""|''')/); // a Python module docstring
  if (doc && doc[1].split(/\s+/).filter((w) => /[A-Za-z]{2,}/.test(w)).length >= PURPOSE_WORDS) return doc[1].trim().split('\n')[0];
  return null;
}
const DOC_PATH = /`([A-Za-z0-9_.][A-Za-z0-9_./-]*\/[A-Za-z0-9_.-]+|[A-Za-z0-9_-]+\.(?:md|json|js|mjs|cjs|ts|py|sh|sol|sql|yml|yaml|toml))`/g;
export function docReferences(file, text) {
  const out = [];
  let inFence = false;
  text.split('\n').forEach((l, n) => {
    if (/^\s*```/.test(l)) { inFence = !inFence; return; }
    if (inFence) return; // example code: commands and output, not claims about this repo's files
    for (const m of l.matchAll(DOC_PATH)) {
      const ref = m[1].replace(/[.,:;]+$/, '');
      if (/[<>*{}$]|^https?:|^\.{0,2}\/?$|@|^[a-z]+:\/\//.test(ref) || /^(node_modules|origin|refs|claude|freebuff)\//.test(ref)) continue;
      if (/^[\w.-]+\/[\w-]+$/.test(ref) && !fs.existsSync(p(ref.split('/')[0]))) continue; // owner/repo or a branch name, not a path here
      out.push({ line: n + 1, ref });
    }
    for (const m of l.matchAll(/`npm run ([A-Za-z0-9:_-]+)/g)) out.push({ line: n + 1, script: m[1] });
  });
  return out;
}
function nearestPackage(dir) { for (let d = dir; ; d = path.dirname(d)) { const f = path.join(d, 'package.json'); if (fs.existsSync(f)) return f; if (d === ROOT || d === path.dirname(d)) return null; } }

function proveFiles(s, tracked) {
  progress('files: purpose lines, tests that name them, doc references, claims');
  const scope = scopeFiles(tracked);
  const tests = tracked.filter((f) => isTestFile(f) && !excluded(f));
  const testText = tests.map((f) => { try { return fs.readFileSync(p(f), 'utf8'); } catch { return ''; } }).join('\n'); // unreadable test file: it names nothing
  const noPurpose = [];
  const unexercised = [];
  const review = [];
  for (const f of scope) {
    let text = '';
    try { text = fs.readFileSync(p(f), 'utf8'); } catch { continue; } // tracked but deleted locally: audit reports it
    const purpose = purposeLine(f, text);
    if (!purpose) noPurpose.push(f);
    const stem = path.basename(f).replace(/\.[^.]+$/, '');
    const esc = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const named = new RegExp(`['"\`/\\\\.]${esc}(?:\\.[a-z]+)?['"\`)\\s]|\\bimport ${esc}\\b`).test(testText) || testText.includes(f);
    if (!named && !FP.untested[f]) unexercised.push(f);
    review.push({ file: f, says: purpose, exercised: named ? 'named by a test' : FP.untested[f] ? `untested: ${FP.untested[f]}` : 'no test names it' });
  }
  const badRefs = [];
  for (const d of tracked.filter((f) => f.endsWith('.md') && matchAny(f, CFG.docGlobs) && !matchAny(f, CFG.auditIgnore) && !f.startsWith('handoff/'))) {
    let text = '';
    try { text = fs.readFileSync(p(d), 'utf8'); } catch { continue; } // deleted locally: nothing to read
    for (const r of docReferences(d, text)) {
      if (r.script) {
        const pkg = nearestPackage(path.dirname(p(d)));
        let scripts = {};
        try { scripts = pkg ? JSON.parse(fs.readFileSync(pkg, 'utf8')).scripts || {} : {}; } catch { scripts = {}; } // a broken package.json fails the syntax audit already
        if (!scripts[r.script]) badRefs.push(`${d}:${r.line}: npm run ${r.script} (no such script${pkg ? ` in ${path.relative(ROOT, pkg)}` : ''})`);
      } else {
        const ref = r.ref.replace(/^\.\//, '');
        const here = path.join(path.dirname(d), ref);
        const exists = [ref, here].some((c) => fs.existsSync(p(c))) || tracked.some((t) => t === ref || t.endsWith(`/${ref}`) || t.startsWith(`${ref}/`))
          || matchAny(ref, FP.generated) || matchAny(path.basename(ref), FP.generated) // made at release, or kept on `final`
          || ['final', CFG.defaultBranch].some((b) => git(['cat-file', '-e', `origin/${b}:${ref}`]).ok); // on the other long-lived branch
        if (!exists) badRefs.push(`${d}:${r.line}: ${r.ref} does not exist`);
      }
    }
  }
  const claims = FP.claims.map((c) => { s.reset(); const r = runIn(s.dir, c.verify); return { file: c.file, says: c.says, verify: c.verify, ok: !red(r), tail: r.tail }; });
  s.reset();
  const why = [];
  if (noPurpose.length) why.push(`${noPurpose.length} file(s) do not say what they do: ${noPurpose.slice(0, 3).join(', ')}`);
  if (unexercised.length) why.push(`${unexercised.length} file(s) no test names: ${unexercised.slice(0, 3).join(', ')}`);
  if (badRefs.length) why.push(`${badRefs.length} doc reference(s) point at nothing: ${badRefs.slice(0, 2).join(' | ')}`);
  const failedClaims = claims.filter((c) => !c.ok);
  if (failedClaims.length) why.push(`${failedClaims.length} claim(s) fail: ${failedClaims.slice(0, 2).map((c) => `${c.file} "${c.says}"`).join(' | ')}`);
  return { ok: !why.length, why: why.length ? why.join('; ') : `${scope.length} files state a purpose and are named by a test; docs and ${claims.length} claims check out`, noPurpose, unexercised, badRefs, claims, review };
}

// 4. functions do what they say: each public function exists where the docs say, states what it does in a comment or
// docstring right above or inside it, and a test calls it by name.
export function functionsIn(file, text) {
  const lines = text.split('\n');
  const out = [];
  const exportedNames = new Set();
  for (const m of text.matchAll(/module\.exports\s*=\s*\{([^}]*)\}/g)) for (const n of m[1].split(',')) { const k = n.split(':')[0].trim(); if (/^[A-Za-z_$][\w$]*$/.test(k)) exportedNames.add(k); }
  for (const m of text.matchAll(/(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/g)) exportedNames.add(m[1]);
  // A file with no exports at all is a script (a browser page's script, a CLI): its top-level functions are its API.
  const isScript = !/^\s*export\b|module\.exports|exports\.[\w$]+\s*=/m.test(text);
  const docAbove = (i) => {
    let j = i - 1;
    while (j >= 0 && /^\s*@/.test(lines[j])) j--; // decorators
    return j >= 0 && /^\s*(\/\/|\*|\/\*\*|\*\/|#|\/\/\/)/.test(lines[j]) && !/^\s*(\/\/|#)\s*(eslint|noqa|type:|@ts-|prettier|pylint|istanbul|c8)/.test(lines[j]);
  };
  lines.forEach((l, i) => {
    let m;
    if (/\.py$/.test(file)) {
      if ((m = l.match(/^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/))) {
        const name = m[2];
        if (name.startsWith('_')) return; // private by convention (and dunder methods)
        let k = i + 1; while (k < lines.length && !/:\s*(#.*)?$/.test(lines[k - 1]) && k < i + 15) k++; // past a long signature
        while (k < lines.length && !lines[k].trim()) k++;
        const documented = /^\s*[rRuUbB]{0,2}("""|''')/.test(lines[k] || '') || docAbove(i);
        out.push({ name, line: i + 1, method: m[1].length > 0, documented });
      }
    } else if (/\.sol$/.test(file)) {
      const sig = lines.slice(i, i + 8).join(' ');
      const body = sig.search(/[{;]/);
      // a function that ends in `;` has no body: an interface's or an abstract declaration of someone else's code
      if ((m = l.match(/^\s*function\s+([A-Za-z_]\w*)\s*\(/)) && body > -1 && sig[body] === '{' && /\b(public|external)\b/.test(sig.slice(0, body))) {
        out.push({ name: m[1], line: i + 1, method: false, documented: docAbove(i) });
      }
    } else if (/\.(c|m)?[jt]sx?$/.test(file)) {
      if ((m = l.match(/^(export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/))
        || (m = l.match(/^(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/))) {
        const name = m[2];
        const exported = !!m[1] || exportedNames.has(name) || isScript;
        if (!exported) return; // module-private helpers are covered through the public ones that call them
        out.push({ name, line: i + 1, method: false, documented: docAbove(i) });
      }
    }
  });
  return out;
}
function proveFunctions(tracked) {
  progress('functions: exist, say what they do, a test calls them');
  const scope = scopeFiles(tracked).filter((f) => /\.((c|m)?[jt]sx?|py|sol)$/.test(f));
  const tests = tracked.filter((f) => isTestFile(f) && !excluded(f));
  const testText = tests.map((f) => { try { return fs.readFileSync(p(f), 'utf8'); } catch { return ''; } }).join('\n'); // unreadable test file: it calls nothing
  const defined = new Set();
  const undocumented = [];
  const uncalled = [];
  let count = 0;
  for (const f of scope) {
    let text = '';
    try { text = fs.readFileSync(p(f), 'utf8'); } catch { continue; } // tracked but deleted locally: audit reports it
    for (const fn of functionsIn(f, text)) {
      defined.add(fn.name);
      if (fn.method && fn.name !== 'main') continue; // methods are checked through their class's callers; only top-level for doc/test
      count++;
      if (!fn.documented) undocumented.push(`${f}:${fn.line}: ${fn.name}()`);
      if (!new RegExp(`\\b${fn.name.replace(/\$/g, '\\$')}\\b`).test(testText) && !FP.untested[f] && !FP.untested[`${f}#${fn.name}`]) uncalled.push(`${f}:${fn.line}: ${fn.name}()`);
    }
  }
  // Every `name()` the docs mention must be defined somewhere in this repository's code.
  // Anything this repo declares counts: JS/Python functions and methods, Solidity functions (interfaces too), errors,
  // events and modifiers, and SQL functions.
  const allCode = tracked.filter((f) => /\.((c|m)?[jt]sx?|py|sol|sql|html)$/.test(f) && !matchAny(f, CFG.auditIgnore));
  const anyDefined = new Set(defined);
  for (const f of allCode) {
    let t = '';
    try { t = fs.readFileSync(p(f), 'utf8'); } catch { continue; } // deleted locally: nothing to read
    for (const m of t.matchAll(/(?:function\s*\*?\s*(?:[\w$]+\.)?|def\s+|(?:const|let|var)\s+|^\s+(?:async\s+)?|\b(?:error|event|modifier)\s+)([A-Za-z_$][\w$]*)\s*(?:=|\()/gim)) anyDefined.add(m[1]);
  }
  const missing = [];
  for (const d of tracked.filter((f) => f.endsWith('.md') && matchAny(f, CFG.docGlobs) && !matchAny(f, CFG.auditIgnore) && !f.startsWith('handoff/'))) {
    let text = '';
    try { text = fs.readFileSync(p(d), 'utf8'); } catch { continue; } // deleted locally: nothing to read
    let inFence = false;
    text.split('\n').forEach((l, n) => {
      if (/^\s*```/.test(l)) { inFence = !inFence; return; }
      if (inFence) return;
      for (const m of l.matchAll(/`(?:[\w$]+\.)*([A-Za-z_$][\w$]*)\(\)`/g)) {
        if (!anyDefined.has(m[1]) && !FP.knownExternal.includes(m[1])) missing.push(`${d}:${n + 1}: ${m[0]} is not defined in this repository`);
      }
    });
  }
  const why = [];
  if (undocumented.length) why.push(`${undocumented.length} of ${count} public function(s) do not say what they do: ${undocumented.slice(0, 2).join(', ')}`);
  if (uncalled.length) why.push(`${uncalled.length} of ${count} public function(s) no test calls: ${uncalled.slice(0, 2).join(', ')}`);
  if (missing.length) why.push(`${missing.length} function(s) the docs name do not exist: ${missing.slice(0, 2).join(' | ')}`);
  return { ok: !why.length, why: why.length ? why.join('; ') : `${count} public functions say what they do and a test calls each; every function the docs name exists`, count, undocumented, uncalled, missing };
}

function cmdFinalPass() {
  const version = argv[1];
  if (!version || version.startsWith('--')) die('usage: final-pass <version> --agent claude [--only tools|tests|files|functions] [--dry]', 2);
  const agent = agentArg();
  const device = deviceName();
  const dry = has('--dry');
  if (agent !== 'claude' && !dry) die('the final pass is Claude\'s part (Freebuff and Chenzo can run it with --dry to see where it stands)', 2);
  const only = flag('--only');
  const head = git(['rev-parse', 'HEAD']).out;
  const tracked = git(['ls-files']).out.split('\n').filter(Boolean);
  const s = scratchCopy();
  let proofs;
  try {
    proofs = {
      tools: !only || only === 'tools' ? proveTools(s) : null,
      tests: !only || only === 'tests' ? proveTests(s, tracked, `${version}:${head}`) : null,
      files: !only || only === 'files' ? proveFiles(s, tracked) : null,
      functions: !only || only === 'functions' ? proveFunctions(tracked) : null,
    };
  } finally { s.drop(); }
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  for (const t of proofs.tools || []) add(`tool ${t.name}`, t.ok, t.why);
  for (const t of proofs.tests || []) add(`tests ${t.name}`, t.ok, t.why);
  if (proofs.files) add('files do what they say', proofs.files.ok, proofs.files.why);
  if (proofs.functions) add('functions exist and say', proofs.functions.ok, proofs.functions.why);
  const ok = !only && checks.every((c) => c.ok);
  if (!dry) {
    const rec = { version, commit: head, agent, device, at: iso(), kit: KIT_VERSION, ok, linked: s.links, proofs };
    fs.mkdirSync(p(FP.record), { recursive: true });
    const f = path.join(FP.record, `${version}.json`);
    fs.writeFileSync(p(f), JSON.stringify(rec, null, 2) + '\n');
    console.log(`record: ${f} (${ok ? 'passing' : 'not passing'}; commit it with a handoff note)`);
  }
  if (has('--list')) {
    for (const t of proofs.tests || []) for (const m of t.mutants.filter((x) => !x.ok)) console.log(`survived ${m.id}: ${m.from}  →  ${m.to}`);
    if (proofs.functions) for (const l of [...proofs.functions.undocumented.map((x) => `function says nothing: ${x}`), ...proofs.functions.uncalled.map((x) => `no test calls: ${x}`), ...proofs.functions.missing]) console.log(l);
    if (proofs.files) for (const l of [...proofs.files.noPurpose.map((f) => `no purpose line: ${f}`), ...proofs.files.unexercised.map((f) => `no test names: ${f}`), ...proofs.files.badRefs]) console.log(l);
  }
  report(`FINAL PASS ${version}${only ? ` (${only} only)` : ''}`, checks);
}

// release-check: the version needs Claude's passing final pass, made on this code (only handoff/ may change after it).
function finalPassCheck(version, add) {
  const f = path.join(FP.record, `${version}.json`);
  if (!fs.existsSync(p(f))) { add('final pass by Claude', false, `no ${f}: Claude runs node .agents/handoff.mjs final-pass ${version} --agent claude`); return; }
  let rec;
  try { rec = JSON.parse(fs.readFileSync(p(f), 'utf8')); } catch (e) { add('final pass by Claude', false, `${f} is not JSON: ${e.message}`); return; }
  const problems = [];
  if (rec.agent !== 'claude') problems.push(`made by ${rec.agent}, not claude`);
  if (!rec.ok) problems.push('it did not pass');
  if (rec.version !== version) problems.push(`it is for ${rec.version}`);
  if (!rec.commit || !git(['merge-base', '--is-ancestor', rec.commit, 'HEAD']).ok) problems.push(`its commit ${String(rec.commit).slice(0, 8)} is not in this history`);
  else {
    const changed = git(['diff', '--name-only', `${rec.commit}..HEAD`]).out.split('\n').filter(Boolean).filter((x) => !x.startsWith('handoff/'));
    if (changed.length) problems.push(`code changed after it: ${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ` and ${changed.length - 3} more` : ''} — run it again`);
  }
  add('final pass by Claude', !problems.length, problems.length ? problems.join('; ') : `${rec.at} on ${rec.device}, commit ${rec.commit.slice(0, 8)}`);
}

function runHook(name, r) {
  if (r.ok) return process.exit(0);
  console.error(`✗ ${name} refused (shared handoff rules, AGENTS.md):`);
  for (const b of r.problems || [r.why]) console.error(`  · ${b}`);
  process.exit(1);
}
const readStdin = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const cmd = argv[0] || 'status';
  switch (cmd) {
    case 'start': cmdStart(); break;
    case 'status': cmdStatus(); break;
    case 'claim': cmdClaim(); break;
    case 'release': cmdRelease(); break;
    case 'add': cmdAdd(); break;
    case 'note': cmdNote(); break;
    case 'wrapup': cmdWrapup(); break;
    case 'release-check': cmdReleaseCheck(); break;
    case 'release-finish': cmdReleaseFinish(); break;
    case 'final-pass': cmdFinalPass(); break;
    case 'check': cmdCheck(); break;
    case 'audit': cmdAudit(); break;
    case 'pre-commit': runHook('commit', preCommit()); break;
    case 'commit-msg': runHook('commit message', commitMsg(argv[1])); break;
    case 'pre-push': runHook('push', prePush(readStdin())); break;
    case 'guard-bash': { const r = guardBash(readStdin()); if (!r.ok) { console.error(r.why); process.exit(2); } process.exit(0); break; }
    default: die(`unknown command "${cmd}"`, 2);
  }
}
