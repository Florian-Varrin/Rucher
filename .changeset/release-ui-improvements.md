---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

`session.resume` takes `takeOver`: the server takes over a detached Claude Code session started in the workspace's run directory, which moves to the server for good with its conversation; the GUI offers it as "Attach to the server" on such a session. The GUI reads larger and lighter, switches workspace tabs with Ctrl+Tab and Ctrl+Shift+Tab, folds Elsewhere, resizes the Config page's panels, turns vim motions on with a composer toggle (off by default), and its palette finds the sessions of the open workspaces only.
