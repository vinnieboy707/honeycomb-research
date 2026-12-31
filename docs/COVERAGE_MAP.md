# COVERAGE_MAP — honeycomb-research

Read live 2026-12-31 (commit 795ba19 + this change). Scope: every exported function, service, workflow, database schema and entry point, its covering test or GAP, and AGENTS.md rules from `AGENT_RULES.md` (R01-R55).

Test runner: `npm test` (`node scripts/test-run.js`), gate: `npm run check:all` (`scripts/check-all.js`).

## Exported functions per module

| Module | Export | Covering test | Status |
| --- | --- | --- | --- |
| `src/alert.js` | `sendAlert` | GAP | no test mentions it |
| `src/backlog.js` | `BACKLOG_FILE` | GAP | no test mentions it |
| `src/backlog.js` | `BASELINE_FILE` | GAP | no test mentions it |
| `src/backlog.js` | `loadBacklog` | GAP | no test mentions it |
| `src/backlog.js` | `seedBacklog` | exports.test.js | covered |
| `src/backlog.js` | `seedBaseline` | exports.test.js | covered |
| `src/backlog.js` | `rankedBacklog` | exports.test.js | covered |
| `src/cli.js` | (side-effect module / entry) | — | see entry points |
| `src/config.js` | `root` | exports.test.js, provenance.test.js, rpc-key-hygiene.test.js… | covered |
| `src/config.js` | `drpcKeyedRpc` | exports.test.js, rpc-key-hygiene.test.js | covered |
| `src/config.js` | `PAID_NETWORKS` | exports.test.js, rpc-key-hygiene.test.js | covered |
| `src/config.js` | `config` | cycle.test.js, docs.test.js, exports.test.js… | covered |
| `src/config.js` | `ensureDirs` | exports.test.js | covered |
| `src/cycle.js` | `makeContext` | cycle.test.js, plans.test.js, report.test.js… | covered |
| `src/cycle.js` | `defaultLog` | GAP | no test mentions it |
| `src/cycle.js` | `runCycle` | cycle.test.js | covered |
| `src/db.js` | `SCHEMA_VERSION` | exports.test.js | covered |
| `src/db.js` | `openDb` | cycle.test.js, db.test.js, docs.test.js… | covered |
| `src/db.js` | `nowIso` | stats.test.js | covered |
| `src/db.js` | `kvGet` | db.test.js | covered |
| `src/db.js` | `kvSet` | db.test.js | covered |
| `src/db.js` | `kvNum` | exports.test.js | covered |
| `src/db.js` | `kvJson` | hub.test.js | covered |
| `src/db.js` | `setJson` | hub.test.js, report.test.js | covered |
| `src/db.js` | `addSample` | cycle.test.js, db.test.js, exports.test.js… | covered |
| `src/db.js` | `samplesFor` | exports.test.js | covered |
| `src/db.js` | `countSamples` | db.test.js | covered |
| `src/db.js` | `upsertEvent` | db.test.js | covered |
| `src/db.js` | `eventsFor` | db.test.js | covered |
| `src/db.js` | `closeDb` | cycle.test.js, db.test.js, docs.test.js… | covered |
| `src/docs/claims.js` | `sanitizeText` | docs.test.js | covered |
| `src/docs/claims.js` | `classify` | docs.test.js | covered |
| `src/docs/claims.js` | `splitSentences` | exports.test.js | covered |
| `src/docs/claims.js` | `extractClaims` | docs.test.js | covered |
| `src/docs/extract.js` | `pdfToText` | docs.test.js | covered |
| `src/docs/extract.js` | `extractText` | docs.test.js | covered |
| `src/docs/extract.js` | `SUPPORTED_EXTENSIONS` | exports.test.js | covered |
| `src/docs/inbox.js` | `listInboxFiles` | exports.test.js | covered |
| `src/docs/inbox.js` | `ingestInbox` | docs.test.js | covered |
| `src/drpc.js` | `DRPC_HOST` | GAP | no test mentions it |
| `src/drpc.js` | `PAID_NETWORKS` | exports.test.js, rpc-key-hygiene.test.js | covered |
| `src/drpc.js` | `FREE_BOUNDS` | exports.test.js, rpc-key-hygiene.test.js | covered |
| `src/drpc.js` | `FREE_ERROR_CODES` | rpc-key-hygiene.test.js | covered |
| `src/drpc.js` | `PAID_PLANS` | rpc-key-hygiene.test.js | covered |
| `src/drpc.js` | `PAID_BOUND_SOURCE` | rpc-key-hygiene.test.js | covered |
| `src/drpc.js` | `hostOf` | exports.test.js, rpc-key-hygiene.test.js | covered |
| `src/drpc.js` | `planGapMs` | exports.test.js, rpc-key-hygiene.test.js | covered |
| `src/drpc.js` | `drpcKeyedRpc` | exports.test.js, rpc-key-hygiene.test.js | covered |
| `src/drpc.js` | `methodRefusal` | exports.test.js, rpc-key-hygiene.test.js | covered |
| `src/facts.js` | `DOCS_DIR` | GAP | no test mentions it |
| `src/facts.js` | `docHeader` | exports.test.js | covered |
| `src/facts.js` | `sentences` | exports.test.js | covered |
| `src/facts.js` | `extractFacts` | exports.test.js, facts.test.js | covered |
| `src/facts.js` | `factId` | exports.test.js, facts.test.js | covered |
| `src/facts.js` | `upsertFact` | facts.test.js, stats.test.js | covered |
| `src/facts.js` | `ingestFactDocs` | plans.test.js, report.test.js | covered |
| `src/facts.js` | `allFacts` | GAP | no test mentions it |
| `src/facts.js` | `findFact` | facts.test.js | covered |
| `src/facts.js` | `registrySummary` | facts.test.js, plans.test.js | covered |
| `src/hub.js` | `PROJECT` | GAP | no test mentions it |
| `src/hub.js` | `HubError` | GAP | no test mentions it |
| `src/hub.js` | `hubFromEnv` | hub.test.js | covered |
| `src/hub.js` | `idemKey` | hub.test.js | covered |
| `src/hub.js` | `pendingEvents` | hub.test.js | covered |
| `src/hub.js` | `postCycle` | hub.test.js | covered |
| `src/hub.js` | `hubLine` | hub.test.js | covered |
| `src/hypotheses.js` | `TESTS` | GAP | no test mentions it |
| `src/ingest.js` | `blocksPerDay` | GAP | no test mentions it |
| `src/ingest.js` | `ingestBlockWindow` | GAP | no test mentions it |
| `src/ingest.js` | `baseFeeGweiNow` | GAP | no test mentions it |
| `src/ingest.js` | `baseFeeStats` | GAP | no test mentions it |
| `src/ingest.js` | `ingestVenueLogs` | GAP | no test mentions it |
| `src/ingest.js` | `venueStats` | GAP | no test mentions it |
| `src/ingest.js` | `ingestAll` | GAP | no test mentions it |
| `src/keccak.js` | `keccak256` | keccak.test.js | covered |
| `src/keccak.js` | `eventTopic` | keccak.test.js | covered |
| `src/keccak.js` | `selector` | keccak.test.js | covered |
| `src/measure.js` | `REQUIRED` | conformance.test.js, exports.test.js, policy.test.js | covered |
| `src/measure.js` | `measured` | cycle.test.js, measure.test.js, niche.test.js… | covered |
| `src/measure.js` | `show` | docs.test.js, measure.test.js | covered |
| `src/niche.js` | `evaluateNiche` | niche.test.js | covered |
| `src/plans.js` | `PROVIDERS` | GAP | no test mentions it |
| `src/plans.js` | `POOLS` | GAP | no test mentions it |
| `src/plans.js` | `LIQUIDATION_NEEDS` | GAP | no test mentions it |
| `src/plans.js` | `composePlans` | plans.test.js, report.test.js | covered |
| `src/plans.js` | `rankedPlans` | plans.test.js | covered |
| `src/plans.js` | `evaluatePlans` | plans.test.js, report.test.js | covered |
| `src/plans.js` | `fundingAsk` | plans.test.js | covered |
| `src/plans.js` | `recordPlanFindings` | GAP | no test mentions it |
| `src/prices.js` | `UNIV3_FACTORY_BASE` | GAP | no test mentions it |
| `src/prices.js` | `USDC_BASE` | cycle.test.js | covered |
| `src/prices.js` | `makePrices` | GAP | no test mentions it |
| `src/provenance.js` | `addressesInDoc` | provenance.test.js | covered |
| `src/provenance.js` | `chainOfDoc` | GAP | no test mentions it |
| `src/provenance.js` | `loadChainReads` | GAP | no test mentions it |
| `src/provenance.js` | `checkProvenance` | provenance.test.js | covered |
| `src/report.js` | `escapeHtml` | report.test.js | covered |
| `src/report.js` | `dexThread` | GAP | no test mentions it |
| `src/report.js` | `collectState` | report.test.js | covered |
| `src/report.js` | `headlineFor` | report.test.js | covered |
| `src/report.js` | `whyNoPlans` | GAP | no test mentions it |
| `src/report.js` | `writeReport` | report.test.js, stats.test.js | covered |
| `src/report.js` | `renderHtml` | report.test.js | covered |
| `src/report.js` | `renderText` | report.test.js | covered |
| `src/rivals.js` | `LIQUIDATION_SIG` | GAP | no test mentions it |
| `src/rivals.js` | `LIQUIDATION_TOPIC` | rivals.test.js | covered |
| `src/rivals.js` | `RIVAL_CHAINS` | rivals.test.js | covered |
| `src/rivals.js` | `CHAIN_KEYS` | GAP | no test mentions it |
| `src/rivals.js` | `decodeLiquidation` | rivals.test.js | covered |
| `src/rivals.js` | `makeChainPrices` | GAP | no test mentions it |
| `src/rivals.js` | `readPoolLogs` | GAP | no test mentions it |
| `src/rivals.js` | `healthFactor` | GAP | no test mentions it |
| `src/rivals.js` | `summariseRivals` | GAP | no test mentions it |
| `src/rivals.js` | `summariseSkipped` | GAP | no test mentions it |
| `src/rivals.js` | `buildHypotheses` | GAP | no test mentions it |
| `src/rivals.js` | `lowestFloor` | rivals.test.js | covered |
| `src/rivals.js` | `renderSummary` | GAP | no test mentions it |
| `src/rivals.js` | `renderMarkdown` | GAP | no test mentions it |
| `src/rivals.js` | `runRivals` | rivals.test.js | covered |
| `src/rivals.js` | `loadLastRivals` | GAP | no test mentions it |
| `src/rpc.js` | `READ_METHODS` | policy.test.js | covered |
| `src/rpc.js` | `FORBIDDEN_PREFIXES` | exports.test.js, policy.test.js | covered |
| `src/rpc.js` | `RpcError` | GAP | no test mentions it |
| `src/rpc.js` | `BudgetExceeded` | rpc.test.js | covered |
| `src/rpc.js` | `ForbiddenMethod` | rpc.test.js | covered |
| `src/rpc.js` | `toHex` | exports.test.js | covered |
| `src/rpc.js` | `fromHex` | exports.test.js | covered |
| `src/rpc.js` | `hexToBigInt` | exports.test.js | covered |
| `src/rpc.js` | `Rpc` | rpc.test.js | covered |
| `src/rpc.js` | `makeRpc` | GAP | no test mentions it |
| `src/run.js` | `runDaemon` | GAP | no test mentions it |
| `src/simulate.js` | `sqrtToPrice` | exports.test.js | covered |
| `src/simulate.js` | `midUsdcPerWeth` | simulate.test.js | covered |
| `src/simulate.js` | `swap` | facts.test.js, simulate.test.js | covered |
| `src/simulate.js` | `readPool` | GAP | no test mentions it |
| `src/simulate.js` | `simulateOne` | simulate.test.js | covered |
| `src/simulate.js` | `simulatePlans` | GAP | no test mentions it |
| `src/stats.js` | `median` | cycle.test.js, rivals.test.js | covered |
| `src/stats.js` | `percentile` | exports.test.js | covered |
| `src/stats.js` | `round` | exports.test.js | covered |
| `src/stats.js` | `usd` | plans.test.js, report.test.js | covered |
| `src/stats.js` | `gwei` | exports.test.js | covered |
| `src/stats.js` | `pct` | facts.test.js | covered |
| `src/statsnap.js` | `statsPath` | stats.test.js | covered |
| `src/statsnap.js` | `testCountPath` | stats.test.js | covered |
| `src/statsnap.js` | `measuredOk` | stats.test.js | covered |
| `src/statsnap.js` | `missingFields` | GAP | no test mentions it |
| `src/statsnap.js` | `readTestCount` | GAP | no test mentions it |
| `src/statsnap.js` | `buildSnapshot` | stats.test.js | covered |
| `src/statsnap.js` | `appendHistory` | GAP | no test mentions it |
| `src/statsnap.js` | `historyRows` | GAP | no test mentions it |
| `src/statsnap.js` | `sinceRows` | stats.test.js | covered |
| `src/statsnap.js` | `recordStats` | GAP | no test mentions it |
| `src/statsnap.js` | `compareSnapshots` | stats.test.js | covered |
| `src/statsnap.js` | `allOk` | GAP | no test mentions it |
| `src/statsnap.js` | `formatRules` | GAP | no test mentions it |
| `src/statsnap.js` | `loadSnapshot` | GAP | no test mentions it |
| `src/venues.js` | `WETH_BASE` | cycle.test.js | covered |
| `src/venues.js` | `STABLES` | exports.test.js | covered |
| `src/venues.js` | `AAVE_POOL_BASE` | cycle.test.js | covered |
| `src/venues.js` | `MORPHO_BLUE_BASE` | GAP | no test mentions it |
| `src/venues.js` | `COMET_USDC_BASE` | GAP | no test mentions it |
| `src/venues.js` | `AAVE_LIQUIDATION_SIG` | keccak.test.js | covered |
| `src/venues.js` | `MORPHO_LIQUIDATE_SIG` | keccak.test.js | covered |
| `src/venues.js` | `COMET_ABSORB_SIG` | keccak.test.js | covered |
| `src/venues.js` | `MORPHO_MARKET_PARAMS_SELECTOR` | GAP | no test mentions it |
| `src/venues.js` | `topics` | cycle.test.js, keccak.test.js, rivals.test.js | covered |
| `src/venues.js` | `aaveVenue` | GAP | no test mentions it |
| `src/venues.js` | `morphoVenue` | GAP | no test mentions it |
| `src/venues.js` | `cometVenue` | GAP | no test mentions it |
| `src/venues.js` | `baseVenues` | exports.test.js | covered |

