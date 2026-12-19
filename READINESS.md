# Readiness to 100% — honeycomb-research

Generated 2026-12-19T04:29:00Z by Claude (claude-cloud) on commit cd68a25d2c8a257bd4806ae129af326a3dddfe12.
Every result below carries the time it was checked.

This repository is research only (README: no transactions, no deployments, no wallet keys, no spend), so the
"Mainnet/contracts" area is scored as **Core service** (the research loop itself). Nothing in this check ran a cycle,
read a chain, posted to the hub, read `.env` or installed anything. The offline suite uses a mocked RPC.

## Score now: 54 / 100

| Area | Score | Evidence (checked) |
|---|---|---|
| Security and keys | 15 / 20 | 04:25:06Z release-check: no key patterns tracked; `Rpc.assertAllowed` refuses `eth_send*`/`eth_sign`/`personal_*` and is tested (test/rpc.test.js:66-69); hub key kept in a closure, `toJSON` gives only the URL. Lost: the ntfy alert topic is a fixed public name in `src/config.js:155` and README, the report server listens on `0.0.0.0` with no auth (`src/cli.js:218`), no lockfile so no dependency audit. |
| Correctness and tests | 9 / 20 | 04:25:58Z `npm test`: 74 tests, 74 pass, 0 fail; 04:27:39Z kit tests 24/24. But the final pass of 2026-12-19T01:19:26Z caught 19 of 55 mutants (35 %, needs 80 %) and the final-branch pass of 01:26:18Z caught 71 of 136 (52 %, needs 90 %); the planted provenance bug survives (rechecked 04:25:19Z; caught since 2026-12-19T04:47:04Z on claude/ready-fixes-1, kill rate 66 %); 54 of 123 public functions have no test that calls them (04:24:53Z). |
| Core service (no chain writes) | 9 / 15 | Pipeline code matches the README for the stopping rule, the net formula and the measurement refusal (function check below). Lost: `cli stats` cannot break (rechecked 04:25:19Z; breaks since 2026-12-19T04:45:29Z on claude/ready-fixes-1), the niche stopping rule the docs describe is not used by the live pipeline and `CAP_POSITION_USD` is never enforced, and the regression gate has never compared real readings in this clone ("no local readings yet", 04:26:01Z). |
| Operations and reliability | 7 / 15 | `deploy/honeycomb-research.service` has `Restart=always`, `RestartSec=10`, `NoNewPrivileges`, `ProtectSystem=full`. Lost: no database backup, data/research.log is appended forever with no rotation, no runbook beyond install/stop in README, no alert when the loop stops cycling, unit not checked on vdizzle from here. |
| Release and CI | 4 / 10 | 04:25:06Z `release-check 0.0.0 --no-gates`: 5 rows fail (not on main, not in sync, version file, changelog section, no final-pass record) and LICENSE flagged; no tag exists; GitHub Actions billing-locked so every gate is local; main's gates are only tests, stats and kit tests (lint, type check, coverage and audit live only on the final branch and fail there). |
| Observability | 5 / 10 | Phone report page, `cycles` table with error column, optional hub heartbeat every cycle, ntfy alert on a surviving plan. Lost: plain-text log without cycle ids, no health endpoint (`serve` only serves files, `src/cli.js:202-216`), no stale-cycle detection. |
| Docs and compliance | 5 / 10 | README, AGENTS, CONTRIBUTING, RELEASING, CHANGELOG, SECURITY present (04:25:06Z). Lost: no LICENSE; 86 of 123 public functions say nothing about what they do (04:24:53Z); RELEASING.md line 68 names the token function balanceOf as code, which the function check flags; a CHANGELOG bullet is split across other bullets; FINAL.md goal still a draft for Chenzo. |

## Function check

Read by hand, 2026-12-19, against the code at cd68a25.

