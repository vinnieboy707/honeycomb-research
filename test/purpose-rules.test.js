// PURPOSE: Fail when a source file lacks a purpose line or an active file is unreferenced, and when the repository breaks an AGENTS.md rule.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

for (const script of ['file_purposes.py', 'agents_rules.py']) {
  test(`${script} --check passes`, () => {
    const result = spawnSync('python3', [join(ROOT, 'scripts', script), '--check', '--root', ROOT], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(result.status, 0, `${script} failed:\n${result.stdout}\n${result.stderr}`);
  });
}
