---
'@rucher/carnet': minor
'@rucher/cli': minor
---

Workflows chain kinds: `feature` (research → plan → implement → review), `bugfix`, `plan-implement` and `spike` are built in, and yours load in layers like kinds (`~/.config/rucher/workflows/*.md`, the workspace's `workflows/*.md`), with `extends`. Each step names its kind, `via` (`promote` keeps the same agent, `spawn` starts a new one briefed with the deliverable before it), an optional `run` pair, and a single `then` transition, so a run needs no question between steps. A review step's `loop: { back: resume source, rounds }` sends findings back to the same implementer and resumes the same reviewer, for `autonomy.budget.reviewRounds` rounds (3) unless the step sets its own. `/rucher:start <workflow> <task> [--from <kind>]` starts a run, `agent_start` takes `from` and `workflow_run` (`INVALID_WORKFLOW` when it does not fit), and Carnet keeps the runs (schema v21). `rucher workflows list`, `show` and `check` list, resolve and check them. A kind that works in a worktree started without one is refused with `WORKTREE_REQUIRED`; `worktree: false` works in the main repo.
