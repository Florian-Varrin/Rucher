# modify

Every agent: the human asks for changes.

<!-- next:option -->

- **Modify** (the question's free text): `agent_step answered` with `next: running`, then `SendMessage` the human's changes to the fork. It revises its work and finishes again, possibly with new questions.

<!-- next:option_server -->

- **Modify** (the question's free text): `agent_modify` with the human's changes: the server sends them to the agent, which revises its work and finishes again, possibly with new questions.
