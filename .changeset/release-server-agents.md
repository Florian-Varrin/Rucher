---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
---

Breaking change. The Rucher server runs a session's agents, at parity with the interactive mode: its main gets `agent_create`, `agent_modify`, `agent_promote`, `agent_inject`, `agent_step` and `agent_report` worded for the server, a client launches with `agent.create`, and each agent runs fork or cold in its own Claude Code conversation with its own token, in a worktree the server makes (`repo` names it in a workspace of several repos), woken and resumed across restarts and ended by `agent_done`. A fork launched during a main turn starts when that turn ends; a main with no conversation yet gives a cold agent. The main is told what happened without it (an agent launched, answered, triaged, injected, finished or blocked from a client) in a `<rucher-context>` block delivered ahead of the human's next message, with a tool result or after a compaction. An agent token naming another session is refused (`AGENT_BOUND`).
