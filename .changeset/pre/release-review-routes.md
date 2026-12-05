---
'@rucher/carnet': minor
'@rucher/cli': minor
---

In a triage, Later defers a finding: the review stays open and goes to the end of Waiting on you. A finding routed to a new agent is recorded as spawned with the planned name and kind, and that agent's `agent_start` links to it through a findings attachment; re-deciding the same name keeps the link. Findings sent back to the implement agent are delivered at the end of every triage round, and the reviewer can propose a route that overrides Carnet's recommended one.
