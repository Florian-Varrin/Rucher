---
name: next
description: 'Next action of a finished Rucher agent (first waiting when none is named): inject, validate, apply, commit or triage. Only when the human asks.'
argument-hint: '[agent] [--text]'
---

<!-- Generated from docs/actions/*.md by pnpm run build. Do not edit. -->

# Next action of an agent

Arguments: $ARGUMENTS

Call `agent_report` with the agent named in the arguments, or without a name for the first agent of "Waiting on supervisor". Show its summary as is, then follow its `Next:` steps; `--text` asks for the text mode they describe. Several matches: ask which one. Nothing waiting: say so in one line.
