---
'@rucher/cli': patch
'@rucher/gui': patch
---

An update no longer leaves an older server in the way. `rucher server stop` stops a server of an older protocol, and the commands that need the server replace it when it has no session open; otherwise they say to run `rucher server stop --force`. The desktop app reads the installed CLI again every 5 seconds while it warns about it, then reconnects by itself, with no need to quit it.
