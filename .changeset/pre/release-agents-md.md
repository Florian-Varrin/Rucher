---
'@rucher/carnet': minor
'@rucher/cli': minor
---

A workspace's shared instructions are its `AGENTS.md`, in no backend's format; a `CLAUDE.md` left in a workspace definition is renamed to `AGENTS.md` the next time the run directory is rendered, with a notice. Your own instructions for a repo live in the definition's `repos/<repo>.md` (`rucher ws edit --repo <repo>`) and reach every session through the appended system prompt, counting in its rules version.
