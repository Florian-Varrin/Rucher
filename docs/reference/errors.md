# Error codes

A refused command prints `error: <message>`, often with a hint on the next line, and exits 1. A refused MCP tool call returns the same message with its code, so the agent can react. For what to do when something looks stuck rather than refused, see [troubleshooting.md](../troubleshooting.md).

## Workspaces

| Code                              | When                                                                                                                                                           | What to do                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `NO_WORKSPACE`                    | no workspace resolves: no `--ws`, no `RUCHER_WS`, not in a run directory, and no terminal to pick one; for the MCP tools, a conversation outside any workspace | pass `--ws <name>`, or start the session with `rucher new`                          |
| `WORKSPACE_NOT_FOUND`             | the name given has no definition                                                                                                                               | `rucher ws list`                                                                    |
| `WORKSPACE_EXISTS`                | `ws create` with a name already used                                                                                                                           | pick another name                                                                   |
| `WORKSPACE_NAME_INVALID`          | a name outside `[a-z0-9-]+`                                                                                                                                    | rename                                                                              |
| `WORKSPACE_INSTRUCTIONS_CONFLICT` | the definition holds both `CLAUDE.md` and `AGENTS.md`                                                                                                          | remove the file the message names                                                   |
| `RUN_DIRECTORY_FILE_CONFLICT`     | a hand-written file in the run directory has the name of a copy rendering would write                                                                          | move that file away; the run directory is never edited by hand                      |
| `REPO_NOT_FOUND`                  | `ws add` with a path that does not exist, `ws remove` with a repo not in the workspace, or a note's repo not in it                                             | check the path or the repo name (`rucher ws show`)                                  |
| `REPO_NAME_TAKEN`                 | two repos of a workspace would share a name                                                                                                                    | set a distinct `name` for one of them in `workspace.json` (`rucher ws edit --json`) |

## Sessions

| Code                    | When                                                              | What to do                                            |
| ----------------------- | ----------------------------------------------------------------- | ----------------------------------------------------- |
| `NO_SESSION`            | a tool can't tell which Claude Code session it runs in            | pass `session`, or start the session with `rucher`    |
| `SESSION_NOT_FOUND`     | no session with that name, id or id prefix in the workspace       | `rucher sessions --all`                               |
| `SESSION_AMBIGUOUS`     | an id prefix matches several sessions                             | give more characters                                  |
| `SESSION_EXISTS`        | a session with that id is already recorded                        | resume it instead                                     |
| `SESSION_NAME_TAKEN`    | another session of the workspace has the name                     | pick another name, or rename the other one            |
| `SESSION_NAME_REQUIRED` | making a session active without a name                            | give one (`rucher sessions promote <session> <name>`) |
| `SESSION_KIND_INVALID`  | promoting an active session, or demoting a temp one               | nothing to do                                         |
| `SESSION_RUNNING`       | renaming a session, or dropping a workspace, while a session runs | quit it first                                         |
| `SESSION_CWD_MISSING`   | `resume` or `fork` of a session whose launch directory is gone    | recreate the directory, or start a new session        |
| `SESSION_MERGE_INVALID` | merging a session into itself                                     | pick two sessions                                     |
| `SESSION_MOVE_INVALID`  | moving a session to the workspace it is already in                | nothing to do                                         |
| `UNKNOWN_HOST`          | a session recorded for a host this version does not know          | update `rucher`                                       |

## Agents

| Code                 | When                                                                                                                                                                                            | What to do                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `AGENT_NOT_FOUND`    | no open agent with that name in the session                                                                                                                                                     | `agent_list`; pass `session` when the agent lives in another session |
| `AGENT_EXISTS`       | `agent_start` with the name of an agent still open in the session                                                                                                                               | pick another name, or close the old agent                            |
| `INVALID_KIND`       | a step or tool for another kind: `applying` on a non-implement agent, `agent_promote` on a non-analyze one, findings from a non-review one, a sandbox for an implement or review agent          | use the kind's own final action                                      |
| `INVALID_SANDBOX`    | a sandbox outside `<run directory>/sandboxes/` (or that folder itself), an existing non-empty folder, one another agent holds, or no workspace                                                  | pick a new name under the sandboxes folder                           |
| `INVALID_TARGET`     | a review whose target is not an implement agent of the session that is neither running nor closed nor `main[:<range>]`, a target on another kind, or sending findings back for a review of main | fix the target                                                       |
| `INVALID_BLOCKER`    | `blocked_on` naming the agent itself, an agent that is not open, or one that would close a cycle                                                                                                | name another open agent, or `null` to clear                          |
| `INVALID_STATUS`     | a status the tool doesn't take (`table_set` takes the human statuses)                                                                                                                           | use one of the listed statuses                                       |
| `INVALID_EVENT_TYPE` | `log_event` with a type outside the agent events                                                                                                                                                | use an agent event                                                   |
| `COMMIT_REQUIRED`    | `agent_step committed` without the commit                                                                                                                                                       | pass `commit`                                                        |
| `INVALID_QUESTIONS`  | a question with more than 3 alternatives                                                                                                                                                        | list the others in its text                                          |
| `QUESTION_NOT_FOUND` | `agent_answer` for a question number the agent doesn't have                                                                                                                                     | `agent_questions`                                                    |
| `FINDING_NOT_FOUND`  | `review_decide` for a finding number the review doesn't have                                                                                                                                    | `review_findings`                                                    |
| `REASON_REQUIRED`    | ignoring a finding without a reason                                                                                                                                                             | give one                                                             |
| `REPORT_MISSING`     | `agent_inject` before the agent wrote a report                                                                                                                                                  | wait for `agent_done`                                                |
| `SECTION_NOT_FOUND`  | `agent_inject` asks for a heading the report doesn't have                                                                                                                                       | another `section`, or `full`                                         |

## Notes

| Code             | When                                                                                                                                                        | What to do                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `INVALID_NOTE`   | a note text that is empty, longer than one line or 200 characters, or uses backticks or markdown; an unknown kind; a note replacing itself or a dropped one | rewrite it as one plain claim |
| `NOTE_NOT_FOUND` | no note with that number in the workspace                                                                                                                   | `rucher notes --all`          |
