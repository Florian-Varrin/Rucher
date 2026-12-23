# @rucher/gui

## 0.1.0-beta.4

### Minor Changes

- a8d292b: Actions are named after what they change (`session compact`, `agent stop`, `gui vim`) and run from `/` in the message field. A former name such as `/stop` tells you the new one, and the harness's own commands are listed under its name.
- a8d292b: A compaction shows in the conversation while it runs, then with what it saved.
- a8d292b: Reports, plans, findings and an agent's thread open in a window over the session, so the session stays your one conversation.
- a8d292b: What you are writing stays with its session and is not sent twice after a lost connection. Ctrl+S sets it aside for later, images included.
- a8d292b: An image has its place in your message, as `[Image #N]`, and numbers go up through a conversation so you can name an earlier one.
- a8d292b: In the conversation, each job has one line that updates in place as its agents move on.
- a8d292b: Every agent belongs to a job, a short-named goal that related agents share: `rucher status` and the GUI group agents by job.
- a8d292b: In a server session, an agent the session thinks of on its own is only proposed: it runs once you confirm it.
- a8d292b: A "New" separator marks what arrived since you last looked, and a blue dot the sessions with an unread reply.
- a8d292b: Agent types, workflows and the config are edited with the CLI and their files: the GUI has no screen for them for now.
- a8d292b: Ctrl+K opens on your recent items and three categories, actions (`/`), places to go (`@`) and search (`?`), instead of one long list.
- a8d292b: Edit an agent's plan, in the GUI or by asking the session: each save is a version, the agent gets what changed and cannot hand in over an edit it has not read, and starting work on the plan freezes it.
- a8d292b: Breaking change: the server protocol moves to version 5, so update the CLI and the desktop app together.
- a8d292b: A message sent while a session works waits in a queue you can edit: Enter queues it for the next turn, Ctrl+Enter puts it into the running one, and after a Stop or a failure it is held.
- a8d292b: The desktop app has no tray icon: closing its window quits it, and the server and your sessions keep running.
- a8d292b: Rename a session or a job, and interrupt every running agent of a job at once, from the GUI or by asking the session.
- a8d292b: The GUI is one screen: your sessions on the left, the conversation in the middle, what waits on you and the jobs on the right, and a status line under the message field.
- a8d292b: The conversation is easier to scan: each stretch of work folds to one line that says what was done, and you open lines one by one, by mouse or with Alt and the arrows.
- a8d292b: The session learns what you did without it, answers, replies and launches, and you see when it has read it.
- a8d292b: A waiting item is either selected from or written in, vim keys on or off: arrows, `j` `k` or digits select, Enter chooses, `i` starts writing and Esc comes back.
- a8d292b: Everything waiting on you, permissions, questions, findings, agents and launches, is one ordered list, and you answer each item where the message field is, without leaving the conversation.

### Patch Changes

- a8d292b: Pasting an image works in the Linux desktop app; it needs `wl-clipboard` or `xclip`.

## 0.1.0-beta.3

### Patch Changes

- b539cae: An update no longer leaves an older server in the way. `rucher server stop` stops a server of an older protocol, and the commands that need the server replace it when it has no session open; otherwise they say to run `rucher server stop --force`. The desktop app reads the installed CLI again every 5 seconds while it warns about it, then reconnects by itself, with no need to quit it.

## 0.1.0-beta.2

### Minor Changes

