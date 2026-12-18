# handoff/ — what every agent left for the next one

| Path | Written by | What it holds |
|---|---|---|
| `log/<time>-<agent>-<device>-<id>.md` | `node .agents/handoff.mjs note` before every commit | one entry per commit, never edited or deleted |
| `devices/<device>.json` | every `note` | that device's workspace: branch, commit, version, runtimes, env variable **names** (never values), hooks, last seen |
| `baseline.json` | Chenzo or a release | what every workspace should match: kit version, Node major, version, required env names |
| `releases/<version>/` | `release-finish` | `provenance.json` (gates, tools, hashes) and `HANDOFF.md` (the entries rolled up) |

## Entry format

```
## 2026-12-18T19:50:00Z · agent: claude · device: claude-cloud · item: speed-pack-remaining · branch: claude/speed-pack

- did: what this commit changed, in one line
- next: the exact next action, or "none"
- docs: docs updated (optional)
- verify: command → result (optional)
- done: proof, when this commit closes the item (optional)
```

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
