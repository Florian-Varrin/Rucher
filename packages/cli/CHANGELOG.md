# @rucher/cli

## 0.9.0-beta.3

### Minor Changes

- a059fab: A command of a Claude Code session or agent on the server that reads its input no longer waits for ever.
- a059fab: `context.compactAbove` is now a number of tokens, 200k by default, capped at 80 % of the harness's limit: an old percentage is ignored, with a warning. Above it, the server compacts an agent that starts as a fork, and compacts an agent or orchestrator before new work, keeping what its type needs, as Claude Code's own compaction of an agent now does too. A Grok Build agent also compacts where its sandbox cannot run, and keeps its context size across a restart.
- a059fab: `context.harnessMemory` stays as you set it while the config file is broken.
- a059fab: The app shows what you do at once, before the server confirms it: answers and other gestures on waiting items, messages, plan steps, settings, session changes, applies, commits and the end of a job. A refused one comes back with the reason, keeping what you typed, and a lost connection says what may not have happened.
- a059fab: Ask a session of the Rucher server to have a job deliver to a branch of its own, such as a new one from `develop`: its agents and reviews read that branch's folder, and their work is applied and committed there, never in your checkout unless that is the one. Nothing is merged or pushed by itself. The app shows where the work lands.
- a059fab: An agent's load reads `light`, `medium`, `heavy` or `very heavy` in plans, agent types, presets and settings, and you can change a step's load on the plan graph before you approve the plan.
- a059fab: The maximum room now follows the size of your machine. Set it as a share of the machine in Settings or with a percentage in `machine.points`. Rucher offers to raise it in percent, up to 125 %, counting only the waits since it last changed.
- a059fab: The room of the machine is told in shares of it and in words, never in points: a gauge in the app's top bar opens its details with the real use of processor and memory, and each agent and heavy command says why it waits or weighs a lot.
- a059fab: A new hand-in no longer keeps the next step its agent had recommended before, and a compacted agent is told its name to read its brief again.
- a059fab: A preset of yours with the name of a built-in one that replaces its text, or leaves it without any, is now warned about.
- a059fab: An agent's open question stays in Waiting on you while its work is under review.
- a059fab: A waiting message that the server wrote says in plain words what it is and what removing it loses, and send buttons show only when there is a choice.
- a059fab: An answer given as a session closes now reaches its agent when resumed, a pause asked after a message holds, and replying no longer waits for the agent's process.
- a059fab: Agents find what they need in a large spec: a long map is cut section by section, `spec_read` searches the attached files, and a review, verify or fix gets the spec pieces of the step it is about.
- a059fab: The Specs panel sits at the bottom of the right column and lists one line per spec of the session or the workspace, with See all, Undo, and a confirmation when agents at work use the spec. A detached spec is kept, even through an archive or a purge, and can be reattached.
- a059fab: Full test suites now run in verify steps only: implement agents run the tests linked to their change, and a verify is told which heavy commands already ran on its code and what earlier checks of the job found.

## 0.9.0-beta.2

### Minor Changes

- f7a8f8b: Create and edit agent types and presets in Settings. Customize a built-in one and only what you change is kept, so the rest follows Rucher's updates. When the original of a prompt you changed is updated, Settings shows the differences, and you keep yours or take the new one. Every change can be undone.
- f7a8f8b: List in `run.allowed` the models that your session, or the orchestrator of a job, may choose from when neither you, the step nor the preset names one. With an empty list, the type's default is used, as before.
- f7a8f8b: Settings keeps the API keys of Cloudflare and Typesafe in `keys.json`, readable by you alone, never in the config. The file tools of sessions and agents cannot read it. The features that will use these keys come in later versions.
- f7a8f8b: A mistake in `config.json` or `workspace.json` no longer hides a workspace or puts settings back to their defaults: Rucher goes on with the last valid version and names the error and its line. Settings changes nothing until the file is fixed, then takes it up again without a restart.
- f7a8f8b: Sign in to Grok Build from the Harnesses page of Settings, in your browser. Grok Build keeps the key itself, and your account's models are offered without a restart. The page also says when a sign-in has expired.
- f7a8f8b: Claude Code's automatic memory is now off in what Rucher launches. To keep it, set `context.harnessMemory` to `true`, or turn it on in Settings.
- f7a8f8b: Turn a harness off in Settings, or with `harness.<id>.enabled: false`: it is no longer offered, and a default, a type, a preset or a step that still names it does not start and says why. Agents at work go on. Settings also shows each harness's version, and says when `ANTHROPIC_API_KEY` replaces your Claude subscription.
- f7a8f8b: Write rules for every session and agent in `~/.config/rucher/rules/*.md`. Settings edits them, as well as each workspace's `AGENTS.md` and your notes by repo, and shows the instruction files found in the repos.
- f7a8f8b: Every session and agent, on Claude Code or Grok Build, is told the path of each repo's `AGENTS.md`, or `CLAUDE.md` without one, to read it before working there. Rucher no longer loads the text of a repo's `AGENTS.md` into Claude Code at the start.
- f7a8f8b: Settings shows the sensors of your computer with their current reading and the limits in force. Change the limits of one, or ignore it, without looking up its name.
- f7a8f8b: Change Rucher's settings in the app: `Ctrl+,` opens Settings, with a Global page and one per workspace. Each setting says what it does and where its value comes from. A change is saved at once in the same config files, with Undo and a way back to the inherited value, and a file changed by hand is read again without a restart.

## 0.9.0-beta.1

### Minor Changes

- cfc2074: A Grok Build agent no longer stays at work long after its last message, and a Grok worker that stops answering, or ignores an interrupt, no longer holds its agent.
- 844b241: Pausing an agent now really pauses it: it gives its points back, shows ⏸ and `paused`, and only you, your session or the orchestrator of its job start it again, with Resume or a message. Neither free room nor a restart of the server does. `/agent:stop` and `/job:stop` are now `/agent:pause` and `/job:pause`, with `/agent:resume` and `/job:resume` beside them. Waiting for a permission shows 🔐, and waiting for an answer ❓.

## 0.9.0-beta.0

### Minor Changes

- d836058: The session learns, without a turn of its own, what you answered an agent of a job its orchestrator leads, so it no longer asks you again.
- be89e5b: Agents of the Rucher server can run on Grok Build (`harness: grok-build`), with your account's models and efforts, the `default` and `auto` permission modes, Rucher's guard, messages read in the turn at work and compaction. Rucher starts no Grok login yet: connect the account outside Rucher or set `CURSOR_API_KEY` or `GROK_BUILD_API_KEY`. The SDK is an optional dependency of the CLI: without it, everything else works.
- be89e5b: A whole session of the Rucher server can run on Grok Build: it launches and follows agents, asks you its questions and applies their work, and its plans keep its harness. In `auto`, it edits the files of your workspace's repositories without asking. A Grok session has no terminal to move to: it stays in the server.
- be89e5b: Choose the harness, model and effort of a new session, a launch or a plan step in the app. What would be refused is greyed, with the reason.
- 816711a: Full test suites, end-to-end tests and large builds reserve their own points with `rucher run -- <command>`, wait for room, then give them back when they end. Agents, orchestrators and sessions are told to use it, and a command of the new `heavy` list of the config is refused without it. A waiting one can be started by hand.
- 123ddb2: The graph of a job opens from its step count for a job started without a plan too.
- 816711a: The room follows the machine: its total goes down when other programs or heat take their share, and comes back slowly, never over `machine.points`. When that limit alone keeps work waiting for more than an hour over 7 days, Rucher asks you whether to raise it.
- be89e5b: A session and its agents can no longer edit, with a file tool, the worktree, sandbox or report of another session's open agent.
- 75eacce: Plans run more steps side by side: a step waits only for what it cannot start without, and a plan says why its longest chain waits.
- 40fe6b4: A session gives work of several steps to a plan agent, so that you approve the steps before they start. It opens a job by itself only for steps you spelled out.
- 816711a: An agent holds points for what it really uses: its level only says how many it starts with, then they go up after 30 seconds of more use and down after 2 minutes of less, so agents that only think no longer keep others waiting. The app and `rucher status` show the points in use and why something waits.
- be89e5b: A question that no approved step covers is yours to answer: the session no longer answers it for you, unless `gestures.question` is `auto`. A plan shows which answers the session or an orchestrator gave.
- a8a239b: Temporary sessions stay in the lists longer: they are folded after 2 active days instead of 1, and hidden after 4 instead of 3. A config that sets only `sessions.age.tmp.dormant` to `2` must now set `past` to `1` too.
- be89e5b: What waits on you is no longer lost or late: an agent hidden by an older Main line is listed again, an apply freed by a review reaches you at once, and after a compaction the session is told every agent that waits and why.

## 0.8.0

### Minor Changes

