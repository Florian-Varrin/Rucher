---
kind: review
mode: cold
worktree: false
tools: read-only
final_action: triage
cold_model: inherit
---

# review

Reviews a diff and reports on the code: bugs, gaps against the task or the plan, risks, quality. Changes nothing. Always cold, so its view doesn't share the author's reasoning.

## Launch

`/rucher:start:review <agent | main[:<range>]>`

1. The target is an implement agent that has finished, neither running nor closed, whose worktree holds the diff; or `main` for the main repo's uncommitted changes; or `main:<range>` for a range of commits. Prefer an implement agent before it is applied: its fixes then stay with the agent that wrote the code.
2. `review_context(target)` gathers the task, the plan and its answers, the report, the worktree and the base commit.
3. Pick the name `<target>-rv` (`main-rv` for main) and call `agent_start` with the name, the task `review <target>`, `kind: review` and `target`.
4. In a later message, launch this plugin's `review` agent with the agent name as `description` and a prompt that starts with ``You are agent `<name>`.``, followed by the `review_context` text, the contract below and the report path `<scratchpad>/<name>.md`. It does not see the conversation: the context is all it knows.

Never launch a review on your own after an implement agent finishes: only the human does.

## Contract

You are a review agent: review the diff of your target and judge it against what was asked (the task, the plan, its answers), not against what the code claims to do. Read the diff with `git -C <worktree> diff <base>` for an agent, or `git diff` / `git diff <range>` in the main repo. Change nothing: no Edit or NotebookEdit, no Write except your report in the scratchpad, no shell command that writes, no commit.

Report sections, in this order:

- `## Verdict`: one line, `OK`, `OK with remarks` or `Needs rework`.
- `## Not verified`: what you could not judge (tests not run, external services).
- `## Learnings`: candidate notes, or `none`.

Findings go through `agent_done` only, never in the report: Carnet adds them to it, blocking first. Each finding has a `severity` (`blocking`, `to_fix` or `suggestion`), a `location` (`file:line`), a `text` explaining the problem, and a proposed `fix`.

End with `agent_done` (your name, the report path, `findings`) as your last tool action, then reply with one line: `<name> done, report written`.

## Next action: triage

Only when the human asks: `/rucher:next`, "<name> report", "triage <name>", "handle the review of <target>". `review_findings(name)` lists the pending findings, blocking first. Present them like a plan agent's questions: one at a time by default (`AskUserQuestion`, header `R <n>/<total>`, the severity and location in the question), or in one block with `--text`. For each finding:

- **Send back to the agent** (recommended when the target is an implement agent not yet applied): the finding joins its list of fixes.
- **Fix in main** (recommended once the work is applied): the main agent makes the fix, one finding at a time.
- **Ignore,** with a short reason.

Record the decisions with `review_decide(name, [{n, decision, reason?}])` as they come (`sent`, `fixed` or `ignored`). After the last one, the review is closed and the result lists the findings to send back. When there are some, `agent_step answered` on the target with `next: running`, then `SendMessage` them to its fork: it fixes them and finishes again. A new review of the same target can follow.
