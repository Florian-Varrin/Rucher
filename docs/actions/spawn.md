# spawn

A new agent of another kind starts from this one. The spawning agent keeps waiting for its own gesture.

<!-- next:option -->

- **Spawn {{kind}}:** launch a {{kind}} agent on this one (`/rucher:start {{kind}} <name>`); this agent keeps waiting for its own next action, which comes after.

<!-- next:option_server -->

- **Spawn {{kind}}:** a {{kind}} agent on this one: `launch_propose` with `kind: {{kind}}`, a name, a task, this agent as `target` when the kind takes one, and a `mission` when it runs cold; the human launches the proposal. This agent keeps waiting for its own next action, which comes after.

<!-- next:route -->

- **{{Kind}} agent:** a new {{kind}} agent takes the finding;

<!-- next:workflow -->

- **Spawn {{kind}}:** the workflow's next step: `agent_start` with `workflow_run: {{run}}`, a name and a task{{worktree}}, plus a `mission` when it runs cold. Carnet takes the kind from the run, sets the target when the kind needs one and attaches the open deliverable of the step before; launch it as its `Launch:` line says.

<!-- next:workflow_server -->

- **Spawn {{kind}}:** the workflow's next step: `agent_create` with `workflow_run: {{run}}`, a name and a task{{worktree}}, plus a `mission` when it runs cold. Carnet takes the kind from the run, sets the target when the kind needs one and attaches the open deliverable of the step before; the server runs it.

<!-- next:job -->

- **Spawn {{kind}}:** the job's next step: `agent_start` with `job: {{run}}`, `kind: {{kind}}`, a name and a task{{worktree}}, plus a `mission` when it runs cold. Carnet sets the target when the kind needs one and attaches the open deliverable of the step before; launch it as its `Launch:` line says.

<!-- next:job_server -->

- **Spawn {{kind}}:** the job's next step: `agent_create` with `job: {{run}}`, `kind: {{kind}}`, a name and a task{{worktree}}, plus a `mission` when it runs cold. Carnet sets the target when the kind needs one and attaches the open deliverable of the step before; the server runs it.
