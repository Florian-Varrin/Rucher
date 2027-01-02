# Sessions

How Rucher tracks your coding agent's conversations (Claude Code today), and how to name, watch, resume and archive them. For workspaces see [workspaces.md](workspaces.md); for agents see [agents.md](agents.md); for every command see the [CLI reference](reference/cli.md).

## What a session is

A Carnet session is one Claude Code conversation inside a workspace. It holds:

- the agents (forks) the main agent started, with their statuses;
- the Main line: what the main agent is handling now, with ⚙️ while it works, ❓ while it waits on an answer and ⚠ after a failed turn;
- the journal: started, finished, answered, applied, tested, committed, dropped.

You never create a session by hand. The plugin's `SessionStart` hook records one each time Claude Code starts, resumes, clears or compacts a conversation in a session `rucher` started, which sets `RUCHER_WS` and injects the plugin. Conversations started without `rucher` get no hooks and are not recorded. The MCP server then writes every tool call of that conversation into it.

A session has a **kind**, which says whether it is worth keeping, and two computed states: its **activity** (what it is doing now) and its **age** (how long it has been idle). They are independent of the kind, except that the kind picks the age thresholds.

| Kind     | Meaning                                                                                                   |
| -------- | --------------------------------------------------------------------------------------------------------- |
| `temp`   | the default for a new session; it may have a name; tidied sooner than a named one                         |
| `active` | a session to keep and come back to; always named (by `session_new`, or the first title of an unnamed one) |

| Activity  | Meaning                                                                                                                                               |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `running` | a Claude process or the server holds the session and its main works or an agent runs, or the server is applying an agent's changes                    |
| `waiting` | something waits on you: a permission, the main's turn, or anything on the Waiting on you list (an agent, a blocked step, a gesture held for your yes) |
| `idle`    | nothing works and nothing waits                                                                                                                       |

The age counts only while the session is idle, in active days of the workspace (days on which any of its sessions had work). A session that works or waits is `recent`.

| Age        | Meaning                                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| `recent`   | in the main list, always the age of a pinned session                                                       |
| `past`     | shown folded, after 3 active days (temp: 2)                                                                |
| `dormant`  | hidden from the lists, reached by `rucher find` and `rucher sessions --all`, still resumable (10; temp: 4) |
| `archived` | closed for good after 60 active days (temp: 10), or by hand: its agents are closed, it cannot be resumed   |

The thresholds are `sessions.age.named` and `sessions.age.tmp` in the [config](config.md). Archiving never deletes the journal.

