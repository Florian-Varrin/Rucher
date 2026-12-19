# resume source

The work goes back to the agent this one works on, while that agent is not applied yet.

<!-- next:option -->

- **Send back to {{target}}:** `agent_step answered` on {{target}} with `next: running`, then `SendMessage` it what to rework: it finishes again.

<!-- next:option_server -->

- **Send back to {{target}}:** `agent_step answered` on {{target}} with `next: running` and what to rework as `note`: the server sends it the note, and it finishes again.

<!-- next:route -->

- **Send back to {{target}},** only while it is not applied: the finding joins its list of fixes;
