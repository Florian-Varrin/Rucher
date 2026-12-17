---
'@rucher/carnet': minor
'@rucher/cli': minor
---

`rucher sessions clean` also cleans git: in each repo of the workspace, it removes the worktree under the run directory and the branch under the prefix of every committed agent, or of an agent whose session is gone. Other ones are listed and kept unless `--force`; open agents and anything outside the prefix are never touched. `--dry-run` lists without removing.
