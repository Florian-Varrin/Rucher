---
'@rucher/carnet': minor
'@rucher/cli': minor
---

`rucher ws merge` and `rucher ws rename` move each git worktree or clone of a run directory as one folder, repair a linked worktree with `git worktree repair`, and point its agents at the new path; the plan shows one line per tree and names the agent holding it. `rucher ws show`, `path`, `sync` and `edit` take the workspace as an argument, and refuse a different `--ws`.
