---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Each agent and the main show a run tag `harness·model·effort` on their line in `rucher status`, the GUI Desk, the chat header and the report card. An agent's tag in `rucher status` and the GUI tree also says how it started, `harness·fork|cold·model·effort` (left out when unknown and for the main), and the agent view carries `context`. A fork runs at its main's harness, model and effort; a cold agent at what its launch names. The harness's own reports fill what is unknown: the main's model at session start, the effort of its tool calls, the model the SDK names at init. A server session with no model set keeps the first one the SDK reports on later resumes and forks. `xhigh` joins the efforts. Schema v33 adds the main's effort.
