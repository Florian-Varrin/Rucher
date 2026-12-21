---
'@rucher/protocol': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Breaking change: the protocol moves to version 2. A `PROTOCOL_MISMATCH` error carries the server's version and how many runners it has and how many are busy, `rucher version --json` gives the CLI's versions, and `rucher server start` no longer fails when a server of another protocol is running. The GUI checks the server and the CLI before it connects: an outdated server is restarted on its own, after a confirmation only when agents are working, and an outdated CLI gets a warning that names the command to update it, instead of schema errors.
