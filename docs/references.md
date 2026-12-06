# Briefs and references

A fork sees the conversation. A cold agent (the `research` agent launched with `--cold`, every `review`) does not, so it starts from a **brief**: a mission the main agent writes, plus what the main attaches **by reference**. The main never pastes a report, a spec or a list of findings into a prompt. Carnet assembles the brief, and the agent reads it with `agent_brief`. The text goes from Carnet to the agent and never through the main's context.

## The mission and the attachments

The main passes both to `agent_start`:

- **`mission`:** a few lines in the main's words: the goal, what the discussion settled or ruled out, what to return. It is required for a cold agent (`MISSION_REQUIRED`).
- **`attachments`:** what the agent starts from. Agents are named, and Carnet stores their id, so a later agent with the same name never changes a brief.

| Attachment                                               | In the brief                                                                   |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `{type: 'doc', path}`                                    | a markdown document, stored as a reference of this agent: title, path and size |
| `{type: 'ref', id}`                                      | a reference already recorded: title, path and size                             |
| `{type: 'deliverable', agent, section: 'plan'}`          | that agent's plan as answered, each question beside its answer                 |
| `{type: 'deliverable', agent, section: 'report'}`        | the path and size of that agent's report                                       |
| `{type: 'for_main', agent}`                              | the "For the main" section of that agent's report                              |
| `{type: 'findings', review, n: [..]}`                    | those findings, with the review's target; links them to the agent              |
| `{type: 'notes', ids: [..]}` or `{type: 'notes', query}` | those workspace notes                                                          |

The brief also always holds:

- the **session's reference documents** (below);
- for a **review**, its target: the task, report, worktree, base commit, kept plan and answered questions of the implement agent, or the main range;
- for a **cold agent**, the workspace notes a session start would give (general notes and the session's repos), capped the same way (`RUCHER_MEMORY_MAX_CHARACTERS`).

Documents are never inlined: the agent opens them from their path when its work needs them. What no longer resolves (a deleted file, a closed agent without that section) shows as `(missing)` instead of failing. The first read of a brief logs `briefed` in the journal.

## Reference documents

A reference is a markdown document (a spec, a ticket) attached by path. Carnet stores the file's real path, or, under the run directory, the run directory's own spelling of it, and reads the file live, so an edit shows in the next brief. A rename or merge rewrites that path with the run directory.

- `rucher ref add <file.md>…` attaches documents to the current session: every agent's brief lists them, and each session start lists them (title, path and size), at most ten.
- `rucher ref add <file.md> --agent <name>` attaches one to an open agent only, like a `doc` attachment at its start.
- `rucher ref list` shows them, `rucher ref remove <number|path>` detaches one; it stays in the history (`--all`).
- `ref_list` gives the same list to the main agent and to agents.

When two sessions are merged, the documents follow, and a document both had is kept once.