| Function — file:line | What it says | What it does | Verdict | Checked |
|---|---|---|---|---|
| `measured` — src/measure.js:20 | a number without n, window, source and bound is refused | lists the empty fields of the four and returns `ok:false` with a `refused:` line | matches; test/measure.test.js:12,19,25 | 04:27:10Z |
| `show` — src/measure.js:34 | the report prints the refusal instead of the number | returns the refusal unless `ok === true`; report.js:246,247,322 print through it | matches; test/measure.test.js:8,15 | 04:27:10Z |
| `evaluatePlans` — src/plans.js:160 | a plan needs 30 samples and a positive median net to survive and get a funding ask; a loser is closed with its number | `< minSamples` → simulating; `med > 0` → surviving with funding ask; else closed with median, p10..p90 and window | matches; test/plans.test.js:60,81. No test at median exactly 0, so `med > 0` → `med >= 0` is not proven caught | 04:27:20Z |
| `fundingAsk` — src/plans.js:212 | one funding ask, the best surviving plan | surviving plan with an ask, by dollars per month | matches; test/plans.test.js:77 | 04:27:20Z |
| `rankedPlans` — src/plans.js:151 | ranked by dollars per month (README step 4) | status order, then `usd_per_month`, then samples | matches (no comment on the function itself) | 04:27:20Z |
| `simulateOne` — src/simulate.js:112 | net = USDC out − borrowed − pool fees − flash fee − gas | pool fee on each leg's input inside `swap`, then subtracts notional, flash fee and gas | matches; test/simulate.test.js:42,54 | 04:27:25Z |
| `swap` — src/simulate.js:62 | Uniswap V3 exact-input formulas, fee on input, impact vs mid | implements both token0-in and token1-in formulas as commented | matches; test/simulate.test.js:25 | 04:27:25Z |
| `Rpc.assertAllowed` — src/rpc.js:61 | anything that can move funds or write state is refused before a request | forbidden prefixes, then an allowlist of 10 read methods; called before every call (rpc.js:92) | matches; test/rpc.test.js:66-69 | 04:27:30Z |
| `checkProvenance` — src/provenance.js:34 | every stated address has a chain read with code on its own chain | needs a read on the doc's chain id with `code_present === true`, `code_bytes > 0`, a block and a read time | matches; both halves tested (test/provenance.test.js test 4); the planted `=== undefined` bug fails it (2026-12-19T04:44:30Z) | 2026-12-19T04:44:30Z |
| `loadSnapshot` — src/statsnap.js:284 | null only when the file does not exist; throws "unreadable snapshot" when it exists but cannot be read or parsed | exactly that; `cli stats` and `check:stats` print FAIL and exit 1 on it | matches; test/stats.test.js (2 tests, red 04:44:09Z, green 04:44:16Z); `cli stats` breaks in final-pass (2026-12-19T04:45:29Z) | 2026-12-19T04:45:29Z |
| `evaluateNiche` — src/niche.js:8 | a library rule the live loop does not call; CAP_POSITION_USD is not enforced anywhere | nothing in `src/` imports it; plans.js has its own rule without the position-cap test | matches (comment fixed); test/niche.test.js test 6 keeps the comment true either way; whether to wire it in or delete it is Chenzo's call | 2026-12-19T04:47:30Z |
| `compareSnapshots` — src/statsnap.js:198 | the regression gate, one line per rule with both numbers | facts, documents, plans, dex net at same n, test count, measured fields | matches; test/stats.test.js:148-160; the planted "facts total" bug was caught at 01:19:26Z | 04:27:35Z |
| `hubFromEnv` — src/hub.js:42 | off unless URL and key set; key only on `apikey`, Bearer only for a legacy JWT; never logged | exactly that; `toJSON` returns `{ url }` only | matches; test/hub.test.js:77-79,195-245 | 04:27:40Z |
| `loadEnvFile` — src/config.js:11 | reads `.env` at the repo root, environment wins, missing file changes nothing | as stated; also ignores an unreadable file silently | matches (file contents not read) | 04:27:40Z |

Kit counts, `final-pass x --agent claude --dry --only <x> --list`:

