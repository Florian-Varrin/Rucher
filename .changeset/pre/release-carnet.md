---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Carnet records a changes feed with SQL triggers, kept 7 days (schema v22 and v23), and `rucher status --watch` repaints only when it moves, the clock's minute turns, on a key or on a resize. The pane, the status line, `agent_list` and the `/rucher:next` queue read one status view, so they agree on order and counts; the pane legend lists only the kinds on screen. Reads never write. Every write is one transaction: a failure part way leaves no change, and an input of the wrong shape is `INVALID_INPUT`. Overdue forks are swept at hooks and in `status --watch`. A process the server launches for one agent carries `RUCHER_AGENT_ID`: its Carnet MCP acts only as that agent (`AGENT_BOUND` otherwise), and every `rucher hook` exits at once, except the `PreToolUse` write guard. One Carnet store serves every workspace, with layered definitions and workspace files cached by file stamp.