## Services, schemas, workflows, entry points

| Item | Kind | Covering test | AGENTS rules |
| --- | --- | --- | --- |
| `src/cli.js` | CLI entry point (`npm run research`, `report`, `ingest`, `backlog`, `stats`, `rivals`) | `test/cycle.test.js`, `test/report.test.js`, `test/rivals.test.js` (modules it calls); direct CLI dispatch is a GAP | R49, R54 |
| `src/run.js` `runDaemon` | long-lived loop / systemd service entry | GAP (needs live loop/SIGTERM) | R43 |
| `deploy/honeycomb-research.service` | systemd unit (15-minute timer) | GAP (checked for presence by conformance R49; runtime not re-checked from here) | R43 |
| `src/sql/schema.sql` + `src/db.js` migrations | SQLite schema: kv, rpc_cache, blocks, venue_events, samples, hypotheses, runs, docs, findings, niches, alerts, cycles | `test/db.test.js`, `test/schema-invariants.test.js` | R34, R50 |
| `src/rpc.js` `makeRpc` | read-only JSON-RPC service (allowlist, forbidden write prefixes, cache, 2000-block log window) | `test/rpc.test.js`, `test/rpc-key-hygiene.test.js` | R26, R29 |
| `src/hub.js` `postCycle`, `hubFromEnv` | project-loop hub service (Supabase events) | `test/hub.test.js` | R26 |
| `src/docs/*` | document inbox/extract/claims pipeline | `test/docs.test.js`, `test/facts.test.js` | R07, R52 |
| `src/event` ingestion (`src/ingest.js`, `src/venues.js`) | block/base-fee/venue-log ingestion | `test/schema-invariants.test.js`, `test/cycle.test.js`, `test/exports.test.js` | R07, R09 |
| `src/alerts.js` (`src/alert.js`) | ntfy alert sender | GAP — no test (network only) | R26 |
| `.github/workflows` | none present in this repo | — | R48/R49 |

