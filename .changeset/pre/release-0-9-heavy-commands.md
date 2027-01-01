---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
'@rucher/gui': minor
---

Full test suites, end-to-end tests and large builds reserve their own points with `rucher run -- <command>`, wait for room, then give them back when they end. Agents, orchestrators and sessions are told to use it, and a command of the new `heavy` list of the config is refused without it. A waiting one can be started by hand.
