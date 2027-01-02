# @rucher/protocol

## 0.6.0-beta.3

### Minor Changes

- a059fab: `context.compactAbove` is now a number of tokens, 200k by default, capped at 80 % of the harness's limit: an old percentage is ignored, with a warning. Above it, the server compacts an agent that starts as a fork, and compacts an agent or orchestrator before new work, keeping what its type needs, as Claude Code's own compaction of an agent now does too. A Grok Build agent also compacts where its sandbox cannot run, and keeps its context size across a restart.
- a059fab: The app shows what you do at once, before the server confirms it: answers and other gestures on waiting items, messages, plan steps, settings, session changes, applies, commits and the end of a job. A refused one comes back with the reason, keeping what you typed, and a lost connection says what may not have happened.
- a059fab: Ask a session of the Rucher server to have a job deliver to a branch of its own, such as a new one from `develop`: its agents and reviews read that branch's folder, and their work is applied and committed there, never in your checkout unless that is the one. Nothing is merged or pushed by itself. The app shows where the work lands.
- a059fab: An agent's load reads `light`, `medium`, `heavy` or `very heavy` in plans, agent types, presets and settings, and you can change a step's load on the plan graph before you approve the plan.
- a059fab: The maximum room now follows the size of your machine. Set it as a share of the machine in Settings or with a percentage in `machine.points`. Rucher offers to raise it in percent, up to 125 %, counting only the waits since it last changed.
- a059fab: The room of the machine is told in shares of it and in words, never in points: a gauge in the app's top bar opens its details with the real use of processor and memory, and each agent and heavy command says why it waits or weighs a lot.
- a059fab: A preset of yours with the name of a built-in one that replaces its text, or leaves it without any, is now warned about.
- a059fab: A waiting message that the server wrote says in plain words what it is and what removing it loses, and send buttons show only when there is a choice.
- a059fab: The Specs panel sits at the bottom of the right column and lists one line per spec of the session or the workspace, with See all, Undo, and a confirmation when agents at work use the spec. A detached spec is kept, even through an archive or a purge, and can be reattached.

## 0.6.0-beta.2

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

## 0.6.0-beta.1

### Minor Changes

- 844b241: Pausing an agent now really pauses it: it gives its points back, shows ⏸ and `paused`, and only you, your session or the orchestrator of its job start it again, with Resume or a message. Neither free room nor a restart of the server does. `/agent:stop` and `/job:stop` are now `/agent:pause` and `/job:pause`, with `/agent:resume` and `/job:resume` beside them. Waiting for a permission shows 🔐, and waiting for an answer ❓.

## 0.6.0-beta.0

### Minor Changes

- be89e5b: Agents of the Rucher server can run on Grok Build (`harness: grok-build`), with your account's models and efforts, the `default` and `auto` permission modes, Rucher's guard, messages read in the turn at work and compaction. Rucher starts no Grok login yet: connect the account outside Rucher or set `CURSOR_API_KEY` or `GROK_BUILD_API_KEY`. The SDK is an optional dependency of the CLI: without it, everything else works.
- be89e5b: A whole session of the Rucher server can run on Grok Build: it launches and follows agents, asks you its questions and applies their work, and its plans keep its harness. In `auto`, it edits the files of your workspace's repositories without asking. A Grok session has no terminal to move to: it stays in the server.
- be89e5b: Choose the harness, model and effort of a new session, a launch or a plan step in the app. What would be refused is greyed, with the reason.
- 816711a: Full test suites, end-to-end tests and large builds reserve their own points with `rucher run -- <command>`, wait for room, then give them back when they end. Agents, orchestrators and sessions are told to use it, and a command of the new `heavy` list of the config is refused without it. A waiting one can be started by hand.
- 123ddb2: The graph of a job opens from its step count for a job started without a plan too.
- 816711a: The room follows the machine: its total goes down when other programs or heat take their share, and comes back slowly, never over `machine.points`. When that limit alone keeps work waiting for more than an hour over 7 days, Rucher asks you whether to raise it.
- 816711a: An agent holds points for what it really uses: its level only says how many it starts with, then they go up after 30 seconds of more use and down after 2 minutes of less, so agents that only think no longer keep others waiting. The app and `rucher status` show the points in use and why something waits.
- be89e5b: A question that no approved step covers is yours to answer: the session no longer answers it for you, unless `gestures.question` is `auto`. A plan shows which answers the session or an orchestrator gave.

