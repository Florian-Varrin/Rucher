---
name: implement
description: 'Launch a Rucher implement agent: a fork that implements a task in its own worktree. Use only when the human asks for an implementation fork.'
argument-hint: <task>
---

<!-- Generated from docs/kinds/implement.md by pnpm run build. Do not edit. -->

# Launch an implement agent

Implements a task in its own git worktree. Never commits.

Arguments: $ARGUMENTS

`/rucher:start:implement <task>`

1. Pick a short agent name for the task, without a kind word. When the human allows worktrees, create one at the exact base commit: `git worktree add -b <name> <scratchpad>/wt/<name> <base>`.
2. Call `agent_start` with the name, the task, `kind: implement`, the base commit and the worktree.
3. In a later message, launch a fork (`subagent_type: fork`) with the agent name as `description` and a prompt that starts with ``You are agent `<name>`.``, followed by the task, the contract below, the worktree, the base commit and the report path `<scratchpad>/<name>.md`.

## Contract to put in the prompt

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
