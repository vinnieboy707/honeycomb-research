# Contributing — one process for every agent

Claude sessions, Freebuff and Chenzo all work in this repository. They follow one process so that nothing is done
twice, nothing is left half-done without a note, and every version ships finished. The git hooks in `.githooks/`
enforce the parts a machine can check; `AGENTS.md` section 0 is the short form.

## Roles: one goal per agent

| Who | Goal | Owns |
|---|---|---|
| Chenzo (owner) | decides what ships, holds every key and every money move | merges, deploys, tags, secrets, spending |
| Claude session (VP) | one ledger item per session, built, tested, documented, handed off | code, tests, docs, research, PRs |
| Freebuff | one ledger item per session, same rules | code, tests, docs, PRs |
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
   terminal builds the same thing. Each commit refreshes `handoff/devices/<device>.json` with a timestamp.

## 2. Take one item

- `node .agents/handoff.mjs claim <item> --agent <you>`, then commit and push the claim right away. Two agents
  claiming at once collide on the push; the one that loses pulls, sees the claim and picks another item.
- New work gets an item first: `node .agents/handoff.mjs add "<title>" --next "<next>" --agent <you> --estimate <min>`.
- Work that also lives in another queue (Freebuff's Supabase `queue_rows`, a Claude channel task) still claims here.
  The repository's ledger is the one place both agents can read and write.

## 3. Work

- One item per branch: `claude/<item>` or `freebuff/<item>`.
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

Then open the pull request (it waits on Chenzo's yes) and end your last entry's `next` with what the reviewer must do.

## 6. Release a version

See `RELEASING.md`. In short: `release-check <version>` must pass every check, including the strict audit over the
whole repository, every lint/type/build gate in `.agents/config.json`, and every gate the previous release passed.

## Files

| File | What it is |
|---|---|
| `OPEN-WORK.json` | the ledger: items, their next action, their claim |
| `handoff/log/*.md` | one entry per commit, never edited |
| `handoff/releases/<version>/` | provenance and the handoff roll-up of each release |
| `.agents/handoff.mjs` | the tool and the hooks' logic (no dependencies) |
| `.agents/config.json` | this repo's test command, release gates and version file |
| `.githooks/` | pre-commit, commit-msg, pre-push |
| `handoff/devices/<device>.json` | each terminal's workspace profile: names only, never values |
| `handoff/baseline.json` | what every workspace should match |
| `.claude/settings.json` | blocks `--no-verify` and hook changes in Claude Code |
