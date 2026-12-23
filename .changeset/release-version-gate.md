---
'@rucher/protocol': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Breaking change: the GUI checks the server and the CLI before it connects. An outdated server is restarted on its own, after asking when agents are working, and an outdated CLI gets a warning that names the command to update it.
