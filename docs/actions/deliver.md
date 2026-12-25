# deliver

An agent whose `deliver` sends its worktree elsewhere than applied in the main repo ([agents](../agents.md#how-far-the-code-goes-deliver)): kept as is at level `isolated`, or committed on its own branch, then pushed and opened as a PR, on target `own`. The main runs each step after the human's gesture; the agent never commits or pushes. In the parts, `{{agent}}`, `{{worktree}}`, `{{branch}}` and `{{base}}` come single-quoted, one shell word each.

<!-- next:keep -->

This agent's deliver stops at its worktree: nothing is applied or committed, and its branch stays (`rucher sessions clean` keeps it). The summary showed what was done. Ask with `AskUserQuestion`, unless the human's words already chose:

<!-- next:option -->

- **Commit on its branch:** the steps under "Commit on its branch" below.

<!-- next:commit -->

This agent's work goes on its own branch {{branch}}, never applied in the main repo. The summary showed what was done. Ask with `AskUserQuestion`, unless the human's words already chose:

<!-- next:steps -->

**Commit on its branch:**

1. Run typecheck and tests in the worktree `{{worktree}}`, and audit the comments.
2. Present the check results, how to test, and the report's one-line commit message.
3. Check `git -C {{worktree}} branch --show-current` gives {{branch}}, then `git -C {{worktree}} add -A` and `rucher report {{agent}} --commit-message | git -C {{worktree}} commit -F -`. A message the human changed goes on stdin the same way, never inside the command line.
4. `agent_step committed` with the sha, and sort its Learnings ([Memory](../workflow.md#memory)). At level `commit` the agent closes and the branch stays for the human; at level `pr` it waits for the push.

<!-- next:push -->

{{agent}} is committed on its own branch {{branch}}. Ask with `AskUserQuestion`, the branch and the base {{base}} in the question:

- **Push and open the PR (Recommended):** both steps below.
- **Push only:** step 1; the PR comes at the next `/rucher:next`.
- **Not yet:** it stays waiting.

1. `git -C {{worktree}} push -u origin {{branch}}`, then `agent_step pushed`.
2. `rucher report {{agent}} --pr-body | gh pr create --base {{base}} --head {{branch}} --title "$(rucher report {{agent}} --commit-message)" --body-file -`, then `agent_step pr` with the PR URL as `link`: the agent closes. Give the human the URL.

<!-- next:pr -->

The branch {{branch}} of {{agent}} is pushed. Ask with `AskUserQuestion`, the branch and the base {{base}} in the question:

- **Open the PR (Recommended):** `rucher report {{agent}} --pr-body | gh pr create --base {{base}} --head {{branch}} --title "$(rucher report {{agent}} --commit-message)" --body-file -`, then `agent_step pr` with the PR URL as `link`: the agent closes. Give the human the URL.
- **Not yet:** it stays waiting.
