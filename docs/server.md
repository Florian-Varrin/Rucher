# The Rucher server

The Rucher server is a background process that runs sessions itself, instead of Claude Code's terminal. It drives each session's main agent through the Claude Agent SDK, on your own Claude Code and login, and serves every client over a local socket: the CLI today, a graphical client later. This is a preview: a server session has a main agent and the Carnet tools; the agents it launches come later.

## Start and stop

```bash
rucher server start            # in the background; nothing to do when it already runs
rucher server status           # pid, socket, MCP address, log, clients and open sessions
rucher server stop             # refused while sessions are open
rucher server stop --force     # closes them first
```

`rucher new --interface rucher`, `rucher resume` of a server session and `rucher server chat` start it when it is not running. It stops by itself after `server.idleMinutes` (15 by default, see [config.md](config.md)) with no client connected and no session open. One server runs per user: a second start finds the lock held and connects to the first.

The server runs the Claude Code its Agent SDK bundles, installed with `@rucher/cli` as an optional dependency. `RUCHER_CLAUDE_PATH` runs another binary instead; without the bundled one (`npm i -g @rucher/cli --omit=optional`), the server runs `claude` on the `PATH`. A binary older than the version the SDK bundles, or whose version it cannot read, still starts: `start`, `status` and the server log print a warning with the version found, the one expected and the fix. No binary at all refuses the start (`CLAUDE_CODE_MISSING`, see [errors.md](reference/errors.md#server)). Its log is `~/.local/state/rucher/server.log` (see [files-and-env.md](reference/files-and-env.md)); a server that fails at startup leaves its error there too.

## Server sessions

```bash
rucher new cache --interface rucher --ws shop    # creates the session in the server and opens a chat on it
rucher resume cache                              # reopens the chat later
rucher server chat cache                         # the same, from its server command
```

Set `interface` to `rucher` in your [configuration](config.md) to make it the default of `rucher new` and `rucher tmp`; `--interface claude-code` still starts Claude Code. Arguments after `--` go to Claude Code only, so they are refused with `--interface rucher`.

A server session is a Carnet session of interface `rucher`: `rucher status` and `rucher sessions` show it like any other, its name followed by `[rucher]`. Its main agent is a Claude Code conversation whose id is the session's own. While the server holds it, the session is attached to the server: another `rucher resume`, or a second server, is refused (`ATTACHED`). The server resumes only sessions of its own interface (`INTERFACE_MISMATCH`).

The chat is a terminal client for the main: each line goes to it, `y` or `n` answers a permission question (unless another client answered first), `/interrupt` stops the turn, `/close` closes the session in the server, and `/quit` leaves while the session stays open.

The main gets the server rules of the [workflow](workflow.md#server-rules) and the workspace's instructions in its system prompt (your own `prompt.md`, which replaces the core rules, does not apply to it), the Carnet tools from the server, and none of the rucher plugin's hooks or skills: the server does their work in process. The plugin is turned off wherever Claude Code would enable it: your settings, and the project settings of the run directory and the repos. Claude Code's own subagents are off too. A server started from inside a Claude Code session does not pass that session's variables down to its own.

- **Carnet tools.** The server serves them over HTTP on `127.0.0.1`, with one random token per session's main, kept in memory and revoked when the session closes. A token is the caller's identity: a call without a known token is refused. The tools that drive Claude Code's subagents (`agent_start`, `agent_promote`, `agent_inject`, `agent_report`, `agent_step`) are not offered.
- **Permissions.** When Claude Code would ask, the server sends the question to every connected client, and the first answer counts. A client that connects later finds the open questions in `state.snapshot`.
- **The guard.** Every tool call goes through the guard in process: file writes, shell redirects and `tee` outside the workspace's run directory, its repos and the temporary folder are refused (see [agents.md](agents.md#the-guard)).
- **Compaction.** After a compaction or a clear, the main gets back the session's digest and references, as the hooks give them in Claude Code. Unlike Claude Code, it is not told when the workspace rules changed: it reads them when the session starts or resumes in the server.
- **The turn.** The server keeps the main turn in Carnet: working, waiting on a permission, failed or ended.
- **A restart.** A server that dies leaves its sessions attached in Carnet; nothing else can take them while its lock names a live process. The next server releases them at start, and they resume from their conversation.

## Protocol

Clients speak JSON-RPC 2.0, one message per line, on the server's Unix socket (a named pipe on Windows). A client calls `initialize` first, with the protocol version: a server speaking another one refuses it. The final methods are `server.status`, `server.stop`, `state.snapshot`, `state.subscribe`, `workspace.list`, `session.list`, `session.create`, `session.resume`, `session.close`, `chat.send`, `chat.interrupt`, `chat.history`, `permission.resolve`, `config.show`, the agent methods: `agent.create`, `agent.list`, `agent.report`, `agent.promote`, `agent.inject`, `agent.modify`, `agent.close`, `questions.list`, `questions.answer`, `findings.list` and `findings.decide`, and the launch card's: `launch.suggest`, `kinds.list`, `kinds.show`, `workflows.list`, `workflows.show`, `ref.add`, `ref.list` and `ref.remove`. Their schemas live in `@rucher/protocol`, with an example of each under its `fixtures/`. A draft method, or a final one the server does not run yet, answers `NOT_SUPPORTED`: of the agent methods, the server answers the reads (`agent.list`, `agent.report`, `questions.list`, `findings.list`) for any session; the writes come with the agents it runs. It answers the launch card's methods for any session.

An agent is named by its name, as in the Carnet tools. `agent.create` takes `workflowRun` to launch a run's next spawn step. `launch.suggest` resolves a launch as `agent.create` would, without starting anything: kind (a workflow gives its first step), mode, harness, model and effort with where they come from, whether a fork is possible, the main's context size against `context.coldAbove`, a cold mission pre-filled from the task, the kind and the attachments, and why `agent.create` would refuse the choices as they stand. `launch.suggest` never stores anything: a document it is given is only checked. A fork is unavailable when the server's harness cannot fork; then the card defaults to cold, and an explicit fork is a problem. `ref.add` takes a markdown file by absolute path, and `ref.remove` an id or an absolute path: a relative one is refused, since the server's folder means nothing to a client. A method returns plain data (an agent as its status view, questions and findings as records, a report as its summary), and the matching tool returns the text built from the same data. Each final method names the action it calls and the tool a server main gets for it in `PARITY` (`@rucher/protocol`), or why it has none.

`state.snapshot` returns the status view of every workspace, the open sessions with their pending permission questions, and the position of the changes feed; `state.subscribe` from that position then pushes each `changes` batch, with the `session.changed`, `turn.changed` and `journal.appended` events derived from it. Its result comes first: the changes written since that position follow it in one `changes` batch, then the live ones. When the changes after that position were already purged (the feed keeps 7 days, and the server purges at start), it answers `resync: true`: take a new snapshot. The chat events (`chat.delta`, `chat.message`, `chat.reasoning`, `chat.tool`, `usage`) and the permission events go to every client. `chat.send` takes a target: only `main` works in this step.

Carnet state (agents and their status, questions, findings, discussions, the Main line) reaches a client only through `changes`: on a `question`, `finding` or `discussion` change, it reads the list again (`questions.list`, `findings.list`). A named event carries only what Carnet does not hold: the runner's stream, its activity line (`agent.status`), permission questions, the end of an agent (`agent.done`, once per end) and the lines that reached the main (`main.context`). The runner events and `RunnerInfo` carry an `agent` field, absent or null for the main; `permission.resolved` says with `by` whether a client or a rule answered.
