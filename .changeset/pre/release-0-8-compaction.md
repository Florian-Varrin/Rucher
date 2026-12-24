---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Agents survive a compaction better: a read-only agent keeps a notes file, is told once to bring it up to date before a compaction, and every agent is told what to read again after one. The agent's row and its report say how often it was compacted, and its context turns amber when it is nearly full.
