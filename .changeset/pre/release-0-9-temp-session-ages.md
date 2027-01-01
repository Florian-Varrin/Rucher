---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Temporary sessions stay in the lists longer: they are folded after 2 active days instead of 1, and hidden after 4 instead of 3. A config that sets only `sessions.age.tmp.dormant` to `2` must now set `past` to `1` too.
