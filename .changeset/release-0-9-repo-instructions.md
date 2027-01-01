---
'@rucher/cli': minor
---

Every session and agent, on Claude Code or Grok Build, is told the path of each repo's `AGENTS.md`, or `CLAUDE.md` without one, to read it before working there. Rucher no longer loads the text of a repo's `AGENTS.md` into Claude Code at the start.
