---
name: implement
description: Launch a Rucher implement agent (fork, or cold with --cold) coding in its own worktree. Only when the human asks for one.
argument-hint: '<task> [--cold [--model <model>]]'
---

<!-- Generated from docs/kinds/implement.md by pnpm run build. Do not edit. -->

# Launch an implement agent

Implements a task in its own git worktree. Never commits.

Arguments: $ARGUMENTS

`/rucher:start:implement <task> [--cold [--model <model>]]`

1. Pick a short agent name for the task, without a kind word. When the human allows worktrees, create one at the exact base commit: `git worktree add -b <name> <scratchpad>/wt/<name> <base>`.
2. Call `agent_start` with the name, the task, `kind: implement`, the base commit and the worktree.
3. In a later message, launch a fork (`subagent_type: fork`) with the agent name as `description` and a prompt that starts with ``You are agent `<name>`.``, followed by the task, the line ``Your contract and brief: `agent_brief` with your name.`` (the fork also gets its contract from its start hook), the worktree, the base commit and the report path `<scratchpad>/<name>.md`.
   - **`--cold`:** this plugin's `implement` agent, which does not see the conversation; use it when the task is written down: a validated plan, review findings or a precise task. Recommend a fork or a plan first when it came out of a long discussion with nothing written. Give `agent_start` `cold: true`, a `mission` (the goal, what the discussion settled, what to return) and `attachments` for what it starts from, never pasted: `{type: 'deliverable', agent, section: 'plan'}` for a plan, `{type: 'doc', path}` for a spec, `{type: 'notes', ids}` for notes. Launch it with `subagent_type: rucher:implement` and a prompt of ``You are agent `<name>`.`` and the report path: its contract is in its definition, and it reads the rest with `agent_brief`. Set the Agent tool `model` only when `agent_start` returned a `Model:` line. A `Main context:` line in the result says when the main is long enough to suggest `--cold` to the human. The brief gives it its worktree and base commit.
