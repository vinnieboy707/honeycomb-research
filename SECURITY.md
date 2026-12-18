# Security

## Reporting a problem

Do not open a public issue for a security problem. Write to the owner privately through GitHub
(`Security` tab → `Report a vulnerability`, if private reporting is on) or the contact on the owner's GitHub profile.
Expect a first answer within 14 days.

## Rules every agent follows

- No key, token, seed or secret value in a file, commit, log, chat or report. Name where it lives, never what it is.
- Workspace profiles (`handoff/devices/`) record environment variable **names** only.
- `node .agents/handoff.mjs release-check` scans every tracked file for key patterns before a release.
- Deploys, sends, payouts and anything that signs stay with the owner.
