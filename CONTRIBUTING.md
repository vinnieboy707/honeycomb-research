# Contributing — one process for every agent

Claude sessions, Freebuff and Chenzo all work in this repository. They follow one process so that nothing is done
twice, nothing is left half-done without a note, and every version ships finished. The git hooks in `.githooks/`
enforce the parts a machine can check; `AGENTS.md` section 0 is the short form.

## Roles: one goal per agent

| Who | Goal | Owns |
|---|---|---|
| Chenzo (owner) | decides what ships, holds every key and every money move | merges, deploys, tags, secrets, spending |
| Claude session (VP) | one ledger item per session, built, tested, documented, handed off; the final pass on every version | code, tests, docs, research, pull requests, the final pass |
| Freebuff | one ledger item per session, same rules; the agent around the most | code, tests, docs, pushes straight to `main` |
| Helper cells | one goal and one report, reviewed before close | never commit to a shared branch directly |

Never: deploy, send, publish, move money, change branch protection or print a secret. Those are Chenzo's.

## 1. Start a session

1. `git pull` (or a fresh clone), then
   `node .agents/handoff.mjs start --agent <claude|freebuff|chenzo> --device <name>`.
2. Read the board it prints. A claimed item is someone else's until its lease expires (4 hours, renewed by every
   handoff entry). Read the last entries: they say what the previous session did and what is next.
3. If the board shows commits without trailers, a session skipped the hooks: note it in your first entry.
4. The board lists every device's workspace (branch, commit, version, last seen) and says whether yours drifts from
   `handoff/baseline.json` (kit version, Node major, required env names). Fix drift before building, so every
   terminal builds the same thing. Each entry records the device's workspace and a timestamp.

## 2. Take one item

- `node .agents/handoff.mjs claim <item> --agent <you>`, then commit and push the claim right away. Two agents
  claiming at once collide on the push; the one that loses pulls, sees the claim and picks another item.
- New work gets an item first: `node .agents/handoff.mjs add "<title>" --next "<next>" --agent <you> --estimate <min>`.
- Work that also lives in another queue (Freebuff's Supabase `queue_rows`, a Claude channel task) still claims here.
  The repository's ledger is the one place both agents can read and write.

## 3. Work

- Freebuff pushes straight to `main` (it is around the most, so its work should land at once). The push to `main`
  is refused if a file it changes does not parse or holds conflict markers; silent errors are listed and stop the
  version at release. Freebuff may use a `freebuff/<item>` branch when a change needs review.
- Claude works on `claude/<item>` branches and opens a pull request that waits on Chenzo's yes.
- Every test stand-in has a real counterpart that is also exercised.
- On a failure try another route; on a success verify by a second route (a remote read, a second source).
- Commands written for Chenzo are one line.
- Split any step that would run longer than about 30 seconds into a helper with one goal and one report.

## 4. Commit

Before each `git commit`:

```
node .agents/handoff.mjs note --agent <you> --item <id|none> --did "<what changed>" --next "<exact next action>" --docs "<docs updated>" --verify "<command → result>"
```

- `--done "<proof>"` closes the item with the command output that proves it.
- Commit messages follow Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `test:`, `refactor:`, `perf:`).
- The hook adds the trailers `Agent:`, `Device:`, `Work-Item:`, `Handoff:`. Never use `--no-verify`.

## 5. Wrap up the session

`node .agents/handoff.mjs wrapup --agent <you>` checks, and must pass:

1. **Committed:** nothing left in the working tree.
2. **Pushed:** the branch on GitHub equals the local branch (read from the remote).
3. **Handed off:** an entry on this branch, and every item you hold is noted, closed with proof, or released.
4. **Documented:** code changes come with doc changes; the new feature is folded into the existing docs
   (README, the docs it belongs in), not left only in the handoff.
5. **Changelog:** every `feat`/`fix`/`perf` commit has a line under `## [Unreleased]` in `CHANGELOG.md`.
6. **Strict audit:** changed files have no syntax error, no merge-conflict marker, no empty `catch` or bare
   `except: pass` (handle it, or say why in a comment).
7. **Trailers:** every commit on the branch names its agent, device and item.
8. **Tests:** the repo's test command passes.

Then, for Claude, open the pull request (it waits on Chenzo's yes) and end your last entry's `next` with what the
reviewer must do. Freebuff's work is already on `main` once wrap-up passes.

## 6. Release a version

See `RELEASING.md`. In short: Claude's final pass proves every tool can break, every test can fail and every file
does what it says; then `release-check <version>` must pass every check, including that final pass, the strict audit
over the whole repository, every lint/type/build gate in `.agents/config.json`, and every gate the previous release
passed.

## 7. The `final` branch, together

`final` holds the goal (`FINAL.md`) and the strictest settings. Claude and Freebuff build towards it the same way as
any other work:

1. Each gap in `FINAL.md`'s "Gap to final" table is a ledger item whose id starts with `final-`. Claim it on `main`
   like any item; two agents never take the same gap.
2. The fix lands on `main` (Freebuff pushes it, Claude opens a pull request), with a handoff note on every commit.
3. Whoever closes a `final-…` item brings `main` into `final` (`git checkout final && git merge main`), updates the
   gap's row in `FINAL.md` with the command and its result, and writes a handoff note for that commit too.
4. On `final`, run `node .agents/handoff.mjs final-pass final --agent <you> --dry` and paste what still fails into
   the gap table. Claude records the pass (`--agent claude`, no `--dry`) when the table is empty.
5. The goal text in `FINAL.md` is a draft until Chenzo approves it. Agents add evidence and close gaps; they do not
   change the goal.

## Files

| File | What it is |
|---|---|
| `OPEN-WORK.json` | the ledger: items, their next action, their claim |
| `handoff/log/*.md` | one entry per commit, never edited |
| `handoff/releases/<version>/` | provenance and the handoff roll-up of each release |
| `handoff/final-pass/<version>.json` | Claude's final-pass record: what was proven, on which commit and device |
| `.agents/handoff.mjs` | the tool and the hooks' logic (no dependencies) |
| `.agents/config.json` | this repo's test command, release gates and version file |
| `.githooks/` | pre-commit, commit-msg, pre-push |
| `handoff/baseline.json` | what every workspace should match |
| `.claude/settings.json` | blocks `--no-verify` and hook changes in Claude Code |
