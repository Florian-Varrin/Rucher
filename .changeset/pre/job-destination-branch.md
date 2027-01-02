---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Ask a session of the Rucher server to have a job deliver to a branch of its own, such as a new one from `develop`: its agents and reviews read that branch's folder, and their work is applied and committed there, never in your checkout unless that is the one. Nothing is merged or pushed by itself. The app shows where the work lands.
