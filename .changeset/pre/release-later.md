---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

A waiting agent can be put off: Later sends it to the end of the queue, and Later after another agent brings it back to the head once that one has handed in or closed (`agent.later`, or the `later` and `later_after` steps of `agent_step`). It takes the pin off a pinned item.
