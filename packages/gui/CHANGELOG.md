# @rucher/gui

## 0.3.0-beta.3

### Minor Changes

- a059fab: Every dropdown of the app has the app's own style.
- a059fab: `context.compactAbove` is now a number of tokens, 200k by default, capped at 80 % of the harness's limit: an old percentage is ignored, with a warning. Above it, the server compacts an agent that starts as a fork, and compacts an agent or orchestrator before new work, keeping what its type needs, as Claude Code's own compaction of an agent now does too. A Grok Build agent also compacts where its sandbox cannot run, and keeps its context size across a restart.
- a059fab: The app shows what you do at once, before the server confirms it: answers and other gestures on waiting items, messages, plan steps, settings, session changes, applies, commits and the end of a job. A refused one comes back with the reason, keeping what you typed, and a lost connection says what may not have happened.
- a059fab: Ask a session of the Rucher server to have a job deliver to a branch of its own, such as a new one from `develop`: its agents and reviews read that branch's folder, and their work is applied and committed there, never in your checkout unless that is the one. Nothing is merged or pushed by itself. The app shows where the work lands.
- a059fab: An agent's load reads `light`, `medium`, `heavy` or `very heavy` in plans, agent types, presets and settings, and you can change a step's load on the plan graph before you approve the plan.
- a059fab: The maximum room now follows the size of your machine. Set it as a share of the machine in Settings or with a percentage in `machine.points`. Rucher offers to raise it in percent, up to 125 %, counting only the waits since it last changed.
- a059fab: The room of the machine is told in shares of it and in words, never in points: a gauge in the app's top bar opens its details with the real use of processor and memory, and each agent and heavy command says why it waits or weighs a lot.
- a059fab: A plan waiting for your approval shows its graph on its card, where you can change how a step runs.
- a059fab: A preset of yours with the name of a built-in one that replaces its text, or leaves it without any, is now warned about.
- a059fab: The questions of a session show one at a time, and your answers are kept when you leave or reload the app.
- a059fab: A waiting message that the server wrote says in plain words what it is and what removing it loses, and send buttons show only when there is a choice.
- a059fab: The Specs panel sits at the bottom of the right column and lists one line per spec of the session or the workspace, with See all, Undo, and a confirmation when agents at work use the spec. A detached spec is kept, even through an archive or a purge, and can be reattached.
- a059fab: A blue dot goes when you open its session or agent, and says on hover what is new.

## 0.3.0-beta.2

### Minor Changes

- f7a8f8b: Create and edit agent types and presets in Settings. Customize a built-in one and only what you change is kept, so the rest follows Rucher's updates. When the original of a prompt you changed is updated, Settings shows the differences, and you keep yours or take the new one. Every change can be undone.
- f7a8f8b: List in `run.allowed` the models that your session, or the orchestrator of a job, may choose from when neither you, the step nor the preset names one. With an empty list, the type's default is used, as before.
- f7a8f8b: Settings keeps the API keys of Cloudflare and Typesafe in `keys.json`, readable by you alone, never in the config. The file tools of sessions and agents cannot read it. The features that will use these keys come in later versions.
- f7a8f8b: A mistake in `config.json` or `workspace.json` no longer hides a workspace or puts settings back to their defaults: Rucher goes on with the last valid version and names the error and its line. Settings changes nothing until the file is fixed, then takes it up again without a restart.
- f7a8f8b: Sign in to Grok Build from the Harnesses page of Settings, in your browser. Grok Build keeps the key itself, and your account's models are offered without a restart. The page also says when a sign-in has expired.
- f7a8f8b: Claude Code's automatic memory is now off in what Rucher launches. To keep it, set `context.harnessMemory` to `true`, or turn it on in Settings.
- f7a8f8b: Turn a harness off in Settings, or with `harness.<id>.enabled: false`: it is no longer offered, and a default, a type, a preset or a step that still names it does not start and says why. Agents at work go on. Settings also shows each harness's version, and says when `ANTHROPIC_API_KEY` replaces your Claude subscription.
- f7a8f8b: Write rules for every session and agent in `~/.config/rucher/rules/*.md`. Settings edits them, as well as each workspace's `AGENTS.md` and your notes by repo, and shows the instruction files found in the repos.
- f7a8f8b: Settings shows the sensors of your computer with their current reading and the limits in force. Change the limits of one, or ignore it, without looking up its name.
- f7a8f8b: Change Rucher's settings in the app: `Ctrl+,` opens Settings, with a Global page and one per workspace. Each setting says what it does and where its value comes from. A change is saved at once in the same config files, with Undo and a way back to the inherited value, and a file changed by hand is read again without a restart.

