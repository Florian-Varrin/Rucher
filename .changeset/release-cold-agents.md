---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Plan and implement agents can run cold, without the conversation, with `--cold`: they run as the `rucher:plan` and `rucher:implement` agents, start from their brief and carry their contract in their definition; `--fork` launches a fork. Research and plan default to a fork, review defaults to cold (`--fork` launches a fork), and implement stays a fork by default for now. Promoting an agent into a cold kind starts it again as the same Carnet agent, with its previous report attached.
