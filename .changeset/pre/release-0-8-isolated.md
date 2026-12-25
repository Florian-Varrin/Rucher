---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Kinds, workflows and launches say `isolated` and `changes` where they said `worktree`. In your own kind, workflow or profile files, replace `worktree` in `access` and `deliver` with `isolated`, and in `produces` with `changes`; Carnet's own data is converted.
