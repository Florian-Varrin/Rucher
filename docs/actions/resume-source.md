# resume source

The work goes back to the agent this one works on, while that agent is not applied yet.

<!-- next:option -->

- **Send back to {{target}}:** `agent_step answered` on {{target}} with `next: running`, then `SendMessage` it what to rework: it finishes again.

<!-- next:option_server -->

- **Send back to {{target}}:** `agent_step answered` on {{target}} with `next: running` and what to rework as `note`: the server sends it the note, and it finishes again.

<!-- next:route -->

- **Send back to {{target}},** only while it is not applied: the finding joins its list of fixes;

<!-- next:workflow -->

- **Send back to {{target}}:** round {{round}} of {{rounds}}, `agent_step sent_back` on {{agent}}, with what to rework as `note` when the human adds something. It returns the message for {{target}}, which is back at work: `SendMessage` it that message. {{agent}} waits on {{target}}, then the loop goes on.

<!-- next:workflow_server -->

- **Send back to {{target}}:** round {{round}} of {{rounds}}, `agent_step sent_back` on {{agent}}, with what to rework as `note` when the human adds something: the server sends {{target}} the report and the note, and {{agent}} waits on it.
