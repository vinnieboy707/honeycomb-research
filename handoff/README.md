# handoff/ — what every agent left for the next one

| Path | Written by | What it holds |
|---|---|---|
| `log/<time>-<agent>-<device>-<id>.md` | `node .agents/handoff.mjs note` before every commit | one entry per commit, never edited or deleted |
| `baseline.json` | Chenzo or a release | what every workspace should match: kit version, Node major, version, required env names |
| `releases/<version>/` | `release-finish` | `provenance.json` (gates, tools, hashes) and `HANDOFF.md` (the entries rolled up) |
| `final-pass/<version>.json` | `final-pass <version> --agent claude` | what Claude proved on which commit and device: each tool broken, each test file's canary, each mutant and planted bug, each file's purpose and test |

## Entry format

```
## 2026-12-18T19:50:00Z · agent: claude · device: claude-cloud · item: speed-pack-remaining · branch: claude/speed-pack

- did: what this commit changed, in one line
- next: the exact next action, or "none"
- docs: docs updated (optional)
- verify: command → result (optional)
- done: proof, when this commit closes the item (optional)
- workspace: v2.13.0 · kit 1.0.1 · node v22.24.0 · python 3.12.3 · linux · hooks on · env ARB_RPC_URL,SUPABASE_URL
```

The `workspace` line is written by the tool: the device's version, runtimes, hooks and the **names** of its env
variables (never values). `status` shows each device's newest entry and flags where this workspace drifts from
`baseline.json`. It lives in the entry, a new file per commit, so branches never conflict over it.

The commit carries the same facts as trailers:

```
Agent: claude
Device: claude-cloud
Work-Item: speed-pack-remaining
Handoff: handoff/log/20261218T195000Z-claude-claude-cloud-a1b2c3.md
```

Read the newest entries with `node .agents/handoff.mjs status`, or `git log --format='%h %(trailers:key=Agent,valueonly,separator=) %(trailers:key=Device,valueonly,separator=) %s'`.

## Devices

A device is a short name for the machine: `vdizzle` (laptop, primary engine), `H8S8` and `EJCZ` (phones, the Chronos
pairing codes), `oracle-vm`, `claude-cloud`, `freebuff-cloud`. Never an IP address or a place. Set it once per clone
with `start --device <name>` (or `git config --global handoff.device <name>` for the whole machine).
