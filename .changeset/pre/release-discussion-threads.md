---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Discuss an agent's question or finding in its own thread: `discussion.open`, `discussion.list` and `discussion.settle`, with `chat.send` and `chat.history` on a thread. The agent proposes an answer or a decision with the new `discussion_propose` tool, and the supervisor accepts it or leaves it for later. A thread turn stays apart from the agent's work: a direct message is refused with `THREAD_BUSY` meanwhile, and other actions reach the agent once the turn ends.
