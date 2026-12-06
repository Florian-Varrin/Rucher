# apply

The agent handed in a worktree to apply, then to commit once tested. `apply` is also a `then` step.

<!-- next:ask -->

The summary showed what was done. Ask with `AskUserQuestion`, unless the human's words already chose:

<!-- next:option -->

- **Apply:** the steps under "Apply" below.

<!-- next:steps -->

**Apply:**

1. `agent_step applying`. The Main line names the agent and leaves it out of "Waiting on you". It warns when a review of the agent is not triaged yet: say so, and go on only if the human confirms.
2. Diff the worktree (`git add -N` for new files), `git apply -3` into the main repo, uncommitted. Resolve conflicts.
3. Run typecheck and tests in the main repo. Audit the comments.
4. Present only the check results, how to test, the open questions with recommendations, and a one-line commit message: the summary already showed what was done.
5. `agent_step applied`: the agent moves to 🧪 test, first in "Waiting on you". `tested` is optional: it logs the test and keeps the agent on test until the commit.

**Conflict** the main agent can't resolve: revert the partial apply, `agent_step answered` with `next: running` and note `conflict`, then send the fork the new base with `SendMessage`. It rebases its worktree and finishes again.

<!-- next:commit -->

**Tested:** when the agent is on 🧪 test, the human has tested the applied work. Ask with `AskUserQuestion`:

- **Commit (Recommended):** with the report's commit message, after checking the branch, then `agent_step committed` with the sha (it closes the agent and clears its Main line), sort its Learnings ([Memory](../workflow.md#memory)), and remove the worktree and its branch. Free text can change the message.
- **Not yet:** nothing, it stays on test.
