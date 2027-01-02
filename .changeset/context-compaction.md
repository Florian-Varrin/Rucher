---
'@rucher/protocol': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

`context.compactAbove` is now a number of tokens, 200k by default, capped at 80 % of the harness's limit: an old percentage is ignored, with a warning. Above it, the server compacts an agent that starts as a fork, and compacts an agent or orchestrator before new work, keeping what its type needs, as Claude Code's own compaction of an agent now does too. A Grok Build agent also compacts where its sandbox cannot run, and keeps its context size across a restart.
