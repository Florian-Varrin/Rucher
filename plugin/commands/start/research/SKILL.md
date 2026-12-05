---
name: research
description: 'Launch a Rucher research agent (fork, or cold with --cold): answers one question, like how something works or why, and changes nothing. Only when the human asks for an agent.'
argument-hint: '<question> [--cold [--model <model>]] [--sandbox <name>]'
---

<!-- Generated from docs/kinds/research.md by pnpm run build. Do not edit. -->

# Launch a research agent

Answers one precise question by reading the code, the docs or the web. Changes nothing.

Arguments: $ARGUMENTS

`/rucher:start:research <question> [--cold [--model <model>]] [--sandbox <name>]`

1. Pick a short agent name for the task, without a kind word, and call `agent_start` with the name, the question as task, and `kind: research`; with `--cold`, add `cold: true`, and `model` only when the human gave `--model`.
2. In a later message, launch it with the agent name as the Agent tool `description` and a prompt that starts with ``You are agent `<name>`.``, followed by the question, the line ``Your contract and brief: `agent_brief` with your name.`` (the fork also gets its contract from its start hook), the base commit when code matters, and the report path `<scratchpad>/<name>.md`.
   - **Default: a fork** (`subagent_type: fork`), which knows the conversation: what was decided and ruled out.
   - **`--cold`:** this plugin's `research` agent, with web tools, that does not see the conversation. Use it for questions that stand on their own (library docs, an external API). Give `agent_start` a `mission` (a few lines: the question, what the discussion settled, what to return) and `attachments` for what it starts from, never pasted: `{type: 'doc', path}` for a spec, `{type: 'for_main', agent}` for another agent's answer, `{type: 'deliverable', agent, section: 'plan'}` for a plan, `{type: 'notes', ids}` for notes. Its prompt is the mission: its contract is in its agent definition, and it reads the rest with `agent_brief`. Set the Agent tool `model` to the model named on the `Model:` line `agent_start` returned (`sonnet` unless the config says otherwise).
   - **`--sandbox <name>`:** pass `sandbox: "sandboxes/<name>"` to `agent_start`, which creates that empty folder in the workspace's run directory, and give its absolute path in the prompt. The agent may write, install packages and commit in it, and Carnet removes it when the agent closes. Use it when the work needs to build or run something, like a spike.
