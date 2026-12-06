---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Agent worktrees are named `rucher/<session>/<agent>-<suffix>`, with a random 4-character suffix, under `<run directory>/worktrees/`. The prefix comes from the new `branches.prefix` setting (default `rucher/`), checked by `rucher config check`. Carnet runs no git: when an implement agent starts or is promoted without a worktree, `WORKTREE_REQUIRED` gives the exact `git worktree add` command. A promotion into a worktree kind needs `worktree`, or `worktree: false` to run in the main repo. Worktrees created before keep working.
