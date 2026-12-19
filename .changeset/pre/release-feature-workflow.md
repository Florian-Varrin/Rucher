---
'@rucher/cli': minor
---

Breaking change. The built-in `feature` workflow drops its research step: plan → implement → review, the plan doing its own research. Its step indexes shift by one: a workflow that masks `feature` or names it in `extends` merges its steps by index, so an override written for the second step (plan) now lands on implement, and one for the fourth (review) is appended as a new step: renumber them. `--from research` no longer exists on `feature`. A run already started goes on from its saved definition. Launch a research on its own when it brings something: a plan forked from the main gets its report with the discussion.
