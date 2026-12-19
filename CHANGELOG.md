# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- Kit 1.0.4: the pre-push hook checks only the commits a push brings, so merging main into a branch no longer blocks the push.

### Added

- Handoff kit 1.1.0: Claude's final pass (tools can break, tests can fail, files do what they say) gates every
  release; Freebuff pushes straight to main and the push must parse.
- Shared Claude + Freebuff handoff protocol (kit 1.0.0): `AGENTS.md`, `CONTRIBUTING.md`, `RELEASING.md`,
  `SECURITY.md`, the ledger `OPEN-WORK.json`, `handoff/` (log, device profiles, baseline), the tool
  `.agents/handoff.mjs` with its tests, and the git hooks in `.githooks/`.
- Strict release gate: `node .agents/handoff.mjs release-check <version>` runs `npm test`, `npm run check:stats`
  and the kit tests, plus the strict audit and the secret scan.