- functions (2026-12-19T04:24:53Z, exit 1): 123 public functions; 86 say nothing, 54 have no test that calls them, 1 doc
  reference to a function that does not exist (RELEASING.md line 68, the token function balanceOf).
- files (04:24:53Z, exit 1): 2 files state no purpose (`src/db.js`, `src/stats.js`); 6 files named by no test
  (`scripts/check-stats.js`, `scripts/test-run.js`, `src/backlog.js`, `src/ingest.js`, `src/run.js`, `src/stats.js`);
  0 doc references to missing files.
- tools (04:24:56Z, exit 1): 6 of 7 break as they should; `cli stats` cannot break.
- tests: not rerun (slow). Last numbers: 19 of 55 mutants (35 %), 1 planted bug missed, at 2026-12-19T01:19:26Z on this
  branch (PR #4 body); 71 of 136 (52 %) at 01:26:18Z on the final branch (FINAL.md).
- `audit --all` (04:25:03Z): ALL CHECKS PASS, 95 files, no conflict marker, syntax error or silent catch.
- `release-check 0.0.0 --no-gates` (04:25:06Z): 5 rows fail, LICENSE flagged, gates skipped.

## Every task to 100%

41 tasks: 12 Chenzo, 20 Claude, 9 Freebuff (2 of them Freebuff or Claude). Five are existing ledger items, named by id.
The other 36 were added to `OPEN-WORK.json` at 2026-12-19T04:31:18Z as free items titled "Ready: …" ("Ready (Chenzo): …"
for his), each with its R- id and verify line in its next step.

### Security and keys (SEC)

- [ ] **R-SEC-1** Make the ntfy topic a secret: no default topic in `src/config.js:155`, README stops printing it, alerts stay off until `NTFY_TOPIC` is set · why: a public ntfy topic can be read and posted to by anyone, so alerts leak and can be faked · verify: `grep -rn "chenzo-keeper" src README.md .env.example` prints nothing and `npm test` passes with a test that alerts are off without `NTFY_TOPIC` · owner: Claude · checked 2026-12-19T04:28:00Z: default topic `chenzo-keeper-7f3a91bd` is in src/config.js:155 and README "Alerts".
- [ ] **R-SEC-2** Set a new random `NTFY_TOPIC` in vdizzle's `.env` and subscribe the phone to it · why: the old name is public in git history · verify: on vdizzle `grep -c '^NTFY_TOPIC=' .env` prints 1 and a test alert arrives · owner: Chenzo · checked 04:28:00Z: the topic name is in the public repo.
- [ ] **R-SEC-3** Report server listens on `127.0.0.1` by default; `REPORT_HOST=0.0.0.0` only when set; README says so · why: today anyone on the Wi-Fi reads the report and every file under `report/` with no auth · verify: a test starts `serve` and asserts the bound address is 127.0.0.1 · owner: Claude · checked 04:27:45Z: `server.listen(config.reportPort, '0.0.0.0')` at src/cli.js:218.
- [ ] **R-SEC-4** Lockfile so `npm audit` can gate releases · owner: Chenzo (decision), then Claude · existing item `add-a-lockfile-so-npm-audit-can-gate-releases` · checked 04:24:47Z: open.
- [ ] **R-SEC-5** Harden the systemd unit: `ProtectSystem=strict`, `ProtectHome=read-only` with `ReadWritePaths=` for data, report and findings, `PrivateDevices`, `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`, `CapabilityBoundingSet=` · why: a compromised dependency or parser bug could write anywhere the user can · verify: `systemd-analyze security honeycomb-research` exposure below 4.0 on vdizzle, and a cycle still finishes · owner: Claude (unit file) · checked 04:27:50Z: unit has only NoNewPrivileges, PrivateTmp, ProtectSystem=full.
- [ ] **R-SEC-6** Install the hardened unit on vdizzle and check one cycle · why: unit changes only count once deployed · verify: `systemctl cat honeycomb-research | grep ProtectHome` and `node src/cli.js report` shows a cycle after the restart · owner: Chenzo · checked 04:27:50Z: not deployed (task above not done).

### Correctness and tests (TEST)

- [ ] **R-TEST-1** Raise the mutant kill rate to the gate (80 % main, 90 % final) and catch the planted provenance bug (add a read with `code_present: false, code_bytes: 10`) · owner: Freebuff or Claude · existing item `final-pass-offline-suite-catches-19-of-55-mutant` · checked 2026-12-19T04:47:04Z: `final-pass x --agent claude --dry --only tests --list` → all 3 planted bugs caught (provenance test red with the plant 04:44:30Z); kill rate 38 of 58 (66 %), still under 80 %, so this line stays open.
- [ ] **R-TEST-2** Give the 54 public functions no test calls a test, starting with loadSnapshot, recordStats and historyRows in src/statsnap.js; toHex, fromHex, hexToBigInt and makeRpc in src/rpc.js; healthFactor, summariseRivals and buildHypotheses in src/rivals.js; every export of src/ingest.js; readPool and simulatePlans in src/simulate.js (mocked chain) · why: a function no test calls can break silently · verify: `node .agents/handoff.mjs final-pass x --agent claude --dry --only functions --list | grep -c "no test calls"` prints 0 · owner: Freebuff · checked 04:24:53Z: 54.
- [ ] **R-TEST-3** Move the stopping-rule planted bug from dead `src/niche.js` to the live rule `med > 0` in `src/plans.js:192`, and add a test with a median of exactly 0 · why: today the plant guards code the loop never runs · verify: `.agents/config.json` plant targets src/plans.js and `final-pass x --dry` reports it caught · owner: Claude · checked 04:28:00Z: nothing in src imports evaluateNiche.
- [ ] **R-TEST-4** Lint gate clean: fix the 8 ESLint errors listed in FINAL.md gap 3 and add the lint gate to main's `.agents/config.json` · why: unused code and promise-executor returns hide bugs · verify: `npx -y eslint@10.1.0 --max-warnings 0 .` exits 0 · owner: Freebuff · checked 04:29:00Z: FINAL.md (final branch, 2026-12-18) records exit 1, 8 errors; not rerun here (no install).
- [ ] **R-TEST-5** Type-check gate: `@types/node` 22 as devDependency, then JSDoc types file by file from `src/rivals.js` · why: 925 type errors include 69 possible null reads · verify: `npx -y -p typescript@6.0.2 tsc --noEmit -p jsconfig.json` exits 0 · owner: Claude (after Chenzo's lockfile decision, R-SEC-4) · checked 04:29:00Z: FINAL.md records exit 2 (TS2688), 925 errors with local types.
- [ ] **R-TEST-6** Coverage gate at the thresholds Chenzo picks, added to main's gates · why: branches are at 71.81 % · verify: `node --test --experimental-test-coverage --test-coverage-lines=90 --test-coverage-branches=80 --test-coverage-functions=90 test/*.test.js` exits 0 · owner: Freebuff · checked 04:29:00Z: FINAL.md records lines 89.18 %, branches 71.81 %, functions 91.84 %.
- [ ] **R-TEST-7** Pick the coverage thresholds (draft 90/80/90) · why: the gate needs owner-approved numbers · verify: the thresholds in FINAL.md lose "Chenzo to decide" · owner: Chenzo · checked 04:29:00Z: still "Chenzo to decide" in FINAL.md.

### Core service (CORE)

- [x] **R-CORE-1** `loadSnapshot` tells a missing file from a corrupt one; `cli stats` and `check:stats` exit 1 with "unreadable" on a corrupt file · owner: Claude · existing item `final-pass-cli-stats-exits-0-on-a-corrupt-stats-` · checked 2026-12-19T04:45:29Z: `final-pass x --agent claude --dry --only tools` → 7/7 tools break, `cli stats` exit 1 (test/stats.test.js: 2 tests red 04:44:09Z, green 04:44:16Z).
- [ ] **R-CORE-2** Make `src/niche.js` true: either `evaluatePlans` calls `evaluateNiche` (so `CAP_POSITION_USD` is enforced) or the comment says it is a library rule the loop does not use and the cap is removed from `.env.example` · why: the docs claim a size cap that nothing enforces · verify: `grep -rn evaluateNiche src` shows a caller in plans.js, or the comment and `.env.example` no longer claim it, and `npm test` passes · owner: Claude · checked 2026-12-19T04:47:30Z: `node --test test/niche.test.js` → 6/6 (test 6 red 04:44:44Z); the comment, config.js and .env.example now say the loop does not call it and the cap is not enforced. Safe part done; open until Chenzo decides: wire it in so the cap is enforced, or delete it?
- [ ] **R-CORE-3** Run the loop on vdizzle until every simulating plan has 30+ samples, then commit `data/stats.json` from that run · why: the regression gate has only ever compared n=1 plans, and here it compares nothing · verify: `npm run check:stats` prints no "no local readings yet" line and every plan in `data/stats.json` has `samples >= 30` · owner: Chenzo (vdizzle) · checked 04:26:01Z: "PASS no local readings yet"; data/stats.json snapshot 2026-12-10 shows plans with n=1.
- [ ] **R-CORE-4** Decide which README "What this does not do" limits must close before finished (MEV/latency, L2 gas, capital cost, untouched borrowers) · why: FINAL.md definition item 5 is open · verify: FINAL.md item 5 names the limits that must close, each with a ledger item · owner: Chenzo · checked 04:29:00Z: "Chenzo to decide" in FINAL.md.
- [ ] **R-CORE-5** Add reference documents stating the oracle, borrow limit and liquidation bonus for Morpho Blue and Aave V3 on Base, each with a `source:` line · why: both liquidation plans are blocked on these facts · verify: `node src/cli.js plans` shows no plan blocked on oracle, borrow_limit or liquidation_bonus · owner: Freebuff (needs network to source the docs) · checked 04:29:00Z: test/plans.test.js:55 asserts they are blocked on those facts.
- [ ] **R-CORE-6** Put L2 gas (Base L1 data fee) into the plan net · why: README says L2 gas is not in plans, so net is overstated · verify: a test in test/simulate.test.js shows net drops by the L1 data fee · owner: Claude · checked 04:29:00Z: `simulateOne` subtracts only L2 base-fee gas (src/simulate.js:132).

### Operations and reliability (OPS)

- [ ] **R-OPS-1** Nightly SQLite backup (`VACUUM INTO data/backups/research-<date>.sqlite`, keep 14) with a restore test · why: the only state is one SQLite file; a bad disk loses all samples · verify: a test runs the backup and opens the copy; on vdizzle `ls data/backups | wc -l` ≥ 1 · owner: Claude · checked 04:29:00Z: no backup code (`grep -rn backup src scripts deploy` finds none).
- [ ] **R-OPS-2** Log rotation for data/research.log (logrotate file in `deploy/` or switch to journald) · why: append-forever log fills the disk · verify: `deploy/` has the rotation config and README install line installs it · owner: Claude · checked 04:27:50Z: unit appends to data/research.log, no rotation.
- [ ] **R-OPS-3** Write a runbook at docs/RUNBOOK.md: restart, a cycle that fails, RPC refused or rate limited, disk full, restore from backup, hub down · why: only install and stop are written · verify: file exists and the final pass `--only files` finds every command it names · owner: Claude · checked 04:29:00Z: no runbook (README has Install and stop only).
- [ ] **R-OPS-4** Alert when no cycle has finished for 45 minutes (systemd `OnFailure=` plus a watchdog timer, or the hub's heartbeat age) · why: a loop that hangs without exiting is never restarted or reported · verify: a test with a fake clock shows the stale alert; unit has `OnFailure=` or a timer in `deploy/` · owner: Claude · checked 04:27:50Z: no OnFailure or watchdog in the unit.
- [ ] **R-OPS-5** Confirm on vdizzle that the service is enabled, survives a reboot and restarts · why: not checkable from here · verify: `systemctl is-enabled honeycomb-research` prints enabled and `systemctl show -p NRestarts,ActiveEnterTimestamp honeycomb-research` after a reboot · owner: Chenzo · checked 04:29:00Z: not run here (PR #4 body: the unit was not run).

### Release and CI (REL)

- [ ] **R-REL-1** Unlock GitHub Actions billing or register a self-hosted runner (Oracle VM) · why: every gate runs only on an agent's word · verify: a workflow run on the PR shows green checks · owner: Chenzo · checked 04:29:00Z: RELEASING.md says Actions is billing-locked.
- [ ] **R-REL-2** Merge PR #4 into main · why: kit 1.2.0 and the final-pass config are only on the branch · verify: `git ls-remote origin main` equals the merge commit and release-check rows 3 pass on main · owner: Chenzo · checked 04:25:06Z: origin/main 6cd4de7 vs branch cd68a25.
- [ ] **R-REL-3** Add a CI workflow (a new .github/workflows/check.yml) running `npm run check` and the kit tests on Node 22.13 · why: needed once R-REL-1 is done · verify: the workflow file parses and runs green · owner: Claude · checked 04:29:00Z: no `.github/` directory.
- [ ] **R-REL-4** Bring the strict gates (lint, type check, coverage, dependency audit) from the final branch into main's `.agents/config.json` once R-TEST-4..6 and R-SEC-4 pass · why: main's gates are only tests, stats and kit tests · verify: `release-check <v>` lists all seven gates · owner: Claude · checked 04:24:47Z: main config has 3 gates.
- [ ] **R-REL-5** First release: bump the version, move `[Unreleased]` under `## [1.1.0] - <date>`, Claude's final pass record, `release-check` ALL CHECKS PASS, `release-finish` · why: no tag exists, so nothing is a release · verify: `node .agents/handoff.mjs release-check 1.1.0` prints ALL CHECKS PASS · owner: Claude · checked 04:25:06Z: 5 rows fail on 0.0.0, no tag.
- [ ] **R-REL-6** Tag and push the first release once R-REL-5 passes · why: tags are Chenzo's (RELEASING.md step 8) · verify: `git ls-remote --tags origin` shows the tag · owner: Chenzo · checked 04:29:00Z: no tags.
- [ ] **R-REL-7** SBOM and a reproducible second build for shipped archives (FINAL.md gap 9) · why: release artefact standard · verify: `handoff/releases/<v>/` holds an SBOM and two builds with equal SHA-256 · owner: Claude · checked 04:29:00Z: none.
- [ ] **R-REL-8** Fix the split CHANGELOG bullet (kit 1.1.0 line continues after the 1.1.1 and 1.2.0 bullets) · why: Keep a Changelog readers see a broken entry · verify: `grep -n "^  release; Freebuff" CHANGELOG.md` prints nothing · owner: Claude · checked 04:28:44Z: CHANGELOG.md:15-18 split.

### Observability (OBS)

- [ ] **R-OBS-1** JSON log lines with cycle id, phase, duration and RPC calls · why: the plain log cannot be queried after an incident · verify: a test parses `defaultLog` output as JSON with a `cycle` field · owner: Claude · checked 04:28:00Z: `defaultLog` writes `<iso> LEVEL msg` (src/cycle.js:44).
- [ ] **R-OBS-2** `/healthz` from `serve`: last finished cycle, its age, last error, 503 when older than 45 min · why: nothing answers "is it running" without ssh · verify: a test requests `/healthz` and gets JSON with `age_s` · owner: Claude · checked 04:27:45Z: `serve` only serves files (src/cli.js:202-216).
- [ ] **R-OBS-3** Put RPC calls used, budget and refusal counts per cycle in the hub heartbeat payload and on the page · why: a free endpoint that starts refusing is invisible until plans stop sampling · verify: a hub test asserts the heartbeat payload has `rpc_calls` and `rpc_refused` · owner: Freebuff · checked 04:29:00Z: `cycles.rpc_calls` is stored (src/cycle.js:153); refusals are not counted.

### Docs and compliance (DOC)

- [ ] **R-DOC-1** Choose a licence and add LICENSE · why: release-check flags it; the repo is public with no terms · verify: `release-check` row "file LICENSE" shows ✓ · owner: Chenzo · checked 04:25:06Z: missing.
- [ ] **R-DOC-2** Purpose lines for `src/db.js` and `src/stats.js` and tests that name the 6 untested files · owner: Freebuff · existing item `final-pass-2-code-files-state-no-purpose-and-6-a` · checked 04:24:53Z: still 2 and 6.
- [ ] **R-DOC-3** A one-line comment on each of the 86 public functions that say nothing (start with db.js, statsnap.js, provenance.js, rpc.js) · why: the final pass needs every function to say what it does · verify: `final-pass x --agent claude --dry --only functions --list | grep -c "function says nothing"` prints 0 · owner: Freebuff · checked 04:24:53Z: 86.
- [ ] **R-DOC-4** Kit text: RELEASING.md line 68 writes the token function balanceOf, with call parentheses in code quotes, as an example and the kit's own function check flags it; write it without the call parentheses or list it in the kit's default `knownExternal`, recopy byte-identical · why: the function check fails on kit text in every repo · verify: `final-pass x --dry --only functions --list | grep -c balanceOf` prints 0 · owner: Claude (kit owner) · checked 04:24:53Z: flagged.
- [ ] **R-DOC-5** Close the kit-docs item if main agrees: on this branch the files check finds 0 missing doc references · owner: Claude · existing item `final-pass-kit-docs-name-files-that-do-not-exist` · checked 04:24:53Z: `--only files` lists no doc-reference failures on claude/kit-1.1.0.
- [ ] **R-DOC-6** Approve or edit the goal, objective and definition of finished in FINAL.md · why: agents may not change the goal; it is still a draft · verify: FINAL.md drops "Draft for Chenzo to edit" · owner: Chenzo · checked 04:29:00Z: draft.

## Already true

- 2026-12-19T04:25:03Z `audit --all`: ALL CHECKS PASS (95 files; no conflict marker, syntax error or silent catch).
- 04:25:06Z release-check: no key patterns in tracked files; every commit since the protocol start is handed off; no live claims or blocking items; README, AGENTS, CONTRIBUTING, RELEASING, CHANGELOG, SECURITY present.
- 04:25:58Z `npm test` in a scratch worktree: 74 tests, 74 pass, 0 fail (mocked RPC).
- 04:26:01Z `npm run check:stats`: PASS address provenance (15 address statements in 8 reference documents each have a chain read); the snapshot rule takes its "no local readings yet" path.
- 04:27:39Z kit tests `node --test .agents/test/handoff.test.mjs`: 24/24.
- 04:24:56Z tools: 6 of 7 break as they should (handoff check, both stats gates, test runner, cli backlog, cli rivals --last).
- 04:27:30Z the RPC client refuses every send, sign and account method before a request, with tests.
- 04:27:40Z the hub key is never in config, logs or the report (closure, `toJSON` gives only the URL), with tests.
- 04:27:50Z the systemd unit restarts on exit (`Restart=always`, `RestartSec=10`).
- 04:24:53Z the files check finds no doc reference to a missing file on this branch.

## Not verified here, and why

- Mutant numbers were not rerun (`--only tests` is slow); quoted from 01:19:26Z (PR #4) and 01:26:18Z (FINAL.md).
- Lint, type check and coverage were not rerun: they need `npx` installs. Numbers are FINAL.md's of 2026-12-18.
- Nothing that reads a chain, posts to the hub or runs on vdizzle (cycle, ingest, run, hub, rivals without `--last`,
  the systemd unit) was run.
