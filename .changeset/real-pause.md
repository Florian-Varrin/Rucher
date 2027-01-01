---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Pausing an agent now really pauses it: it gives its points back, shows ⏸ and `paused`, and only you, your session or the orchestrator of its job start it again, with Resume or a message. Neither free room nor a restart of the server does. `/agent:stop` and `/job:stop` are now `/agent:pause` and `/job:pause`, with `/agent:resume` and `/job:resume` beside them. Waiting for a permission shows 🔐, and waiting for an answer ❓.
