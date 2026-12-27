---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Workflows are gone: a plan's steps and presets replace them. A `workflows` folder or key is ignored with a warning (`rucher config check` lists it), and an open session is told once what its runs had left to start. Agents already started go on. This raises the protocol to version 8: update the CLI and the desktop app together, then restart the Claude Code sessions still open in a terminal.
