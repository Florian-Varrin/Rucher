# promote

An agent continues as another kind: the same agent as a fork, a new agent when cold, the old one closing.

A cold promotion to a read-only kind hands the old agent's sandbox to the new one; to a worktree kind, the sandbox files don't survive: the old agent closes and its sandbox is removed.

<!-- next:option -->

- **{{Kind}} next:** ask what it should do, unless the human said it, then see "Promoting an agent" in the workflow, with `kind: {{kind}}`.

<!-- next:option_server -->

- **{{Kind}} next:** ask what it should do, unless the human said it, then `agent_promote` with `kind: {{kind}}`, and a `mission` when it goes cold: the server continues it, or starts a new agent and closes the old one when cold.

<!-- next:workflow -->

- **{{Kind}} next:** the workflow's next step: `agent_promote` with `kind: {{kind}}`{{worktree}}, then see "Promoting an agent" in the workflow. The task stays: nothing to ask about what it does.

<!-- next:workflow_server -->

- **{{Kind}} next:** the workflow's next step: `agent_promote` with `kind: {{kind}}`{{worktree}}: the server continues it. The task stays: nothing to ask about what it does.

<!-- next:route -->

- **Promote to {{kind}},** the finding is kept for the promoted agent to fix, in {{target}}'s worktree: record `promoted`;
