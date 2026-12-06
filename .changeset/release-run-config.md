---
'@rucher/carnet': minor
'@rucher/cli': minor
---

A kind without its own `run.<kind>` pair runs on the one of the nearest kind it extends, then on `run.default`: a `security-review` runs on `run.review` until `run.security-review` is set. `rucher config check` also reports an invalid kind or workflow.
