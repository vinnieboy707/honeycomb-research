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
