# VOCABULARY — shared terms, sources and plain meanings (honeycomb-research)

Every term has a `Source:` line and a `Meaning:` line. `test/policy.test.js` fails when a term
loses either, and `scripts/conformance-check.js` (rule R52) runs that test.
A starred word (`*word*`) used in this repo's policies must have a `###` entry here.

### measurement rule
- Source: README.md "The measurement rule"; src/measure.js; AGENTS.md rule R09 (measured-edge).
- Meaning: every number this loop prints must carry four things: how many samples, the block window, where the samples came from, and the spread around the number. A number without all four is refused and not printed.

### n
- Source: src/measure.js REQUIRED; README.md "The measurement rule".
- Meaning: the count of samples that back a number.

### window
- Source: src/measure.js REQUIRED; README.md "The measurement rule".
- Meaning: the block numbers or time span the samples cover.

### source
- Source: src/measure.js REQUIRED; README.md "The measurement rule".
- Meaning: the exact place the samples were read from, such as a chain call or a reference document.

### bound
- Source: src/measure.js REQUIRED; README.md "The measurement rule".
- Meaning: the spread around the number, such as p10 to p90 or minimum to maximum.

### refused
- Source: src/measure.js measured(); AGENTS.md (accuracy: a failed read is FAILED, never zero).
- Meaning: the loop could not make a claim that meets the rule, so it says so and prints no number instead of inventing one.

### fact registry
- Source: README.md "The pipeline" step 1; src/facts.js; AGENTS.md rule R07.
- Meaning: the table of facts read from reference documents; a capability not in the registry may not be used in a plan.

### provenance
- Source: src/provenance.js; scripts/check-stats.js; data/chain-reads.json.
- Meaning: proof that a contract address written in a reference document was read on its own chain, with the read recorded.

### plan
- Source: src/plans.js; README.md "The pipeline".
- Meaning: one flash-loan route composed only from registered facts, with the exact contract settings those facts imply.

### sample
- Source: src/simulate.js; src/db.js addSample(); README.md.
- Meaning: one simulation of a plan at one block, written to the SQLite samples table; a number needs at least 30 samples before a plan survives.

### gross spread
- Source: README.md "The DEX defect, fixed"; src/hypotheses.js.
- Meaning: the price gap before fees; it is labelled gross and is never shown as an edge (profit).

### net
- Source: README.md "The DEX defect, fixed"; src/simulate.js.
- Meaning: the money left after pool fees, flash-loan fee and gas cost; only a positive net can survive.

### rival
- Source: RIVALS.md; src/rivals.js.
- Meaning: another liquidator whose on-chain liquidation is recorded, so its habits can be priced as a rule.

### hypothesis
- Source: src/backlog.js; src/hypotheses.js; RIVALS.md.
- Meaning: one falsifiable claim tested against measured samples; a losing claim is closed with the number that killed it.

### closed thread
- Source: README.md "The DEX defect, fixed"; src/hypotheses.js.
- Meaning: a hypothesis stopped because its measured net was negative; it is not retried without new evidence.

### read-only
- Source: README.md "It is research only"; AGENTS.md rule R06/R29; src/rpc.js FORBIDDEN_PREFIXES.
- Meaning: this code reads chain data and never signs, sends, deploys or holds wallet keys.

### key hygiene
- Source: src/drpc.js; test/rpc-key-hygiene.test.js; AGENTS.md rule R26.
- Meaning: a keyed RPC URL is never printed or stored; its host and network are shown and the key is dropped.

### provenance gate
- Source: scripts/check-stats.js; test/provenance.test.js.
- Meaning: the check that fails when a reference document states an address that has no recorded chain read on its own chain.

### check:all
- Source: package.json scripts; AGENTS rule R54.
- Meaning: the one command that runs the test suite, the stats/provenance gate and the conformance check, and exits non-zero if any fails.

### complete
- Source: README.md ("Status, verified"); AGENTS.md §1; this file.
- Meaning: a project, component or item is complete only when its full check was run on the current code, exited 0, and every test passed, strict lint clean, strict TypeScript clean and strict Python clean (each where the project uses that language or tool). A check that was not run, was skipped, or did not exit 0 is not complete. A code change after the check makes the claim out of date until the check is run again. In this repository the full check is `npm run check:all`; this repository has no lint gate, no TypeScript code and no Python gate, so those clauses are marked not used here and the test and exit-0 clauses carry the claim.
