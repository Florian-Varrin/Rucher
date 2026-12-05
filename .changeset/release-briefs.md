---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Cold agents start from a brief that Carnet builds and the agent reads with `agent_brief`: the main writes a mission and attaches what the agent needs by reference (a document, a report section, the For the main of another agent, review findings, notes) instead of pasting it. A cold agent's brief always carries the workspace's general and repo notes, capped. Reference documents attach markdown files to a session or an agent: `rucher ref [list] | add <file.md>… [--agent A] | remove <n|path>`, and `ref_list` for agents. Starting a cold agent without a mission fails with `MISSION_REQUIRED`, and a failed start leaves nothing behind. The database moves to schema v19 on the first command.
