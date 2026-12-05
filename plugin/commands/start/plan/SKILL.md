---
name: plan
description: 'Launch a Rucher plan agent (fork, or cold with --cold; never the built-in Plan subagent or plan mode): plans a wanted change and asks its questions; for understanding alone, use research. Only when the human asks for an agent.'
argument-hint: '<task> [--cold [--model <model>]] [--sandbox <name>]'
---

<!-- Generated from docs/kinds/plan.md by pnpm run build. Do not edit. -->

# Launch a plan agent

Understands a wanted change, finds the choices and risks, and writes an implementation plan. Implements nothing. A Rucher fork, never Claude Code's built-in Plan subagent or plan mode.

Arguments: $ARGUMENTS

`/rucher:start:plan <task> [--cold [--model <model>]] [--sandbox <name>]`

1. Pick a short agent name for the task, without a kind word, and call `agent_start` with the name, the task, and `kind: plan`.
2. In a later message, launch a fork (`subagent_type: fork`, never `Plan`, no worktree) with the agent name as `description` and a prompt that starts with ``You are agent `<name>`.``, followed by the task, the line ``Your contract and brief: `agent_brief` with your name.`` (the fork also gets its contract from its start hook), the base commit and the report path `<scratchpad>/<name>.md`.
   - **`--cold`:** this plugin's `plan` agent, which does not see the conversation; use it when the task stands on what is written (a spec, a research, notes) more than on the discussion. Give `agent_start` `cold: true`, a `mission` (the goal, what the discussion settled, what to return) and `attachments` for what it starts from, never pasted: `{type: 'doc', path}` for a spec, `{type: 'for_main', agent}` for a research, `{type: 'notes', ids}` for notes. Launch it with `subagent_type: rucher:plan` and a prompt of ``You are agent `<name>`.`` and the report path: its contract is in its definition, and it reads the rest with `agent_brief`. Set the Agent tool `model` only when `agent_start` returned a `Model:` line. A `Main context:` line in the result says when the main is long enough to suggest `--cold` to the human.
   - **`--sandbox <name>`:** pass `sandbox: "sandboxes/<name>"` to `agent_start`, which creates that empty folder in the workspace's run directory, and give its absolute path in the prompt. The agent may write, install packages and commit in it, and Carnet removes it when the agent closes. Use it when the work needs to build or run something, like a spike.
