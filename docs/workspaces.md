# Workspaces

A workspace is a set of related repos that you work on together, with their shared instructions. Every Rucher session belongs to one. For the commands see the [CLI reference](reference/cli.md); for every file see [files and environment](reference/files-and-env.md).

## Definition and run directory

A workspace has two folders:

- **The definition**, `~/.config/rucher/workspaces/<name>/`, is what you edit and can keep in your dotfiles: `workspace.json` (the repos) and `CLAUDE.md` or `AGENTS.md` (the shared instructions), plus an optional `prompt.md` of rules for its sessions.
- **The run directory**, `~/.local/share/rucher/workspaces/<name>/`, is the cwd of the workspace's sessions, never edited by hand: copies of the instructions, a generated `.claude/settings.json` giving access to the repos, and the agents' reports in `reports/`. Its path never changes, since Claude Code files transcripts by cwd.

The repos stay where they are and are referenced by path; nothing is written inside them. Every workspace shares one Carnet database, `~/.local/share/rucher/carnet.db`.

```bash
rucher ws create shop --repos ~/code/shop-api,~/code/shop-web
rucher ws add ~/code/shop-infra      # add a repo
rucher ws remove ~/code/shop-infra   # drop a repo
rucher ws edit                       # the instructions in $EDITOR, then sync (--json for workspace.json)
rucher ws sync                       # render the run directory from the definition
rucher ws show                       # name, definition, run directory and repos
cd "$(rucher ws path --ws shop)"     # the run directory (--def for the definition)
rucher ws list                       # the workspaces, with repo and session counts
rucher ws drop store                 # archive its sessions, remove the definition, keep its notes
```

`workspace.json` holds the workspace's `name`, its `repos` (`{ "path": "~/code/shop-api", "name": "api" }`, the name defaulting to the folder's), and `backends`: per host id (`claude-code`), `settings` merged into the generated settings. Two repos of a workspace can't share a name.

## Which workspace a command uses

Commands and hooks find the workspace in this order:

1. the session itself, by its id, for hooks and the Carnet server;
2. `--ws <name>`;
3. `RUCHER_WS`, set by `rucher new`, `tmp`, `resume` and `fork`;
4. the run directory containing the working directory;
5. for a command you type in a terminal, a list of the workspaces to pick from, most recently used first (fzf when installed, a numbered list otherwise). `cd "$(rucher ws path)"` from anywhere is a quick way to jump to one.

A repo never picks the workspace, since one repo can belong to several. Without a terminal, a command with no workspace fails: `No Rucher workspace here: pass --ws <name>`. When the run directory decided, a command you type says so on stderr: `workspace shop (from its run directory)`. Hints that name a command add `--ws <name>`.

## Rendering the run directory

At each `rucher new`, `tmp`, `fork` and `resume`, and with `rucher ws sync`, Rucher renders the run directory:

- creates it and its `reports/` folder;
- copies every `.md` file at the top of the definition except `prompt.md` (the instructions and the files they import), each with a marker comment, so their relative `@` imports resolve inside the run directory; a copy whose definition file is gone is removed;
- when the definition holds `AGENTS.md` instead of `CLAUDE.md`, generates a `CLAUDE.md` importing `@AGENTS.md`, `@backends/claude.md` when the definition has that file (copied too, for instructions meant for Claude Code only), and the `AGENTS.md` of each repo that has no `CLAUDE.md`;
- writes `.claude/settings.json` from scratch: a `"//"` marker, `permissions.additionalDirectories` from the repos, a `permissions.deny` `Edit(/<file>)` rule for each copy, then the workspace's `backends["claude-code"].settings` merged over them (lists joined without duplicates);
- touches nothing else: reports, `.mcp.json`, skills, `settings.local.json` and any other file stay.

A definition holds `AGENTS.md` or `CLAUDE.md`, not both: rendering fails with `WORKSPACE_INSTRUCTIONS_CONFLICT` and names the file to remove. A generated file carries the marker and is rewritten without asking; a hand-written file of the same name in the run directory is refused, never overwritten. Edit the instructions in the definition, with `rucher ws edit`: sessions are denied edits of the copies.

## Trust

Claude Code asks you to trust a folder before it applies its settings or lets the session work there.

- **The run directory:** accept the trust prompt in the first session of a new workspace. Until then its `.claude/settings.json` is ignored, and `rucher` still passes the repos with `--add-dir`.
- **Each repo:** a repo you never trusted shows an "Adding a new directory" prompt at every session start, since that answer lasts for the session only. Trust is stored per git root, and a trusted parent folder doesn't count. See [troubleshooting](troubleshooting.md#a-trust-prompt-for-every-repo-at-each-start).
