# blocked

Every agent: it ended with `agent_done` `blocked: environment`, since its environment kept it from working (a service down, a missing dependency, a port taken, a key absent, a tool failing). It waits on you as 🚧 blocked, not finished, with its cause; the report's `## Blocked` section says what it tried.

<!-- next:blocked -->

**Blocked by its environment: {{cause}}.** Show the human the cause and what the agent tried (the report's Blocked section). Fixing the environment is the human's call: propose the fix, and never work around it in the agent's place. Then ask with `AskUserQuestion`:

- **Resume (Recommended)**, once the environment is fixed: `agent_step answered` (it moves back to running), then `SendMessage` the agent that the environment is fixed and to go on where it stopped.
- **Close:** `agent_step dropped` with the cause as its note.
- **Later:** nothing. The agent stays blocked.

Modify is the question's free text: `agent_step answered`, then `SendMessage` the human's changes with the fix.

<!-- next:blocked_server -->

**Blocked by its environment: {{cause}}.** Show the human the cause and what the agent tried (the report's Blocked section). Fixing the environment is the human's call: propose the fix, and never work around it in the agent's place. Then ask with `AskUserQuestion`:

- **Resume (Recommended)**, once the environment is fixed: `agent_step answered`: it moves back to running, and the server tells it the environment is fixed and to go on where it stopped.
- **Close:** `agent_step dropped` with the cause as its note.
- **Later:** nothing. The agent stays blocked.

Modify is the question's free text: `agent_step answered` with the human's changes as `note`: the server sends them with the fix.
