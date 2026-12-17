# modify

Every agent: the human asks for changes.

<!-- next:option -->

- **Modify,** the question's free text, never one of its options: send the human's changes to the fork with `SendMessage`, and `agent_step answered` with `next: running`. It revises its work and finishes again, possibly with new questions.
