# spec

What happens to the index a `spec-index` agent handed in. Rucher writes the file, never the session.

<!-- next:loses -->

Accepting loses what follows. Tell the human all of it before you ask:

{{items}}

<!-- next:ask -->

Ask the human with `AskUserQuestion`, after they could read the `## Index` block of {{agent}}'s report:

- **Accept:** call `spec_accept` (name {{agent}}). It writes the index, attaches its folder and closes the agent. Never write the file yourself. When it says the index changed since the agent started, send it back.
- **Send back:** `agent_modify` with what they want changed, then `SendMessage` it to {{agent}}.
- **Close:** `agent_drop`, which writes nothing.

<!-- next:ask_server -->

The index of {{agent}} waits for the human in "Waiting on you", where they accept it, send it back or close it. Never write the file yourself.
