# Rucher

Components for multi-agent development with coding agents. Claude Code is the main harness; sessions and agents of the Rucher server can also run on [Grok Build](docs/server/sessions.md#grok-build).

> _Rucher_ is French for apiary: a set of hives, each with its queen and its workers.
> Rucher is a set of sessions, each with its main agent and its sub-agents.

**Work can be parallel. Review stays sequential.** Agents work at the same time; the human handles their results one by one, when they decide, in the order they choose. Rucher exists to protect that attention: nothing interrupts, everything can be found again.

- **Workspaces:** one per set of related repos, with shared instructions, usable from anywhere.
- **Sessions:** named, resumable Claude Code conversations, tracked in one SQLite database (Carnet).
- **Agents:** research, plan, implement and review agents, launched and handled one at a time.
- **A status pane** (`rucher status --watch`) and a line in Claude Code: what the main agent does, what waits on you, what runs.
- **A GUI** over the Rucher server: sessions, chat, and the panel of jobs and waiting items, for a server session.
- **Memory:** what a workspace learned, decided or ruled out, brought into its sessions.

## Status

Early (0.x), used daily by its author. Commands, APIs and the database schema may change before 1.0. Published on npm as [`@rucher/cli`](https://www.npmjs.com/package/@rucher/cli) and [`@rucher/carnet`](https://www.npmjs.com/package/@rucher/carnet).

## Quick start

Requires Node.js 24 or later and Claude Code.

```bash
npm install -g @rucher/cli

rucher ws create shop --repos ~/code/shop-api,~/code/shop-web
rucher status --watch --ws shop   # in a side pane
rucher new shop-auth --ws shop    # in another pane: starts Claude Code in the workspace's run directory
```

Then read [getting started](docs/getting-started.md), or the whole [documentation](docs/README.md).

## Repository layout

```
packages/protocol             shared types and schemas (published)
packages/carnet               SQLite schema and data access (published)
packages/core                 the logic: actions, hooks, guard, launch, MCP tools
packages/cli                  the rucher binary, bundling the private packages (published)
packages/server               the Rucher server: sessions, runners, protocol
packages/gui                  the graphical client over the server protocol
packages/system, config, render, harness-claude-code, mcp   private packages
plugins/claude-code           Claude Code plugin, shipped in the CLI: hooks, skills, cold agents, status line mod
docs/                         the documentation; docs/workflow.md and docs/kinds/ are the sources of the Claude Code plugin's skills
```

Development and releases: [CONTRIBUTING.md](CONTRIBUTING.md).

## Claude Code terms

Rucher drives the official `claude` binary and Claude Code's own sessions, forks, hooks and MCP. It uses your Claude Code installation and your subscription, under Anthropic's terms. It handles no authentication, never reads or reuses your OAuth token, and has no hosted version.

## License

[MIT](LICENSE)
