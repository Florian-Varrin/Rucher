---
'@rucher/carnet': minor
'@rucher/cli': minor
---

A review can be promoted to implement to fix the findings it kept: triage routes a finding `promote implement`, recorded as `promoted`, and the promoted reviewer takes over the reviewed agent's worktree and base, the reviewed agent being closed (refused while it still runs). A cold reviewer is replaced by a new cold implement agent that gets its report and kept findings, not its conversation. A workflow loop's `exhausted` step is taken only when the rounds are spent with findings still open; the built-in `feature` review step loops `back: resume source, rounds: 3, exhausted: promote implement`.
