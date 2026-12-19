# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- A corrupt `data/stats.json` is reported as "unreadable snapshot" and `cli stats` and `check:stats` exit 1 on it; only a missing file reads as "no snapshot yet" (R-CORE-1).
- The provenance tests refuse a chain read with `code_present: false` and `code_bytes > 0`, which catches the planted provenance bug (R-TEST-1, part).
- `src/niche.js`, `src/config.js` and `.env.example` no longer claim the loop enforces `CAP_POSITION_USD`; nothing calls `evaluateNiche` (R-CORE-2, comment only).
- Kit 1.0.4: the pre-push hook checks only the commits a push brings, so merging main into a branch no longer blocks the push.

### Added

- Handoff kit 1.1.0: Claude's final pass (tools can break, tests can fail, files do what they say) gates every
- Handoff kit 1.1.1: the Python canary lands after a module docstring (it was inside it, so those test files looked unable to fail), mutants are planted only in code (never in comments, strings or docstrings), the mutant sample stays the same while the code is unchanged, long runs print progress, and docs may name `FINAL.md` and release-time files.
- Handoff kit 1.2.0: the final pass also checks every public function: it says what it does (comment, docstring or NatSpec), a test calls it, and every function the docs name exists (`final-pass <version> --only functions`).
- Handoff kit 1.2.1: the function check treats a script with no exports (a browser page, a CLI) as all public, and counts Solidity errors, events and modifiers, interface functions and SQL functions as defined when the docs name them.
  release; Freebuff pushes straight to main and the push must parse.
- Shared Claude + Freebuff handoff protocol (kit 1.0.0): `AGENTS.md`, `CONTRIBUTING.md`, `RELEASING.md`,
  `SECURITY.md`, the ledger `OPEN-WORK.json`, `handoff/` (log, device profiles, baseline), the tool
  `.agents/handoff.mjs` with its tests, and the git hooks in `.githooks/`.
- Strict release gate: `node .agents/handoff.mjs release-check <version>` runs `npm test`, `npm run check:stats`
  and the kit tests, plus the strict audit and the secret scan.
