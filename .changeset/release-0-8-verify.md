---
'@rucher/protocol': minor
'@rucher/carnet': minor
'@rucher/cli': minor
---

New kind `verify`: it tests the applied work, fixes the small things and sends the big ones back. Implement agents test only what they change, and `apply.check` runs before Rucher commits.
