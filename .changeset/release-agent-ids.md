---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Every agent has its own id, so a name reused after an agent closed keeps the closed agent's history, questions and findings; a name lookup gives the open agent, else the latest closed one. Reports are copied to `reports/<name>-<id>.md`. Agents also record their host, model, launch context, mission and attachments. The database moves to schema v17 or later on the first `rucher` command, and older CLIs and plugins refuse it: update both and restart every session.
