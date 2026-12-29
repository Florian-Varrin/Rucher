---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
---

Large spec files are read in parts, orchestrators and plans get the spec, and a new server session has it from its first message. An invalid index keeps the last valid one in use, and every file it leaves out is reported.
