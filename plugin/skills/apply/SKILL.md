---
name: apply
description: 'Shortcut of /rucher:finish for an implement agent: apply.'
argument-hint: '[agent]'
disable-model-invocation: true
---

<!-- Generated from docs/kinds/implement.md by pnpm run build. Do not edit. -->

# Apply an implement agent

Arguments: $ARGUMENTS

Run a final action only when the human asked for it. Which agent:

- named: the agent whose name starts with it, when only one does; otherwise ask which one;
- not named, one agent waiting on a final action (`agent_list` shows `→ <action>`): that one;
- several: list them and let the human choose, with `AskUserQuestion` when possible, in no imposed order;
- none: say so in one line.

Only implement agents qualify. `--text` asks for the text mode of questions or findings.

Only when the human asks: `/rucher:apply`, "apply <name>". Follow "Applying a fork" in the workflow. `agent_step applying` warns when a review of the agent is not triaged yet: say so, and go on only if the human confirms.

**Conflict** the main agent can't resolve: revert the partial apply, `agent_step answered` with `next: running` and note `conflict`, then send the fork the new base with `SendMessage`. It rebases its worktree and finishes again.
