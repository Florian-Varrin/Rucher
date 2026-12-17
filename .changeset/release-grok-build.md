---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
---

Breaking change. The `cursor` harness is renamed `grok-build`, with no alias: `cursor` is refused in config, profiles and launch options. Schema v28 rewrites it in agents, sessions, saved profiles and workflow run snapshots, and a 0.5 `hosts` or `backends` key named `cursor` is read as `grok-build`.
