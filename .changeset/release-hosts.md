---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Hosts are split into a hook part and a launch part, and Carnet builds the launch command of every session. A second host, the Rucher server, is known to Carnet; its sessions run no hooks and are not launched from the command line (`HOST_WITHOUT_HOOKS`, `HOST_CANNOT_LAUNCH`). The stdio MCP server is `rucher mcp` (`rucher serve` stays an alias). In `workspace.json`, the host settings live under `hosts` (an older `backends` key is still read, and moves to `hosts` on the next write). `rucher fork` on a session whose conversation has not started yet fails with `NO_CONVERSATION`.
