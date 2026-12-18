# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Shared Claude + Freebuff handoff protocol (kit 1.0.0): `AGENTS.md`, `CONTRIBUTING.md`, `RELEASING.md`,
  `SECURITY.md`, the ledger `OPEN-WORK.json`, `handoff/` (log, device profiles, baseline), the tool
  `.agents/handoff.mjs` with its tests, and the git hooks in `.githooks/`.
- Strict release gate: `node .agents/handoff.mjs release-check <version>` runs `npm test`, `npm run check:stats`
  and the kit tests, plus the strict audit and the secret scan.