A client of the [server](server/jobs.md#starting-the-steps) can also age a session by hand. **Done** takes an idle `recent` session to `past`, and **Hide** takes a `past` one to `dormant`; search still finds it. A running or waiting session is refused: the app keeps **Done** in the menu of a `recent` session, greyed out with the reason, such as "1 agent is waiting on you" or "the session is working". The command palette and the message field offer `/session:done` only when it can run. The choice holds until a message, a resume, an agent the server starts for it or a merge into it, which make the session `recent` again. It only makes a session older: it still ages from its last activity, so it is archived when it would have been.

**Pin** keeps a session with the current ones until you unpin it: it never becomes `past`, `dormant` or `archived` by itself, even a temporary one, and it is never [purged](#housekeeping). Pinned sessions are at the top of their workspace's list, with a small icon. Pinning a `past` or `dormant` session brings it back; an archived one cannot be pinned. **Unpin** lets it age again, counted from that moment. **Done** removes the pin and moves the session to `past`, and archiving by hand removes it too. Use the context menu or the command palette (`/session:pin`, `/session:unpin`) of a client, or `rucher sessions pin <session>` and `rucher sessions unpin <session>`.

The journal also records the life of each session: `session.started`, `session.resumed` and `session.forked`, written by the `SessionStart` hook, and `session.archived` when it is archived by hand.

The **default session** of a workspace is the most recently active one that is not archived. Every `rucher` command without `--session` uses it. Wherever a session is expected, you can give its name, its full id, or the start of its id as shown by `rucher sessions --all` (at least 4 characters, and unique).

## Start a session

Start sessions with `rucher`, from anywhere: `--ws` names the workspace, otherwise it comes from the run directory you are in, or you pick it from a list.

```bash
rucher new shop-auth --ws shop  # a named, durable session
rucher tmp                    # a temporary one (a name is optional: rucher tmp shop-try)
rucher new shop-auth -- --model opus   # arguments after -- go to Claude Code
```

`rucher` creates the session in Carnet, renders the workspace's run directory, then runs Claude Code from it, so the workspace instructions load and every repo is reachable. Run from inside a repo, it still starts in the run directory and records that repo as the session's starting repo; outside any workspace, it refuses to start and asks for `--ws`. Claude Code gets the session's id (`--session-id`), its name as title (`--name`) and each repo of the workspace with `--add-dir`; the environment carries `RUCHER_SESSION_ID`, `RUCHER_SESSION_NAME`, `RUCHER_WS` and `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`, so the `CLAUDE.md` of each repo loads too. Each repo's instruction file (`AGENTS.md`, else `CLAUDE.md`) is listed by path in the system prompt, for every harness. The session is `running` while Claude Code runs and `idle` once it exits.

Each launch renders the workspace's run directory first (see [workspaces](workspaces.md#rendering-the-run-directory)); accept Claude Code's trust prompt in the first session of a new workspace (see [trust](workspaces.md#trust)).

A session keeps the directory it was launched in: Claude Code stores its transcript there, so hooks never change the recorded `cwd`, even after a `cd`. `resume` and `fork` start from it, and fail with `SESSION_CWD_MISSING` when it no longer exists.

Starting `claude` directly records nothing, from a run directory too: the hooks and the MCP server come with `rucher`.

In a side pane, watch it:

```bash
rucher status --watch --ws shop
```

## Name it

`rucher new` names a session from the start. A `temp` session, or one started with `claude`, can be named with `/rename` in Claude Code:

```text
/rename shop-auth
```

The Carnet session takes the name with your next message; an unnamed session then becomes `active`. Starting Claude with a title (`claude -n shop-auth`) names it from the start. A later `/rename` renames it again; a name another session of the workspace already uses is ignored, and the session keeps its current name. The Rucher name is the canonical one: a title is only adopted when it changed since it was last seen, so a rename made in Rucher is not undone by the next message.

You can also ask Claude to name the session (it calls `session_new` with a name and a one-line purpose). It then asks you to run `/rename` with the same name, so Claude Code's own title matches.

From the terminal, once the session has ended:

```bash
rucher sessions rename shop-auth shop-login   # refused while the session is running
rucher sessions promote 5eed shop-try         # temp to active, a name is needed
rucher sessions demote shop-try               # active to temp, the name stays
rucher sessions pin shop-auth                 # never ages until: rucher sessions unpin shop-auth
```

The next `rucher resume` gives Claude Code the new name as its title.

## See what is going on

| Command                                  | Shows                                                                                                                                                                            |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rucher status`                          | the default session (the most recently active one), its name and workspace next to the clock (`16:41 - shop-auth · shop`): Main, Waiting on you, one block per open job, legend  |
| `rucher status --session shop-auth`      | a given session, by name, id or id prefix (`-s` for short)                                                                                                                       |
| `rucher status --all`                    | every session with open agents or a Main line: the clock and the workspace, one block per session (its name), one legend                                                         |
| `rucher status --kind plan`              | only the agents of one kind, any name `rucher kinds list` shows                                                                                                                  |
| `rucher status --watch [--interval 2]`   | repaints when the output changes; combine with `--all` or `--session`                                                                                                            |
| `rucher sessions [--all]`                | recent and past sessions, temp included: name (or short id), kind, activity, age, repo-relative cwd, last activity, open agents, purpose; `--all` adds dormant and archived ones |
| `rucher log [-s shop-auth] [-n 20]`      | the last journal events                                                                                                                                                          |
| `rucher log --md > shop-auth-journal.md` | the journal as Markdown, grouped by day, for archiving                                                                                                                           |

With a [Rucher server](server/sessions.md#server-sessions) running, `rucher status`, `--watch` included, also lists the permissions and questions its sessions ask during a turn; a server that does not answer within a second leaves them out.

What each section means: [the status pane](status-pane.md). From inside Claude, the main agent has the same view through `session_list`, `session_resume_info` and `log_read`.

## Find a session by its topic

```bash
rucher find "which session talked about the cache"
rucher find cache --all       # every workspace
rucher find --reindex         # rebuild the workspace's index, then search if a question is given
```

`rucher find` searches the sessions of the workspace and shows the best ones (5 by default, `--limit`): name, kind, age, last activity, then where each one stands, read when shown (its Main line, the first agents waiting on you, its last two journal events), one or two snippets with the matched words marked, and the `rucher resume` command that reopens it (with `--ws` when it is in another workspace). Notes of no session that match are listed apart. `--json` gives the same results to other tools.

What is searched: session names, purposes and titles, agent names and tasks, questions and their answers, review findings, the journal's notes, agent reports, and the text of the conversation itself. Carnet rows are indexed as they are written; reports and the conversation are read at the end of each turn (the `Stop` hook), when the session ends, and by `find` itself for what no hook caught (a turn interrupted before its end). From the conversation, only what you and Claude wrote is kept: tool calls and their outputs, thinking, images and injected reminders are left out, each message is cut at 8 KB, and a session's indexed conversation stops at 4 MB (`find` then says it is partly indexed). Each end of turn reads at most 2 MB, and one `find` catches up at most 16 MB: when more is left, it says so and `rucher find --reindex` reads it all.

The index lives in `carnet.db`, on your machine, like the transcripts it comes from; it also ends up in the backups `ws rename` and `ws merge` take. Set `RUCHER_SEARCH_TRANSCRIPTS=0` in the environment Claude Code runs in to keep conversations out of it: the next end of turn removes the session's conversation from the index, and `rucher find --reindex` removes them all. `rucher sessions archive --purge` removes the session's conversation from the index with its transcript.

## Resume it

```bash
rucher resume shop-auth
rucher resume                 # pick from the workspace's sessions (fzf when installed, a numbered list otherwise)
rucher fork shop-auth shop-auth-alt   # branch it into a new temp session (--active to keep it)
```

`rucher resume <name|id>` looks the session up and runs its harness's resume command, `claude --resume <id> --name <name>` for Claude Code, from the directory the session started in (Claude Code stores conversations per project directory). It resumes by id, and passes the Rucher name as title so Claude Code shows the canonical name. A dormant session resumes normally and is recent again; an archived one cannot be resumed (`SESSION_ARCHIVED`). Claude Code writes no transcript before the first message, so a session closed before it has nothing to resume: `resume` starts it fresh under the same id and name, and `fork` refuses it.

A session is attached to the process `rucher` launched for it: `rucher new`, `tmp`, `resume` and `fork` record the harness's process (its pid and start time) when it starts, and release it when it exits, however it ends. `rucher resume` refuses a session another live launch holds (`ATTACHED`), with a pointer to `rucher fork`. A crashed process frees its session by itself: the next launch sees the process gone, or a new process under a reused pid, and takes the session over. A session of the [Rucher server](server/sessions.md#server-sessions) is attached to the server while it runs there, and the server's lock (its pid and start time) tells whether it still lives; a new server releases the sessions a dead one left.

## Detach it

```bash
rucher detach shop-auth            # --yes to interrupt what runs without being asked
```

A session is held by one process at a time. `rucher detach`, or **Detach** in the app's session menu, lets it go, and whoever resumes it next holds it: `rucher resume` in a terminal, or a message or **Attach** in the app. Both continue the same conversation.

- **Held by a terminal:** Rucher asks the Claude Code process it recorded (same pid and same start time) to end, with `SIGTERM`, and waits 10 seconds. It is never killed. Claude Code restores the terminal and keeps the conversation; what it was still writing when asked is lost, as with an interrupt. Not available on Windows, where that signal would kill the process: quit Claude Code there.
- **Held by the Rucher server:** the server closes its runner and waits for the process to be gone. The session then belongs to the `claude-code` interface, so `rucher resume` opens it in the terminal. A server killed before it is done finishes this when it starts again.
- **With a turn or agents running**, you are first told what will be interrupted, the agents by name, and nothing happens until you confirm. Those agents are marked down, `its session was detached` or `session closed`, and keep their work.
- **Messages:** one waiting in the session's queue, or sent to the session and not read yet, stays. A terminal does not send it, so you are told before; it goes out as soon as the app holds the session again. One an agent has not read stays too, and is sent as soon as the server holds the session again: you are told before you confirm.
- **If the process does not end**, the session stays attached and the reason is shown (`DETACH_REFUSED`). The server frees it later if it does end.
- A session you opened with plain `claude` is not attached by Rucher, so it cannot be detached: quit it in its terminal.

## Before a resume

Before resuming, `rucher resume` asks the harness whether the session is still live (`claude agents --json` for Claude Code, given 3 seconds; any failure resumes as usual). A session running in the background is attached instead (`claude attach <id>`), and one open in another terminal is refused with a pointer to `rucher fork`. Neither counts as a launch, so the live session is never marked ended.

`rucher fork <session> [<name>] [--active]` resumes the session with `--fork-session` under a new id `rucher` picks (`--session-id`), recorded as a child of the original before Claude Code starts, so the branch is attached like any launch. A branch made inside Claude Code is recorded by the `SessionStart` hook as a child of the session it came from. The branch is `temp` unless `--active` is given, which needs a name.

On resume, the `SessionStart` hook adds one line to the conversation: the Main line, what waits on you first, the number of running and blocked agents, and the last journal event. The resumed conversation already holds its history; the main agent calls `session_resume_info` for the full status view and the last 20 events when it needs them.

The other ways back in also stay in the same Carnet session: `claude --resume <id>`, `claude --continue`, the resume picker and `/resume`. The MCP server follows the session the hooks last recorded for its Claude process, so tool calls land where the conversation is.

`/clear` starts a new conversation in the same Claude process, and Carnet follows it into a new session. Agents still open in the previous one stay there, visible with `rucher status --all`.

When Claude Code carries a conversation on under a new id (Remote Control, its background daemon), it stays the same Rucher session: the new id takes the name, the agents, the Main line and the journal, and the old row is archived.

## Agents inside a session

What agents are, their kinds and next actions: [agents.md](agents.md).

Each fork the main agent dispatches is an agent of the session: `agent_start` registers it, the fork reports progress with `agent_update` and ends with `agent_done` (which copies its report into the workspace) and a one-line reply. Until the fork has really stopped it shows as `⏳ name — reporting`, then moves to `❓` when it asks questions, otherwise to `📥` for an implement agent and `👀` for the others. The `SubagentStart` and `SubagentStop` hooks are a safety net: they pair each fork with its agent, and a running fork that ends its turn without calling `agent_done` is first sent back to work once (the stop is blocked with a reminder to call `agent_done`, or `agent_update` if it waits on a background task; a server-run agent gets the same through the SDK `Stop` hook); if it stops again it stays `⏳` running with the note `turn ended without agent_done, waiting`: it may be waiting on its background tasks, and the note clears when it resumes. Only `agent_done`, a close or a drop finish an agent. Pairing goes by name: the main agent calls `agent_start` in an earlier message than the launch, gives the fork the agent name as its Agent description, and starts its prompt with ``You are agent `<name>`.`` The hooks read the Agent description from the subagent's metadata as soon as it starts, and check it again at its first guarded call, so a fork paired with a sibling by start order is put back on its own agent before the guard judges it. Start order is only a fallback; when siblings compete for it, the fork's start context only tells it to call `agent_brief` with its name.

## The rules a session runs with

A session started with `rucher` gets the Rucher core rules appended to its system prompt (see [workflow.md](workflow.md#where-the-rules-live)), the global rules of `~/.config/rucher/rules/*.md`, the workspace's own rules from `prompt.md` in its definition (`~/.config/rucher/workspaces/<name>/`), the path of each repo's instruction file, and one line naming the session. Forks inherit them and get their kind's contract from the `SubagentStart` hook; named sub-agents get short reporting rules from it.

Claude Code keeps a session's system prompt until the conversation is compacted, so:

- A resume, even with plain `claude --resume` or `/resume`, keeps the rules the session started with.
- When the rules changed since, the session start prints `rucher: rules updated, will apply after the next compaction or in a new session`.
- After a compaction in a session that was not launched by `rucher`, the rules are gone from the system prompt; the hook puts them back in the conversation.
- A session never started by `rucher` gets a warning, in its context and on stderr.

## Archive it

Ask Claude to archive a session (`session_archive`, by name, id or id prefix), or run `rucher sessions archive <session>`. Only an idle session can be archived (`SESSION_NOT_IDLE` otherwise); the main may archive its own session, its running turn does not count. The session becomes `archived`: its open agents are closed, it leaves the lists and the default choice, its journal stays, and the agent branches and worktrees that were shipped are removed as `rucher sessions clean` does (unshipped ones are kept and listed). `--purge` also deletes the conversation transcripts Claude Code keeps for it and for the agents the server ran for it, and prints each deleted path (those of read-only agents closed before the archive stay on disk); without `--purge` nothing is deleted.

## Repair a split session

A conversation that ended up split across two sessions is merged back with `rucher sessions merge <from> <into>`: see [troubleshooting](troubleshooting.md#a-session-split-in-two).

## Which workspace a session belongs to

A session belongs to the workspace Carnet recorded it in, found from the session itself, `--ws`, `RUCHER_WS` or the run directory, never from a repo: see [workspaces](workspaces.md#which-workspace-a-command-uses). `agent_start` names the workspace in its result.

## Move a session to another workspace

A session started in a shared repo by an older version can land in the wrong workspace. Run from the workspace that has it, or with `--ws`:

```bash
rucher sessions move shop-auth --to shop --dry-run   # what would move
rucher sessions move shop-auth --to shop             # agents, Main line, journal
rucher sessions move shop-auth --to shop --merge     # when shop already has the session
```

`--to` takes a workspace name. The session changes workspace; its agents, its Main line and its journal follow it. Without `--merge`, a target with a session of the same name is refused. With `--merge`, the two are joined: every agent moves, closed ones included, and an open agent whose name is open in the target is closed, and the target keeps its Main line when it has one. Report and notes files are not moved: copy them to the target's `reports/` and `notes/` by hand.

## Housekeeping

Each time a session starts, the hook purges sessions idle for more than 3 days that never held any work: temp sessions with no agents and no agent events, archived temp sessions with no agent events, and named sessions archived by hand (`rucher sessions archive`, `session_archive`, a client) with no agent events. A named session archived by age, by the sweep or by `rucher sessions clean`, is never deleted, nor is one archived with its workspace or before the journal recorded archives by hand. Session lifecycle events don't count as work and go with the session. Sessions with an agent journal are kept, and so are pinned ones and the session being started. The delay of an unpinned session counts from the unpin. A kept session forked from a purged one stays, without a parent. Set `RUCHER_PURGE_DAYS` (a positive number of days) in the environment Claude Code runs in to change the delay.

Each session start (and each session the server creates or resumes) also archives the idle sessions that reached the archive age (never one whose process still runs): it stamps them and closes their agents, with no git work. Cleaning by hand does the git part too:

```bash
rucher sessions clean --dry-run          # what would be archived
rucher sessions clean                    # archive the sessions that reached the archive age, then clean branches
rucher sessions clean --purge            # and delete their transcripts, those of sessions archived earlier too
```

A session that is not idle is skipped and reported, never an error.

`clean` also sets back to `idle` the sessions still marked `running` whose Claude Code process is gone (a crash or a closed terminal ends a session without its `SessionEnd` hook).

`clean` then removes the agent branches of the workspace's repos, those under `branches.prefix` (`rucher/<session>/<agent>-<suffix>`), with their worktree under the run directory's `worktrees/`. A branch pairs with its agent through the worktree path Carnet stored, so renaming or merging the session or the workspace changes nothing: the branch keeps its name, the session part is only a label.

- Removed: the agent reached `committed`, or no agent row is left.
- Kept and listed: the agent closed without `committed`, or the worktree has uncommitted changes or is locked, or, for an agent the server ran, its branch has commits that no other branch, tag or remote holds. `--force` removes them too.
- Never touched: a job's destination branch, an open agent's branch, a branch checked out outside the run directory's `worktrees/`, branches outside the prefix (those created before 0.5.0 included), and worktrees given by another path.

It also removes the folders Rucher made for [job destinations](agents.md), under the run directory's `worktrees/branches/`, once nothing needs them. The branch stays, and a job opened again later gets a new folder at its next launch. Files git ignores in the folder (a hand-written `.env`, `node_modules`) are deleted with it: those at the top of the folder are named, as in `also removed: .env, node_modules/`, by `--dry-run` too.

- Kept and listed: an open job of a session that is not archived delivers to its branch, git sees a change or an untracked file in it, an apply waits there or is applied and not committed, it is locked (by git or by an apply), a merge, cherry-pick, revert, rebase or bisect is under way in it, or it has no branch checked out. `--force` removes none of these.
- A folder deleted by hand in the middle of a rebase or a bisect: only git's record of it is removed, once every commit it holds is in a branch. Otherwise it is kept and the commits named, `--force` or not. A folder made again without its `.git` is kept while it holds files.
- Never touched: the repo's main folder, and a folder you made elsewhere.

```bash
rucher sessions clean --dry-run          # also what would be removed
rucher sessions clean --force            # also the kept branches and worktrees
```

`rucher log --agents` shows the agent journal without the session starts and ends.