- 4360796: Applied work you allowed to commit is committed without you, after the work it depends on. The Applies panel stays current, with one row per agent.
- 2743969: When an answer differs from what an implement agent recommended, resuming it comes before applying its work, so the answer is not lost. Promoting a plan of several steps says that one agent gets the whole plan.
- 4360796: A conflict or a failed check is sent back to its agent by itself, and the app says who works on it. You get the choices once nobody does.
- e064d4a: The app shows what is applied, stacked and blocked, with Commit, Unapply and, for a conflict, send back, apply anyway or cancel.
- 2743969: Actions are written `namespace:name`, as in `/gui:vim`, the way harness commands are.
- 4360796: `gestures.commit` can be `auto` when work is applied to your branch: Rucher then commits what it applies. It never pushes by itself from this setting.
- 2743969: Agents survive a compaction better: a read-only agent keeps a notes file, is told once to bring it up to date before a compaction, and every agent is told what to read again after one. The agent's row and its report say how often it was compacted, and its context turns amber when it is nearly full.
- 8b369c2: Code blocks have a Copy button.
- 3009dbe: A band says when the app is not on your real data, and a copy of your data cannot touch anything outside it.
- 2743969: A new session whose Claude dies before doing anything is removed, so its name is free again.
- e064d4a: Detach a session from the app or with `rucher detach`, then go on in a terminal or in the app.
- 3009dbe: Mark a session as done or hide it, until its next message or resume.
- e064d4a: Agents stopped by a crash, a shutdown or a closed terminal say so, with the cause, and resume in one action. A turn that failed says why and waits on whoever can act.
- 2743969: Set the effort wherever a harness and a model are set: in the config, at a launch, in a plan's step or a promotion. The model list is the account's own, with the efforts each model takes. Before going back to 0.7, remove any effort from the global config, or 0.7 refuses to read it.
- 3009dbe: Text typed before a Resume is no longer lost, a long thread keeps its end, and commands show how long they took.
- e064d4a: `rucher` refuses an unknown flag and names the right one.
- e064d4a: A plan shows as a graph: change a step's model before approving, follow each step while the job runs, answer and apply from it, all by keyboard.
- 3009dbe: Rucher copies the Carnet database before upgrading it and keeps the copies of the last 5 upgrades. An unpublished build never upgrades your real data.
- 4360796: An agent that stops without handing in is reported. After Rucher stops, updates or crashes, it resumes what it was running; after a computer shutdown, resuming stays your choice.
- 3009dbe: Kinds, presets and launches say `isolated` and `changes` where they said `worktree`. In your own kind or profile files, replace `worktree` in `access` and `deliver` with `isolated`, and in `produces` with `changes`; Carnet's own data is converted.
- e064d4a: Each job is one live block in the thread, and each agent started, stopped, paused or resumed is one line with who did it.
- e064d4a: A job ends when it is declared done, by its orchestrator or by you with "Mark job as done", which says what is missing.
- e064d4a: A plan's steps start by themselves once you approve it: side by side when they can, each with its own agent, harness, model and effort, with review loops and the applies between them. Skip, stop, resume or start a step again from the job.
- 2743969: Launching with the number of a closed job opens that job again.
- 4360796: The app's views stay up to date whatever made the change, and you are notified of everything new that waits on you.
- e064d4a: Rucher watches the computer: nothing starts without room, the costliest agents pause near a limit, all freeze in an emergency and resume one at a time. Set limits and load levels in `machine`, per sensor if needed.
- 3009dbe: Harness, model and effort are chosen in one place for every launch, which says why each was chosen.
- e064d4a: A job of several steps has an orchestrator that reads reports, sends findings back and passes to you only what is yours to decide. It applies and commits only with your words, such as "apply and commit at the end" in the request, or where your `gestures` settings say `auto`.
- ced6be0: When Claude runs out of tokens, its agents pause and one question covers all your sessions: wait and resume by itself, do nothing, or let another model take over in the same worktree. Choose that model in `tokens.equivalents`.
- 4360796: A job's orchestrator or your session first settles what is blocked, with the new `unblock` tool; you are asked only when it cannot.
- 4360796: A paused agent that still has to hand in goes on by itself once there is room, even one waiting on its own command, unless you stopped it.
- ced6be0: Write "commit and push until the feature is done" and Rucher keeps it for that job, commits and pushes without asking again, and shows it in the app with Cancel. A push only goes to the branch yours follows, never forced; anything unusual is asked first.
- ced6be0: Pin a session to keep it at the top and among the recent ones: from its menu in the app, with `/session:pin`, or with `rucher sessions pin`.
- 4360796: A preset launched from the message field, such as `/feature`, shows in the thread as your own message.
- 3009dbe: Presets: a launch saved as a Markdown file (kind, harness, model, effort, attached specs) starts from its name and a mission, with `rucher presets`, `/` or Ctrl+K. The launch window shows where each value came from.
- 2743969: In a server session, an agent promoted to its next step stays the same agent: it keeps its conversation, its harness and its model, and it is told where its new report goes.
- 3009dbe: The Carnet database is upgraded: to go back to an earlier version, put back the copy Rucher made first, in its `backups` folder.
- e064d4a: Workflows are gone: a plan's steps and presets replace them. A `workflows` folder or key is ignored with a warning (`rucher config check` lists it), and an open session is told once what its runs had left to start. Agents already started go on, except in a Claude Code session left open in a terminal: they cannot hand in until it is restarted, so let them finish before updating. This changes the protocol: update the CLI and the desktop app together, then quit those sessions and reopen them with `rucher resume`; one still open is told so once.
- e064d4a: Each queued message goes after the turn, after the running call or now, as you choose. A message taken back and sent again is no longer lost.
- 2743969: Each queued message says when it goes, and a held queue says so even during a turn.
- 2743969: A read-only agent can be given its own folder to work in (`sandbox` in `agent_create`), and its brief and every refusal say where it may write.
- ced6be0: The server no longer keeps a processor busy over an overdue item, says why it could not start, removes the temporary folders of closed agents, and drops a question about a launch already made. An agent with nothing left to decide is closed without asking you.
- 4360796: Attach, move and detach spec folders from the app's Specs panel or its palette.
- 4360796: When a spec changes, an open session and the agents that read it are told what changed, once.
- 4360796: A read-only `spec-index` agent creates or regenerates a spec's index, from the app too. Rucher writes the file once you accept it.
- 4360796: Large spec files are read in parts, orchestrators and plans get the spec, and a new server session has it from its first message. An invalid index keeps the last valid one in use, and every file it leaves out is reported.
- e064d4a: A brief can name one entry or section of an attached spec, and the app shows which specs changed since they were read.
- 371a15a: The app shows specs in a panel under the sessions, which you can resize and fold. An entry opens in its own reading window.
- 3009dbe: Spec folders can be attached to a workspace, a session or an agent, which then gets a short map and reads one entry or section with `spec_read`. `rucher spec` attaches, checks and compares them, and can ask an agent to write a missing index.
- 3009dbe: Claude's suggested next message can show in grey in the empty message field, taken with Tab. It is off by default: `sessions.promptSuggestions`.
- 3009dbe: Create a temporary session from the app, with or without a name, in the form or with `/session:tmp`.
- ced6be0: A message an agent had not read when Rucher stopped, or when you detached the session, is no longer lost: it is sent once Rucher runs the session again.
- 4360796: `rucher update` no longer hangs at the end of the install on systems that use sudo-rs.
- 3009dbe: `rucher update` updates the CLI and the desktop app together, with one password. In the app, the "CLI too old" warning becomes an "Update" button.
- e064d4a: New kind `verify`: it tests the applied work, fixes the small things and sends the big ones back. Implement agents test only what they change, and `apply.check` runs before Rucher commits.
- ced6be0: A session where anything waits on you says so in every list and is never put away for its age. `rucher status` also shows the permissions and questions asked during a turn.
- 3009dbe: An agent waiting on you shows once in "Waiting on you", with how many findings it has and how many are blocking.
- e064d4a: "Waiting on you" holds only what waits on you: what the session or an orchestrator is to settle is grey, with who has it.
- 4360796: The session also wakes for its blocked and finished jobs, and a restart loses no wake.
- e064d4a: The session wakes when its agents end, so that work goes on without a message from you.
- ced6be0: Approving a plan now starts all its steps. With `waves.launch` set to `confirm`, only the steps no approval covers ask first.
- 2743969: Texts read by the model say "Waiting on the user".
- 2743969: The last line of a thread says what is happening and for how long: the running command, a thought, a file being written.
- ced6be0: The worktree of an agent whose work is not in your branch yet is never deleted, and neither is a branch that holds the only copy of a commit.

## 0.7.0

### Minor Changes

