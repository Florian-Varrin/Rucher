---
'@rucher/cli': minor
---

`rucher server start --json` prints the server status as JSON, `socketPath` included. `rucher server chat` routes `@<agent> text` to one agent of the session (resumed if it waits) and `@all text` to the main and every agent at work, prints agent output prefixed with `[<agent>]`, and `/interrupt @<agent>` or `@all` stops those turns. The core rules give a generic block and a code block per section; `~/.config/rucher/prompt.md` still replaces both.
