---
'@rucher/carnet': minor
'@rucher/cli': minor
---

A `free` kind (`[fr]`) does whatever its task asks, read-only or in a worktree given at start, and declares what it hands in at `agent_done` with `produced` (`report`, `plan`, `findings`, `worktree`); its next steps follow that deliverable, and it has a cold agent, `rucher:free`. Any kind may declare its deliverable among a list (`produces: { declared: [...] }`). `agent_done` refuses what the kind does not hand in with `INVALID_DELIVERABLE`: findings or questions outside `produces`, a declaration outside the list, a worktree from a read-only agent.
