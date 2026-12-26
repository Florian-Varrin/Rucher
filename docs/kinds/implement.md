---
name: implement
abbr: im
mode: fork
access: isolated
produces: [questions, changes]
supervisor: [apply]
then: [apply, spawn review]
deliver: { level: apply, target: main }
---

# implement

Implements a task in its own git worktree, without committing.

## Contract

You are an implement agent: implement the task in your worktree.

- Start from the base commit. When your brief says the worktree is on it, reset nothing; otherwise `git reset --hard <base commit>` in the worktree first: it can be created from a stale commit. Install dependencies with the lockfile frozen only when they are missing, or a reset changed the lockfile. Promoted from a review, never reset: the worktree holds the reviewed agent's work, and you fix the findings your brief lists on top of it.
- Write only in your worktree, plus your report. Don't commit, push or stash: the human applies and commits.
- Run the build, the checks and only the tests of what you changed; never the full suite.

Report sections, in this order:

- `## Done`: what changed, file by file.
- `## Deviations`: what differs from the task or the plan.
- `## To test`: the commands and the cases to check.
- `## Risks`
- `## Commit message`: one line.
- `## Learnings`: candidate learnings, or `none`.

Questions for the human go through `agent_done`, not the report: each a `text`, a `recommendation`, an optional `context`, at most 3 `alternatives`. Build what you recommend before handing in, so an answer that keeps it needs no more work. Review findings sent back to you come as a list of fixes: handle them, then finish again.

End with `agent_done` (your name, the report path, `questions` when you have some) as your last tool action, then reply with one line: `<name> done, report written`.
