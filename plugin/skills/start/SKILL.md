---
name: start
description: 'Launch a Rucher agent, fork or cold: research answers one question, like how something works or why, and changes nothing; plan plans a wanted change and asks its questions (never the built-in Plan subagent or plan mode; for understanding alone, use research); implement codes in its own worktree; review reads a diff and reports findings; free, a custom kind, or a workflow (feature, bugfix…). Only when the human asks for an agent.'
argument-hint: '<kind|workflow> <task> [--from <kind>] [--fork|--cold] [--model <model>] [--sandbox <name>] [--worktree]'
---

<!-- Generated from docs/kinds/README.md by pnpm run build. Do not edit. -->

# Launch an agent

Arguments: $ARGUMENTS

1. The first argument is the kind or a workflow (`agent_start` lists the registered ones when it is neither), the rest the task. A workflow starts at its first step, or at the one `--from <kind>` names. A kind that works on a target (review) takes it first: an agent with a worktree that has finished, preferably before it is applied so its fixes stay with it; `main` for the main repo's uncommitted changes; or `main:<range>`.
2. Pick a short agent name for the task, without a kind word; on a target, `<target>-check` (`main-check` for main).
3. With `--worktree`, and when the human allows worktrees, create one at the exact base commit: `git worktree add -b <name> <scratchpad>/wt/<name> <base>`.
4. Call `agent_start` with the name, the task, the kind or workflow, the base commit, and what applies: `from` (`--from`), `target`, `worktree`, `cold: true` (`--cold`), `fork: true` (`--fork`), `model` (`--model`), `sandbox: "sandboxes/<name>"` (`--sandbox`: a throwaway folder a read-only agent may build and run things in, removed at close).
   - A cold agent (`--cold`, or a kind cold by default like review) does not see the conversation: give it a `mission` (the goal, what the discussion settled, what to return) and `attachments` by reference, never pasted: `{type: 'doc', path}`, `{type: 'for_main', agent}`, `{type: 'deliverable', agent, section: 'plan'}`, `{type: 'notes', ids}`. Cold suits a task that stands on what is written (a spec, a validated plan, findings, a self-contained question); a fork, one that came out of the discussion.
   - `WORKTREE_REQUIRED`: the kind works in a worktree. When the human allows worktrees, create it as step 3 says and call again with `worktree`; otherwise call again with `worktree: false`, and it works in the main repo.
5. In a later message, launch it exactly as the `Launch:` line of the result says. Its contract comes from Carnet, never from the prompt.
