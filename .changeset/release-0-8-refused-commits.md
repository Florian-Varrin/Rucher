---
'@rucher/cli': minor
---

internal: A commit refused by a hook in the middle of a job no longer waits 10 minutes: once the last step ends, what the orchestrator leaves goes to the session, then to you. Saying yes to a commit no longer brings a needless "Waiting on you" while it is made.
