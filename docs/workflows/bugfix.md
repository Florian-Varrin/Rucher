---
name: bugfix
steps:
  - kind: plan
  - kind: implement
    via: promote
  - kind: review
    via: spawn
    loop: { back: resume source }
    then: inject
---

A fix whose cause is known well enough to plan it: plan, implement in a worktree, then an independent review, with findings sent back for up to `autonomy.budget.reviewRounds` rounds.
