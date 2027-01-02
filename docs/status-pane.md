# The status pane

`rucher status --watch` in a side pane is how you follow a session: what the main agent is doing, what waits on you, what runs. A one-line version of it also shows in Claude Code itself. For the options see the [CLI reference](reference/cli.md); for the statuses behind it see [the MCP reference](reference/mcp.md#agent-statuses).

```bash
rucher status --watch --ws shop      # the default session of the workspace, repainted on change
rucher status -w -s shop-auth        # a given session
rucher status --all                  # every session with open agents or a Main line
rucher status --kind plan         # only the agents of one kind
```

## What it shows

A session that runs in another interface than Claude Code shows it after its name, like `cache [rucher]` for a session of the [Rucher server](server.md).

```
16:41 - shop-auth · shop

Main cc·opus·high
  ⚙️ Step 11 Preview/Run applying (main working)

Waiting on you
  1. ❓ [pl] cache cc·opus·high     validate · 2 questions
  2. 👀 [pl] login cc·opus·high     validate · plan
  3. 👀 [rv] webhook-check cc·sonnet  triage · 2 findings, 1 blocking → webhook
  4. 👀 [rs] auth cc·haiku          inject
  5. 📥 [im] webhook cc·opus·high   apply

Job 1 · Checkout webhooks
  👀 [rv] webhook-check cc·sonnet  triage · 2 findings, 1 blocking → webhook
  📥 [im] webhook cc·opus·high     apply
  💬 [pl] theme-pass cc·opus·high   → webhook
  ⏳ [im] billing cc·opus·high — bricks moved to sidebar

Job 2 · Sign-in
  👀 [pl] login cc·opus·high  validate · plan
  👀 [rs] auth cc·haiku       inject
  ⏳ [im] sso cc·opus·high    promoted from plan

No job
  ❓ [pl] cache cc·opus·high  validate · 2 questions

[im] implement · [pl] plan · [rs] research · [rv] review
⚙️ main working · 🔐 permission · ⚠ turn failed · 💬 discussing · ❓ answer · 👀 review · 📥 apply · 🧪 test · 🚧 blocked · ⏳ running
```

- **The clock line** names the session and the workspace whose database is read (`16:41 - shop-auth · shop`), so a session recorded in the wrong workspace shows at once. With `--all`, it holds the clock and the workspace, and each session block starts with its name.
- **The Room line**, under it while a server runs, says which share of the machine is [reserved](server/limits.md#room) and free, and why the room is reduced: `Room: 70% reserved, 10% free, 20% held back · reduced, it got hot`.
- **Main** is always there: what the main agent is doing (see below).
- **Waiting on you** is your queue: applied agents on test first, since their work sits uncommitted in the repo; then questions, then by next action (validate, triage, apply, inject, the rest), then the reviews whose open findings were all put off for later, the agent waiting longest first inside each (since its last status change). The main agent can pin an order with `queue_reorder`, shown as `1.📌`: a pin comes before everything and lasts until that agent's status changes or a Later puts it off. **Later** puts an item off, until its status changes: a plain Later (`agent_step later`) sends it to the end of the queue, after the reviews of deferred findings, and its line says `later`; **Later, after an agent** (`agent_step later_after`, with `after` naming a running or blocked agent) takes it out of Waiting on you, its line saying `→ <agent>`, and it comes back at the head of Waiting on you, `back from <agent>`, as soon as that agent hands in (leaves running and blocked) or closes, and stays back even if it runs again, without waiting for its apply or commit. An item pinned since still comes before it. An agent named at the start of the Main line is left out while the line is newer than the moment the agent began to wait: its last status change, the end of what held it or what it was put off after, or a move of its apply. An agent under discussion is left out as long as the line names it.
- **What waits with no agent of its own** is in the list too, as one numbered line with its title, the same the app gives it: a launch proposal, a step that cannot go on, a wave to confirm, a stopped job or orchestrator, a failed turn, a gesture held for your yes. The list holds what the app counts, except permission requests and questions asked inside a turn: only the server that runs them knows them, so they show in the app. With `--kind`, only that kind's agents are listed.
- **One block per open job** (`Job 3 · <title>`) lists all its open agents, those waiting on you included, oldest first. A job is the objective agents work for: an agent joins the job its launch gives (`job`: its number, closed or not, or the name of an open one, case aside), else that of the agent it replaces, targets or takes findings or a deliverable from, else it opens one. A new job is titled with the `job` text when it is 40 characters at most, else with the agent's name made readable (`video-player` gives `Video player`). A launch answers with the job and its number. A promotion keeps the job; a job closes once its last agent closes and no step of it is left, and opens again when a launch gives its number. Open agents with no job come last, under **No job**.
- **An agent whose apply is queued or running**, in a session the server runs, waits on nobody: it leaves Waiting on you and shows `being applied` in its block, and its session counts as running. It comes back if the apply is blocked or cancelled, if no server runs, or if its repo was left locked by an apply, revert or commit that did not end: it then shows `apply: repo left locked`, its item says why, and restarting the server recovers it.
- **An agent its job's owner is to judge**, in a session the server runs, is not in Waiting on you: it shows `→ session` or `→ orchestrator` in its job block, until the owner settles it or passes it to you ([who decides](server/who-decides.md#who-decides)). With no server running, nothing can wake the owner and it is in Waiting on you.
- **An agent waiting on another** open agent of the session (`blocked_on`), whatever its status, leaves Waiting on you and shows `→ <agent>` in its block, until that agent closes.
- **An agent to apply with an open review** (running, finished with findings not triaged yet, or blocked by its environment) also waits, with `→ <review>`: the review's triage comes first, so apply is not its next action. It goes back to Waiting on you once the review is triaged or dropped. A review sent back to its target does not hold its view, and neither does one whose open findings are all deferred: deferring is the choice to move on. An open question of the target stays in Waiting on you all along, since the triage may wait for its answer. In a [loop](agents.md#loops) the looper holds its target for every round (`→ <looper>` while the looper works, apply and promotion no longer offered), until the loop ends.
- **A plan agent whose steps are approved** leaves Waiting on you and shows `✅` and `plan approved` in its job block, until it hands in a new version, asks a question or is blocked ([server](server/jobs.md#job-steps)).
- **A paused agent** shows `⏸` and `paused`: you, the session or its job's orchestrator [paused it](server/limits.md#pausing-by-hand), or the machine or the account's tokens did, with the cause. `⏹` marks one that is down, which nothing runs any more.
- **An agent at work** shows no action. One that called `agent_done` but hasn't stopped yet shows `reporting`; one that ended its turn without `agent_done` shows `turn ended without agent_done, waiting`; one promoted from a research or a plan agent says so, and a new agent that replaced one at its promotion says `from plan sso`.
- **Room**: an agent that runs in the server shows the share it reserves, with `heavy` or `very heavy` and its reason when it takes a lot (`heavy: more processor use · 36% reserved`), and one without room why it waits now (`Waiting for room: 2 heavy agents are running.`).
- **Heavy commands** come after the jobs, those of every session: the command, whose it is, its share, whether it waits (`🕐`, with why) or runs (`⏳`), and for how long ([limits](server/limits.md#heavy-commands)).
- **The legends** sit on the last lines of the terminal with `--watch`. When the content is too tall, it gives way above them: the job blocks first, from the bottom, then Waiting on you, each cut to `… N more`.

Each agent line shows its kind as a tag, the `abbr` of the kind it runs (`[rs]` research, `[pl]` plan, `[im]` implement, `[rv]` review, or a user or workspace kind's own, see [agents.md](agents.md#kind-definitions)), dimmed in a terminal; the first legend lists only the kinds on screen, then, while it waits on you, its next action from Carnet: `validate` with the open questions or the plan for a plan agent (`answer` for another kind with questions), `triage` with the open findings (to decide or to route, or `N deferred` when all were put off) and the target for a review, `inject` for a research, `apply` for an implement, then `test`, or `close` when it ended with nothing to apply (`resume` once the questions it asked are answered). See [agents.md](agents.md) for what each action does.

After its name, each agent line and the Main header show the run, dimmed in a terminal: `harness·fork|cold·model·effort` (`cc` for claude-code, `gb` for grok-build; `fork` or `cold` is how the agent was started, left out when unknown and for the Main; a model without its `claude-` prefix and date suffix). What is not known is left out, so a line may show only `cc`. A fork runs with the main's model and effort. In the Rucher server the values come from the launch, then the model the harness reports for one that had none; in Claude Code, from the Agent call that launches the agent, the effort its tool calls report, and the model of the `SessionStart` hook for the main. Lines are cut on the right, so a narrow pane loses the note before the run. `agent_list` and the Claude Code line below leave the run out; the header of `/rucher:next` shows it, without the fork or cold mode.

A running agent warned that its context is nearly full, and not compacted since, ends its line with `· Context nearly full: the scope may be too wide, consider splitting it`, dimmed in a terminal ([agents.md](agents.md)). On a line too long for the pane, the text before it is cut first, so at least `· Context nearly full…` stays; a pane too narrow to hold that beside the agent cuts it like the rest. `agent_list` and the Claude Code line below leave it out.

On a narrow terminal only the workspace is cut on the clock line, never the clock or the name.

The pane, the Claude Code line below, `agent_list` and the `/rucher:next` queue all read one status view from Carnet, so they always agree on the order and the counts.

## The Main line

The Main line comes from two sources:

- **The hooks own the turn.** `⚙️` while the main agent works (from your prompt, or its first tool call, to Claude Code's `Stop`; an interrupted turn has no `Stop`, so it shows until the next prompt's turn ends, see [troubleshooting](troubleshooting.md)), `🔐` while it waits on an `AskUserQuestion` answer, `⚠` after a turn that ended on an API error until the next turn starts. Nothing is shown once a turn ends normally. No model call is involved, so the line can't be forgotten.
- **The tools give the text.** `table_set` and `agent_step` say what the main agent works on (`webhook applying`); once applied, the agent leaves the Main line and waits first under test.

Without a text, the line reads `⚙️ main working`, `❓ waiting on you` or `⚠ turn failed`; with neither a text nor a turn, `idle`, dimmed, so the sections below never move. In a session the server runs, `rucher status` shows `🔐` instead of `❓` while the main waits on a permission.

## Refresh

`--watch` repaints when Carnet records a change in the workspace, when the minute of the clock turns and on a resize; between them it only checks the last change number. In a terminal, `q` or `ctrl-c` quits.

## In Claude Code

The plugin pins one line under Claude Code's prompt, beside your own status line. Claude Code names the plugin before it:

```
rucher: ⚙️ working · next: ❓ [pl] cache validate · 2 questions · ❓1 👀2 · ⏳3 · ⛓1
```

It holds the Main state, the first thing waiting on you (an agent with its next action, or the title of what has no agent, counted as `🚧`), counts by status, then the running (`⏳`) and blocked (`⛓`) agents. Carnet rewrites the line in a small file per session (`~/.local/state/rucher/status/<session id>.txt`) on every change, so showing it never opens the database.

- **The plugin's mod** (`plugins/claude-code/hooks/statusline.js`) shows it with nothing to set up: it reads the session's file every 2 seconds and at each turn.
- **In your own status line script**, add the line with `rucher statusline`, which reads Claude Code's status line JSON on stdin and prints the line for its `session_id`, prefixed with `rucher · `, or nothing:

  ```bash
  input=$(cat)
  rucher_line=$(rucher statusline <<<"$input")
  ```