## 0.3.0-beta.1

### Minor Changes

- 844b241: Pausing an agent now really pauses it: it gives its points back, shows ⏸ and `paused`, and only you, your session or the orchestrator of its job start it again, with Resume or a message. Neither free room nor a restart of the server does. `/agent:stop` and `/job:stop` are now `/agent:pause` and `/job:pause`, with `/agent:resume` and `/job:resume` beside them. Waiting for a permission shows 🔐, and waiting for an answer ❓.

## 0.3.0-beta.0

### Minor Changes

- be89e5b: Choose the harness, model and effort of a new session, a launch or a plan step in the app. What would be refused is greyed, with the reason.
- 816711a: Full test suites, end-to-end tests and large builds reserve their own points with `rucher run -- <command>`, wait for room, then give them back when they end. Agents, orchestrators and sessions are told to use it, and a command of the new `heavy` list of the config is refused without it. A waiting one can be started by hand.
- 123ddb2: The graph of a job opens from its step count for a job started without a plan too.
- 816711a: The room follows the machine: its total goes down when other programs or heat take their share, and comes back slowly, never over `machine.points`. When that limit alone keeps work waiting for more than an hour over 7 days, Rucher asks you whether to raise it.
- 816711a: An agent holds points for what it really uses: its level only says how many it starts with, then they go up after 30 seconds of more use and down after 2 minutes of less, so agents that only think no longer keep others waiting. The app and `rucher status` show the points in use and why something waits.
- be89e5b: A question that no approved step covers is yours to answer: the session no longer answers it for you, unless `gestures.question` is `auto`. A plan shows which answers the session or an orchestrator gave.

## 0.2.0

### Minor Changes

