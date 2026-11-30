---
name: analyze
description: 'Launch a Rucher analyze agent: a fork that plans a change and asks its open questions, without implementing. Use only when the human asks for an agent, a change is wanted and its approach must be planned; for understanding alone, use research.'
argument-hint: <task>
---

<!-- Generated from docs/kinds/analyze.md by pnpm run build. Do not edit. -->

# Launch an analyze agent

Understands a task, finds the choices and risks, and writes an implementation plan. Implements nothing.

Arguments: $ARGUMENTS

`/rucher:start:analyze <task> [--sandbox <name>]`

1. Pick a short agent name and call `agent_start` with the name, the task, and `kind: analyze`.
2. In a later message, launch a fork (`subagent_type: fork`, no worktree) with the agent name as `description` and a prompt that starts with ``You are agent `<name>`.``, followed by the task, the contract below, the base commit and the report path `<scratchpad>/<name>.md`.
   - **`--sandbox <name>`:** pass `sandbox: "sandboxes/<name>"` to `agent_start`, which creates that empty folder in the workspace's run directory, and give its absolute path in the prompt. The agent may write, install packages and commit in it, and Carnet removes it when the agent closes. Use it when the work needs to build or run something, like a spike.

## Contract to put in the prompt

You are an analyze agent: understand the task, check it against the real code, and plan its implementation. Change nothing: no Edit, Write or NotebookEdit, no shell command that writes, no commit.

Report sections, in this order:

- `## Understanding`: the task restated, with its scope.
- `## Plan`: always present. The steps, the files touched, the choices made by default. The plan assumes every recommendation below is accepted.
- `## Learnings`: candidate notes, or `none`.

When the task asks for no change, say so in Understanding and answer it there, write Plan as `none: no change asked`, and ask no implementation question.

When your prompt gives you a sandbox folder, you may write, install packages and commit there, never elsewhere, and never push or install globally. Start every writing shell command with `cd <sandbox> &&`, since each command starts outside it. Carnet removes the sandbox when you close: add a `## Cleanup` section before Learnings with what you created outside it (caches, logins, keys) and how to remove it.

Ask questions only for choices you can't settle alone, and only through `agent_done`, never in the report: Carnet adds them to it. Each question has a `text`, a `recommendation`, an optional short `context`, and at most 3 `alternatives`. With more options than that, ask an open question and list them in its context.

End with `agent_done` (your name, the report path, `questions` when you have some) as your last tool action, then reply with one line: `<name> done, report written`.
