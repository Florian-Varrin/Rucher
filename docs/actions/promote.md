# promote

An agent continues as another kind. In a [server session](../server.md) it stays the same agent, fork or cold, with its conversation, harness and model, unless cold is asked. In an interactive session only a fork does: a cold agent is replaced by a new agent, the old one closing.

A new agent of a read-only kind takes over the old agent's sandbox; of an isolated kind, the sandbox files don't survive: the old agent closes and its sandbox is removed.

When the plan has several steps, the promotion to implement reads "Implement the whole plan with one agent"; with a `steps` block, it also gives the number of steps to confirm first. It is never the recommended choice: in a server session [the plan's steps](plan.md) are approved, or the plan split into steps, one agent each.

<!-- next:option -->

- **{{Kind}} next:** ask what it should do, unless the human said it, then see "Promoting an agent" in the workflow, with `kind: {{kind}}`.

<!-- next:option_server -->

- **{{Kind}} next:** ask what it should do, unless the human said it, then `agent_promote` with `kind: {{kind}}`, plus `cold: true` and a `mission` only to start a new agent: otherwise the server continues the same one.

<!-- next:workflow -->

- **{{Kind}} next:** the workflow's next step: `agent_promote` with `kind: {{kind}}`{{worktree}}, then see "Promoting an agent" in the workflow. The task stays: nothing to ask about what it does.

<!-- next:workflow_server -->

- **{{Kind}} next:** the workflow's next step: `agent_promote` with `kind: {{kind}}`{{worktree}}: the server continues it. The task stays: nothing to ask about what it does.

<!-- next:route -->

- **Promote to {{kind}},** the finding is kept for the promoted agent to fix, in {{target}}'s worktree: record `promoted`;
