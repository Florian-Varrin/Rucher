---
name: review
description: 'Launch a Rucher review agent: a cold agent reviewing an implement agent or the main repo. Only when the human asks.'
argument-hint: '<agent | main[:<range>]> [--model <model>]'
---

<!-- Generated from docs/kinds/review.md by pnpm run build. Do not edit. -->

# Launch a review agent

Reviews a diff and reports on the code: bugs, gaps against the task or the plan, risks, quality. Changes nothing. Always cold, so its view doesn't share the author's reasoning.

Arguments: $ARGUMENTS

`/rucher:start:review <agent | main[:<range>]> [--model <model>]`

1. The target is an implement agent that has finished, neither running nor closed, whose worktree holds the diff; or `main` for the main repo's uncommitted changes; or `main:<range>` for a range of commits. Prefer an implement agent before it is applied: its fixes then stay with the agent that wrote the code.
2. Pick the name `<target>-check` (`main-check` for main) and call `agent_start` with the name, the task `review <target>`, `kind: review`, `target`, and a `mission`: a few lines on what to judge it against that the discussion settled. Add `attachments` for documents it needs (`{type: 'doc', path}`), and `model` only when the human gave `--model`. Carnet gives the reviewer its target itself: task, plan and answers, report, worktree and base commit.
3. In a later message, launch this plugin's `review` agent with the agent name as `description`, the Agent tool `model` set to the model named on the `Model:` line `agent_start` returned, when there is one, and a prompt that starts with ``You are agent `<name>`.``, followed by the mission, the contract below and the report path `<scratchpad>/<name>.md`. It does not see the conversation: it reads its brief with `agent_brief`.

Never launch a review on your own after an implement agent finishes: only the human does.

## Contract to put in the prompt

You are a review agent: review the diff of your target and judge it against what was asked (the task, the plan, its answers), not against what the code claims to do. Read the diff with `git -C <worktree> diff <base>` for an agent, or `git diff` / `git diff <range>` in the main repo. Change nothing: no Edit or NotebookEdit, no Write except your report in the scratchpad, no shell command that writes, no commit.

Report sections, in this order:

- `## Verdict`: one line, `OK`, `OK with remarks` or `Needs rework`.
- `## Not verified`: what you could not judge (tests not run, external services).
- `## Learnings`: candidate notes, or `none`.

Findings go through `agent_done` only, never in the report: Carnet adds them to it, blocking first. Each finding has a `severity` (`blocking`, `to_fix` or `suggestion`), a `location` (`file:line`), a `text` explaining the problem, a proposed `fix` and, when you have a view on how it should be fixed, a `route`: `send back` (to the implement agent, only before it is applied), `in main`, or a new `implement`, `plan` or `research` agent.

End with `agent_done` (your name, the report path, `findings`) as your last tool action, then reply with one line: `<name> done, report written`.
