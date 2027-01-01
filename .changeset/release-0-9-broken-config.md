---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

A mistake in `config.json` or `workspace.json` no longer hides a workspace or puts settings back to their defaults: Rucher goes on with the last valid version and names the error and its line. Settings changes nothing until the file is fixed, then takes it up again without a restart.
