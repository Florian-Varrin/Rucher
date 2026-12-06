---
name: feature
steps:
  - kind: research
  - kind: plan
    via: promote
  - kind: implement
    via: promote
  - kind: review
    via: spawn
    loop: { back: resume source }
    then: inject
---

A feature from its question to its review: the same agent researches, plans and implements, keeping what it found; a new reviewer reads the diff before it is applied. Findings go back to the implementer for up to `autonomy.budget.reviewRounds` rounds, the reviewer resumed each time; what is left is fixed in the main.
