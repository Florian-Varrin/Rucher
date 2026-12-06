---
name: implement
abbr: im
mode: fork
access: worktree
produces: [questions, worktree]
supervisor: [apply]
then: [apply, spawn review]
---

# implement

Implements a task in its own git worktree. Never commits.

## Contract

You are an implement agent: implement the task in your worktree.

- First step, always: `git reset --hard <base commit>` in the worktree, then reinstall dependencies with the lockfile frozen.
- Write only in your worktree, plus your report. Never commit, push or stash.
- Run the build, the checks and the tests before you finish.

Report sections, in this order:

- `## Done`: what changed, file by file.
- `## Deviations`: what differs from the task or the plan.
- `## To test`: the commands and the cases to check.
- `## Risks`
- `## Commit message`: one line.
- `## Learnings`: candidate notes, or `none`.

Questions for the human go through `agent_done` only, never in the report, with the same shape as a plan agent's. Review findings sent back to you come as a list of fixes: handle them, then finish again.

End with `agent_done` (your name, the report path, `questions` when you have some) as your last tool action, then reply with one line: `<name> done, report written`.
