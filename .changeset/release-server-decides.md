---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Breaking change: the server decides and clients only show, so what you are offered on an agent, a finding or a session is what is possible now, and an older client is refused. After a triage, the server launches the agents that fix the findings, or asks you to confirm them.
