# Overview

Rucher is a set of components and workflows for multi-agent development with coding agents. Claude Code is the only supported host today. The core idea: work can be parallel, review stays sequential; the human handles agents' results one at a time. See `README.md` and `docs/manifesto.md` (principles).

## Parts

| Part                                                                                                    | Where                                                               | Documented in                                           |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------- |
| Carnet: library, SQLite schema, MCP server (`carnet`)                                                   | `packages/carnet`                                                   | `docs/reference/mcp.md`, `docs/reference/errors.md`     |
| CLI `rucher`: workspaces, sessions, status pane, hooks entry, MCP entry                                 | `packages/cli`                                                      | `docs/reference/cli.md`                                 |
| Claude Code plugin: hooks, MCP wiring, skills (`rucher`, `start`, `next`), cold agents, status line mod | `plugin/`                                                           | `plugin/README.md`, `docs/getting-started.md`           |
| Workflow rules the main agent follows                                                                   | `docs/workflow.md`                                                  | source of the plugin's `rucher` skill                   |
| Agent kinds: built-in ones (research, plan, implement, review, free), then yours and the workspace's    | `docs/kinds/*.md`, `packages/carnet/src/kind-registry.ts`           | `docs/agents.md`                                        |
| Workflows: built-in ones (feature, bugfix, plan-implement, spike), then yours and the workspace's       | `docs/workflows/*.md`, `packages/carnet/src/workflow-registry.ts`   | `docs/workflows.md`                                     |
| Workspaces (definition + run directory)                                                                 | `packages/carnet/src/workspace`                                     | `docs/workspaces.md`, `docs/reference/files-and-env.md` |
| Server protocol: JSON-RPC 2.0 over NDJSON, client and schemas                                           | `packages/protocol`                                                 | `packages/protocol/README.md`                           |
| Sessions                                                                                                | `packages/carnet/src/sessions.ts`                                   | `docs/sessions.md`                                      |
| Memory (workspace notes)                                                                                | `packages/carnet/src/notes.ts`, `memory.ts`                         | `docs/memory.md`                                        |
| Briefs and reference documents                                                                          | `packages/carnet/src/brief.ts`, `references.ts`                     | `docs/references.md`                                    |
| Status pane and status line                                                                             | `packages/carnet/src/status`, `packages/cli/src/commands/status.ts` | `docs/status-pane.md`                                   |

## Vocabulary

- **Workspace:** a set of related repos with shared instructions. Its definition lives in the user's config dir; its run directory is the cwd of its sessions. Nothing is written in the repos.
- **Session:** a Claude Code conversation tracked in Carnet, `active` (named) or temporary.
- **Main agent:** the session's own conversation. It prepares and launches agents only when the human asks.
- **Agent:** a sub-agent with a kind, a fork (sees the conversation) or cold (sees only its prompt).
- **Main line:** what the main agent is handling, shown in the status pane.
- **Waiting on you:** the agents whose next action is the human's, in Carnet's order.
- **Host:** what owns the session (`claude-code` today). Claude-specific code sits in `packages/carnet/src/hosts/`.
- **Workflow run:** a chain of kinds (`docs/workflows.md`) whose steps the human still takes one gesture at a time.
- **Report:** an agent's Markdown result, copied by `agent_done` into the run directory's `reports/`.

## Packages and versions

`@rucher/carnet`, `@rucher/cli` and `@rucher/protocol` are published to npm and versioned independently; the plugin takes the CLI's version. Releases and betas: `CONTRIBUTING.md`.