## 0.5.0

### Minor Changes

- 4360796: Applied work you allowed to commit is committed without you, after the work it depends on. The Applies panel stays current, with one row per agent.
- e064d4a: The app shows what is applied, stacked and blocked, with Commit, Unapply and, for a conflict, send back, apply anyway or cancel.
- 2743969: Agents survive a compaction better: a read-only agent keeps a notes file, is told once to bring it up to date before a compaction, and every agent is told what to read again after one. The agent's row and its report say how often it was compacted, and its context turns amber when it is nearly full.
- 3009dbe: A band says when the app is not on your real data, and a copy of your data cannot touch anything outside it.
- e064d4a: Detach a session from the app or with `rucher detach`, then go on in a terminal or in the app.
- 3009dbe: Mark a session as done or hide it, until its next message or resume.
- e064d4a: Agents stopped by a crash, a shutdown or a closed terminal say so, with the cause, and resume in one action. A turn that failed says why and waits on whoever can act.
- 2743969: Set the effort wherever a harness and a model are set: in the config, at a launch, in a plan's step or a promotion. The model list is the account's own, with the efforts each model takes. Before going back to 0.7, remove any effort from the global config, or 0.7 refuses to read it.
- e064d4a: A plan shows as a graph: change a step's model before approving, follow each step while the job runs, answer and apply from it, all by keyboard.
- 3009dbe: Kinds, presets and launches say `isolated` and `changes` where they said `worktree`. In your own kind or profile files, replace `worktree` in `access` and `deliver` with `isolated`, and in `produces` with `changes`; Carnet's own data is converted.
- e064d4a: Each job is one live block in the thread, and each agent started, stopped, paused or resumed is one line with who did it.
- e064d4a: A job ends when it is declared done, by its orchestrator or by you with "Mark job as done", which says what is missing.
- e064d4a: A plan's steps start by themselves once you approve it: side by side when they can, each with its own agent, harness, model and effort, with review loops and the applies between them. Skip, stop, resume or start a step again from the job.
- 2743969: Launching with the number of a closed job opens that job again.
- e064d4a: Rucher watches the computer: nothing starts without room, the costliest agents pause near a limit, all freeze in an emergency and resume one at a time. Set limits and load levels in `machine`, per sensor if needed.
- 3009dbe: Harness, model and effort are chosen in one place for every launch, which says why each was chosen.
- e064d4a: A job of several steps has an orchestrator that reads reports, sends findings back and passes to you only what is yours to decide. It applies and commits only with your words, such as "apply and commit at the end" in the request, or where your `gestures` settings say `auto`.
- ced6be0: When Claude runs out of tokens, its agents pause and one question covers all your sessions: wait and resume by itself, do nothing, or let another model take over in the same worktree. Choose that model in `tokens.equivalents`.
- 4360796: A job's orchestrator or your session first settles what is blocked, with the new `unblock` tool; you are asked only when it cannot.
- ced6be0: Write "commit and push until the feature is done" and Rucher keeps it for that job, commits and pushes without asking again, and shows it in the app with Cancel. A push only goes to the branch yours follows, never forced; anything unusual is asked first.
- ced6be0: Pin a session to keep it at the top and among the recent ones: from its menu in the app, with `/session:pin`, or with `rucher sessions pin`.
- 4360796: A preset launched from the message field, such as `/feature`, shows in the thread as your own message.
- 3009dbe: Presets: a launch saved as a Markdown file (kind, harness, model, effort, attached specs) starts from its name and a mission, with `rucher presets`, `/` or Ctrl+K. The launch window shows where each value came from.
- 2743969: In a server session, an agent promoted to its next step stays the same agent: it keeps its conversation, its harness and its model, and it is told where its new report goes.
- 3009dbe: The Carnet database is upgraded: to go back to an earlier version, put back the copy Rucher made first, in its `backups` folder.
- e064d4a: Workflows are gone: a plan's steps and presets replace them. A `workflows` folder or key is ignored with a warning (`rucher config check` lists it), and an open session is told once what its runs had left to start. Agents already started go on, except in a Claude Code session left open in a terminal: they cannot hand in until it is restarted, so let them finish before updating. This changes the protocol: update the CLI and the desktop app together, then quit those sessions and reopen them with `rucher resume`; one still open is told so once.
- e064d4a: Each queued message goes after the turn, after the running call or now, as you choose. A message taken back and sent again is no longer lost.
- 2743969: Each queued message says when it goes, and a held queue says so even during a turn.
- 4360796: Attach, move and detach spec folders from the app's Specs panel or its palette.
- 4360796: A read-only `spec-index` agent creates or regenerates a spec's index, from the app too. Rucher writes the file once you accept it.
- 4360796: Large spec files are read in parts, orchestrators and plans get the spec, and a new server session has it from its first message. An invalid index keeps the last valid one in use, and every file it leaves out is reported.
- e064d4a: A brief can name one entry or section of an attached spec, and the app shows which specs changed since they were read.
- 3009dbe: Spec folders can be attached to a workspace, a session or an agent, which then gets a short map and reads one entry or section with `spec_read`. `rucher spec` attaches, checks and compares them, and can ask an agent to write a missing index.
- 3009dbe: Claude's suggested next message can show in grey in the empty message field, taken with Tab. It is off by default: `sessions.promptSuggestions`.
- 3009dbe: Create a temporary session from the app, with or without a name, in the form or with `/session:tmp`.
- e064d4a: Alt+H shows when each item of a thread happened.
- 3009dbe: `rucher update` updates the CLI and the desktop app together, with one password. In the app, the "CLI too old" warning becomes an "Update" button.
- e064d4a: New kind `verify`: it tests the applied work, fixes the small things and sends the big ones back. Implement agents test only what they change, and `apply.check` runs before Rucher commits.
- ced6be0: A session where anything waits on you says so in every list and is never put away for its age. `rucher status` also shows the permissions and questions asked during a turn.
- 3009dbe: An agent waiting on you shows once in "Waiting on you", with how many findings it has and how many are blocking.
- e064d4a: "Waiting on you" holds only what waits on you: what the session or an orchestrator is to settle is grey, with who has it.
- e064d4a: The session wakes when its agents end, so that work goes on without a message from you.
- 2743969: The last line of a thread says what is happening and for how long: the running command, a thought, a file being written.

