---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Breaking changes. `/rucher:start <kind|workflow> <task>` replaces `/rucher:start:research`, `start:plan`, `start:implement` and `start:review`, which are gone: update the plugin with the CLI. `agent_inject` no longer closes a research agent; Close is its own step, offered after the inject. Research no longer runs on `claude/sonnet` by default: every kind gets `claude` with the host's own model unless `run.<kind>` or `run.default` says otherwise; `"run": { "research": "claude/sonnet" }` in the config keeps the old model. Schema v20 keeps every agent's kind definition and refuses to migrate while an agent of a kind with no built-in definition remains (an old `analyze` one): delete it with the previous rucher first. A Carnet read no longer creates a session row nor marks it active, so an unknown session reads as empty.
