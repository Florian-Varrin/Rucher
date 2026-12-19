# promote

The same agent continues as another kind.

<!-- next:option -->

- **{{Kind}} next:** ask what it should do, unless the human said it, then see "Promoting an agent" in the workflow, with `kind: {{kind}}`.

<!-- next:option_server -->

- **{{Kind}} next:** ask what it should do, unless the human said it, then `agent_promote` with `kind: {{kind}}`, and a `mission` when it continues cold: the server continues it.

<!-- next:workflow -->

- **{{Kind}} next:** the workflow's next step: `agent_promote` with `kind: {{kind}}`{{worktree}}, then see "Promoting an agent" in the workflow. The task stays: nothing to ask about what it does.

<!-- next:workflow_server -->

- **{{Kind}} next:** the workflow's next step: `agent_promote` with `kind: {{kind}}`{{worktree}}: the server continues it. The task stays: nothing to ask about what it does.

<!-- next:route -->

- **Promote to {{kind}},** this agent keeps the finding and fixes it once promoted, in {{target}}'s worktree: record `promoted`;