## 0.4.0

### Minor Changes

- 6f84cce: `chat.history` reads a conversation's whole history across compactions and pages it by entry: `before` or `after` take an entry id, `limit` is 50 by default and at most 1000, and the result gives `start` and `total` in entries and `restarted: true` when the cursor was not found. An entry may carry the model's summarized thinking (`reasoning`, `reasoningMs`, which the harness now asks for) and its tool calls (`tools`). In the GUI conversation each stretch of work folds to one line that says what was done, which you open by mouse or with Alt and the arrows; older history loads as you scroll up, and a thinking state shows while the model works.
- 40baad4: Send images to a session or an agent, up to 5 in a message: paste, drop or pick them in the GUI. Each has its place in your message, as `[Image #N]`, and numbers go up through a conversation so you can name an earlier one.
- be40a2d: A cold promotion starts a new agent (`<name>-2`, or the given `new_name` / `newName`) and closes the old one, whose report stays readable; a fork promotion stays the same agent. `agent.promote` takes `newName` and returns `replaced`, and the agent view gains `origin`. The committed step removes the agent's worktree and its merged branch.
- a8d292b: In the GUI, actions are named after what they change (`session compact`, `agent stop`, `gui vim`) and run from `/` in the message field, with the harness's own commands listed under its name.
- a8d292b: A compaction shows in the conversation while it runs, then with what it saved.
- 32aaf27: Each server runner reports its context gauge (tokens, effective compaction threshold, window, auto-compaction) in a `context` event, readable mid-turn. `context.compactAt` asks the harness for a compaction threshold at each runner start (at least `100k`; the harness's own config may still override it, and the gauge shows the effective one), and `context.compactAbove` (80% by default) sets where the GUI suggests compacting between two steps. An agent's brief and its `agent_update` running calls end with a `Resources:` line: the rounds a workflow loop sent back, the time and tokens against `autonomy.budget.timeout` and `tokens`, shown as limits without enforcing them; `autonomy.budget.timeout` now acts in the claude-code interface too.
- 446040e: Discuss an agent's question or finding in its own thread: `discussion.open`, `discussion.list` and `discussion.settle`, with `chat.send` and `chat.history` on a thread. The agent proposes an answer or a decision with the new `discussion_propose` tool, and the supervisor accepts it or leaves it for later. A thread turn stays apart from the agent's work: a direct message is refused with `THREAD_BUSY` meanwhile, and other actions reach the agent once the turn ends.
- 9cde6d2: In the Rucher server, Claude Code's own permission system now decides what is asked, in the mode the autonomy profile picks: the new `autonomy.permissions` (`default` or `auto`; `off` and `assist` use `default`, `auto` and `bot` use `auto`). The `permission` gesture and the `permission` decision are gone: `autonomy.gestures.permission` and `decide.decisions.permission` are ignored, with a warning from `config check` and `profiles check`. A permission question carries its `cause` and, when the harness can grant it, an "allow for the session" choice (`permission.resolve` takes `scope`), offered on the waiting item in the GUI and at the prompt of `rucher server chat`; it lasts for the agent's run and is lost on resume. `Agent`, `Workflow`, `RemoteTrigger`, `CronCreate`, `ScheduleWakeup`, `EnterWorktree` and `ExitWorktree` are denied to the main and the agents, a write into another open agent's worktree or sandbox is refused, and agents' Bash runs in Claude Code's OS sandbox where the host supports it.
- a8d292b: Every agent belongs to a job, a short-named goal that related agents share: `rucher status` and the GUI group agents by job, and in the GUI conversation each job has one line that updates in place as its agents move on.
- 446040e: A waiting agent can be put off: Later sends it to the end of the queue, and Later after another agent brings it back to the head once that one has handed in or closed (`agent.later`, or the `later` and `later_after` steps of `agent_step`). It takes the pin off a pinned item.
- 40baad4: In the GUI, launch an agent or a workflow by writing what you want: the main prepares a launch proposal that you confirm, edit or dismiss, or you open one already filled in and launch it yourself.
- a8d292b: Edit an agent's plan, in the GUI or by asking the session: each save is a version, the agent gets what changed and cannot hand in over an edit it has not read, and starting work on the plan freezes it.
- 32aaf27: Breaking change for client authors: the protocol's methods for agents, questions, findings, launches, kinds, workflows, references and compaction are final, and Carnet's state reaches a client through `changes`, except the message queue, reply lines and plan versions, which have events of their own.
- a8d292b: A message sent while a session works waits in a queue you can edit: Enter queues it for the next turn, Ctrl+Enter puts it into the running one, and after a Stop or a failure it is held.
- a8d292b: Rename a session or a job, and interrupt every running agent of a job at once, from the GUI or by asking the session.
- 0062b2b: While a review of an agent's work is open, that agent waits on the review: it shows `→ <review>` and Apply is not offered until the review is triaged or dropped.
- 32aaf27: Each agent and session shows what it runs on: model and effort, and for an agent whether it is a fork or cold. `xhigh` joins the efforts.
- 32aaf27: Breaking change. The Rucher server runs a session's agents, at parity with the interactive mode: its main gets `agent_create`, `agent_modify`, `agent_promote`, `agent_inject`, `agent_step` and `agent_report` worded for the server, a client launches with `agent.create`, and each agent runs fork or cold in its own Claude Code conversation with its own token, in a worktree the server makes (`repo` names it in a workspace of several repos), woken and resumed across restarts and ended by `agent_done`. A fork launched during a main turn starts when that turn ends; a main with no conversation yet gives a cold agent. The main is told what happened without it (an agent launched, answered, triaged, injected, finished or blocked from a client) in a `<rucher-context>` block delivered ahead of the human's next message, with a tool result or after a compaction. An agent token naming another session is refused (`AGENT_BOUND`).
- 446040e: Breaking change: the server decides and clients only show, so what you are offered on an agent, a finding or a session is what is possible now, and an older client is refused. After a triage, the server launches the agents that fix the findings, or asks you to confirm them.
- be40a2d: Breaking change. A session summary and a session view carry a computed `activity` (`running`, `waiting` or `idle`), an `age` (`recent`, `past`, `dormant` or `archived`) and `archivedAt` instead of `status`. Sessions archive by age: a sweep at session start, at server start and on `session.create` and `session.resume` stamps the idle ones that reached the archive age (live sessions wait for their process to end), and the new `sessions.age` config sets the thresholds. `session.archive` and `find` are final methods; `session.archive` refuses a session that is not idle (`SESSION_NOT_IDLE`) and `session.resume` an archived one (`SESSION_ARCHIVED`). `rucher sessions drop` becomes `rucher sessions archive` and the MCP tool `session_drop` becomes `session_archive`, with no alias; `rucher sessions clean --older-than` is removed, `clean` archives by age. A named session is now deleted after 3 idle days only when you archived it by hand and it has no agent history: one archived by age, by the sweep or by `clean`, is kept. `--purge` also deletes the conversations of the agents the server ran for the session, except those of read-only agents closed before it was archived. `rucher sessions` lists temp sessions and hides dormant ones, `session.list` always includes temp sessions, and `rucher find` leaves archived sessions out. The GUI sidebar shows recent sessions, a folded Past group and a dormant counter, with a dormant search and an archive action.
- a8d292b: The session learns what you did without it, answers, replies and launches, and you see when it has read it.
- 12e76fc: A Claude Code session left in a terminal can move to the server and go on in the GUI: attach it, or just send it a message once its terminal is closed. The move is for good.
- 40baad4: Breaking change: the server protocol moves from version 1 to 5, so update the CLI and the desktop app together. `rucher server stop` also stops a server of an older protocol, and the commands that need the server replace it when it has no session open; otherwise they say to run `rucher server stop --force`. The desktop app checks the server and the CLI before it connects: an outdated server is restarted on its own, after asking when agents are working, and an outdated CLI gets a warning that names the command to update it.
- a8d292b: Everything waiting on you, permissions, questions, findings, agents and launches, is one ordered list, and you answer each item where the message field is, without leaving the conversation.
- 446040e: A launch can carry the steps that follow it: `then` on `agent.create`, `agent_start` and launch proposals makes an inline workflow, with chains suggested by `launch.suggest` and a selector in the GUI. Its steps are fixed at launch, and the supervisor is asked between two steps. A workflow can also loop between any two kinds, not only on a review. While a loop runs, its target is held: applying, promoting or reviewing it is refused with `TARGET_HELD`.

## 0.3.0

### Minor Changes

- b49cbf3: An agent whose environment stops it ends with `agent_done` blocked, giving the cause on one line and what it tried, instead of working around it. It waits in "Waiting on you" as blocked with its cause, not finished, and `agent_step answered` sends it back to work. Schema v30 adds the `blocked` status and the `blocked_cause` column; the protocol's agent view gains `blockedCause`.
- 9c70ee8: The Rucher server runs the Claude Code its Agent SDK bundles by default; `RUCHER_CLAUDE_PATH` still runs another binary, and without the bundled one (`--omit=optional`) the server falls back to `claude` on the `PATH`. A Claude Code older than the version the SDK bundles, or of unreadable version, no longer refuses the start: `rucher server start`, `rucher server status` and the server log print a warning with the version found, the one expected and the fix. Only a missing binary refuses (`CLAUDE_CODE_MISSING`). Breaking change: the `CLAUDE_CODE_TOO_OLD` error code is removed, and the `server.status` result gains a `harness` object (`id`, `path`, `version`, `minimum`, `source`, `warning`). The Agent SDK dependency moves from an exact pin to `^0.3.345`.
- dfa1998: Breaking change. `CLAUDE_CODE_HARNESS` is removed from `@rucher/carnet` with no alias: import `DEFAULT_HARNESS`, new in `@rucher/protocol`, instead. The value stays `claude-code`.
- adf7647: Breaking change. A worktree agent's `deliver` (`{ level, target }`, per kind, per config level or at launch) says how its work lands: kept in its worktree, applied, committed on the main checkout, or committed on its own branch and pushed with a PR the main opens with `gh` after asking. It replaces `apply.target` and `apply.commit`, which are refused with no alias. The `bot` profile delivers by PR, and a profile chosen at a level now replaces the one below it whole. `rucher sessions clean` keeps an own branch until its PR is recorded, even with `--force`.
- 01681cd: Breaking change. The `cursor` harness is renamed `grok-build`, with no alias: `cursor` is refused in config, profiles and launch options. Schema v28 rewrites it in agents, sessions, saved profiles and workflow run snapshots, and a 0.5 `hosts` or `backends` key named `cursor` is read as `grok-build`.
- f7dc737: Breaking change. The `server.status` result lists `sessions` as `{ id, name }` objects instead of id strings, and `rucher server status` prints each session's name, or its id when it has none. The server now sends the Agent SDK its settings at initialize, which removes the settings deprecation warning at each start. `rucher config show` prints a `run.<kind>` key that sets only a model as `<model> (harness from the level below)` instead of `undefined/<model>`.
- 01681cd: Breaking change. Carnet notes are removed: the `note_*` tools, `rucher notes`, their injection at session start, `dream`, the `notes` attachment and the Learnings note kinds are gone, with no alias. Schema v29 deletes every note without export: run `rucher notes --md` on 0.6.0-beta.1 or earlier before upgrading to keep them, and move what is worth keeping into instruction files. A config with `decide.decisions.dream` no longer validates. `rucher ws drop --purge` now deletes only the run directory.
- adf7647: Breaking changes. Rucher is split into data, logic, text, harness and MCP packages: `@rucher/carnet` is data only, its `./mcp` export and wording helpers are gone, and `RucherError` in `@rucher/protocol` replaces `CarnetError`. The plugin now ships inside the CLI and `rucher` injects it with the MCP server (named `rucher`) into every launch: the marketplace, `.mcp.json` and the `rucher@rucher` and `rucher-beta@rucher` plugins are retired, so uninstall them. Vocabulary: harness `claude-code`, interface `claude-code` or `rucher`, mode `interactive` or `server`; schema v27 renames the session columns, and a workspace's `hosts` or `backends` key is rewritten once under `harnesses`. `rucher serve`, `--backend` and the plugin version lag line are removed with no alias. A second `rucher resume` of a session another launch holds is refused (`ATTACHED`).
- adf7647: Preview of the Rucher server: `rucher server start`, `status`, `stop` and `chat`, and `rucher new --interface rucher`, run a session's main agent in a background daemon through the Claude Agent SDK, with the Carnet tools served over HTTP on a per-session token, permissions sent to every client, and the session attached to the server. Runs the Claude Code its Agent SDK bundles. Protocol: `server.release` and the `end` runner event are removed, `StartOpts.mcp` is `{ url, token }`, and the server methods and events are final for this step.
- b49cbf3: A workflow step takes `mode: fork | cold`, like its `run`, at the same level as `--fork` and `--cold`, which still win. A step's fork is always a fork of the main, so its `run` may only name the main's harness and model. `rucher workflows check` refuses `mode: fork` on a `via: promote` step; `mode: cold` there continues the agent cold.
- b49cbf3: Breaking change. A workflow that masks another under the same name, or names it in `extends`, merges its `steps` by index: each step merges over the inherited step at the same index, and a step past the inherited list is appended. A step's `run` and `loop` are replaced whole, and a step that names another kind replaces the inherited step. Before, the child's `steps` replaced the inherited list whole.

## 0.3.0-beta.3

### Minor Changes

- 9c70ee8: The Rucher server runs the Claude Code its Agent SDK bundles by default; `RUCHER_CLAUDE_PATH` still runs another binary, and without the bundled one (`--omit=optional`) the server falls back to `claude` on the `PATH`. A Claude Code older than the version the SDK bundles, or of unreadable version, no longer refuses the start: `rucher server start`, `rucher server status` and the server log print a warning with the version found, the one expected and the fix. Only a missing binary refuses (`CLAUDE_CODE_MISSING`). Breaking change: the `CLAUDE_CODE_TOO_OLD` error code is removed, and the `server.status` result gains a `harness` object (`id`, `path`, `version`, `minimum`, `source`, `warning`). The Agent SDK dependency moves from an exact pin to `^0.3.345`.

## 0.3.0-beta.2

### Minor Changes

- f7dc737: Breaking change. The `server.status` result lists `sessions` as `{ id, name }` objects instead of id strings, and `rucher server status` prints each session's name, or its id when it has none. The server now sends the Agent SDK its settings at initialize, which removes the settings deprecation warning at each start. `rucher config show` prints a `run.<kind>` key that sets only a model as `<model> (harness from the level below)` instead of `undefined/<model>`.

## 0.3.0-beta.1

### Minor Changes

- b49cbf3: An agent whose environment stops it ends with `agent_done` blocked, giving the cause on one line and what it tried, instead of working around it. It waits in "Waiting on you" as blocked with its cause, not finished, and `agent_step answered` sends it back to work. Schema v30 adds the `blocked` status and the `blocked_cause` column; the protocol's agent view gains `blockedCause`.
- dfa1998: Breaking change. `CLAUDE_CODE_HARNESS` is removed from `@rucher/carnet` with no alias: import `DEFAULT_HARNESS`, new in `@rucher/protocol`, instead. The value stays `claude-code`.
- 01681cd: Breaking change. The `cursor` harness is renamed `grok-build`, with no alias: `cursor` is refused in config, profiles and launch options. Schema v28 rewrites it in agents, sessions, saved profiles and workflow run snapshots, and a 0.5 `hosts` or `backends` key named `cursor` is read as `grok-build`.
- 01681cd: Breaking change. Carnet notes are removed: the `note_*` tools, `rucher notes`, their injection at session start, `dream`, the `notes` attachment and the Learnings note kinds are gone, with no alias. Schema v29 deletes every note without export: run `rucher notes --md` on 0.6.0-beta.1 or earlier before upgrading to keep them, and move what is worth keeping into instruction files. A config with `decide.decisions.dream` no longer validates. `rucher ws drop --purge` now deletes only the run directory.
- b49cbf3: A workflow step takes `mode: fork | cold`, like its `run`, at the same level as `--fork` and `--cold`, which still win. A step's fork is always a fork of the main, so its `run` may only name the main's harness and model. `rucher workflows check` refuses `mode: fork` on a `via: promote` step; `mode: cold` there continues the agent cold.
- b49cbf3: Breaking change. A workflow that masks another under the same name, or names it in `extends`, merges its `steps` by index: each step merges over the inherited step at the same index, and a step past the inherited list is appended. A step's `run` and `loop` are replaced whole, and a step that names another kind replaces the inherited step. Before, the child's `steps` replaced the inherited list whole.

## 0.3.0-beta.0

### Minor Changes

- adf7647: Breaking change. A worktree agent's `deliver` (`{ level, target }`, per kind, per config level or at launch) says how its work lands: kept in its worktree, applied, committed on the main checkout, or committed on its own branch and pushed with a PR the main opens with `gh` after asking. It replaces `apply.target` and `apply.commit`, which are refused with no alias. The `bot` profile delivers by PR, and a profile chosen at a level now replaces the one below it whole. `rucher sessions clean` keeps an own branch until its PR is recorded, even with `--force`.
- adf7647: Breaking changes. Rucher is split into data, logic, text, harness and MCP packages: `@rucher/carnet` is data only, its `./mcp` export and wording helpers are gone, and `RucherError` in `@rucher/protocol` replaces `CarnetError`. The plugin now ships inside the CLI and `rucher` injects it with the MCP server (named `rucher`) into every launch: the marketplace, `.mcp.json` and the `rucher@rucher` and `rucher-beta@rucher` plugins are retired, so uninstall them. Vocabulary: harness `claude-code`, interface `claude-code` or `rucher`, mode `interactive` or `server`; schema v27 renames the session columns, and a workspace's `hosts` or `backends` key is rewritten once under `harnesses`. `rucher serve`, `--backend` and the plugin version lag line are removed with no alias. A second `rucher resume` of a session another launch holds is refused (`ATTACHED`).
- adf7647: Preview of the Rucher server: `rucher server start`, `status`, `stop` and `chat`, and `rucher new --interface rucher`, run a session's main agent in a background daemon through the Claude Agent SDK, with the Carnet tools served over HTTP on a per-session token, permissions sent to every client, and the session attached to the server. Needs Claude Code 2.1.345 or later. Protocol: `server.release` and the `end` runner event are removed, `StartOpts.mcp` is `{ url, token }`, and the server methods and events are final for this step.

## 0.2.0

### Minor Changes

- bb1f512: Kind and workflow definitions are part of the protocol: `KindDefinitionSchema`, `WorkflowDefinitionSchema`, their fields, deliverables, gestures, `then` steps with `parseThen`, and the `RunPair` schema with `BACKEND_IDS`. Draft methods `discussion.open`, `discussion.list` and `discussion.propose`, a draft `discussion.changed` event, and a `thread` chat target hold discussion threads.

## 0.2.0-beta.0

### Minor Changes

- bb1f512: Kind and workflow definitions are part of the protocol: `KindDefinitionSchema`, `WorkflowDefinitionSchema`, their fields, deliverables, gestures, `then` steps with `parseThen`, and the `RunPair` schema with `BACKEND_IDS`. Draft methods `discussion.open`, `discussion.list` and `discussion.propose`, a draft `discussion.changed` event, and a `thread` chat target hold discussion threads.

## 0.1.0

### Minor Changes

- 81d5b5f: First release of `@rucher/protocol`, the protocol between Rucher clients and the Rucher server: JSON-RPC 2.0 over newline-delimited JSON with a line length limit, a registry of methods and events (final or draft), a client with `connectOrSpawn` that starts the server when none answers, and test fixtures. The root entry runs in browsers; socket transports are in `@rucher/protocol/node`.
