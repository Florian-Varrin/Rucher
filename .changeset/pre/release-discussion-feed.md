---
'@rucher/carnet': minor
'@rucher/cli': patch
---

The changes feed carries discussions: opening or settling one adds a `discussion` change, so `rucher status --watch` repaints even when the agent was already 💬 discussing. Schema v26. Migrations 22 and 23 now build their triggers from a frozen list of sources.
