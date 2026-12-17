---
'@rucher/protocol': minor
'@rucher/cli': minor
---

A workflow step takes `mode: fork | cold`, like its `run`, at the same level as `--fork` and `--cold`, which still win. A step's fork is always a fork of the main, so its `run` may only name the main's harness and model. `rucher workflows check` refuses `mode: fork` on a `via: promote` step; `mode: cold` there continues the agent cold.
