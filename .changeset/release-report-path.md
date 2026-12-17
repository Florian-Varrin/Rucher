---
'@rucher/cli': patch
---

`agent_start` labels its reports path as where `agent_done` copies the report, so agents write their report at the path their launch prompt gives instead of in the run directory, where the guard refused it.
