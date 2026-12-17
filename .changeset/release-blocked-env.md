---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
---

An agent whose environment stops it ends with `agent_done` blocked, giving the cause on one line and what it tried, instead of working around it. It waits in "Waiting on you" as blocked with its cause, not finished, and `agent_step answered` sends it back to work. Schema v30 adds the `blocked` status and the `blocked_cause` column; the protocol's agent view gains `blockedCause`.
