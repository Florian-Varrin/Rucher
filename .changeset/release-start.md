---
'@rucher/carnet': minor
'@rucher/cli': minor
---

One `/rucher:start <kind|workflow> <task> [--from <kind>] [--fork|--cold] [--model] [--sandbox] [--worktree]` skill launches any kind, custom ones included, and any workflow. `agent_start` returns the exact `Launch:` line: a fork, or the cold agent of the kind's built-in root with its model. Review stays cold by default and can now run as a fork with `--fork`. A kind's contract reaches a cold agent from its definition, or from `agent_brief` when the kind has one of its own.
