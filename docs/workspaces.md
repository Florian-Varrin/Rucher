# Workspaces

A workspace is a set of related repos that you work on together, with their shared instructions. Every Rucher session belongs to one. For the commands see the [CLI reference](reference/cli.md); for every file see [files and environment](reference/files-and-env.md).

## Definition and run directory

A workspace has two folders:

- **The definition**, `~/.config/rucher/workspaces/<name>/`, is what you edit and can keep in your dotfiles: `workspace.json` (the repos), `AGENTS.md` (the shared instructions, in no harness's format), `repos/<repo>.md` (your own instructions for one repo, optional) and an optional `prompt.md` of rules for its sessions.
- **The run directory**, `~/.local/share/rucher/workspaces/<name>/`, is the cwd of the workspace's sessions, never edited by hand: copies of the instructions, a generated `.claude/settings.json` giving access to the repos, and the agents' reports in `reports/`. Claude Code files transcripts by cwd, so the path changes only through `rucher ws rename`, which moves the transcripts with it.

The repos stay where they are and are referenced by path; nothing is written inside them. Every workspace shares one Carnet database, `~/.local/share/rucher/carnet.db`.

```bash
rucher ws create shop --repos ~/code/shop-api,~/code/shop-web
rucher ws add ~/code/shop-infra      # add a repo
rucher ws remove ~/code/shop-infra   # drop a repo
rucher ws edit                       # the instructions in $EDITOR, then sync (--json for workspace.json)
rucher ws edit --repo shop-api       # your own instructions for that repo
rucher ws sync                       # render the run directory from the definition
rucher ws show shop                  # name, definition, run directory, repos and instruction files
cd "$(rucher ws path shop)"          # the run directory (--def for the definition)
rucher ws list                       # the workspaces, with repo and session counts
rucher ws rename shop store          # rename the workspace (--dry-run to see what moves)
rucher ws merge store shop           # merge store into shop, then remove store
rucher ws drop store                 # archive its sessions, remove the definition
```

`workspace.json` holds the workspace's `name`, its `repos` (`{ "path": "~/code/shop-api", "name": "api" }`, the name defaulting to the folder's), and `harnesses`: per harness id (`claude-code`), `settings` merged into the generated settings. `specs` lists its [spec folders](specs.md#spec-folders). It may also hold the [configuration](config.md) keys of the workspace (`run`, `autonomy`…). Two repos of a workspace can't share a name.

## Renaming a workspace

`rucher ws rename <old> <new>` moves, in this order:

1. the definition, with the `name` in `workspace.json`;
2. the run directory, with the reports, notes, sandboxes and git worktrees inside it; each worktree is repaired (`git worktree repair`) so its repo finds it at the new path;
3. Claude Code's project folder for the run directory, with the transcripts, subagent folders and memory;
4. the Carnet rows: sessions, and every stored path under the run directory, agents' worktrees included.

The trust entry of `~/.claude.json` follows, and the run directory is synced.

Inside the transcripts, the old `cwd` values stay as history, and so does the prompt history Claude Code keeps per folder.

The rename is refused while a session of the workspace runs, and when the new name is taken, including by the sessions a `ws drop` kept. Before anything moves, it saves a copy of the database in `~/.local/state/rucher/backups/`. If a step fails, the folders that moved are moved back and the database is left unchanged. `--dry-run` prints what would move and changes nothing.

## Merging two workspaces

`rucher ws merge <from> <into>` moves everything of `from` into `into`, then removes `from`:

- **Carnet:**
  - `from`'s sessions move to `into`;
  - a repo both workspaces hold under different names takes `into`'s name in the sessions.
- **Run directory:**
  - reports and sandboxes move to `into`'s; a name already taken gets a `<from>-` prefix, and a report keeps its kept plan or research under the same prefix;
  - a git tree (a folder holding `.git`: a worktree, a clone, or an orphan worktree no repo registers) moves whole and keeps its place, with a `<from>-` prefix when taken; a worktree is repaired at its new path, keeps its uncommitted changes, and the agent holding it follows; the plan lists each tree on one line;
  - other hand-written files keep their place, or go under `merged-<from>/` when taken;
  - generated files are rendered again for `into`.
- **Claude Code:** `from`'s conversations join `into`'s project folder. Its memory files join `into`'s, with a `<from>-` prefix on a taken name, and its `MEMORY.md` lines are appended under `## Ex-workspace <from>`. `from`'s trust entry is dropped.
- **Definition:**
  - the repos are united, and so are the `specs` folders;
  - every other setting of `workspace.json` is merged, `into`'s value winning;
  - `from`'s instructions are appended to `into`'s `AGENTS.md` under `## Ex-workspace <from>`, then open in `$EDITOR` to tidy (`--no-edit` skips that);
  - `from`'s `repos/<repo>.md` are appended the same way to `into`'s, under `into`'s name for a repo both hold.

The command first prints the plan, then asks `Merge <from> into <into>? [y/N]`. `--yes` skips the question, which a command without a terminal needs. `--dry-run` prints the plan only.

The merge is refused while a session of either workspace runs, when a session name exists in both (rename it first with `rucher sessions rename`), or when one repo name points to two paths. Its database copy, and `from`'s definition and run directory, end up in a backup folder under `~/.local/state/rucher/backups/`.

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

- creates it and its `reports/` and `notes/` folders;
- copies every `.md` file at the top of the definition except `prompt.md` (the instructions and the files they import), each with a marker comment, so their relative `@` imports resolve inside the run directory; a copy whose definition file is gone is removed;
- renames a `CLAUDE.md` left in the definition to `AGENTS.md`, and says so;
- generates a `CLAUDE.md` importing `@AGENTS.md` and `@harnesses/claude-code.md` when the definition has that file (copied too, for instructions meant for Claude Code only). Another harness's file, such as `harnesses/grok-build.md`, is not copied: it is added to the system prompt of what runs on that harness;
- writes `.claude/settings.json` from scratch: a `"//"` marker, `permissions.additionalDirectories` from the repos, a `permissions.deny` `Edit(/<file>)` rule for each copy, a `permissions.allow` `Edit(/notes/**)` rule (the guard narrows it to each agent's own notes), `autoMemoryEnabled` from `context.harnessMemory` (off by default), then the workspace's `harnesses["claude-code"].settings` merged over them (lists joined without duplicates);
- touches nothing else: reports, notes, `.mcp.json`, skills, `settings.local.json` and any other file stay.

A definition with both `AGENTS.md` and `CLAUDE.md` fails to render with `WORKSPACE_INSTRUCTIONS_CONFLICT`, naming the file to remove. A generated file carries the marker and is rewritten without asking; a hand-written file of the same name in the run directory is refused, never overwritten. Edit the instructions in the definition, with `rucher ws edit`: sessions are denied edits of the copies.

## Instruction files

A session gets, from the most general to the most specific, the more specific winning:

1. the Rucher rules, the global rules of `~/.config/rucher/rules/*.md`, and the workspace's `prompt.md`;
2. the workspace's `AGENTS.md`, through the run directory's generated `CLAUDE.md`;
3. your own instructions for a repo, `repos/<repo>.md` of the definition, in the system prompt under the repo's name. They add to the repo's own file without replacing it, and stay per workspace: one repo can get different ones in two workspaces;
4. the repo's own instruction file: `AGENTS.md` if it has one, else `CLAUDE.md`. Every harness gets the same list of paths, with the instruction to read a repo's file before working there. The content is not copied. What a harness loads by itself stays: Claude Code still loads a repo's `CLAUDE.md` (`CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD`), Grok Build still loads `AGENTS.md` and `CLAUDE.md`;
5. the session files attached to the task.

None of them overrides the contract of an agent's kind. Rucher only reads the repos: nothing is written in them. A change to `repos/<repo>.md` or to a global rule applies to the next session, or after the next compaction, like a change of the rules. `rucher ws show` lists every file and how it is loaded; a `repos/<repo>.md` whose repo left the workspace stays, marked `(no such repo)`.

## Trust

Claude Code asks you to trust a folder before it applies its settings or lets the session work there.

- **The run directory:** accept the trust prompt in the first session of a new workspace. Until then its `.claude/settings.json` is ignored, and `rucher` still passes the repos with `--add-dir`.
- **Each repo:** a repo you never trusted shows an "Adding a new directory" prompt at every session start, since that answer lasts for the session only. Trust is stored per git root, and a trusted parent folder doesn't count. See [troubleshooting](troubleshooting.md#a-trust-prompt-for-every-repo-at-each-start).