## Shared vocabulary, policies and rules

| Rule | Source | Enforcing test | Fails when |
| --- | --- | --- | --- |
| Measurement rule: n, window, source, bound | README.md, `src/measure.js` | `test/measure.test.js`, `test/policy.test.js` | a number is shown without one of the four parts |
| Provenance: every address in a reference doc has a chain read | `src/provenance.js`, `data/chain-reads.json` | `test/provenance.test.js`, `scripts/check-stats.js` | an address statement has no chain read |
| Research only: no signing or sending | README.md, `src/rpc.js` | `test/policy.test.js`, `test/rpc-key-hygiene.test.js` | a write method is allowed or a key is printed |
| Env canon: every env name read is in `.env.example` | `.env.example` | `test/policy.test.js` | an env name is read but undocumented |
| Vocabulary term has Source and Meaning | `docs/VOCABULARY.md` | `test/policy.test.js` | a term loses its source or plain meaning |
| Schema invariants (append-only samples, idempotent schema) | `src/sql/schema.sql` | `test/schema-invariants.test.js` | a table/column/constraint changes wrongly |
| Stats regression and provenance gate | `scripts/check-stats.js`, `data/stats.json` | `test/stats.test.js` | a count falls or an address lacks provenance |
| Handoff protocol (commit note, claim, wrapup) | `.agents/handoff.mjs` | `.agents/test/handoff.test.mjs` | a commit has no note or a held item is claimed |

## AGENTS.md rules (root AGENT_RULES.md R01-R55)

- **Met:** R01, R02, R03, R05, R14, R16, R19, R22, R25, R26, R27, R29, R32, R33, R34, R47, R48, R49, R50, R51, R52, R53, R54, R55.
- **Not applicable (named with reason by `scripts/conformance-check.js`):** R04, R06-R13, R15, R17, R18, R20, R21, R23, R24, R28, R30, R31, R35-R45, R46.

## Summary of gaps

- Exports mapped: 170; with a test that mentions them: 112; with no test yet: 58.
- Key gaps: `sendAlert` (ntfy network call), `runDaemon` (long-lived loop), CLI flag parsing/dispatch, live systemd timer check.
