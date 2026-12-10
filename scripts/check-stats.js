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