- 4360796: Applied work you allowed to commit is committed without you, after the work it depends on. The Applies panel stays current, with one row per agent.
- 2743969: When an answer differs from what an implement agent recommended, resuming it comes before applying its work, so the answer is not lost. Promoting a plan of several steps says that one agent gets the whole plan.
- ced6be0: Drag the empty area of a plan's graph to move through it, and pick Named or Temporary when creating a session; the status line no longer shows the computer's state. Restarting the app after an update no longer loses text you have not sent.
- 4360796: A conflict or a failed check is sent back to its agent by itself, and the app says who works on it. You get the choices once nobody does.
- e064d4a: The app shows what is applied, stacked and blocked, with Commit, Unapply and, for a conflict, send back, apply anyway or cancel.
- 2743969: A click outside a window does what Esc does, and the launch window keeps what you typed until it is sent.
- 2743969: Actions are written `namespace:name`, as in `/gui:vim`, the way harness commands are.
- 2743969: Agents survive a compaction better: a read-only agent keeps a notes file, is told once to bring it up to date before a compaction, and every agent is told what to read again after one. The agent's row and its report say how often it was compacted, and its context turns amber when it is nearly full.
- 2743969: The external editor (Ctrl+X Ctrl+E) is gone from the message field, a click dismisses the notices above it, and the Ctrl+Enter label of a waiting message is a button.
- 8b369c2: Code blocks have a Copy button.
- 3009dbe: A band says when the app is not on your real data, and a copy of your data cannot touch anything outside it.
- e064d4a: Detach a session from the app or with `rucher detach`, then go on in a terminal or in the app.
- 3009dbe: Mark a session as done or hide it, until its next message or resume.
- e064d4a: Agents stopped by a crash, a shutdown or a closed terminal say so, with the cause, and resume in one action. A turn that failed says why and waits on whoever can act.
- 2743969: Set the effort wherever a harness and a model are set: in the config, at a launch, in a plan's step or a promotion. The model list is the account's own, with the efforts each model takes. Before going back to 0.7, remove any effort from the global config, or 0.7 refuses to read it.
- e064d4a: Switching workspaces is fast whatever the length of the threads.
- 3009dbe: Text typed before a Resume is no longer lost, a long thread keeps its end, and commands show how long they took.
- e064d4a: A plan shows as a graph: change a step's model before approving, follow each step while the job runs, answer and apply from it, all by keyboard.
- 3009dbe: Kinds, presets and launches say `isolated` and `changes` where they said `worktree`. In your own kind or profile files, replace `worktree` in `access` and `deliver` with `isolated`, and in `produces` with `changes`; Carnet's own data is converted.
- 4360796: A job's finished agents fold into one line that opens onto their threads and reports, and the button that ends a job reads "Mark job as done".
- e064d4a: Each job is one live block in the thread, and each agent started, stopped, paused or resumed is one line with who did it.
- e064d4a: A job ends when it is declared done, by its orchestrator or by you with "Mark job as done", which says what is missing.
- e064d4a: A plan's steps start by themselves once you approve it: side by side when they can, each with its own agent, harness, model and effort, with review loops and the applies between them. Skip, stop, resume or start a step again from the job.
- 3009dbe: `Ctrl+F` outside a field goes to the session search. `gg` and `G` outside a field go to the start and the end of the conversation.
- ced6be0: Links open in your default browser from the desktop app, and bare addresses, email links and links with parentheses can be clicked.
- 4360796: The app's views stay up to date whatever made the change, and you are notified of everything new that waits on you.
- e064d4a: Rucher watches the computer: nothing starts without room, the costliest agents pause near a limit, all freeze in an emergency and resume one at a time. Set limits and load levels in `machine`, per sensor if needed.
- 3009dbe: A right-click on a session, or its "…" button, opens a menu: Done, Hide, Rename, Archive. Selected text gives Copy, a field gives Cut, Copy and Paste; the browser's own menu, with its Reload, is gone.
- 3009dbe: The "New" bar sits above the messages that arrived while you were away, and goes 3 seconds after you see it.
- 3009dbe: Harness, model and effort are chosen in one place for every launch, which says why each was chosen.
- e064d4a: A job of several steps has an orchestrator that reads reports, sends findings back and passes to you only what is yours to decide. It applies and commits only with your words, such as "apply and commit at the end" in the request, or where your `gestures` settings say `auto`.
- ced6be0: Write "commit and push until the feature is done" and Rucher keeps it for that job, commits and pushes without asking again, and shows it in the app with Cancel. A push only goes to the branch yours follows, never forced; anything unusual is asked first.
- ced6be0: Pin a session to keep it at the top and among the recent ones: from its menu in the app, with `/session:pin`, or with `rucher sessions pin`.
- 4360796: A preset launched from the message field, such as `/feature`, shows in the thread as your own message.
- 3009dbe: Presets: a launch saved as a Markdown file (kind, harness, model, effort, attached specs) starts from its name and a mission, with `rucher presets`, `/` or Ctrl+K. The launch window shows where each value came from.
- 2743969: In a server session, an agent promoted to its next step stays the same agent: it keeps its conversation, its harness and its model, and it is told where its new report goes.
- 3009dbe: The Carnet database is upgraded: to go back to an earlier version, put back the copy Rucher made first, in its `backups` folder.
- e064d4a: Workflows are gone: a plan's steps and presets replace them. A `workflows` folder or key is ignored with a warning (`rucher config check` lists it), and an open session is told once what its runs had left to start. Agents already started go on, except in a Claude Code session left open in a terminal: they cannot hand in until it is restarted, so let them finish before updating. This changes the protocol: update the CLI and the desktop app together, then quit those sessions and reopen them with `rucher resume`; one still open is told so once.
- e064d4a: Each queued message goes after the turn, after the running call or now, as you choose. A message taken back and sent again is no longer lost.
- 4360796: The up arrow takes a queued message back into the message field.
- 2743969: Each queued message says when it goes, and a held queue says so even during a turn.
- 4360796: Attach, move and detach spec folders from the app's Specs panel or its palette.
- 4360796: A read-only `spec-index` agent creates or regenerates a spec's index, from the app too. Rucher writes the file once you accept it.
- e064d4a: A brief can name one entry or section of an attached spec, and the app shows which specs changed since they were read.
- 371a15a: The app shows specs in a panel under the sessions, which you can resize and fold. An entry opens in its own reading window.
- 3009dbe: Spec folders can be attached to a workspace, a session or an agent, which then gets a short map and reads one entry or section with `spec_read`. `rucher spec` attaches, checks and compares them, and can ask an agent to write a missing index.
- 3009dbe: Text streams smoothly whatever the length of the reply or the conversation, and the message field no longer freezes meanwhile.
- 3009dbe: Claude's suggested next message can show in grey in the empty message field, taken with Tab. It is off by default: `sessions.promptSuggestions`.
- 2743969: Markdown tables show as tables in the thread, the reports and the plans.
- 3009dbe: Create a temporary session from the app, with or without a name, in the form or with `/session:tmp`.
- e064d4a: Alt+H shows when each item of a thread happened.
- 3009dbe: `rucher update` updates the CLI and the desktop app together, with one password. In the app, the "CLI too old" warning becomes an "Update" button.
- 3009dbe: An agent waiting on you shows once in "Waiting on you", with how many findings it has and how many are blocking.
- e064d4a: "Waiting on you" holds only what waits on you: what the session or an orchestrator is to settle is grey, with who has it.
- 2743969: The last line of a thread says what is happening and for how long: the running command, a thought, a file being written.

