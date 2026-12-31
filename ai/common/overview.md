# Overview

Rucher is a set of components for multi-agent development with coding agents. Claude Code is the main harness; sessions and agents of the Rucher server can also run on Grok Build. The core idea: work can be parallel, review stays sequential; the human handles agents' results one at a time. See `README.md` and `docs/manifesto.md` (principles).

## Parts

| Part                                                                                                                     | Where                                                                                                     | Documented in                                              |
| ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Carnet: SQLite schema and data access, data only                                                                         | `packages/carnet`                                                                                         | `docs/reference/errors.md`                                 |
| Core: the facade, actions, hooks, guard, launch, briefs, search, workspaces, MCP tools, attach                           | `packages/core`                                                                                           | `ai/common/architecture.md`                                |
| Text: status, status line, digest, usage, agent results, next steps, MCP instructions                                    | `packages/render`                                                                                         | `docs/status-pane.md`                                      |
| Claude Code harness: launch, hook payloads, transcripts, run directory                                                   | `packages/harness-claude-code`                                                                            | `ai/common/architecture.md`                                |
| Grok Build harness: SDK worker, guard hook, history, for the server only                                                 | `packages/harness-grok-build`                                                                             | `ai/common/architecture.md`, `docs/server/sessions.md`     |
| MCP server `rucher` over stdio                                                                                           | `packages/mcp`                                                                                            | `docs/reference/mcp.md`                                    |
| CLI `rucher`: workspaces, sessions, status pane, hooks entry, MCP entry; bundles the private packages                    | `packages/cli`                                                                                            | `docs/reference/cli.md`                                    |
| Claude Code plugin: hooks, skills (`rucher`, `start`, `next`), cold agents, status line mod; shipped in the CLI          | `plugins/claude-code`                                                                                     | `plugins/claude-code/README.md`, `docs/getting-started.md` |
| Rules the main agent follows                                                                                             | `docs/workflow.md`                                                                                        | source of the plugin's `rucher` skill                      |
| Agent kinds: built-in ones (research, plan, implement, review, verify, free, spec-index), then yours and the workspace's | `docs/kinds/*.md`, `packages/config/src/kind-registry.ts`                                                 | `docs/agents.md`                                           |
| Configuration and definition files                                                                                       | `packages/config`                                                                                         | `docs/config.md`                                           |
| Workspaces (definition + run directory)                                                                                  | `packages/core/src/workspace`, `packages/carnet/src/workspace/model.ts`                                   | `docs/workspaces.md`, `docs/reference/files-and-env.md`    |
| System: paths, processes (PID plus start stamp), git, commands, editor, folders                                          | `packages/system`                                                                                         | `ai/common/architecture.md`                                |
| Server protocol: JSON-RPC 2.0 over NDJSON, client and schemas, `RucherError`                                             | `packages/protocol`                                                                                       | `packages/protocol/README.md`                              |
| Server: sessions of interface `rucher`, runners, HTTP MCP                                                                | `packages/server`                                                                                         | `docs/server.md`                                           |
| GUI: Vue client over the protocol                                                                                        | `packages/gui`                                                                                            | `packages/gui/README.md`                                   |
| Sessions and attach                                                                                                      | `packages/carnet/src/sessions.ts`, `packages/core/src/attach.ts`                                          | `docs/sessions.md`                                         |
| Briefs and reference documents                                                                                           | `packages/core/src/brief.ts`, `packages/carnet/src/references.ts`, `packages/core/src/documents.ts`       | `docs/references.md`                                       |
| Status pane and status line                                                                                              | `packages/carnet/src/status/view.ts`, `packages/render/src/status`, `packages/cli/src/commands/status.ts` | `docs/status-pane.md`                                      |

## Vocabulary

- **Workspace:** a set of related repos with shared instructions. Its definition lives in the user's config dir; its run directory is the cwd of its sessions. Nothing is written in the repos.
- **Session:** a conversation of a harness tracked in Carnet, `active` (named) or temporary.
- **Main agent:** the session's own conversation. It prepares and launches agents only when the human asks.
- **Agent:** a sub-agent with a kind, a fork (sees the conversation) or cold (sees only its prompt).
- **Job:** the objective agents work for, with a short title; every launched agent belongs to one.
- **Main line:** what the main agent is handling, shown in the status pane.
- **Waiting on you:** the agents whose next action is the human's, in Carnet's order.
- **Harness:** the agent runtime a session or agent runs on (`claude-code`; `grok-build` runs agents and sessions of the Rucher server). Claude-specific code sits in `packages/harness-claude-code`.
- **Interface:** what the session is worked from, `claude-code` or `rucher`; it fixes the session's **mode**, `interactive` (the harness runs the agents) or `server` (the Rucher server does). Old names: backend for harness, host for interface, orchestration for mode; none is read any more.
- **Step chain:** the steps of a job, written by a launch's `then` or an approved plan, which the human still takes one gesture at a time.
- **Report:** an agent's Markdown result, copied by `agent_done` into the run directory's `reports/`.
- **Notes:** what a read-only agent keeps for itself in the run directory's `notes/`.

## Packages and versions

`@rucher/carnet`, `@rucher/cli` and `@rucher/protocol` are published to npm and versioned independently. `system`, `config`, `core`, `render`, `harness-claude-code`, `harness-grok-build`, `mcp` and `server` are private, never versioned, and bundled into the CLI; the Claude Code plugin ships inside the CLI package, at its version. Releases and betas: `CONTRIBUTING.md`.
