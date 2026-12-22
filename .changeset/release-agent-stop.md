---
'@rucher/cli': patch
---

A running agent that ends its turn without `agent_done` is sent back to work once, with a reminder to call `agent_done` (or `agent_update` if it waits on a background task), instead of costing a hand-back turn; a second stop leaves it running with a waiting note. This holds for forks in Claude Code and for agents the server runs.
