---
'@rucher/protocol': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Breaking change: the server protocol moves from version 1 to 5, so update the CLI and the desktop app together. `rucher server stop` also stops a server of an older protocol, and the commands that need the server replace it when it has no session open; otherwise they say to run `rucher server stop --force`. The desktop app checks the server and the CLI before it connects: an outdated server is restarted on its own, after asking when agents are working, and an outdated CLI gets a warning that names the command to update it.
