---
name: implement
description: 'Launch a Rucher implement agent: a fork coding in its own worktree. Only when the human asks for one.'
argument-hint: <task>
---

<!-- Generated from docs/kinds/implement.md by pnpm run build. Do not edit. -->

# Launch an implement agent

Implements a task in its own git worktree. Never commits.

Arguments: $ARGUMENTS

`/rucher:start:implement <task>`

1. Pick a short agent name for the task, without a kind word. When the human allows worktrees, create one at the exact base commit: `git worktree add -b <name> <scratchpad>/wt/<name> <base>`.
2. Call `agent_start` with the name, the task, `kind: implement`, the base commit and the worktree.
3. In a later message, launch a fork (`subagent_type: fork`) with the agent name as `description` and a prompt that starts with ``You are agent `<name>`.``, followed by the task, the line ``Your contract and brief: `agent_brief` with your name.`` (the fork also gets its contract from its start hook), the worktree, the base commit and the report path `<scratchpad>/<name>.md`.
