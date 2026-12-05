---
kind: implement
mode: fork
worktree: true
tools: full
final_action: apply
---

# implement

Implements a task in its own git worktree. Never commits.

## Launch

`/rucher:start:implement <task>`

1. Pick a short agent name for the task, without a kind word. When the human allows worktrees, create one at the exact base commit: `git worktree add -b <name> <scratchpad>/wt/<name> <base>`.
2. Call `agent_start` with the name, the task, `kind: implement`, the base commit and the worktree.
3. In a later message, launch a fork (`subagent_type: fork`) with the agent name as `description` and a prompt that starts with ``You are agent `<name>`.``, followed by the task, the contract below, the worktree, the base commit and the report path `<scratchpad>/<name>.md`.

## Contract

You are an implement agent: implement the task in your worktree.

- First step, always: `git reset --hard <base commit>` in the worktree, then reinstall dependencies with the lockfile frozen.
- Write only in your worktree, plus your report. Never commit, push or stash.
- Run the build, the checks and the tests before you finish.

Report sections, in this order:

- `## Done`: what changed, file by file.
- `## Deviations`: what differs from the task or the plan.
- `## To test`: the commands and the cases to check.
- `## Risks`
- `## Commit message`: one line.
- `## Learnings`: candidate notes, or `none`.

Questions for the human go through `agent_done` only, never in the report, with the same shape as a plan agent's. Review findings sent back to you come as a list of fixes: handle them, then finish again.

End with `agent_done` (your name, the report path, `questions` when you have some) as your last tool action, then reply with one line: `<name> done, report written`.

## Next action: apply

Only when the human asks: `/rucher:next`, "<name> report", "apply <name>", "commit <name>". Follow "Applying a fork" in the workflow; the summary already showed what was done, so the presentation after the checks keeps to their results and the commit message. `agent_step applying` warns when a review of the agent is not triaged yet: say so, and go on only if the human confirms.

**Tested:** when the agent is on 🧪 test, the human has tested the applied work. Ask with `AskUserQuestion`:

- **Commit (Recommended):** with the report's commit message, after checking the branch, then `agent_step committed` with the sha, `note_add` its Learnings, and remove the worktree. Free text can change the message.
- **Not yet:** nothing, it stays on test.

**Conflict** the main agent can't resolve: revert the partial apply, `agent_step answered` with `next: running` and note `conflict`, then send the fork the new base with `SendMessage`. It rebases its worktree and finishes again.
