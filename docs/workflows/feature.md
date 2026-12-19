---
name: feature
steps:
  - kind: plan
  - kind: implement
    via: promote
  - kind: review
    via: spawn
    loop: { back: resume source, rounds: 3, exhausted: promote implement }
    then: inject
---

A feature from its plan to its review: the plan does its own research, then the same agent implements it, keeping what it found; a new reviewer reads the diff before it is applied. Findings go back to the implementer for up to 3 rounds, the reviewer resumed each time; what is still open after them, the reviewer keeps and fixes itself, promoted to implement in the implementer's worktree. A separate research step costs more, since the plan does the research again: launch a research on its own when it brings something, and the plan forked from the main gets its report with the discussion.
