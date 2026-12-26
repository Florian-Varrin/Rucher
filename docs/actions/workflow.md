# workflow

An agent in a workflow run: the run's next step leads its options, the other `then` steps follow as alternatives, and a loop step sends work back and forth between the same two agents. See [workflows](../workflows.md).

<!-- next:alternatives -->

Alternatives, off the workflow, behind More options (e) in a second `AskUserQuestion`; a promotion to another kind takes the agent out of its run:

<!-- next:worktree -->

, in a worktree when the human allows one (without it, `ISOLATION_REQUIRED` gives the `git worktree add` command), or `isolated: false`

<!-- next:worktree_server -->

, in a worktree the server makes (`repo` names it when the workspace has several repos), or `isolated: false` when the human wants none

<!-- next:ask -->

The agent it waited on is closed. Ask with `AskUserQuestion`, unless the human's words already chose:

<!-- next:back -->

- **Back to {{agent}}:** the workflow's loop, round {{round}} of {{rounds}} sent back: `agent_step answered` on {{agent}} with `next: running`, then `SendMessage` it to check again what changed since its work was sent back. It sends work back again while rounds are left.

<!-- next:back_server -->

- **Back to {{agent}}:** the workflow's loop, round {{round}} of {{rounds}} sent back: `agent_step answered` on {{agent}} with `next: running`: the server has it check again what changed since its work was sent back. It sends work back again while rounds are left.

<!-- next:waiting -->

Waits for {{agent}} to rework what it was sent, round {{round}} of {{rounds}}: once {{agent}} finishes, its own next step resumes this agent. Nothing to do here until then. Once {{agent}} is closed, this agent offers Back itself.

<!-- next:next -->

Workflow run {{run}} goes on with its next step:

<!-- next:next_job -->

Job {{run}} goes on with its next step:
