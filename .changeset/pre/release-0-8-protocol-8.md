---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Workflows are gone: a plan's steps and presets replace them. A `workflows` folder or key is ignored with a warning (`rucher config check` lists it), and an open session is told once what its runs had left to start. Agents already started go on, except in a Claude Code session left open in a terminal: they cannot hand in until it is restarted, so let them finish before updating. This raises the protocol to version 8: update the CLI and the desktop app together, then quit those sessions and reopen them with `rucher resume`; one still open is told so once.
