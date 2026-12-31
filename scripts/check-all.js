#!/usr/bin/env node
// PURPOSE: Operator script that runs check all for honeycomb-research.
// One command that runs every check in honeycomb-research and exits non-zero on any failure.
// Usage: npm run check:all   (or: node scripts/check-all.js)
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const steps = [
  ['test suite + test count', [path.join(root, 'scripts', 'test-run.js')]],
  ['stats and provenance gate', [path.join(root, 'scripts', 'check-stats.js')]],
  ['conformance (AGENT_RULES R01-R55)', [path.join(root, 'scripts', 'conformance-check.js')]],
];
let overall = 0;
for (const [label, args] of steps) {
  console.log(`== ${label} ==`);
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', timeout: 600000 });
  const code = r.status === null ? 1 : r.status;
  console.log(`-- ${label} exit ${code}`);
  if (code !== 0) overall = 1;
}
console.log(overall ? 'check_all: FAILED' : 'check_all: ALL CHECKS PASS');
process.exit(overall);
