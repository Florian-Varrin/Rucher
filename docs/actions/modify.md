# modify

Every agent: the human asks for changes.

<!-- next:option -->

- **Modify:** send the human's changes to the fork with `SendMessage`, and `agent_step answered` with `next: running`. It revises its work and finishes again, possibly with new questions.
