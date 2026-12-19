# FINAL.md — honeycomb-research

**Draft for Chenzo to edit.** Written by a Claude helper cell on 2026-12-18 only from this repository's own files;
every claim names the file it comes from. Where the files say nothing, this draft says "Chenzo to decide" instead of
guessing. Changing this branch is Chenzo's decision (`RELEASING.md`, "The `final` branch").

## Goal

A permanent research loop for Honeycomb: it runs on `vdizzle` under systemd, wakes every 15 minutes, reads free
public data, and turns documentation into plans that it simulates before it believes anything
(`README.md`, opening paragraph; `deploy/honeycomb-research.service`; `package.json` "description").

## Objective

In Chenzo's words, as `README.md` quotes them: plans pre-strategised from the ingested documentation of the API
endpoints, the flash loan providers and the venues, orchestrated into contracts configured only from documented facts,
simulated and ranked, and only then considered for funding.

## Vision

- Every cycle runs one pipeline: fact registry → compose plans → simulate before believing → rank and stop →
  output for Chenzo (`README.md`, "The pipeline, in order, every cycle").
- A capability that is not in the fact registry may not appear in any plan or contract config (`README.md`, step 1).
- Every printed number carries n, window, source and bound, or the page prints the refusal (`README.md`,
  "The measurement rule"; `src/measure.js`).
- The rival miner turns every rival liquidation on chain into a priced, testable habit (`README.md`, "The rival
  miner"; `RIVALS.md`).
- Research only: no transactions, no deployments, no wallet keys, no spend; the only key is `HUB_SUPABASE_KEY`, used
  only to post events to the project loop hub (`README.md`, opening and "The project loop hub").

## Definition of finished (from the docs)

1. Only a plan with positive net over 30+ samples gets a plan file and a funding ask; a losing plan is closed with
   the number that killed it (`README.md`, pipeline step 4; `MIN_SAMPLES` in `README.md`, "Caps and floors").
2. The phone page leads with the ranked plans, the top plan in one sentence and one funding ask with an exact dollar
   amount, then what is blocked and which document would unblock it (`README.md`, pipeline step 5).
3. `npm run check` passes: the offline suite and the stats regression gate (`README.md`, "Tests and the gate";
   `package.json` "check").
4. It installs on `vdizzle` with one line and runs as a systemd service that survives a reboot (`README.md`,
   "Install on vdizzle"; `deploy/honeycomb-research.service`).
5. Whether the limits in `README.md` "What this does not do" must be closed before it counts as finished:
   **Chenzo to decide** (listed under the gap below).
6. `release-check <version>` prints `ALL CHECKS PASS` with every gate below (`RELEASING.md`).

## Strictest build

The gates in `.agents/config.json` on this branch. The first three are the gates `main` runs today; the rest are new
here and are the target. Results from this branch on 2026-12-18 (Node v22.24.0, claude-cloud):

| Gate | Command | Result today |
|---|---|---|
| tests | `npm test` | exit 0 · 74 pass, 0 fail |
| stats-regression | `npm run check:stats` | exit 0 · 2 PASS lines (no local readings yet) |
| handoff-kit-tests | `node --test .agents/test/handoff.test.mjs` | exit 0 · 16 pass, 0 fail |
| lint | `npx -y eslint@10.1.0 --max-warnings 0 .` (config `eslint.config.js`) | exit 1 · 8 errors: 5 `no-promise-executor-return`, 3 `no-unused-vars` |
| type-check | `npx -y -p typescript@6.0.2 tsc --noEmit -p jsconfig.json` (`checkJs` + `strict`) | exit 2 · 1 error: TS2688, no `@types/node` installed |
| coverage | `node --test --experimental-test-coverage --test-coverage-lines=90 --test-coverage-branches=80 --test-coverage-functions=90 test/*.test.js` | exit 1 · lines 89.18 %, branches 71.81 %, functions 91.84 % |
| dependency-audit | `npm audit --audit-level=high` | exit 1 · ENOLOCK, no lockfile |

Also in `release-check`, on every tracked file: `node --check` on every JS file, JSON parse, no conflict marker, no
silent catch, no secret pattern. Today the strict audit finds 1 silent catch, in the kit's own test fixture
(`.agents/test/handoff.test.mjs:291`), and none in product code.

The coverage thresholds (90 / 80 / 90) are a draft: **Chenzo to decide** the numbers.

## Gap to final

1. **Lockfile.** `npm i --package-lock-only`, commit `package-lock.json`; unblocks `dependency-audit` (open item
   `add-a-lockfile-so-npm-audit-can-gate-releases`). Chenzo's decision: the repository has no npm dependencies today.
2. **Type definitions.** Add `@types/node` (major 22, matching `engines`) as a devDependency; unblocks `type-check`
   past TS2688. A diagnostic run with a local `@types/node` 26.1.2 (not committed) then shows 925 errors in 42 repo
   files, mostly implicit `any` (478 × TS7006, 61 × TS7031), 90 × TS2339, 83 × TS2322, 69 possible-null reads
   (TS18047/TS18046). Fix: JSDoc types on function parameters, file by file, starting with `src/rivals.js` (162 errors).
3. **Lint.** 8 errors: unused `fileURLToPath` (`src/cli.js:6`), unused `dWeth` (`src/prices.js:119`), unused `ctx`
   (`test/plans.test.js:32`), and promise executors that return a value (`src/rivals.js:112`, `src/rpc.js:25`,
   `src/run.js:9`, `test/hub.test.js:188`, `test/hub.test.js:191`; wrap the `setTimeout` call in braces).
4. **Coverage.** Lines +0.82 points and branches +8.19 points to reach the draft thresholds.
5. **Kit audit false positive.** Kit 1.0.1 must build the fixture at `.agents/test/handoff.test.mjs:291` from pieces
   (open item `kit-1-0-0-audit-flags-its-own-test-fixture-as-a-`).
6. **LICENSE.** Missing; `release-check` flags it until Chenzo picks one (`RELEASING.md`, row 7).
7. **Stated limits** (`README.md`, "What this does not do"): no order-book depth beyond Uniswap V3 in-range
   liquidity and no MEV or latency test; L2 gas costs not in plans; Morpho and Aave liquidation plans blocked until a
   document states their oracle, borrow limit and liquidation bonus; the rival miner cannot list untouched borrowers;
   capital cost not charged, so monthly figures are lower bounds.
8. **Hosted checks.** GitHub Actions is billing-locked, so every gate runs locally (`RELEASING.md`); provenance is
   SLSA Build L1 until a hosted builder exists.
9. **Release artefacts** (`RELEASING.md`, "What professionally finished means here"): first tag (none exists yet),
   SBOM for shipped archives, a reproducible second build.
10. **Every task to 100%** is in `READINESS.md` (generated 2026-12-19T04:29:00Z by Claude on commit cd68a25; score 54/100,
   41 tasks with owner and verify line, 36 of them free "Ready" items in `OPEN-WORK.json`).

## Building final together (Claude and Freebuff)

The work is shared the same way as any other work (`CONTRIBUTING.md`, section 7):

1. Each gap above is a ledger item in `OPEN-WORK.json` whose id starts with `final-`. It is claimed on `main` like
   any item (`node .agents/handoff.mjs claim <id> --agent <you>`), so two agents never take the same gap.
2. Fixes land on `main`: Freebuff pushes its fixes straight to `main` (the push must parse and hold no conflict
   marker); Claude opens pull requests from `claude/<item>` branches.
3. Whoever closes a gap merges `main` into `final`, updates that gap's row here with the command and its result,
   and writes a handoff note for that commit (`node .agents/handoff.mjs note ...`).
4. Freebuff checks where `final` stands with `node .agents/handoff.mjs final-pass final --agent freebuff --dry` and
   pastes what still fails into the gap list.
5. Claude records the pass (`final-pass final --agent claude`, no `--dry`) when the gap list is empty.
6. The goal text above stays a draft until Chenzo approves it. Agents add evidence and close gaps; they do not
   change the goal.

## Final pass on final today

`node .agents/handoff.mjs final-pass final --agent claude --dry --list`, 2026-12-19 on claude-cloud (Node v22.24.0),
about 5 minutes, with this branch's stricter numbers (`minKill` 0.9, `mutantsPerFile` 5, `maxTargets` 40,
`timeoutSec` 120):

