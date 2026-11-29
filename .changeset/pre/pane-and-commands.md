---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Launch agents with `/rucher:start:research`, `start:analyze`, `start:implement` and `start:review`, and handle every finished agent with `/rucher:finish`: the old `/rucher:research`, `analyze`, `implement`, `review`, `inject`, `validate`, `apply` and `triage` commands are gone. Schema v12 merges the commit status into test and drops branch, and adds `blocked_on`: an agent waiting on another one shows under "Waiting on agents" until that agent closes. The pane shows the kind as a dimmed `[an]` tag, always keeps its Main section (`idle` when nothing runs) and pins the legend to the bottom in `--watch`. Hooks record the plugin version, warn when the plugin lags behind the CLI, and never start a turn the installed hooks can't end. A conversation Claude Code continues under a new id stays the same Rucher session. Claude Code shows the session's rucher line under the prompt through a plugin mod, and `rucher statusline` prints it for a personal status line script. The guard no longer reads a quoted `>` as a redirect, and the docs moved into a `docs/` folder with an index, troubleshooting and a split reference.
