---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

`session.resume` takes `takeOver`: the server takes over a detached Claude Code session started in the workspace's run directory, which moves to the server for good with its conversation; the GUI offers it as "Attach to the server" on such a session. The GUI reads larger and lighter, switches workspace tabs with Ctrl+Tab and Ctrl+Shift+Tab, folds Elsewhere, resizes the Config page's panels, has a real vim mode in its composer behind a toggle (off by default; Esc leaves insert mode, a second Esc leaves the composer), and its palette finds the sessions of the open workspaces only. `parseChatInput` reads an unfinished `/agent` with the kind and name it already names, and the GUI opens the launch card on it, prefilled, instead of an error. The workspace tabs show on the Sessions view only, a workflow step's gesture is the supervisor's, the chat thread ends with a live working row while its runner works, and clicking a Waiting row opens its pending gesture: the questions card, the triage card or the report dock. Elsewhere lists the sessions of open workspaces only. The right panel is the Desk, which holds only what waits on the supervisor, and `next` opens the report in the main's view. The main's thread logs what happens on the session's agents (launched, finished, questions or findings posted, blocked, closed…) as lines for the GUI only, not sent to the main.
