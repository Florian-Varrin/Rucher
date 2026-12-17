---
'@rucher/protocol': minor
'@rucher/cli': patch
---

Breaking change. The `server.status` result lists `sessions` as `{ id, name }` objects instead of id strings, and `rucher server status` prints each session's name, or its id when it has none. The server now sends the Agent SDK its settings at initialize, which removes the settings deprecation warning at each start. `rucher config show` prints a `run.<kind>` key that sets only a model as `<model> (harness from the level below)` instead of `undefined/<model>`.
