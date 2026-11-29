# Getting started

Install the `rucher` CLI and its Claude Code plugin, create a workspace, and start a session.

## Requirements

- Node.js 24 or later (`node:sqlite` is used, no native build step).
- Claude Code installed and logged in.

## Install

```bash
npm install -g @rucher/cli
claude plugin marketplace add Florian-Varrin/Rucher   # the repo is its own marketplace
claude plugin install rucher@rucher
```

The plugin calls `rucher` by name and bundles nothing, so keep the two on the same version. To update both:

```bash
npm install -g @rucher/cli@<version>
claude plugin marketplace update rucher
claude plugin update rucher@rucher
```

then restart your Claude Code sessions. A plugin left behind the CLI is flagged in the status pane (see [troubleshooting](troubleshooting.md#the-plugin-is-behind-the-cli)).

Uninstall: `claude plugin uninstall rucher`, then `claude plugin marketplace remove rucher` and `npm uninstall -g @rucher/cli`.

## First workspace and session

```bash
rucher ws create shop --repos ~/code/shop-api,~/code/shop-web
rucher status --watch --ws shop   # in a side pane
rucher new shop-auth --ws shop    # in another pane: Claude Code in the workspace's run directory
```

Accept Claude Code's trust prompt in this first session (see [workspaces](workspaces.md#trust)). From there, ask the main agent for work, or launch agents yourself with `/rucher:start:research`, `/rucher:start:analyze`, `/rucher:start:implement` and `/rucher:start:review`, then handle each finished one with `/rucher:finish` (see [agents](agents.md)). Tomorrow, `rucher resume shop-auth` brings the session back with its status and last events.

A typical day:

1. `rucher new shop-auth` in one pane, `rucher status -w --ws shop` in another.
2. Give the session a purpose (ask Claude: it calls `session_new`).
3. Let the main agent launch agents; handle their results one by one from "Waiting on you".
4. Quit when done; `rucher resume shop-auth` the next day; `rucher log --md` when you want the day's trace in a file.

## Shell completion

`rucher complete <shell>` prints a completion script for zsh, bash, fish or powershell. Add the line for your shell to its rc file:

```bash
source <(rucher complete zsh)        # ~/.zshrc
source <(rucher complete bash)       # ~/.bashrc
rucher complete fish | source        # ~/.config/fish/config.fish
```

Commands and flags complete as you type; `--session`, `resume` and `sessions merge` offer session names, then short ids; `--ws`, `sessions move --to` and `ws drop` offer workspace names, and `ws remove` the workspace's repos.

## The beta channel

The marketplace also lists `rucher-beta`: the plugin from the `staging` branch, whose version is the current beta. Keep it in step with `@rucher/cli@beta`, and never enable both entries, or Claude Code runs every hook and the MCP server twice.

```bash
npm install -g @rucher/cli@beta
claude plugin disable rucher@rucher
claude plugin install rucher-beta@rucher            # restart Claude
```

Next beta: `npm install -g @rucher/cli@beta`, `claude plugin marketplace update rucher`, `claude plugin update rucher-beta@rucher`, then restart. Back to stable:

```bash
npm install -g @rucher/cli@latest
claude plugin uninstall rucher-beta@rucher
claude plugin enable rucher@rucher                 # restart Claude
```

Under the beta entry the MCP tools are named after it (`mcp__plugin_rucher-beta_carnet__<tool>`, not verified): a headless allowlist needs `--allowedTools mcp__plugin_rucher-beta_carnet`.
