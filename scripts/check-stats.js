// The regression gate. Compares the committed truth in data/stats.json with what
// the loop holds now, and prints one PASS or FAIL line per rule with the two
// numbers it compared. Exit code 1 when any rule fails.
import { config, ensureDirs } from '../src/config.js';
import { openDb, closeDb } from '../src/db.js';
import { makeContext } from '../src/cycle.js';
import { collectState } from '../src/report.js';
import { buildSnapshot, compareSnapshots, formatRules, allOk, loadSnapshot, statsPath } from '../src/statsnap.js';

ensureDirs(config);
const base = loadSnapshot({ config, db: null });
if (!base) {
  console.error(`FAIL snapshot: no ${statsPath({ config })}. Run one cycle, then commit that file.`);
  process.exit(1);
}

const db = openDb(config.dbPath);
try {
  const ctx = makeContext({ config, db });
  const last = db.prepare('SELECT * FROM cycles ORDER BY id DESC LIMIT 1').get();
  ctx.head = last?.head_block ?? null;
  ctx.baseFeeGwei = last?.base_fee_gwei ?? null;
  const cur = buildSnapshot(ctx, collectState(ctx));
  const cycles = db.prepare('SELECT COUNT(*) AS n FROM cycles').get().n;
  const samples = db.prepare('SELECT COUNT(*) AS n FROM plan_samples').get().n;
  if (cycles === 0 && samples === 0) {
    // No cycle has measured anything in this database yet, so there is nothing
    // to compare: a fresh clone is not a regression. Registering the reference
    // documents on its own (node src/cli.js facts) must not fail the gate.
    console.log(`PASS no local readings yet: 0 plan samples now vs ${(base.plans ?? []).length} plans and ${base.facts.total} facts in data/stats.json, run one cycle first`);
    process.exitCode = 0;
    process.exit(0);
  }
  const rows = compareSnapshots(base, cur, { label: 'data/stats.json' });
  console.log(`check:stats against ${statsPath({ config })} taken ${base.taken_at} at block ${base.block ?? 'n/a'}`);
  console.log(formatRules(rows));
  const failed = rows.filter((r) => !r.ok).length;
  console.log(failed === 0
    ? `\nPASS ${rows.length} rules, ${failed} failed`
    : `\nFAIL ${failed} of ${rows.length} rules failed`);
  process.exitCode = allOk(rows) ? 0 : 1;
} finally {
  closeDb(db);
}
