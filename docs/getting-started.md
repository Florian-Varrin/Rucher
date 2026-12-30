# Getting started

Install the `rucher` CLI, create a workspace, and start a session.

## Requirements

- Node.js 24 or later (`node:sqlite` is used, no native build step).
- Claude Code installed and logged in.

## Install

```bash
npm install -g @rucher/cli
```

The CLI carries its Claude Code plugin and MCP server: every session `rucher` starts gets them, at the CLI's version, with nothing to install in Claude Code. To update, run `rucher update` and restart your Claude Code sessions: it updates the CLI and, when installed, the [desktop app](#desktop-app-beta) with it (see [Update](reference/cli.md#update)); the app also offers it as a button when the CLI is older than the app. A CLI without that command is updated once [by hand](reference/cli.md#updating-by-hand), server stopped first.

A plugin installed from the old `rucher` marketplace can stay: the run directory's settings turn it off. Uninstall it when you like (`claude plugin uninstall rucher@rucher`, then `claude plugin marketplace remove rucher`). Uninstall Rucher: `npm uninstall -g @rucher/cli`.

## First workspace and session

```bash
rucher ws create shop --repos ~/code/shop-api,~/code/shop-web
rucher status --watch --ws shop   # in a side pane
rucher new shop-auth --ws shop    # in another pane: Claude Code in the workspace's run directory
```

Accept Claude Code's trust prompt in this first session (see [workspaces](workspaces.md#trust)). From there, ask the main agent for work, or launch agents yourself with `/rucher:start <kind> <task>` (`research`, `plan`, `implement`, `review`, `free` or a kind of your own), then handle each finished one with `/rucher:next` (see [agents](agents.md)). Tomorrow, `rucher resume shop-auth` brings the session back with its status and last events.

A typical day:

1. `rucher new shop-auth` in one pane, `rucher status -w --ws shop` in another.
2. Give the session a purpose (ask Claude: it calls `session_new`).
3. Let the main agent launch agents; handle their results one by one from "Waiting on you".
4. Quit when done; `rucher resume shop-auth` the next day; `rucher log --md` when you want the day's trace in a file.

A server session runs without a Claude Code terminal: `rucher new shop-auth --interface rucher` opens it in the desktop app (`rucher-desktop`, or `rucher server chat` when the app is not on the PATH). See [the Rucher server](server.md).

## Shell completion

`rucher complete <shell>` prints a completion script for zsh, bash, fish or powershell. Add the line for your shell to its rc file:

```bash
source <(rucher complete zsh)        # ~/.zshrc
source <(rucher complete bash)       # ~/.bashrc
rucher complete fish | source        # ~/.config/fish/config.fish
```

Commands and flags complete as you type; `--session`, `resume` and `sessions merge` offer session names, then short ids; `--ws`, `sessions move --to` and `ws drop` offer workspace names, and `ws remove` the workspace's repos.

## The beta channel

Betas are published under the `beta` tag; the plugin comes with them. A stable release moves the tag too, unless a newer beta holds it. With `rucher` already installed, switch in the order of [updating by hand](reference/cli.md#updating-by-hand):

```bash
npm install -g @rucher/cli@beta     # back to stable: npm install -g @rucher/cli@latest
```

Restart your Claude Code sessions after each switch.

## Desktop app (beta)

Linux amd64 only. Download the `.deb` from a `gui-v<version>` GitHub Release (name the tag: a download with no tag takes the latest stable release, which fails while only betas exist) and install it:

```sh
gh release download gui-v<version> --repo <owner>/rucher -p '*.deb'
sudo apt install ./rucher-desktop_<version>_amd64.deb
```

It starts the server through `rucher`, so install `@rucher/cli` too. When the app is opened from the desktop menu, it looks `rucher` up in your login shell if the PATH lacks it; otherwise set `RUCHER_CLI` in `~/.config/environment.d/rucher.conf`. Remove it with `sudo apt remove rucher-desktop`.