```
FINAL PASS final · honeycomb-research · 2026-12-19T01:26:18Z
  ✓ tool handoff check     broke as it should (exit 1)
  ✓ tool stats regression gate (snapshot) broke as it should (exit 1)
  ✓ tool stats regression gate (address provenance) broke as it should (exit 1)
  ✓ tool test runner (scripts/test-run.js) broke as it should (exit 1)
  ✓ tool cli backlog       broke as it should (exit 1)
  ✓ tool cli rivals --last broke as it should (exit 1)
  ✗ tool cli stats         cannot break: exit 0 with broken input ((Use `node --trace-warnings ...` to show where the warning was created))
  ✗ tests offline suite    1 planted bug(s) not caught; caught 71 of 136 mutants (52%, needs 90%)
  ✗ files do what they say 2 file(s) do not say what they do: src/db.js, src/stats.js; 7 file(s) no test names: eslint.config.js, scripts/check-stats.js, scripts/test-run.js; 3 doc reference(s) point at nothing: FINAL.md:68: package-lock.json does not exist | RELEASING.md:28: provenance.json does not exist
```

- Tools: 6 of 7 break as they should. `node src/cli.js stats` prints "no snapshot yet" and exits 0 when
  `data/stats.json` is not JSON (ledger item `final-pass-cli-stats-exits-0-on-a-corrupt-stats-`).
- Tests: all 17 test files go red with a canary. 71 of 136 mutants caught (52%, needs 90%); survivors by file:
  src/venues.js 5, src/run.js 5, src/hypotheses.js 5, src/cli.js 5, src/ingest.js 4, src/cycle.js 4,
  scripts/check-stats.js 4, src/rivals.js 3, src/prices.js 3, src/hub.js 3, src/config.js 3, 2 each in
  src/statsnap.js, src/stats.js, src/simulate.js, src/rpc.js, src/report.js, src/docs/extract.js, src/alert.js, 1 each
  in src/plans.js, src/measure.js, src/keccak.js, src/facts.js, src/docs/claims.js, src/db.js, src/backlog.js. The
  planted bug in src/provenance.js (`code_present` check) is not caught (ledger item
  `final-pass-offline-suite-catches-19-of-55-mutant`).
- Files: src/db.js and src/stats.js state no purpose; no test names scripts/check-stats.js, scripts/test-run.js,
  src/backlog.js, src/ingest.js, src/run.js, src/stats.js (ledger item
  `final-pass-2-code-files-state-no-purpose-and-6-a`). After that run, `eslint.config.js` was listed in
  `finalPass.untested` (it configures the lint gate and is exercised by that gate), and
  `final-pass final --agent claude --dry --only files` agrees. Three doc references point at nothing: gap 1 above
  names the lockfile still to be made, and `RELEASING.md` names the per-release provenance and handoff roll-up files
  (kit text, ledger item `final-pass-kit-docs-name-files-that-do-not-exist`).
