# AGENTS.md — honeycomb-research

<!-- handoff-protocol:start (kit 1.2.1) — keep this block first in AGENTS.md; every agent reads it before anything else -->
## 0. Shared handoff — every agent, every session (Claude sessions, Freebuff, Chenzo)

This repository is worked by more than one agent. These rules stop two agents doing the same task twice. The git
hooks enforce them; `--no-verify` is forbidden and is caught again at push and at release.

**Start of session (once per clone):**
`node .agents/handoff.mjs start --agent <claude|freebuff|chenzo> --device <name>`
installs the hooks and prints the board: which items are claimed, which are free, the last handoff entries, and any
commit made without the hooks. Device is a plain name for the machine (`vdizzle`, `H8S8`, `EJCZ`, `oracle-vm`,
`claude-cloud`, `freebuff-cloud`); on a Chronos device use its pairing code from `chronos device`. Never an IP or a place.

**Before work:** take one item and only one.
`node .agents/handoff.mjs claim <item> --agent <you>` — refused if another agent holds it. Commit and push the claim at
once so the others see it. No item for the work? `node .agents/handoff.mjs add "<title>" --next "<next>" --agent <you>`.
If you also work from another queue (Freebuff's `queue_rows`, a Claude channel task), the claim here is the one that
counts for this repository.

**Every commit:** one handoff entry, written before `git commit`:
`node .agents/handoff.mjs note --agent <you> --item <id|none> --did "<what changed>" --next "<exact next action>" [--docs "<docs updated>"] [--verify "<command → result>"] [--done "<proof>"]`
The hook refuses a commit with no entry, an entry for an item someone else holds, or code under item `none` that is
not a chore. It adds `Agent:`, `Device:`, `Work-Item:` and `Handoff:` trailers to the commit message.

**End of session:** `node .agents/handoff.mjs wrapup --agent <you>` must print `ALL CHECKS PASS`: committed, pushed
(read from the remote), an entry for every claim, docs and CHANGELOG updated for code and feat/fix commits, the strict
audit clean on changed files (no syntax error, conflict marker or silent catch), tests green. If it fails, the
session is not finished: fix it, or write the gap as the `next` of your entry and say so.

**Who pushes where:** Freebuff is the agent that is around the most, so it pushes its work straight to `main` (the
push check refuses files that do not parse or hold conflict markers). Claude sessions work on `claude/<item>` branches
and open pull requests. Both write the same handoff note on every commit.

**Version releases:** follow `RELEASING.md`. Claude makes the final pass first:
`node .agents/handoff.mjs final-pass <version> --agent claude` proves every tool can break, every test can fail and
every file does what it says. `release-check <version>` refuses a version without that passing record, and a version
replaces the current one only if it passes every gate the last release passed. Freebuff can see where a version stands
with `final-pass <version> --agent freebuff --dry`.

**The `final` branch** is shared work: its gaps are ledger items named `final-…`, claimed like any other item.

The full process is in `CONTRIBUTING.md`; the format is in `handoff/README.md`; the target is the `final` branch
(`FINAL.md` there).
<!-- handoff-protocol:end -->

## 1. This repository

honeycomb-research is the permanent research loop for Honeycomb (`package.json` description): it ingests free Base
data, tests one falsifiable hypothesis per cycle against measured numbers, keeps SQLite state
(`data/research.sqlite`) and writes a phone-readable report. It is research only: no transactions, no deployments,
no wallet keys, no spend (README). It runs on `vdizzle` under systemd (`deploy/honeycomb-research.service`).

- Runtime: Node 22.13 or later (`package.json` `engines`). No npm dependencies.
- Entry point: `node src/cli.js <init|cycle|run|ingest|report|serve|facts|plans|rivals|stats|backlog|help>`.
- Tests: `npm test` (runs `scripts/test-run.js`: the offline suite in `test/*.test.js` with a mocked RPC, and
  records the passing count in `data/test-count.json`).
- Gate: `npm run check` (`npm test`, then `npm run check:stats`, the regression gate in `scripts/check-stats.js`).
- Configuration: optional `.env` (see `.env.example`; every value there is already the default). The hub key
  `HUB_SUPABASE_KEY` stays on the owner's machine and is never committed (README, "The project loop hub").
- The full description, pipeline and measurement rule are in `README.md`; rival findings are in `RIVALS.md`.
- **Complete** (strict meaning, `docs/VOCABULARY.md`): a project, component or item is complete only when its full check was run on the current code and exited 0, with every test passed and strict lint, strict TypeScript and strict Python clean where the project uses them. A check that was not run, was skipped, or did not exit 0 means not complete. This repo's full check is `npm run check:all`; `scripts/conformance-check.js` (R32, R52) and `test/policy.test.js` enforce the definition.
