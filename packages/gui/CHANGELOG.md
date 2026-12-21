# @rucher/gui

## 0.1.0-beta.1

### Minor Changes

- 9cde6d2: In the Rucher server, Claude Code's own permission system now decides what is asked, in the mode the autonomy profile picks: the new `autonomy.permissions` (`default` or `auto`; `off` and `assist` use `default`, `auto` and `bot` use `auto`). The server's level 1 rules and its forced ask for the main are gone, and so are the `permission` gesture and the `permission` decision: `autonomy.gestures.permission` and `decide.decisions.permission` are ignored, with a warning from `config check` and `profiles check`. A permission question carries its `cause` and, when the harness can grant it, an "allow for the session" choice (`permission.resolve` takes `scope`), offered in the GUI card and the chat prompt; it lasts for the agent's run and is lost on resume. `Agent`, `Workflow`, `RemoteTrigger`, `CronCreate`, `ScheduleWakeup`, `EnterWorktree` and `ExitWorktree` are denied to the main and the agents, a write into another open agent's worktree or sandbox is refused, and agents' Bash runs in Claude Code's OS sandbox where the host supports it.
- be40a2d: Breaking change. A session summary and a session view carry a computed `activity` (`running`, `waiting` or `idle`), an `age` (`recent`, `past`, `dormant` or `archived`) and `archivedAt` instead of `status`. Sessions archive by age: a sweep at session start, at server start and on `session.create` and `session.resume` stamps the idle ones that reached the archive age (live sessions wait for their process to end), and the new `sessions.age` config sets the thresholds. `session.archive` and `find` are final methods; `session.archive` refuses a session that is not idle (`SESSION_NOT_IDLE`) and `session.resume` an archived one (`SESSION_ARCHIVED`). `rucher sessions drop` becomes `rucher sessions archive` and the MCP tool `session_drop` becomes `session_archive`, with no alias; `rucher sessions clean --older-than` is removed, `clean` archives by age. `rucher sessions` lists temp sessions and hides dormant ones, `session.list` always includes temp sessions, and `rucher find` leaves archived sessions out. The GUI sidebar shows recent sessions, a folded Past group and a dormant counter, with a dormant search and an archive action. Schema v34 adds `archived_at` and drops `sessions.summary`: this migration is one-way, and an earlier rucher refuses a Carnet at v34, so keep every `rucher` of the machine on this beta once it opened the database.
- 12e76fc: `session.resume` takes `takeOver`: the server takes over a detached Claude Code session started in the workspace's run directory, which moves to the server for good with its conversation; the GUI offers it as "Attach to the server" on such a session. The GUI reads larger and lighter, switches workspace tabs with Ctrl+Tab and Ctrl+Shift+Tab, folds Elsewhere, resizes the Config page's panels, has a real vim mode in its composer behind a toggle (off by default; Esc leaves insert mode, a second Esc leaves the composer), and its palette finds the sessions of the open workspaces only. `parseChatInput` reads an unfinished `/agent` with the kind and name it already names, and the GUI opens the launch card on it, prefilled, instead of an error. The workspace tabs show on the Sessions view only, a workflow step's gesture is the supervisor's, the chat thread ends with a live working row while its runner works, and clicking a Waiting row opens its pending gesture: the questions card, the triage card or the report dock. Elsewhere lists the sessions of open workspaces only. The right panel is the Desk, which holds only what waits on the supervisor, and `next` opens the report in the main's view. The main's thread logs what happens on the session's agents (launched, finished, questions or findings posted, blocked, closed…) as lines for the GUI only, not sent to the main.

### Patch Changes

- Updated dependencies [be40a2d]
- Updated dependencies [9cde6d2]
- Updated dependencies [be40a2d]
- Updated dependencies [12e76fc]
  - @rucher/protocol@0.4.0-beta.2

## 0.1.0-beta.0

### Minor Changes

- 158bd72: The desktop GUI ships as a `.deb` (amd64) named `rucher-desktop`, attached to its own `gui-v<version>` GitHub Release, a prerelease for a beta. It needs the `rucher` CLI installed; started from the desktop menu, it finds a `rucher` that only the login shell's PATH holds (nvm, fnm, pnpm) and runs it with that PATH.
- 0062b2b: The GUI preview takes a dark layout: a top bar with workspace tabs, one workspace in view at a time, opened and closed at will; a sessions sidebar grouped into running, idle and archived, with a filter and last activity times; a chat with a role gutter, header popovers and the references; a pupitre split into Waiting and Elsewhere; questions and triage in the center pane and the report as a dock under the agent's chat; a launch card with kind pills; Types & workflows and Config as full pages. A session summary carries its `lastActiveAt`.

### Patch Changes

- Updated dependencies [0062b2b]
- Updated dependencies [0062b2b]
  - @rucher/protocol@0.4.0-beta.1
