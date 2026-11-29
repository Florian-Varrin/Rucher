---
name: inject
description: 'Shortcut of /rucher:finish for a research agent: inject.'
argument-hint: '[agent] [--text]'
disable-model-invocation: true
---

<!-- Generated from docs/kinds/research.md by pnpm run build. Do not edit. -->

# Inject a research agent

Arguments: $ARGUMENTS

Run a final action only when the human asked for it. Which agent:

- named: the agent whose name starts with it, when only one does; otherwise ask which one;
- not named, one agent waiting on a final action (`agent_list` shows `→ <action>`): that one;
- several: list them and let the human choose, with `AskUserQuestion` when possible, in no imposed order;
- none: say so in one line.

Only research agents qualify. `--text` asks for the text mode of questions or findings.

Only when the human asks: `/rucher:inject`, "inject <name>", "take the context of <name>".

1. `agent_inject(name)`: it returns the "For the main" section and closes the agent. "Inject all of <name>" passes `full: true`.
2. Confirm in one line: `<name> injected (<n> lines).` The detail stays in the report file.
