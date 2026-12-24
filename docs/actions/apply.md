# apply

The agent handed in a worktree to apply, then to commit once tested. `apply` is also a `then` step. When its worktree holds no uncommitted change, no untracked file and no commit since its base, Apply is not offered: the `nothing` part says why, and Close is recommended, or Resume (`resume`) when the questions the agent asked are now answered: it has not read the answers. An implement agent with changes leads with Resume too, Apply right below it, when one of those answers is not its recommendation (case, outer spaces and a final `(Recommended)` aside): its work does not follow that answer. In a workflow run, the run's own step is the one right below Resume. Once committed, the answers no longer count.

<!-- next:ask -->

The summary showed what was done. Ask with `AskUserQuestion`, unless the human's words already chose:

<!-- next:nothing -->

**Nothing to apply:** the agent ended with no change and no commit in its worktree. Say so in the question.

<!-- next:resume -->

- **Resume:** `agent_step answered` with `next: running`, then `SendMessage` the answers to the agent (`agent_questions` lists them): it goes on with its task.

<!-- next:resume_server -->

- **Resume:** `agent_modify` with the answers (`agent_questions` lists them): the server sends them to the agent, which goes on with its task.

<!-- next:option -->

- **Apply:** the steps under "Apply" below.

<!-- next:steps -->

**Apply:** the work lands uncommitted in the main repo, where the human tests it.

1. `agent_step applying`. It warns when a review of the agent is not triaged yet: say so, and go on only if the human confirms.
2. Diff the worktree (`git add -N` for new files) and `git apply -3` it into the main repo, uncommitted; resolve conflicts.
3. Run typecheck and tests in the main repo, and audit the comments.
4. Present the check results, how to test, the open questions with recommendations, and a one-line commit message; the summary already showed what was done.
5. `agent_step applied`: the agent moves to 🧪 test, first in "Waiting on the user". `tested` is optional: it logs the test and keeps the agent on test until the commit.

**A conflict you can't resolve:** revert the partial apply, `agent_step answered` with `next: running` and note `conflict`, then `SendMessage` the fork the new base: it rebases and finishes again.

<!-- next:steps_server -->

**Apply:** the work lands uncommitted in the main repo, where the human tests it.

1. `agent_step applying`. It warns when a review of the agent is not triaged yet: say so, and go on only if the human confirms.
2. Diff the worktree (`git add -N` for new files) and `git apply -3` it into the main repo, uncommitted; resolve conflicts.
3. Run typecheck and tests in the main repo, and audit the comments.
4. Present the check results, how to test, the open questions with recommendations, and a one-line commit message; the summary already showed what was done.
5. `agent_step applied`: the agent moves to 🧪 test, first in "Waiting on the user". `tested` is optional: it logs the test and keeps the agent on test until the commit.

**A conflict you can't resolve:** revert the partial apply, then `agent_step answered` with `next: running` and the conflict and the new base as `note`: the server sends the note to the agent, which rebases and finishes again.

<!-- next:now -->

**Deliver commit:** this agent goes up to the commit. Instead of step 5, ask with `AskUserQuestion`:

- **Commit now (Recommended):** with the report's commit message (free text can change it), after checking the branch; then `agent_step committed` with the sha: it closes, and Carnet removes its worktree and its branch; then sort its Learnings ([Memory](../workflow.md#memory)).
- **Test first:** `agent_step applied`: it moves to 🧪 test, and Commit comes once tested.

<!-- next:commit -->

**Tested:** the human has tested the applied work. Ask with `AskUserQuestion`:

- **Commit (Recommended):** with the report's commit message (free text can change it), after checking the branch; then `agent_step committed` with the sha: it closes, and Carnet removes its worktree and its branch; then sort its Learnings ([Memory](../workflow.md#memory)).
- **Not yet:** it stays on test.