- 6f84cce: `chat.history` reads a conversation's whole history across compactions and pages it by entry: `before` or `after` take an entry id, `limit` is 50 by default and at most 1000, and the result gives `start` and `total` in entries and `restarted: true` when the cursor was not found. An entry may carry the model's summarized thinking (`reasoning`, `reasoningMs`, which the harness now asks for) and its tool calls (`tools`, inputs trimmed to what a client shows). The GUI chat shows a "Thought" row and one summary row for each stretch of work, opens the main in full mode, loads older history as the reader scrolls up, and shows a thinking state while the model works.
- 40baad4: `chat.send` takes `images` (PNG, JPEG, GIF or WebP, at most 5, 5 MB each and 10 MB in all) for the main and the agents, when the harness takes images (`RunnerInfo.images`); the text may be empty when images are sent. The history shows `[image]` where a message had one. The GUI pastes images into the message as thumbnails, checks the same limits before sending, keeps them when a send fails, and says so when the target takes none.
- 446040e: The desktop app runs as a single instance with a tray icon, opens the agent when its notification is clicked (Linux), and takes files dropped or picked natively. `--interface rucher` on `rucher new` and `rucher resume` opens it. In the chat, Ctrl+S keeps the message as a draft, images included, and drafts survive a restart.
- 446040e: Discuss an agent's question or finding in its own thread: `discussion.open`, `discussion.list` and `discussion.settle`, with `chat.send` and `chat.history` on a thread. The agent proposes an answer or a decision with the new `discussion_propose` tool, and the supervisor accepts it or leaves it for later. A thread turn stays apart from the agent's work: a direct message is refused with `THREAD_BUSY` meanwhile, and other actions reach the agent once the turn ends.
- 40baad4: The GUI is driven from the keyboard: Alt shortcuts launch, focus the message field, the tree or the Desk, go to the main, walk the agents and sessions with the arrows, open the pending action, toggle the stream mode and vim, and stop; the palette shows each command's keys, and Tab moves through every field. Esc no longer interrupts a run: a Stop button and Alt+X do. Every multi-line field is a CodeMirror editor that follows the global vim toggle. The chat footer shows a status line (model, context use, effort) with a warning before compaction, and a tree row shows its details on the name row.
- 446040e: A waiting agent can be put off: Later sends it to the end of the queue, and Later after another agent brings it back to the head once that one has handed in or closed (`agent.later`, or the `later` and `later_after` steps of `agent_step`). It takes the pin off a pinned item.
- 40baad4: Launches go through launch proposals: the supervisor writes an instruction (`launch.request`), the main prepares the proposal with the new `launch_prepare` tool (`launch.prepare`: kind, name, task, mission, model, attachments), and the supervisor confirms it with `agent.create` and its `proposal`, or dismisses it (`launch.dismiss`). Proposals are stored in Carnet and listed in the session view. The GUI's launch dialog opens on the instruction with an optional kind or workflow, sends it to the main or launches directly after showing the proposal, shows the proposals waiting on the Desk, and offers each kind and workflow in the palette. Chat and workflow spawns keep `agent.create` without a proposal. A kind that takes a target (`kinds.list` gives each kind's `target`) gets it on the request and the proposal, and `launch.suggest` reports a bad target as a problem. `agent.create` with a `proposal` takes `name` and `task` from it, and fields the client sends override the proposal's. The name of an open proposal counts as taken, and a launch or a proposal on an archived session is refused with `SESSION_ARCHIVED`.
- 446040e: Breaking change: the server decides and the clients only show. Each waiting item comes with its next actions, carried out by the new `agent.next`; findings come with their order, recommended route and route options; sessions with what they allow (`can`), their mode and title; agents with their step and lines; questions with their options, answered by index; tool calls and permissions with a readable line and the full input; harnesses with their capabilities; the kind and workflow editors with their defaults and resolved draft. The server also keeps the agents' log in the main's chat history and tells clients when the supervisor is needed. After a triage it launches the fix agents, or leaves a launch proposal with the reason when it cannot. These protocol fields are required, so an older client is refused.
- 40baad4: Breaking change: the protocol moves to version 3. A `PROTOCOL_MISMATCH` error carries the server's version and how many runners it has and how many are busy, `rucher version --json` gives the CLI's versions, and `rucher server start` no longer fails when a server of another protocol is running. The GUI checks the server and the CLI before it connects: an outdated server is restarted on its own, after a confirmation only when agents are working, and an outdated CLI gets a warning that names the command to update it, instead of schema errors.
- 446040e: A launch can carry the steps that follow it: `then` on `agent.create`, `agent_start` and launch proposals makes an inline workflow, with chains suggested by `launch.suggest` and a selector in the GUI. Its steps are fixed at launch, and the supervisor is asked between two steps. A workflow can also loop between any two kinds, not only on a review. While a loop runs, its target is held: applying, promoting or reviewing it is refused with `TARGET_HELD`.

### Patch Changes

- Updated dependencies [6f84cce]
- Updated dependencies [40baad4]
- Updated dependencies [446040e]
- Updated dependencies [446040e]
- Updated dependencies [40baad4]
- Updated dependencies [446040e]
- Updated dependencies [40baad4]
- Updated dependencies [446040e]
  - @rucher/protocol@0.4.0-beta.3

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
