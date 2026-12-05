---
'@rucher/carnet': minor
'@rucher/cli': minor
---

The main's context stays small. Carnet writes act on the caller's own session, and only the reads (`agent_list`, `agent_report`, `agent_questions`, `agent_inject`, `review_findings`, `log_read`) take `session`; tool descriptions, MCP instructions and skills are shorter, under a tested budget. `agent_report` carries the next steps of the agent's current state, so `/rucher:next` loads only a short skill; a plan inject is an outline of steps and files, and the human reads the whole plan with `rucher report`. A fork receives its kind's contract when it starts and through `agent_brief`, not in its launch prompt. Handling a research agent offers Inject and summarize next to Inject, and its For the main stays within 15 flat lines.
