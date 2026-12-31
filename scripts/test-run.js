// PURPOSE: Operator script that runs test run for honeycomb-research.
// Runs the test suite and records how many tests passed, so the stats gate can
// catch a falling test count. Keeps the readable spec output on screen.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config, ensureDirs } from '../src/config.js';

ensureDirs(config);

const testDir = path.join(config.root, 'test');
const files = fs.readdirSync(testDir)
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join('test', f));

if (files.length === 0) {
  console.error('no test files found in test/');
  process.exit(1);
}

const tapPath = path.join(config.dataDir, 'test-report.tap');
const args = [
  '--test',
  '--test-reporter=spec', '--test-reporter-destination=stdout',
  '--test-reporter=tap', `--test-reporter-destination=${tapPath}`,
  ...files,
];

const child = spawn(process.execPath, args, { stdio: ['inherit', 'inherit', 'inherit'], cwd: config.root });

child.on('exit', (code, signal) => {
  let pass = null;
  let fail = null;
  try {
    const tap = fs.readFileSync(tapPath, 'utf8');
    const p = tap.match(/^# pass (\d+)$/m);
    const f = tap.match(/^# fail (\d+)$/m);
    pass = p ? Number(p[1]) : null;
    fail = f ? Number(f[1]) : null;
  } catch { /* strict: best-effort cleanup; failure is intentionally ignored (reviewed 2026-12-31) */ 
    /* no tap file: leave the count unset */
  }
  if (Number.isFinite(pass)) {
    fs.writeFileSync(path.join(config.dataDir, 'test-count.json'),
      `${JSON.stringify({ count: pass, fail: fail ?? 0, at: new Date().toISOString() }, null, 2)}\n`);
    console.log(`\ntest count recorded: ${pass} pass, ${fail ?? 0} fail`);
  } else {
    console.error('\ntest count not recorded: no TAP summary');
  }
  if (signal) process.kill(process.pid, signal);
  process.exit(code === null ? 1 : code);
});
