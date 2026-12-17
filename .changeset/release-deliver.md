---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
---

Breaking change. A worktree agent's `deliver` (`{ level, target }`, per kind, per config level or at launch) says how its work lands: kept in its worktree, applied, committed on the main checkout, or committed on its own branch and pushed with a PR the main opens with `gh` after asking. It replaces `apply.target` and `apply.commit`, which are refused with no alias. The `bot` profile delivers by PR, and a profile chosen at a level now replaces the one below it whole. `rucher sessions clean` keeps an own branch until its PR is recorded, even with `--force`.
