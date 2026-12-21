---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
---

A cold promotion starts a new agent (`<name>-2`, or the given `new_name` / `newName`) and closes the old one, whose report stays readable; a fork promotion stays the same agent. `agent.promote` takes `newName` and returns `replaced`, and the agent view gains `origin`. The committed step removes the agent's worktree and its merged branch.