- 6f84cce: `chat.history` reads a conversation's whole history across compactions and pages it by entry: `before` or `after` take an entry id, `limit` is 50 by default and at most 1000, and the result gives `start` and `total` in entries and `restarted: true` when the cursor was not found. An entry may carry the model's summarized thinking (`reasoning`, `reasoningMs`, which the harness now asks for) and its tool calls (`tools`). In the GUI conversation each stretch of work folds to one line that says what was done, which you open by mouse or with Alt and the arrows; older history loads as you scroll up, and a thinking state shows while the model works.
- 40baad4: Send images to a session or an agent, up to 5 in a message: paste, drop or pick them in the GUI. Each has its place in your message, as `[Image #N]`, and numbers go up through a conversation so you can name an earlier one.
- be40a2d: A cold promotion starts a new agent (`<name>-2`, or the given `new_name` / `newName`) and closes the old one, whose report stays readable; a fork promotion stays the same agent. `agent.promote` takes `newName` and returns `replaced`, and the agent view gains `origin`. The committed step removes the agent's worktree and its merged branch.
- a8d292b: In the GUI, actions are named after what they change (`session compact`, `agent stop`, `gui vim`) and run from `/` in the message field, with the harness's own commands listed under its name.
- a8d292b: A compaction shows in the conversation while it runs, then with what it saved.
- 32aaf27: Each server runner reports its context gauge (tokens, effective compaction threshold, window, auto-compaction) in a `context` event, readable mid-turn. `context.compactAt` asks the harness for a compaction threshold at each runner start (at least `100k`; the harness's own config may still override it, and the gauge shows the effective one), and `context.compactAbove` (80% by default) sets where the GUI suggests compacting between two steps. An agent's brief and its `agent_update` running calls end with a `Resources:` line: the rounds a workflow loop sent back, the time and tokens against `autonomy.budget.timeout` and `tokens`, shown as limits without enforcing them; `autonomy.budget.timeout` now acts in the claude-code interface too.
- 446040e: Discuss an agent's question or finding in its own thread: `discussion.open`, `discussion.list` and `discussion.settle`, with `chat.send` and `chat.history` on a thread. The agent proposes an answer or a decision with the new `discussion_propose` tool, and the supervisor accepts it or leaves it for later. A thread turn stays apart from the agent's work: a direct message is refused with `THREAD_BUSY` meanwhile, and other actions reach the agent once the turn ends.
- 32aaf27: Breaking change. The built-in `feature` workflow drops its research step: plan → implement → review, the plan doing its own research. Its step indexes shift by one: a workflow that masks `feature` or names it in `extends` merges its steps by index, so an override written for the second step (plan) now lands on implement, and one for the fourth (review) is appended as a new step: renumber them. `--from research` no longer exists on `feature`. A run already started goes on from its saved definition. Launch a research on its own when it brings something: a plan forked from the main gets its report with the discussion.
- 158bd72: The desktop app ships as a `.deb` (amd64) named `rucher-desktop`, attached to its own `gui-v<version>` GitHub Release, a prerelease for a beta. It needs the `rucher` CLI installed, and finds it even when only the login shell's PATH holds it (nvm, fnm, pnpm); `rucher new` and `rucher resume` open it with `--interface rucher`. It runs as a single instance, opens what an agent waits on when you click its notification (Linux), takes files dropped on it or picked from disk, and pastes images (on Linux with `wl-clipboard` or `xclip`). Closing its window quits it; the server and your sessions keep running.
- 32aaf27: Preview of the Rucher GUI, a client of the Rucher server: run sessions, talk to them and handle what their agents hand in. It is one dark screen, with your sessions on the left under workspace tabs, the conversation in the middle, what waits on you and the jobs on the right, and a status line under the message field. Reports, plans, findings and an agent's thread open in a window over the session. It reaches the server over a local socket, with no port open. Agent types, workflows and the config are still edited with the CLI and their files.
- 9cde6d2: In the Rucher server, Claude Code's own permission system now decides what is asked, in the mode the autonomy profile picks: the new `autonomy.permissions` (`default` or `auto`; `off` and `assist` use `default`, `auto` and `bot` use `auto`). The `permission` gesture and the `permission` decision are gone: `autonomy.gestures.permission` and `decide.decisions.permission` are ignored, with a warning from `config check` and `profiles check`. A permission question carries its `cause` and, when the harness can grant it, an "allow for the session" choice (`permission.resolve` takes `scope`), offered on the waiting item in the GUI and at the prompt of `rucher server chat`; it lasts for the agent's run and is lost on resume. `Agent`, `Workflow`, `RemoteTrigger`, `CronCreate`, `ScheduleWakeup`, `EnterWorktree` and `ExitWorktree` are denied to the main and the agents, a write into another open agent's worktree or sandbox is refused, and agents' Bash runs in Claude Code's OS sandbox where the host supports it.
- a8d292b: Every agent belongs to a job, a short-named goal that related agents share: `rucher status` and the GUI group agents by job, and in the GUI conversation each job has one line that updates in place as its agents move on.
- 446040e: A waiting agent can be put off: Later sends it to the end of the queue, and Later after another agent brings it back to the head once that one has handed in or closed (`agent.later`, or the `later` and `later_after` steps of `agent_step`). It takes the pin off a pinned item.
- 40baad4: In the GUI, launch an agent or a workflow by writing what you want: the main prepares a launch proposal that you confirm, edit or dismiss, or you open one already filled in and launch it yourself.
- a8d292b: In a server session, you can ask the session to stop or compact an agent, dismiss a launch request, manage reference documents or search past sessions, as you would in the GUI.
- a8d292b: In a server session, an agent the session thinks of on its own is only proposed: it runs once you confirm it.
- a8d292b: An agent can pass your reply on to the session when it goes beyond its task, which wakes the session.
- a8d292b: Edit an agent's plan, in the GUI or by asking the session: each save is a version, the agent gets what changed and cannot hand in over an edit it has not read, and starting work on the plan freezes it.
- 32aaf27: Breaking change for client authors: the protocol's methods for agents, questions, findings, launches, kinds, workflows, references and compaction are final, and Carnet's state reaches a client through `changes`, except the message queue, reply lines and plan versions, which have events of their own.
- a8d292b: A message sent while a session works waits in a queue you can edit: Enter queues it for the next turn, Ctrl+Enter puts it into the running one, and after a Stop or a failure it is held.
- a8d292b: Rename a session or a job, and interrupt every running agent of a job at once, from the GUI or by asking the session.
- 0062b2b: While a review of an agent's work is open, that agent waits on the review: it shows `→ <review>` and Apply is not offered until the review is triaged or dropped.
- 32aaf27: A review can be promoted to implement to fix the findings it kept: triage routes a finding `promote implement`, recorded as `promoted`, and the promoted reviewer takes over the reviewed agent's worktree and base, the reviewed agent being closed (refused while it still runs). A cold reviewer is replaced by a new cold implement agent that gets its report and kept findings, not its conversation. A workflow loop's `exhausted` step is taken only when the rounds are spent with findings still open; the built-in `feature` review step loops `back: resume source, rounds: 3, exhausted: promote implement`.
- 32aaf27: Each agent and session shows what it runs on: model and effort, and for an agent whether it is a fork or cold. `xhigh` joins the efforts.
- a8d292b: The Carnet database moves to schema 47, one way: an earlier rucher refuses it, so keep every `rucher` of the machine on this version once it has opened the database.
- 32aaf27: Breaking change. The Rucher server runs a session's agents, at parity with the interactive mode: its main gets `agent_create`, `agent_modify`, `agent_promote`, `agent_inject`, `agent_step` and `agent_report` worded for the server, a client launches with `agent.create`, and each agent runs fork or cold in its own Claude Code conversation with its own token, in a worktree the server makes (`repo` names it in a workspace of several repos), woken and resumed across restarts and ended by `agent_done`. A fork launched during a main turn starts when that turn ends; a main with no conversation yet gives a cold agent. The main is told what happened without it (an agent launched, answered, triaged, injected, finished or blocked from a client) in a `<rucher-context>` block delivered ahead of the human's next message, with a tool result or after a compaction. An agent token naming another session is refused (`AGENT_BOUND`).
- 32aaf27: `rucher server start --json` prints the server status as JSON, `socketPath` included. `rucher server chat` routes `@<agent> text` to one agent of the session (resumed if it waits) and `@all text` to the main and every agent at work, prints agent output prefixed with `[<agent>]`, and `/interrupt @<agent>` or `@all` stops those turns. The core rules give a generic block and a code block per section; `~/.config/rucher/prompt.md` still replaces both.
- 446040e: Breaking change: the server decides and clients only show, so what you are offered on an agent, a finding or a session is what is possible now, and an older client is refused. After a triage, the server launches the agents that fix the findings, or asks you to confirm them.
- be40a2d: Breaking change. A session summary and a session view carry a computed `activity` (`running`, `waiting` or `idle`), an `age` (`recent`, `past`, `dormant` or `archived`) and `archivedAt` instead of `status`. Sessions archive by age: a sweep at session start, at server start and on `session.create` and `session.resume` stamps the idle ones that reached the archive age (live sessions wait for their process to end), and the new `sessions.age` config sets the thresholds. `session.archive` and `find` are final methods; `session.archive` refuses a session that is not idle (`SESSION_NOT_IDLE`) and `session.resume` an archived one (`SESSION_ARCHIVED`). `rucher sessions drop` becomes `rucher sessions archive` and the MCP tool `session_drop` becomes `session_archive`, with no alias; `rucher sessions clean --older-than` is removed, `clean` archives by age. A named session is now deleted after 3 idle days only when you archived it by hand and it has no agent history: one archived by age, by the sweep or by `clean`, is kept. `--purge` also deletes the conversations of the agents the server ran for the session, except those of read-only agents closed before it was archived. `rucher sessions` lists temp sessions and hides dormant ones, `session.list` always includes temp sessions, and `rucher find` leaves archived sessions out. The GUI sidebar shows recent sessions, a folded Past group and a dormant counter, with a dormant search and an archive action.
- a8d292b: The session learns what you did without it, answers, replies and launches, and you see when it has read it.
- 12e76fc: A Claude Code session left in a terminal can move to the server and go on in the GUI: attach it, or just send it a message once its terminal is closed. The move is for good.
- 40baad4: Breaking change: the server protocol moves from version 1 to 5, so update the CLI and the desktop app together. `rucher server stop` also stops a server of an older protocol, and the commands that need the server replace it when it has no session open; otherwise they say to run `rucher server stop --force`. The desktop app checks the server and the CLI before it connects: an outdated server is restarted on its own, after asking when agents are working, and an outdated CLI gets a warning that names the command to update it.
- a8d292b: Everything waiting on you, permissions, questions, findings, agents and launches, is one ordered list, and you answer each item where the message field is, without leaving the conversation.
- 446040e: A launch can carry the steps that follow it: `then` on `agent.create`, `agent_start` and launch proposals makes an inline workflow, with chains suggested by `launch.suggest` and a selector in the GUI. Its steps are fixed at launch, and the supervisor is asked between two steps. A workflow can also loop between any two kinds, not only on a review. While a loop runs, its target is held: applying, promoting or reviewing it is refused with `TARGET_HELD`.

### Patch Changes

- 6f84cce: A running agent that ends its turn without `agent_done` is sent back to work once, with a reminder to call `agent_done` (or `agent_update` if it waits on a background task), instead of costing a hand-back turn; a second stop leaves it running with a waiting note. This holds for forks in Claude Code and for agents the server runs.
- a8d292b: An agent that ends with nothing changed in its worktree is offered Close instead of Apply, or Resume when you answered its questions since.
- a8d292b: Cleaning sessions that had been forked no longer breaks every later session start.
- 32aaf27: The texts that agents and the main read call the list of what waits on you "Waiting on supervisor"; `rucher status` and the GUI say "Waiting on you".

## 0.6.0

### Minor Changes

- b49cbf3: An agent whose environment stops it ends with `agent_done` blocked, giving the cause on one line and what it tried, instead of working around it. It waits in "Waiting on you" as blocked with its cause, not finished, and `agent_step answered` sends it back to work. Schema v30 adds the `blocked` status and the `blocked_cause` column; the protocol's agent view gains `blockedCause`.
- adf7647: Breaking change. A worktree agent's `deliver` (`{ level, target }`, per kind, per config level or at launch) says how its work lands: kept in its worktree, applied, committed on the main checkout, or committed on its own branch and pushed with a PR the main opens with `gh` after asking. It replaces `apply.target` and `apply.commit`, which are refused with no alias. The `bot` profile delivers by PR, and a profile chosen at a level now replaces the one below it whole. `rucher sessions clean` keeps an own branch until its PR is recorded, even with `--force`.
- 01681cd: Breaking change. The `cursor` harness is renamed `grok-build`, with no alias: `cursor` is refused in config, profiles and launch options. Schema v28 rewrites it in agents, sessions, saved profiles and workflow run snapshots, and a 0.5 `hosts` or `backends` key named `cursor` is read as `grok-build`.
- 01681cd: Breaking change. Carnet notes are removed: the `note_*` tools, `rucher notes`, their injection at session start, `dream`, the `notes` attachment and the Learnings note kinds are gone, with no alias. Schema v29 deletes every note without export: run `rucher notes --md` on 0.6.0-beta.1 or earlier before upgrading to keep them, and move what is worth keeping into instruction files. A config with `decide.decisions.dream` no longer validates. `rucher ws drop --purge` now deletes only the run directory.
- adf7647: Breaking changes. Rucher is split into data, logic, text, harness and MCP packages: `@rucher/carnet` is data only, its `./mcp` export and wording helpers are gone, and `RucherError` in `@rucher/protocol` replaces `CarnetError`. The plugin now ships inside the CLI and `rucher` injects it with the MCP server (named `rucher`) into every launch: the marketplace, `.mcp.json` and the `rucher@rucher` and `rucher-beta@rucher` plugins are retired, so uninstall them. Vocabulary: harness `claude-code`, interface `claude-code` or `rucher`, mode `interactive` or `server`; schema v27 renames the session columns, and a workspace's `hosts` or `backends` key is rewritten once under `harnesses`. `rucher serve`, `--backend` and the plugin version lag line are removed with no alias. A second `rucher resume` of a session another launch holds is refused (`ATTACHED`).
- adf7647: Preview of the Rucher server: `rucher server start`, `status`, `stop` and `chat`, and `rucher new --interface rucher`, run a session's main agent in a background daemon through the Claude Agent SDK, with the Carnet tools served over HTTP on a per-session token, permissions sent to every client, and the session attached to the server. Runs the Claude Code its Agent SDK bundles. Protocol: `server.release` and the `end` runner event are removed, `StartOpts.mcp` is `{ url, token }`, and the server methods and events are final for this step.
- b55c5fb: `spike` is no longer a built-in workflow: the built-ins are `feature`, `bugfix` and `plan-implement`. Start a research agent instead, or define your own `spike` in your or the workspace's `workflows/` folder; a run already started from it goes on from its saved definition.
- b49cbf3: A workflow step takes `mode: fork | cold`, like its `run`, at the same level as `--fork` and `--cold`, which still win. A step's fork is always a fork of the main, so its `run` may only name the main's harness and model. `rucher workflows check` refuses `mode: fork` on a `via: promote` step; `mode: cold` there continues the agent cold.
- b49cbf3: Breaking change. A workflow that masks another under the same name, or names it in `extends`, merges its `steps` by index: each step merges over the inherited step at the same index, and a step past the inherited list is appended. A step's `run` and `loop` are replaced whole, and a step that names another kind replaces the inherited step. Before, the child's `steps` replaced the inherited list whole.

### Patch Changes

- 9c70ee8: The Rucher server runs the Claude Code its Agent SDK bundles by default; `RUCHER_CLAUDE_PATH` still runs another binary, and without the bundled one (`--omit=optional`) the server falls back to `claude` on the `PATH`. A Claude Code older than the version the SDK bundles, or of unreadable version, no longer refuses the start: `rucher server start`, `rucher server status` and the server log print a warning with the version found, the one expected and the fix. Only a missing binary refuses (`CLAUDE_CODE_MISSING`). Breaking change: the `CLAUDE_CODE_TOO_OLD` error code is removed, and the `server.status` result gains a `harness` object (`id`, `path`, `version`, `minimum`, `source`, `warning`). The Agent SDK dependency moves from an exact pin to `^0.3.345`.
- 1eb2c7d: `context.coldAbove` now defaults to 180k, so `agent_start` suggests a cold agent only when the main context is above 180,000 tokens instead of 80,000.
- f7dc737: Breaking change. The `server.status` result lists `sessions` as `{ id, name }` objects instead of id strings, and `rucher server status` prints each session's name, or its id when it has none. The server now sends the Agent SDK its settings at initialize, which removes the settings deprecation warning at each start. `rucher config show` prints a `run.<kind>` key that sets only a model as `<model> (harness from the level below)` instead of `undefined/<model>`.
- a93db1e: The CLI package ships its Claude Code plugin again: 0.6.0-beta.0 was published without the `plugin` folder, so sessions had no Rucher skills, hooks or agents.
- adf7647: Lighter prompts: a shorter skill, rules that carry their reasons, and no insistence words. An agent that ends its turn on background tasks without `agent_done` stays running, and every open agent shows on the board.
- 01681cd: `agent_start` labels its reports path as where `agent_done` copies the report, so agents write their report at the path their launch prompt gives instead of in the run directory, where the guard refused it.
- Updated dependencies [b49cbf3]
- Updated dependencies [9c70ee8]
- Updated dependencies [dfa1998]
- Updated dependencies [adf7647]
- Updated dependencies [01681cd]
- Updated dependencies [f7dc737]
- Updated dependencies [01681cd]
- Updated dependencies [adf7647]
- Updated dependencies [adf7647]
- Updated dependencies [adf7647]
- Updated dependencies [b49cbf3]
- Updated dependencies [b49cbf3]
  - @rucher/protocol@0.3.0
  - @rucher/carnet@0.6.0

## 0.6.0-beta.4

### Patch Changes

- 9c70ee8: The Rucher server runs the Claude Code its Agent SDK bundles by default; `RUCHER_CLAUDE_PATH` still runs another binary, and without the bundled one (`--omit=optional`) the server falls back to `claude` on the `PATH`. A Claude Code older than the version the SDK bundles, or of unreadable version, no longer refuses the start: `rucher server start`, `rucher server status` and the server log print a warning with the version found, the one expected and the fix. Only a missing binary refuses (`CLAUDE_CODE_MISSING`). Breaking change: the `CLAUDE_CODE_TOO_OLD` error code is removed, and the `server.status` result gains a `harness` object (`id`, `path`, `version`, `minimum`, `source`, `warning`). The Agent SDK dependency moves from an exact pin to `^0.3.345`.
- Updated dependencies [9c70ee8]
  - @rucher/protocol@0.3.0-beta.3
  - @rucher/carnet@0.6.0-beta.3

## 0.6.0-beta.3

### Patch Changes

- f7dc737: Breaking change. The `server.status` result lists `sessions` as `{ id, name }` objects instead of id strings, and `rucher server status` prints each session's name, or its id when it has none. The server now sends the Agent SDK its settings at initialize, which removes the settings deprecation warning at each start. `rucher config show` prints a `run.<kind>` key that sets only a model as `<model> (harness from the level below)` instead of `undefined/<model>`.
- Updated dependencies [f7dc737]
  - @rucher/protocol@0.3.0-beta.2
  - @rucher/carnet@0.6.0-beta.2

## 0.6.0-beta.2

### Minor Changes

- b49cbf3: An agent whose environment stops it ends with `agent_done` blocked, giving the cause on one line and what it tried, instead of working around it. It waits in "Waiting on you" as blocked with its cause, not finished, and `agent_step answered` sends it back to work. Schema v30 adds the `blocked` status and the `blocked_cause` column; the protocol's agent view gains `blockedCause`.
- 01681cd: Breaking change. The `cursor` harness is renamed `grok-build`, with no alias: `cursor` is refused in config, profiles and launch options. Schema v28 rewrites it in agents, sessions, saved profiles and workflow run snapshots, and a 0.5 `hosts` or `backends` key named `cursor` is read as `grok-build`.
- 01681cd: Breaking change. Carnet notes are removed: the `note_*` tools, `rucher notes`, their injection at session start, `dream`, the `notes` attachment and the Learnings note kinds are gone, with no alias. Schema v29 deletes every note without export: run `rucher notes --md` on 0.6.0-beta.1 or earlier before upgrading to keep them, and move what is worth keeping into instruction files. A config with `decide.decisions.dream` no longer validates. `rucher ws drop --purge` now deletes only the run directory.
- b55c5fb: `spike` is no longer a built-in workflow: the built-ins are `feature`, `bugfix` and `plan-implement`. Start a research agent instead, or define your own `spike` in your or the workspace's `workflows/` folder; a run already started from it goes on from its saved definition.
- b49cbf3: A workflow step takes `mode: fork | cold`, like its `run`, at the same level as `--fork` and `--cold`, which still win. A step's fork is always a fork of the main, so its `run` may only name the main's harness and model. `rucher workflows check` refuses `mode: fork` on a `via: promote` step; `mode: cold` there continues the agent cold.
- b49cbf3: Breaking change. A workflow that masks another under the same name, or names it in `extends`, merges its `steps` by index: each step merges over the inherited step at the same index, and a step past the inherited list is appended. A step's `run` and `loop` are replaced whole, and a step that names another kind replaces the inherited step. Before, the child's `steps` replaced the inherited list whole.

### Patch Changes

- 1eb2c7d: `context.coldAbove` now defaults to 180k, so `agent_start` suggests a cold agent only when the main context is above 180,000 tokens instead of 80,000.
- 01681cd: `agent_start` labels its reports path as where `agent_done` copies the report, so agents write their report at the path their launch prompt gives instead of in the run directory, where the guard refused it.
- Updated dependencies [b49cbf3]
- Updated dependencies [dfa1998]
- Updated dependencies [01681cd]
- Updated dependencies [01681cd]
- Updated dependencies [b49cbf3]
- Updated dependencies [b49cbf3]
  - @rucher/protocol@0.3.0-beta.1
  - @rucher/carnet@0.6.0-beta.1

## 0.6.0-beta.1

### Patch Changes

- a93db1e: The CLI package ships its Claude Code plugin again: 0.6.0-beta.0 was published without the `plugin` folder, so sessions had no Rucher skills, hooks or agents.

## 0.6.0-beta.0

### Minor Changes

- adf7647: Breaking change. A worktree agent's `deliver` (`{ level, target }`, per kind, per config level or at launch) says how its work lands: kept in its worktree, applied, committed on the main checkout, or committed on its own branch and pushed with a PR the main opens with `gh` after asking. It replaces `apply.target` and `apply.commit`, which are refused with no alias. The `bot` profile delivers by PR, and a profile chosen at a level now replaces the one below it whole. `rucher sessions clean` keeps an own branch until its PR is recorded, even with `--force`.
- adf7647: Breaking changes. Rucher is split into data, logic, text, harness and MCP packages: `@rucher/carnet` is data only, its `./mcp` export and wording helpers are gone, and `RucherError` in `@rucher/protocol` replaces `CarnetError`. The plugin now ships inside the CLI and `rucher` injects it with the MCP server (named `rucher`) into every launch: the marketplace, `.mcp.json` and the `rucher@rucher` and `rucher-beta@rucher` plugins are retired, so uninstall them. Vocabulary: harness `claude-code`, interface `claude-code` or `rucher`, mode `interactive` or `server`; schema v27 renames the session columns, and a workspace's `hosts` or `backends` key is rewritten once under `harnesses`. `rucher serve`, `--backend` and the plugin version lag line are removed with no alias. A second `rucher resume` of a session another launch holds is refused (`ATTACHED`).
- adf7647: Preview of the Rucher server: `rucher server start`, `status`, `stop` and `chat`, and `rucher new --interface rucher`, run a session's main agent in a background daemon through the Claude Agent SDK, with the Carnet tools served over HTTP on a per-session token, permissions sent to every client, and the session attached to the server. Needs Claude Code 2.1.345 or later. Protocol: `server.release` and the `end` runner event are removed, `StartOpts.mcp` is `{ url, token }`, and the server methods and events are final for this step.

### Patch Changes

- adf7647: Lighter prompts: a shorter skill, rules that carry their reasons, and no insistence words. An agent that ends its turn on background tasks without `agent_done` stays running, and every open agent shows on the board.
- Updated dependencies [adf7647]
- Updated dependencies [adf7647]
- Updated dependencies [adf7647]
- Updated dependencies [adf7647]
  - @rucher/protocol@0.3.0-beta.0
  - @rucher/carnet@0.6.0-beta.0

## 0.5.0

### Minor Changes

- bb1f512: Breaking changes. `/rucher:start <kind|workflow> <task>` replaces `/rucher:start:research`, `start:plan`, `start:implement` and `start:review`, which are gone: update the plugin with the CLI. `agent_inject` no longer closes a research agent; Close is its own step, offered after the inject. Research no longer runs on `claude/sonnet` by default: every kind gets `claude` with the host's own model unless `run.<kind>` or `run.default` says otherwise; `"run": { "research": "claude/sonnet" }` in the config keeps the old model. Schema v20 keeps every agent's kind definition and refuses to migrate while an agent of a kind with no built-in definition remains (an old `analyze` one): delete it with the previous rucher first. A Carnet read no longer creates a session row nor marks it active, so an unknown session reads as empty.
- bb1f512: Carnet records a changes feed with SQL triggers, kept 7 days (schema v22 and v23), and `rucher status --watch` repaints only when it moves, the clock's minute turns, on a key or on a resize. The pane, the status line, `agent_list` and the `/rucher:next` queue read one status view, so they agree on order and counts; the pane legend lists only the kinds on screen. Reads never write. Every write is one transaction: a failure part way leaves no change, and an input of the wrong shape is `INVALID_INPUT`. Overdue forks are swept at hooks and in `status --watch`. A process the server launches for one agent carries `RUCHER_AGENT_ID`: its Carnet MCP acts only as that agent (`AGENT_BOUND` otherwise), and every `rucher hook` exits at once, except the `PreToolUse` write guard. One Carnet store serves every workspace, with layered definitions and workspace files cached by file stamp.
- bb1f512: Discuss is a Carnet state: `review_decide` and `agent_answer` take `discuss` on an open finding or question, which turns the agent 💬 discussing and ends the main's turn with `next: discuss <n>`. Until a decision or an answer settles it, `review_findings` and `agent_questions` mark the item, and the prompt hook adds one line per item under discussion. `discuss` on an answered question is `QUESTION_ANSWERED`. Schema v25 adds the discussions.
- bb1f512: A `free` kind (`[fr]`) does whatever its task asks, read-only or in a worktree given at start, and declares what it hands in at `agent_done` with `produced` (`report`, `plan`, `findings`, `worktree`); its next steps follow that deliverable, and it has a cold agent, `rucher:free`. Any kind may declare its deliverable among a list (`produces: { declared: [...] }`). `agent_done` refuses what the kind does not hand in with `INVALID_DELIVERABLE`: findings or questions outside `produces`, a declaration outside the list, a worktree from a read-only agent.
- bb1f512: Agent kinds are markdown definitions loaded in layers: the built-in ones, yours in `~/.config/rucher/kinds/*.md`, then the workspace's `kinds/*.md`, each replacing a same name below it. A definition sets `extends`, `abbr`, `mode`, `access`, `target`, `produces`, `supervisor` and `then`, and its body is the contract; `extends` inherits field by field. A definition that fails its checks is ignored and reported, falling back to the valid one below it. `rucher kinds list`, `show` and `check` list, resolve and check them, and `rucher config check` checks them too. Each agent keeps its kind's resolved definition at start and at each promotion (schema v20), so editing a kind never changes an agent already launched; its access, mode, target, sandbox, promotions, guard rules, tag (`abbr`) and contract come from it. `agent_start` and `agent_promote` take any registered kind, a custom kind runs cold as its built-in root's cold agent (`rucher:review` for a `security-review`), and `rucher log --kind`, `rucher status --kind` and the pane legend take the registry's kinds. An agent name may not hold the name or `abbr` of any registered kind (`INVALID_NAME`). A workspace merge groups a custom kind's kept reports with the agent's.
- bb1f512: An agent's status and next actions follow what it hands in: each deliverable waits for one gesture (questions, plan, read, triage, apply), then one of its kind's `then` steps (`inject`, `resume source`, `apply`, `promote <kind>`, `spawn <kind>`, `none`), steps that no longer apply left out. An agent may recommend one with `recommended_then` at `agent_done`, shown as Recommended with its reason. Every agent also offers Modify, as the question's free text, Close and Later; a question holds four options, the recommended step, Close, Later, then **More options (e)** for the rest, which typing `e` opens too. Later also works per item: a finding deferred, or a question answered `later`, stays open. Findings deferred in a round come back once that round ends. A review's routes are its `then` steps, so a spawn `kind` must be one it spawns. Implement agents can hand in questions (schema v24), and `agent_promote` takes a `target` when the new kind needs one (`INVALID_TARGET` for the agent itself). `agent_report` adds the agent's recommended next step and gives the steps from the new `docs/actions/`.
- bb1f512: A kind without its own `run.<kind>` pair runs on the one of the nearest kind it extends, then on `run.default`: a `security-review` runs on `run.review` until `run.security-review` is set. `rucher config check` also reports an invalid kind or workflow.
- 1edc13d: `rucher sessions clean` also cleans git: in each repo of the workspace, it removes the worktree under the run directory and the branch under the prefix of every committed agent, or of an agent whose session is gone. Other ones are listed and kept unless `--force`; open agents and anything outside the prefix are never touched. `--dry-run` lists without removing.
- bb1f512: One `/rucher:start <kind|workflow> <task> [--from <kind>] [--fork|--cold] [--model] [--sandbox] [--worktree]` skill launches any kind, custom ones included, and any workflow. `agent_start` returns the exact `Launch:` line: a fork, or the cold agent of the kind's built-in root with its model. Review stays cold by default and can now run as a fork with `--fork`. A kind's contract reaches a cold agent from its definition, or from `agent_brief` when the kind has one of its own.
- bb1f512: Workflows chain kinds: `feature` (research → plan → implement → review), `bugfix`, `plan-implement` and `spike` are built in, and yours load in layers like kinds (`~/.config/rucher/workflows/*.md`, the workspace's `workflows/*.md`), with `extends`. Each step names its kind, `via` (`promote` keeps the same agent, `spawn` starts a new one briefed with the deliverable before it), an optional `run` pair, and a single `then` transition, so a run needs no question between steps. A review step's `loop: { back: resume source, rounds }` sends findings back to the same implementer and resumes the same reviewer, for `autonomy.budget.reviewRounds` rounds (3) unless the step sets its own. `/rucher:start <workflow> <task> [--from <kind>]` starts a run, `agent_start` takes `from` and `workflow_run` (`INVALID_WORKFLOW` when it does not fit), and Carnet keeps the runs (schema v21). `rucher workflows list`, `show` and `check` list, resolve and check them. A kind that works in a worktree started without one is refused with `WORKTREE_REQUIRED`; `worktree: false` works in the main repo.
- 1edc13d: Agent worktrees are named `rucher/<session>/<agent>-<suffix>`, with a random 4-character suffix, under `<run directory>/worktrees/`. The prefix comes from the new `branches.prefix` setting (default `rucher/`), checked by `rucher config check`. Carnet runs no git: when an implement agent starts or is promoted without a worktree, `WORKTREE_REQUIRED` gives the exact `git worktree add` command. A promotion into a worktree kind needs `worktree`, or `worktree: false` to run in the main repo. Worktrees created before keep working.

### Patch Changes

- 1edc13d: After `/compact` or `/clear`, the session start hook gives the main its Rucher state back before the notes: the Main line, the agents waiting on you, the open discussions, and the running and blocked counts, within 2000 characters. Resume is unchanged.
- 1edc13d: The changes feed carries discussions: opening or settling one adds a `discussion` change, so `rucher status --watch` repaints even when the agent was already 💬 discussing. Schema v26. Migrations 22 and 23 now build their triggers from a frozen list of sources.
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [1edc13d]
- Updated dependencies [bb1f512]
- Updated dependencies [1edc13d]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [1edc13d]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [1edc13d]
  - @rucher/carnet@0.5.0
  - @rucher/protocol@0.2.0

## 0.5.0-beta.1

### Minor Changes

- 1edc13d: `rucher sessions clean` also cleans git: in each repo of the workspace, it removes the worktree under the run directory and the branch under the prefix of every committed agent, or of an agent whose session is gone. Other ones are listed and kept unless `--force`; open agents and anything outside the prefix are never touched. `--dry-run` lists without removing.
- 1edc13d: Agent worktrees are named `rucher/<session>/<agent>-<suffix>`, with a random 4-character suffix, under `<run directory>/worktrees/`. The prefix comes from the new `branches.prefix` setting (default `rucher/`), checked by `rucher config check`. Carnet runs no git: when an implement agent starts or is promoted without a worktree, `WORKTREE_REQUIRED` gives the exact `git worktree add` command. A promotion into a worktree kind needs `worktree`, or `worktree: false` to run in the main repo. Worktrees created before keep working.

### Patch Changes

- 1edc13d: After `/compact` or `/clear`, the session start hook gives the main its Rucher state back before the notes: the Main line, the agents waiting on you, the open discussions, and the running and blocked counts, within 2000 characters. Resume is unchanged.
- 1edc13d: The changes feed carries discussions: opening or settling one adds a `discussion` change, so `rucher status --watch` repaints even when the agent was already 💬 discussing. Schema v26. Migrations 22 and 23 now build their triggers from a frozen list of sources.
- Updated dependencies [1edc13d]
- Updated dependencies [1edc13d]
- Updated dependencies [1edc13d]
- Updated dependencies [1edc13d]
  - @rucher/carnet@0.5.0-beta.1

## 0.5.0-beta.0

### Minor Changes

- bb1f512: Breaking changes. `/rucher:start <kind|workflow> <task>` replaces `/rucher:start:research`, `start:plan`, `start:implement` and `start:review`, which are gone: update the plugin with the CLI. `agent_inject` no longer closes a research agent; Close is its own step, offered after the inject. Research no longer runs on `claude/sonnet` by default: every kind gets `claude` with the host's own model unless `run.<kind>` or `run.default` says otherwise; `"run": { "research": "claude/sonnet" }` in the config keeps the old model. Schema v20 keeps every agent's kind definition and refuses to migrate while an agent of a kind with no built-in definition remains (an old `analyze` one): delete it with the previous rucher first. A Carnet read no longer creates a session row nor marks it active, so an unknown session reads as empty.
- bb1f512: Carnet records a changes feed with SQL triggers, kept 7 days (schema v22 and v23), and `rucher status --watch` repaints only when it moves, the clock's minute turns, on a key or on a resize. The pane, the status line, `agent_list` and the `/rucher:next` queue read one status view, so they agree on order and counts; the pane legend lists only the kinds on screen. Reads never write. Every write is one transaction: a failure part way leaves no change, and an input of the wrong shape is `INVALID_INPUT`. Overdue forks are swept at hooks and in `status --watch`. A process the server launches for one agent carries `RUCHER_AGENT_ID`: its Carnet MCP acts only as that agent (`AGENT_BOUND` otherwise), and every `rucher hook` exits at once. One Carnet store serves every workspace, with layered definitions and workspace files cached by file stamp.
- bb1f512: Discuss is a Carnet state: `review_decide` and `agent_answer` take `discuss` on an open finding or question, which turns the agent 💬 discussing and ends the main's turn with `next: discuss <n>`. Until a decision or an answer settles it, `review_findings` and `agent_questions` mark the item, and the prompt hook adds one line per item under discussion. `discuss` on an answered question is `QUESTION_ANSWERED`. Schema v25 adds the discussions.
- bb1f512: A `free` kind (`[fr]`) does whatever its task asks, read-only or in a worktree given at start, and declares what it hands in at `agent_done` with `produced` (`report`, `plan`, `findings`, `worktree`); its next steps follow that deliverable, and it has a cold agent, `rucher:free`. Any kind may declare its deliverable among a list (`produces: { declared: [...] }`). `agent_done` refuses what the kind does not hand in with `INVALID_DELIVERABLE`: findings or questions outside `produces`, a declaration outside the list, a worktree from a read-only agent.
- bb1f512: Agent kinds are markdown definitions loaded in layers: the built-in ones, yours in `~/.config/rucher/kinds/*.md`, then the workspace's `kinds/*.md`, each replacing a same name below it. A definition sets `extends`, `abbr`, `mode`, `access`, `target`, `produces`, `supervisor` and `then`, and its body is the contract; `extends` inherits field by field. A definition that fails its checks is ignored and reported, falling back to the valid one below it. `rucher kinds list`, `show` and `check` list, resolve and check them, and `rucher config check` checks them too. Each agent keeps its kind's resolved definition at start and at each promotion (schema v20), so editing a kind never changes an agent already launched; its access, mode, target, sandbox, promotions, guard rules, tag (`abbr`) and contract come from it. `agent_start` and `agent_promote` take any registered kind, a custom kind runs cold as its built-in root's cold agent (`rucher:review` for a `security-review`), and `rucher log --kind`, `rucher status --kind` and the pane legend take the registry's kinds. An agent name may not hold the name or `abbr` of any registered kind (`INVALID_NAME`). A workspace merge groups a custom kind's kept reports with the agent's.
- bb1f512: An agent's status and next actions follow what it hands in: each deliverable waits for one gesture (questions, plan, read, triage, apply), then one of its kind's `then` steps (`inject`, `resume source`, `apply`, `promote <kind>`, `spawn <kind>`, `none`), steps that no longer apply left out. An agent may recommend one with `recommended_then` at `agent_done`, shown as Recommended with its reason. Every agent also offers Modify, as the question's free text, Close and Later; a question holds four options, the recommended step, Close, Later, then **More options (e)** for the rest, which typing `e` opens too. Later also works per item: a finding deferred, or a question answered `later`, stays open. Findings deferred in a round come back once that round ends. A review's routes are its `then` steps, so a spawn `kind` must be one it spawns. Implement agents can hand in questions (schema v24), and `agent_promote` takes a `target` when the new kind needs one (`INVALID_TARGET` for the agent itself). `agent_report` adds the agent's recommended next step and gives the steps from the new `docs/actions/`.
- bb1f512: A kind without its own `run.<kind>` pair runs on the one of the nearest kind it extends, then on `run.default`: a `security-review` runs on `run.review` until `run.security-review` is set. `rucher config check` also reports an invalid kind or workflow.
- bb1f512: One `/rucher:start <kind|workflow> <task> [--from <kind>] [--fork|--cold] [--model] [--sandbox] [--worktree]` skill launches any kind, custom ones included, and any workflow. `agent_start` returns the exact `Launch:` line: a fork, or the cold agent of the kind's built-in root with its model. Review stays cold by default and can now run as a fork with `--fork`. A kind's contract reaches a cold agent from its definition, or from `agent_brief` when the kind has one of its own.
- bb1f512: Workflows chain kinds: `feature` (research → plan → implement → review), `bugfix`, `plan-implement` and `spike` are built in, and yours load in layers like kinds (`~/.config/rucher/workflows/*.md`, the workspace's `workflows/*.md`), with `extends`. Each step names its kind, `via` (`promote` keeps the same agent, `spawn` starts a new one briefed with the deliverable before it), an optional `run` pair, and a single `then` transition, so a run needs no question between steps. A review step's `loop: { back: resume source, rounds }` sends findings back to the same implementer and resumes the same reviewer, for `autonomy.budget.reviewRounds` rounds (3) unless the step sets its own. `/rucher:start <workflow> <task> [--from <kind>]` starts a run, `agent_start` takes `from` and `workflow_run` (`INVALID_WORKFLOW` when it does not fit), and Carnet keeps the runs (schema v21). `rucher workflows list`, `show` and `check` list, resolve and check them. A kind that works in a worktree started without one is refused with `WORKTREE_REQUIRED`; `worktree: false` works in the main repo.

### Patch Changes

- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
- Updated dependencies [bb1f512]
  - @rucher/carnet@0.5.0-beta.0
  - @rucher/protocol@0.2.0-beta.0

## 0.4.0

### Minor Changes

- 81d5b5f: Every agent has its own id, so a name reused after an agent closed keeps the closed agent's history, questions and findings; a name lookup gives the open agent, else the latest closed one. Reports are copied to `reports/<name>-<id>.md`. Agents also record their host, model, launch context, mission and attachments. The database moves to schema v17 or later on the first `rucher` command, and older CLIs and plugins refuse it: update both and restart every session.
- 81d5b5f: A workspace's shared instructions are its `AGENTS.md`, in no backend's format; a `CLAUDE.md` left in a workspace definition is renamed to `AGENTS.md` the next time the run directory is rendered, with a notice. Your own instructions for a repo live in the definition's `repos/<repo>.md` (`rucher ws edit --repo <repo>`) and reach every session through the appended system prompt, counting in its rules version.
- 81d5b5f: Cold agents start from a brief that Carnet builds and the agent reads with `agent_brief`: the main writes a mission and attaches what the agent needs by reference (a document, a report section, the For the main of another agent, review findings, notes) instead of pasting it. A cold agent's brief always carries the workspace's general and repo notes, capped. Reference documents attach markdown files to a session or an agent: `rucher ref [list] | add <file.md>… [--agent A] | remove <n|path>`, and `ref_list` for agents. Starting a cold agent without a mission fails with `MISSION_REQUIRED`, and a failed start leaves nothing behind. The database moves to schema v19 on the first command.
- 81d5b5f: Plan and implement agents can run cold, without the conversation, with `--cold`: they run as the `rucher:plan` and `rucher:implement` agents, start from their brief and carry their contract in their definition; `--fork` launches a fork. Research and plan default to a fork, review is always cold, and implement stays a fork by default for now. Promoting an agent into a cold kind starts it again as the same Carnet agent, with its previous report attached.
- 81d5b5f: A global configuration file, `~/.config/rucher/config.json` (`rucher config path`), sets the run (backend and model, per kind with `run.kinds`), autonomy and decider keys; a workspace can set the same keys in `workspace.json`. Each level applies its autonomy profile, then its own keys, the last one winning. Autonomy profiles are markdown files with a YAML frontmatter in `~/.config/rucher/profiles/` or the workspace's `profiles/`, and can extend each other: `rucher profiles list|show|check` lists, resolves and checks them, and `rucher config show|check` shows the resolved configuration and its problems. Cold agents take their model from the configuration. A workspace whose configuration is invalid still loads: the problem is shown at session start and by `rucher config check`, and only cold agent launches are refused (`CONFIG_INVALID`). Durations take `m` for minutes.
- 81d5b5f: `rucher find "<question>"` finds the sessions that talked about a topic: it searches agents, notes, the journal, reports and the conversations themselves, ranked by source and recency, with a recap per session (`--all` for every workspace, `--reindex` to rebuild the index). The index stays current through database triggers and the Stop hook; `RUCHER_SEARCH_TRANSCRIPTS=0` keeps conversation text out of it.
- 81d5b5f: Hosts are split into a hook part and a launch part, and Carnet builds the launch command of every session. A second host, the Rucher server, is known to Carnet; its sessions run no hooks and are not launched from the command line (`HOST_WITHOUT_HOOKS`, `HOST_CANNOT_LAUNCH`). The stdio MCP server is `rucher mcp` (`rucher serve` stays an alias). In `workspace.json`, the host settings live under `hosts` (an older `backends` key is still read, and moves to `hosts` on the next write). `rucher fork` on a session whose conversation has not started yet fails with `NO_CONVERSATION`.
- 81d5b5f: The main's context stays small. Carnet writes act on the caller's own session, and only the reads (`agent_list`, `agent_report`, `agent_questions`, `agent_inject`, `review_findings`, `log_read`) take `session`; tool descriptions, MCP instructions and skills are shorter, under a tested budget. `agent_report` carries the next steps of the agent's current state, so `/rucher:next` loads only a short skill; a plan inject is an outline of steps and files, and the human reads the whole plan with `rucher report`. A fork receives its kind's contract when it starts and through `agent_brief`, not in its launch prompt. Handling a research agent offers Inject and summarize next to Inject, and its For the main stays within 15 flat lines.
- 81d5b5f: `RUCHER_HOOK_DEBUG=1` logs what every hook injects, with its size, and `rucher hook debug` sums it per hook. A resumed session gets a one-line summary of its state, and `session_resume_info` gives the rest. Each agent's token use is read from its transcript when it stops and shown by `rucher log`.
- 81d5b5f: The `review_context` and `review_brief` tools are gone: a review's context and an agent's brief come from `agent_brief` and attachments. A plugin older than the CLI that still calls them gets `PLUGIN_OUTDATED`, telling it to update the plugin and restart the session; `MISSION_REQUIRED` carries the same hint.
- 81d5b5f: In a triage, Later defers a finding: the review stays open and goes to the end of Waiting on you. A finding routed to a new agent is recorded as spawned with the planned name and kind, and that agent's `agent_start` links to it through a findings attachment; re-deciding the same name keeps the link. Findings sent back to the implement agent are delivered at the end of every triage round, and the reviewer can propose a route that overrides Carnet's recommended one.

### Patch Changes

- Updated dependencies [81d5b5f]
- Updated dependencies [81d5b5f]
- Updated dependencies [81d5b5f]
- Updated dependencies [81d5b5f]
- Updated dependencies [81d5b5f]
- Updated dependencies [81d5b5f]
- Updated dependencies [81d5b5f]
- Updated dependencies [81d5b5f]
- Updated dependencies [81d5b5f]
- Updated dependencies [81d5b5f]
- Updated dependencies [81d5b5f]
  - @rucher/carnet@0.4.0

## 0.3.0

### Minor Changes

- 742275e: A PreToolUse hook enforces what each kind may do, through checks it can make exactly: research, plan and review agents write files only in their scratchpad and sandbox, an implement agent only in its worktree and scratchpad, and no fork may `git commit`, `push` or `stash`, except commit and stash inside a sandbox. The git check reads each command of a shell line on its own, with its own directory and any git global options, one level into `sh -c`, `eval` and `xargs`, and ignores the same words in quotes, heredocs or file names. The scratchpad is found under `CLAUDE_CODE_TMPDIR`, `/tmp` or the system temp folder. Other shell writes are left to each kind's contract. In a Rucher session the main agent can't use Claude Code's built-in Plan subagent, can't enter plan mode while a plan agent waits for its fork, and can't launch a registered agent with a subagent type that doesn't fit its kind. Each fork pairs with the Carnet agent its launch names; only forks and the plugin's own agents fall back to the latest registered one.
- 742275e: Every agent has a kind, with its own contract, report and next action: research answers a question and changes nothing, plan plans a wanted change and asks its open questions, implement writes code in its own worktree, and review reviews a diff and reports findings. Launch them with `/rucher:start:research`, `/rucher:start:plan`, `/rucher:start:implement` and `/rucher:start:review`; research also runs as a cold agent without the conversation (`--cold`), and review always does. The cold agents write their report with the Write tool, kept to their scratchpad. `agent_start` requires a kind and accepts a worktree for implement only. A research or plan agent can get a throwaway sandbox under the run directory (`--sandbox <name>`), where it may write, install and commit, and Carnet removes it when the agent closes. `agent_promote` turns a research into a plan or an implement, and a plan into an implement, keeping the same agent and its context. New MCP tools handle questions and answers (`agent_questions`, `agent_answer`), injecting a report (`agent_inject`), promotion (`agent_promote`) and reviews (`review_context`, `review_findings`, `review_decide`).
- 742275e: `/rucher:next [agent]` handles a finished agent: it shows a short summary of its report, then runs its next action by kind (inject a research or continue it as a plan or an implement, answer a plan's questions and validate its plan, apply an implement and commit it once tested, triage a review's findings). Without a name it takes the first agent of "Waiting on you". `agent_report` gives that summary, read-only. In a terminal, `rucher report <name>` prints an agent's report, looking through the workspace's open sessions, and for a plan agent the plan with each question beside its recommendation and answer; `--edit` opens it in `$EDITOR`, `--path` prints its path. Report sections are found by whole words in their heading, an exact heading first, and a heading inside a code fence is not one.
- 742275e: The status pane shows each agent's kind as a dimmed tag (`[rs]`, `[pl]`, `[im]`, `[rv]`) and its next action, and `--kind` filters `rucher status` and `rucher log`. A Main section, kept from hooks, says whether the main agent is working, waiting on you or failed; a turn you interrupt keeps showing working until the next prompt ends, as the troubleshooting page explains. "Waiting on you" lists 🧪 test first, then answer, validate, triage, apply, inject and the rest, the agent waiting longest since its last status change first; a `queue_reorder` pin shows as `1.📌` and lasts until its agent's status changes. An agent waiting on another one shows under "Waiting on agents" until that one closes. In `--watch` the legend stays at the bottom. Claude Code shows the session's line under the prompt through the plugin, and `rucher statusline` prints it for a personal status line script.
- 1d76103: Review triage runs in two passes: what to do for every finding first, a fix being recorded while its route waits, then one grouped question on how to fix them, where every recommended route can be accepted at once and a fix can still be ignored. `agent_start` refuses an agent name that holds a kind word or tag, since an agent keeps its name when promoted; reviews are named `<target>-check`. The plugin-behind-CLI line clears at the next prompt after `/reload-plugins`.
- f636372: A review's findings are triaged in two steps: first what to do (fix, ignore, discuss, later), then, for a fix, how (send it back to the implement agent, fix it in main, or start an implement, plan or research agent). Carnet recommends a route for each finding, and the new read-only `review_brief` tool builds the brief of an agent started from a group of findings. A finding left for later keeps the review waiting.
- 742275e: Every session belongs to a workspace, taken from `--ws`, `RUCHER_WS`, the run directory or a picker, never from a repo. `rucher ws rename <old> <new>` renames a workspace with its run directory, its Claude Code project folder and trust entry, and its Carnet rows. `rucher ws merge <from> <into>` moves one workspace's sessions, notes, reports and files into another, renumbering its notes, then removes `from`; it shows its plan and asks for confirmation first (`--yes` skips it). Both back up the database first, undo their moves if a step fails, show what they would do with `--dry-run`, and are refused while a session of the workspace runs. A conversation Claude Code carries on under a new id stays the same Rucher session. Hooks record the plugin version and warn when the plugin is behind the CLI. The database moves to schema v15 on the first command after the update, safely when several sessions start at once; it stops if a session without a workspace still holds agents, notes or forks, and says how to give it one, and a database newer than the installed Rucher is refused with a message. Close or restart every Rucher session before updating, since sessions left open keep the old code.
- 5a2f1f0: `rucher ws merge` and `rucher ws rename` move each git worktree or clone of a run directory as one folder, repair a linked worktree with `git worktree repair`, and point its agents at the new path; the plan shows one line per tree and names the agent holding it. `rucher ws show`, `path`, `sync` and `edit` take the workspace as an argument, and refuse a different `--ws`.

### Patch Changes

- Updated dependencies [742275e]
- Updated dependencies [742275e]
- Updated dependencies [742275e]
- Updated dependencies [742275e]
- Updated dependencies [1d76103]
- Updated dependencies [f636372]
- Updated dependencies [742275e]
- Updated dependencies [5a2f1f0]
  - @rucher/carnet@0.3.0

## 0.2.0

### Minor Changes

- 8bfc488: Support `AGENTS.md` as a group's instructions, rendered into the workspace with a generated `CLAUDE.md`.
- da5ce09: Groups are managed by `rucher` and usable from anywhere: a group is a source in `~/.config/rucher/groups/<name>/` (`group.json`, `CLAUDE.md`) and a workspace in `~/.local/share/rucher/workspaces/<name>/` where its sessions run, with copies of its instructions and its repos passed with `--add-dir`, every group shares one Carnet database, and every group command takes `-g, --group`. New `rucher groups create|rename|drop` and `rucher group edit|path`; `rucher init`, the group registry and `groups forget|prune` are removed. Sessions keep their group and their launch directory whatever the cwd does, and notes are numbered per group
- ac76418: Spend fewer tokens on Carnet: tool results are short text only, the new `agent_step` tool moves a fork through each step in one call, `agent_done` copies the report into the group, `table_set` keeps `main_working` when omitted, and the server instructions only say which tool to use when, while sessions started without rucher get the full rules at start
- 3625941: Rename groups to workspaces: `rucher ws` replaces `group` and `groups`, `--ws` and `RUCHER_WS` replace `-g`, `--group` and `RUCHER_GROUP`, definitions move to `~/.config/rucher/workspaces/` with `workspace.json`, `ws path` takes `--def` and `--run`, and `--ws` also works before a subcommand. `ws rename` is out until it can move a run directory.
- a941d53: Launch and manage Claude Code sessions with Rucher, and give each group a shared memory

  - `rucher new`, `tmp`, `resume` and `fork` start Claude Code in the group's workspace, with the Rucher rules appended to the system prompt
  - Sessions get a kind (active or temp) and a status (running, idle, archived); `rucher sessions rename`, `promote`, `demote`, `drop` and `clean` manage them, and the Rucher name stays canonical
  - Group notes (learnings, dead ends, decisions) with `rucher notes`, MCP tools, citations and weights; they reach sessions at start and when a repo is first touched
  - `rucher status` shows the session's note activity, and `--watch` gains keys to read and drop notes
  - Fork reports stay held until the human asks for them

### Patch Changes

- 3cd28bf: Complete sessions, repos and notes from the group given by `-g`.
- 3cfac8b: Order the journal by event time, so events moved from another group show where they happened
- f25e0be: Say when no group resolved instead of showing an empty list
- 098a714: Pair forks with their Carnet agents by name when they stop, so forks launched together are never mixed up
- e0dbc71: Keep a session in its group when its working directory moves into a repo shared by several groups, and add `rucher sessions move` to repair a session recorded in the wrong group
- 1531871: Resume a session closed before its first message
- 09297ff: `rucher status` shows the group instead of the repo-relative cwd on its header: `HH:MM - <session> · <group>`, and `HH:MM - <group>` on top of `--all`, so the database being read is always visible.
- Updated dependencies [8bfc488]
- Updated dependencies [da5ce09]
- Updated dependencies [ac76418]
- Updated dependencies [3cfac8b]
- Updated dependencies [098a714]
- Updated dependencies [e0dbc71]
- Updated dependencies [3625941]
- Updated dependencies [1531871]
- Updated dependencies [a941d53]
  - @rucher/carnet@0.2.0

## 0.1.0

### Minor Changes

- 7521f81: Initial release

### Patch Changes

- Updated dependencies [7521f81]
  - @rucher/carnet@0.1.0
