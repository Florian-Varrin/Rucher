---
'@rucher/carnet': minor
'@rucher/cli': minor
---

`RUCHER_HOOK_DEBUG=1` logs what every hook injects, with its size, and `rucher hook debug` sums it per hook. A resumed session gets a one-line summary of its state, and `session_resume_info` gives the rest. Each agent's token use is read from its transcript when it stops and shown by `rucher log`.