## 0.1.0

### Minor Changes

- 6f84cce: `chat.history` reads a conversation's whole history across compactions and pages it by entry: `before` or `after` take an entry id, `limit` is 50 by default and at most 1000, and the result gives `start` and `total` in entries and `restarted: true` when the cursor was not found. An entry may carry the model's summarized thinking (`reasoning`, `reasoningMs`, which the harness now asks for) and its tool calls (`tools`). In the GUI conversation each stretch of work folds to one line that says what was done, which you open by mouse or with Alt and the arrows; older history loads as you scroll up, and a thinking state shows while the model works.
- 40baad4: Send images to a session or an agent, up to 5 in a message: paste, drop or pick them in the GUI. Each has its place in your message, as `[Image #N]`, and numbers go up through a conversation so you can name an earlier one.
- a8d292b: In the GUI, actions are named after what they change (`session compact`, `agent stop`, `gui vim`) and run from `/` in the message field, with the harness's own commands listed under its name.
- a8d292b: A compaction shows in the conversation while it runs, then with what it saved.
- 446040e: Discuss an agent's question or finding in its own thread: `discussion.open`, `discussion.list` and `discussion.settle`, with `chat.send` and `chat.history` on a thread. The agent proposes an answer or a decision with the new `discussion_propose` tool, and the supervisor accepts it or leaves it for later. A thread turn stays apart from the agent's work: a direct message is refused with `THREAD_BUSY` meanwhile, and other actions reach the agent once the turn ends.
- a8d292b: What you are writing stays with its session and is not sent twice after a lost connection. Ctrl+S sets it aside for later, images included.
- 158bd72: The desktop app ships as a `.deb` (amd64) named `rucher-desktop`, attached to its own `gui-v<version>` GitHub Release, a prerelease for a beta. It needs the `rucher` CLI installed, and finds it even when only the login shell's PATH holds it (nvm, fnm, pnpm); `rucher new` and `rucher resume` open it with `--interface rucher`. It runs as a single instance, opens what an agent waits on when you click its notification (Linux), takes files dropped on it or picked from disk, and pastes images (on Linux with `wl-clipboard` or `xclip`). Closing its window quits it; the server and your sessions keep running.
- 40baad4: The GUI works from the keyboard: Alt shortcuts for the common gestures, Ctrl+Tab between workspaces, and optional vim keys in the writing fields. A waiting item is either selected from or written in: arrows, `j` `k` or digits select, Enter chooses, `i` starts writing and Esc comes back. Esc never stops a run: the Stop button, `/session stop` or Alt+X do.
- 32aaf27: Preview of the Rucher GUI, a client of the Rucher server: run sessions, talk to them and handle what their agents hand in. It is one dark screen, with your sessions on the left under workspace tabs, the conversation in the middle, what waits on you and the jobs on the right, and a status line under the message field. Reports, plans, findings and an agent's thread open in a window over the session. It reaches the server over a local socket, with no port open. Agent types, workflows and the config are still edited with the CLI and their files.
- 9cde6d2: In the Rucher server, Claude Code's own permission system now decides what is asked, in the mode the autonomy profile picks: the new `autonomy.permissions` (`default` or `auto`; `off` and `assist` use `default`, `auto` and `bot` use `auto`). The `permission` gesture and the `permission` decision are gone: `autonomy.gestures.permission` and `decide.decisions.permission` are ignored, with a warning from `config check` and `profiles check`. A permission question carries its `cause` and, when the harness can grant it, an "allow for the session" choice (`permission.resolve` takes `scope`), offered on the waiting item in the GUI and at the prompt of `rucher server chat`; it lasts for the agent's run and is lost on resume. `Agent`, `Workflow`, `RemoteTrigger`, `CronCreate`, `ScheduleWakeup`, `EnterWorktree` and `ExitWorktree` are denied to the main and the agents, a write into another open agent's worktree or sandbox is refused, and agents' Bash runs in Claude Code's OS sandbox where the host supports it.
- a8d292b: Every agent belongs to a job, a short-named goal that related agents share: `rucher status` and the GUI group agents by job, and in the GUI conversation each job has one line that updates in place as its agents move on.
- 446040e: A waiting agent can be put off: Later sends it to the end of the queue, and Later after another agent brings it back to the head once that one has handed in or closed (`agent.later`, or the `later` and `later_after` steps of `agent_step`). It takes the pin off a pinned item.
- 40baad4: In the GUI, launch an agent or a workflow by writing what you want: the main prepares a launch proposal that you confirm, edit or dismiss, or you open one already filled in and launch it yourself.
- a8d292b: In a server session, an agent the session thinks of on its own is only proposed: it runs once you confirm it.
- a8d292b: A "New" separator marks what arrived since you last looked, and a blue dot the sessions with an unread reply.
- a8d292b: Ctrl+K opens on your recent items and three categories, actions (`/`), places to go (`@`) and search (`?`), instead of one long list. Actions and places are also found by some of their letters (`sehi` for `session archive`).
- a8d292b: Edit an agent's plan, in the GUI or by asking the session: each save is a version, the agent gets what changed and cannot hand in over an edit it has not read, and starting work on the plan freezes it.
- a8d292b: A message sent while a session works waits in a queue you can edit: Enter queues it for the next turn, Ctrl+Enter puts it into the running one, and after a Stop or a failure it is held.
- a8d292b: Rename a session or a job, and interrupt every running agent of a job at once, from the GUI or by asking the session.
- 32aaf27: Each agent and session shows what it runs on: model and effort, and for an agent whether it is a fork or cold. `xhigh` joins the efforts.
- 446040e: Breaking change: the server decides and clients only show, so what you are offered on an agent, a finding or a session is what is possible now, and an older client is refused. After a triage, the server launches the agents that fix the findings, or asks you to confirm them.
- be40a2d: Breaking change. A session summary and a session view carry a computed `activity` (`running`, `waiting` or `idle`), an `age` (`recent`, `past`, `dormant` or `archived`) and `archivedAt` instead of `status`. Sessions archive by age: a sweep at session start, at server start and on `session.create` and `session.resume` stamps the idle ones that reached the archive age (live sessions wait for their process to end), and the new `sessions.age` config sets the thresholds. `session.archive` and `find` are final methods; `session.archive` refuses a session that is not idle (`SESSION_NOT_IDLE`) and `session.resume` an archived one (`SESSION_ARCHIVED`). `rucher sessions drop` becomes `rucher sessions archive` and the MCP tool `session_drop` becomes `session_archive`, with no alias; `rucher sessions clean --older-than` is removed, `clean` archives by age. A named session is now deleted after 3 idle days only when you archived it by hand and it has no agent history: one archived by age, by the sweep or by `clean`, is kept. `--purge` also deletes the conversations of the agents the server ran for the session, except those of read-only agents closed before it was archived. `rucher sessions` lists temp sessions and hides dormant ones, `session.list` always includes temp sessions, and `rucher find` leaves archived sessions out. The GUI sidebar shows recent sessions, a folded Past group and a dormant counter, with a dormant search and an archive action.
- a8d292b: The session learns what you did without it, answers, replies and launches, and you see when it has read it.
- 12e76fc: A Claude Code session left in a terminal can move to the server and go on in the GUI: attach it, or just send it a message once its terminal is closed. The move is for good.
- 40baad4: Breaking change: the server protocol moves from version 1 to 5, so update the CLI and the desktop app together. `rucher server stop` also stops a server of an older protocol, and the commands that need the server replace it when it has no session open; otherwise they say to run `rucher server stop --force`. The desktop app checks the server and the CLI before it connects: an outdated server is restarted on its own, after asking when agents are working, and an outdated CLI gets a warning that names the command to update it.
- a8d292b: Everything waiting on you, permissions, questions, findings, agents and launches, is one ordered list, and you answer each item where the message field is, without leaving the conversation.
- 446040e: A launch can carry the steps that follow it: `then` on `agent.create`, `agent_start` and launch proposals makes an inline workflow, with chains suggested by `launch.suggest` and a selector in the GUI. Its steps are fixed at launch, and the supervisor is asked between two steps. A workflow can also loop between any two kinds, not only on a review. While a loop runs, its target is held: applying, promoting or reviewing it is refused with `TARGET_HELD`.
